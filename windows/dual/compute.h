// Two independent OpenCL contexts. Each owns half of every immutable matrix.
// The command queues run concurrently. No decoder or attention state is shared.
#define CL_TARGET_OPENCL_VERSION 120
#include <CL/cl.h>
#include "kernel.h"

#define CL_FUNCTIONS(X) \
    X(clGetPlatformIDs) X(clGetDeviceIDs) X(clGetDeviceInfo) \
    X(clCreateContext) X(clCreateCommandQueue) X(clCreateProgramWithSource) \
    X(clBuildProgram) X(clCreateKernel) X(clSetKernelArg) X(clCreateBuffer) \
    X(clEnqueueWriteBuffer) X(clEnqueueNDRangeKernel) X(clEnqueueReadBuffer) X(clEnqueueReadBufferRect) \
    X(clFlush) X(clFinish) X(clReleaseProgram) X(clReleaseKernel) X(clReleaseCommandQueue) \
    X(clReleaseContext) X(clReleaseMemObject)
CL_FUNCTIONS(DECLARE)

#define MIB (1024ull * 1024)
enum { BOARD_AMD = 0x4038, TOPOLOGY_AMD = 0x4037, FREE_MEMORY_AMD = 0x4039 };
struct address {
    cl_uint type;
    unsigned char reserved[17], bus, device, function;
};
struct adapter {
    cl_device_id device;
    struct address pci;
    size_t max_buffer;
};
static struct adapter cards[2];

// cl_amd_device_attribute_query reports total free memory in KiB. Leave space
// for the display, the driver and scratch buffers on EACH board.
static size_t allowance(cl_device_id dev) {
    cl_ulong free_kib[2] = {0};
    if (p_clGetDeviceInfo(dev, FREE_MEMORY_AMD, sizeof free_kib, free_kib, NULL)) return 0;
    if (free_kib[0] < 2048 * 1024 || free_kib[0] > 65536 * 1024) return 0;
    size_t room = free_kib[0] * 1024 - 1280 * MIB;
    return room < 3072 * MIB ? room : 3072 * MIB;
}

static bool identify(cl_device_id dev, struct adapter *a) {
    char name[256] = {0};
    cl_uint vendor = 0;
    cl_ulong max = 0;
    if (p_clGetDeviceInfo(dev, CL_DEVICE_VENDOR_ID, sizeof vendor, &vendor, NULL) || vendor != 0x1002 ||
        p_clGetDeviceInfo(dev, BOARD_AMD, sizeof name, name, NULL) || !strstr(name, "FirePro D700") ||
        p_clGetDeviceInfo(dev, TOPOLOGY_AMD, sizeof a->pci, &a->pci, NULL) || a->pci.type != 1 ||
        p_clGetDeviceInfo(dev, CL_DEVICE_MAX_MEM_ALLOC_SIZE, sizeof max, &max, NULL) || max < 128 * MIB ||
        !allowance(dev)) return false;
    a->device = dev;
    a->max_buffer = max;
    return true;
}

static bool discover(void) {
    HMODULE library = LoadLibraryExW(L"OpenCL.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!library) return false;
    CL_FUNCTIONS(RESOLVE)
    cl_platform_id platforms[8];
    cl_uint n = 0;
    if (p_clGetPlatformIDs(8, platforms, &n)) return false;
    for (unsigned i = 0; i < n && i < 8; ++i) {
        cl_device_id devices[16];
        cl_uint count = 0;
        if (p_clGetDeviceIDs(platforms[i], CL_DEVICE_TYPE_GPU, 16, devices, &count)) continue;
        unsigned found = 0;
        for (unsigned j = 0; j < count && j < 16; ++j) {
            if (!identify(devices[j], &cards[found])) continue;
            if (found && (cards[0].device == cards[1].device ||
                (cards[0].pci.bus == cards[1].pci.bus && cards[0].pci.device == cards[1].pci.device &&
                 cards[0].pci.function == cards[1].pci.function))) continue;
            if (++found == 2) return true;
        }
    }
    return false;
}

struct gpu {
    cl_context context;
    cl_command_queue queue;
    cl_kernel decode, prefill;
    cl_mem input, output;
    size_t input_size, output_size;
};
struct weights {
    const void *base;
    cl_uint K, rows, type;
    cl_mem half[2];
    struct weights *next;
};
struct pair {
    struct gpu g[2];
    struct weights *cache;
    size_t used, limit;
    unsigned operations;
    const char *failure;
};

static void dispose(struct pair *p) {
    for (unsigned i = 0; i < 2; ++i) {
        struct gpu *g = &p->g[i];
        if (g->queue) p_clFinish(g->queue);
        if (g->input) p_clReleaseMemObject(g->input);
        if (g->output) p_clReleaseMemObject(g->output);
        if (g->decode) p_clReleaseKernel(g->decode);
        if (g->prefill) p_clReleaseKernel(g->prefill);
        if (g->queue) p_clReleaseCommandQueue(g->queue);
        if (g->context) p_clReleaseContext(g->context);
    }
    while (p->cache) {
        struct weights *w = p->cache;
        p->cache = w->next;
        for (int i = 0; i < 2; i++) if (w->half[i]) p_clReleaseMemObject(w->half[i]);
        free(w);
    }
    memset(p, 0, sizeof *p);
}

static bool prepare(struct pair *p) {
    p->limit = SIZE_MAX;
    for (unsigned i = 0; i < 2; ++i) {
        struct gpu *g = &p->g[i];
        cl_device_id dev = cards[i].device;
        size_t limit = allowance(dev);
        if (limit == 0) { p->failure = "budget"; return false; }
        if (limit < p->limit) p->limit = limit;
        g->context = p_clCreateContext(NULL, 1, &dev, NULL, NULL, NULL);
        if (!g->context) return false;
        g->queue = p_clCreateCommandQueue(g->context, dev, 0, NULL);
        if (!g->queue) return false;
        const char *code = source;
        cl_program program = p_clCreateProgramWithSource(g->context, 1, &code, NULL, NULL);
        if (!program) return false;
        if (!p_clBuildProgram(program, 1, &dev, "-cl-std=CL1.2", NULL, NULL)) {
            g->decode = p_clCreateKernel(program, "fc_mul", NULL);
            g->prefill = p_clCreateKernel(program, "fc_prefill", NULL);
        }
        p_clReleaseProgram(program);
        if (!g->decode || !g->prefill) return false;
    }
    return true;
}

static bool reserve(cl_context ctx, cl_mem *mem, size_t *capacity, size_t size, cl_mem_flags mode) {
    if (*capacity >= size) return true;
    if (*mem) p_clReleaseMemObject(*mem);
    *mem = p_clCreateBuffer(ctx, mode, size, NULL, NULL);
    *capacity = *mem ? size : 0;
    return *mem != NULL;
}

// Only persistent, read-only model tensors reach this path. Buffers live for
// one llama context and are never reused by a different model or a chat reload.
static struct weights *upload(struct pair *p, const struct ggml_tensor *w) {
    for (struct weights *key = p->cache; key; key = key->next)
        if (key->base == w->data && key->K == w->ne[0] &&
            key->rows == w->ne[1] && key->type == (cl_uint)w->type) return key;
    size_t size = (size_t)(w->ne[1] / 2) * w->nb[1];
    if (size > p->limit - p->used || size > cards[0].max_buffer || size > cards[1].max_buffer) {
        p->failure = "budget";
        return NULL;
    }
    struct weights *key = calloc(1, sizeof *key);
    if (!key) return NULL;
    key->base = w->data;
    key->K = (cl_uint)w->ne[0];
    key->rows = (cl_uint)w->ne[1];
    key->type = (cl_uint)w->type;
    key->next = p->cache;
    p->cache = key;
    for (int i = 0; i < 2; ++i) {
        key->half[i] = p_clCreateBuffer(p->g[i].context, CL_MEM_READ_ONLY | CL_MEM_COPY_HOST_PTR, size,
                                       (char *)w->data + i * size, NULL);
        if (!key->half[i]) return NULL;
    }
    p->used += size;
    return key;
}

static bool submit(struct gpu *g, cl_mem weights, const float *x, cl_uint K, cl_uint rows,
                   cl_uint n, cl_uint type) {
    size_t input = (size_t)n * K * sizeof(float), output = (size_t)n * rows * sizeof(float);
    if (!reserve(g->context, &g->input, &g->input_size, input, CL_MEM_READ_ONLY) ||
        !reserve(g->context, &g->output, &g->output_size, output, CL_MEM_WRITE_ONLY)) return false;
    bool tiled = n >= 16;
    cl_kernel kernel = tiled ? g->prefill : g->decode;
    size_t local[2] = {tiled ? 16 : 64, tiled ? 16 : 1};
    size_t global[2] = {tiled ? (rows + 31) / 32 * 16 : rows * 64,
                        tiled ? (n + 31) / 32 * 16 : (n + 3) / 4};
#define ARG(i, v) p_clSetKernelArg(kernel, i, sizeof(v), &(v))
    return !ARG(0, weights) && !ARG(1, g->input) && !ARG(2, g->output) &&
           !ARG(3, K) && !ARG(4, rows) && !ARG(5, n) && !ARG(6, type) &&
           !p_clEnqueueWriteBuffer(g->queue, g->input, CL_FALSE, 0, input, x, 0, NULL, NULL) &&
           !p_clEnqueueNDRangeKernel(g->queue, kernel, 2, NULL, global, local, 0, NULL, NULL) &&
           !p_clFlush(g->queue);
#undef ARG
}

static bool read_rows(struct gpu *g, float *to, cl_uint rows, cl_uint n) {
    size_t bytes = rows * sizeof(float);
    if (n == 1) return !p_clEnqueueReadBuffer(g->queue, g->output, CL_FALSE, 0, bytes, to, 0, NULL, NULL);
    size_t zero[3] = {0}, region[3] = {bytes, n, 1};
    return !p_clEnqueueReadBufferRect(g->queue, g->output, CL_FALSE, zero, zero, region, bytes, 0,
                                     2 * bytes, 0, to, 0, NULL, NULL);
}

static bool multiply(struct pair *p, const struct ggml_tensor *out) {
    const struct ggml_tensor *w = out->src[0], *x = out->src[1];
    p->failure = "allocation";
    struct weights *entry = upload(p, w);
    if (!entry) return false;
    cl_uint rows = entry->rows / 2, n = (cl_uint)x->ne[1];
    float *result = out->data;
    // Flush BOTH kernels before enqueuing either read. Always drain both
    // queues, including on errors, before GGML can recycle any host buffer.
    p->failure = "compute";
    bool ok = true;
    for (unsigned i = 0; i < 2 && ok; ++i)
        ok = submit(&p->g[i], entry->half[i], x->data, entry->K, rows, n, entry->type);
    for (unsigned i = 0; i < 2 && ok; ++i) ok = read_rows(&p->g[i], result + rows * i, rows, n);
    for (unsigned i = 0; i < 2; ++i) if (p_clFinish(p->g[i].queue)) ok = false;
    if (!ok) return false;
    for (size_t i = 0; i < 2ull * rows * n; ++i) {
        if (!isfinite(result[i])) { p->failure = "nonfinite"; return false; }
    }
    p->failure = NULL;
    if (!p->operations++) {
        const struct address *a = &cards[0].pci, *b = &cards[1].pci;
        fprintf(stderr, "FC_DUAL active %02x:%02x.%u %02x:%02x.%u rows=%u+%u\n",
                a->bus, a->device, a->function, b->bus, b->device, b->function, rows, rows);
    }
    return true;
}
