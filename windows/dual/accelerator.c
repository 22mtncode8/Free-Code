// Free Code accelerator for llama.cpp b13837, GGML backend ABI v3.
// A CPU-compatible ACCEL backend, following GGML's BLAS scheduling model.
// The launcher verifies both the exact GGML build and this DLL before use.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "ggml-backend-impl.h"

_Static_assert(GGML_BACKEND_API_VERSION == 3 && sizeof(struct ggml_tensor) == 336, "GGML b13837 required");
#define DECLARE(name) static __typeof__(&name) p_##name;
#define RESOLVE(name) p_##name = (__typeof__(&name))(void *)GetProcAddress(library, #name); if (!p_##name) return false;
#define GGML_BASE(X) \
    X(ggml_graph_n_nodes) X(ggml_graph_node) X(ggml_backend_cpu_buffer_type) X(ggml_backend_buft_is_host) \
    X(ggml_is_contiguous) X(ggml_graph_clear) X(ggml_init) X(ggml_free) X(ggml_backend_graph_compute) \
    X(ggml_graph_add_node) X(ggml_new_graph_custom) X(ggml_graph_overhead_custom) X(ggml_backend_free)
GGML_BASE(DECLARE)
DECLARE(ggml_backend_init_by_type)
#include "compute.h"

static bool bind_runtime(void) {
    HMODULE library = GetModuleHandleW(L"ggml-base.dll");
    if (!library) return false;
    GGML_BASE(RESOLVE)
    library = GetModuleHandleW(L"ggml.dll");
    if (!library) return false;
    RESOLVE(ggml_backend_init_by_type)
    return true;
}

static bool supports(ggml_backend_dev_t dev, const struct ggml_tensor *out) {
    const struct ggml_tensor *w = out->src[0], *x = out->src[1];
    if (out->op != GGML_OP_MUL_MAT || !w || !x || out->type != GGML_TYPE_F32 || x->type != GGML_TYPE_F32)
        return false;
    for (unsigned i = 2; i < GGML_MAX_SRC; ++i) if (out->src[i]) return false;
    if (!w->buffer || w->buffer->usage != GGML_BACKEND_BUFFER_USAGE_WEIGHTS ||
        !p_ggml_backend_buft_is_host(w->buffer->buft)) return false;
    const int64_t k = w->ne[0], rows = w->ne[1], n = x->ne[1];
    if (k < 256 || k > 32768 || rows < 256 || rows > 196608 || rows % 2 || n < 1 || n > 128 ||
        k * rows < 262144 || x->ne[0] != k || out->ne[0] != rows || out->ne[1] != n) return false;
    if (w->ne[2] != 1 || w->ne[3] != 1 || x->ne[2] != 1 || x->ne[3] != 1 ||
        out->ne[2] != 1 || out->ne[3] != 1 ||
        !p_ggml_is_contiguous(w) || !p_ggml_is_contiguous(x) || !p_ggml_is_contiguous(out)) return false;
    size_t width, block = 256;
    switch (w->type) {
        case GGML_TYPE_Q4_K: width = 144; break;
        case GGML_TYPE_Q5_K: width = 176; break;
        case GGML_TYPE_Q6_K: width = 210; break;
        case GGML_TYPE_Q8_0: width = 34; block = 32; break;
        default: return false;
    }
    return k % block == 0 && w->nb[0] == width && w->nb[1] == (size_t)k / block * width;
}

struct state {
    bool initialized, disabled;
    struct pair pair;
    ggml_backend_t cpu;
    struct ggml_context *context;
    struct ggml_cgraph *single;
};

// Preserve completed projections if the driver reports an error. Recalculate
// the current node from the original host weights, then use CPU for this context.
static enum ggml_status fallback(struct state *s, struct ggml_tensor *op) {
    if (!s->disabled) {
        s->disabled = true;
        fprintf(stderr, "FC_DUAL fallback %s\n", s->pair.failure ? s->pair.failure : "prepare");
        dispose(&s->pair);
        if (GetEnvironmentVariableW(L"FREE_CODE_REQUIRE_DUAL", NULL, 0)) return GGML_STATUS_FAILED;
        s->cpu = p_ggml_backend_init_by_type(GGML_BACKEND_DEVICE_TYPE_CPU, NULL);
        struct ggml_init_params params = {.mem_size = p_ggml_graph_overhead_custom(1, false) + 4096,
                                          .no_alloc = true};
        s->context = p_ggml_init(params);
        if (s->context) s->single = p_ggml_new_graph_custom(s->context, 1, false);
    }
    if (!s->cpu || !s->single) return GGML_STATUS_FAILED;
    p_ggml_graph_clear(s->single);
    p_ggml_graph_add_node(s->single, op);
    return p_ggml_backend_graph_compute(s->cpu, s->single);
}

static enum ggml_status compute(ggml_backend_t backend, struct ggml_cgraph *graph) {
    struct state *s = backend->context;
    const int nodes = p_ggml_graph_n_nodes(graph);
    for (int i = 0; i < nodes; ++i) {
        struct ggml_tensor *op = p_ggml_graph_node(graph, i);
        if (!(op->flags & GGML_TENSOR_FLAG_COMPUTE)) continue;
        switch (op->op) {
            case GGML_OP_NONE: case GGML_OP_TRANSPOSE: case GGML_OP_PERMUTE:
            case GGML_OP_VIEW: case GGML_OP_RESHAPE: continue;
            case GGML_OP_MUL_MAT: break;
            default: return GGML_STATUS_FAILED;
        }
        if (!s->disabled && supports(backend->device, op)) {
            if (!s->initialized) s->initialized = prepare(&s->pair);
            if (s->initialized && multiply(&s->pair, op)) continue;
        }
        enum ggml_status result = fallback(s, op);
        if (result != GGML_STATUS_SUCCESS) return result;
    }
    return GGML_STATUS_SUCCESS;
}

static void destroy(ggml_backend_t backend) {
    struct state *s = backend->context;
    if (s->cpu) p_ggml_backend_free(s->cpu);
    if (s->context) p_ggml_free(s->context);
    dispose(&s->pair);
    free(s);
    free(backend);
}

#define NAME "FreeCodeD700"
static const char *backend_name(ggml_backend_t backend) { return NAME; }
static const char *device_name(ggml_backend_dev_t dev) { return NAME; }
static const char *description(ggml_backend_dev_t dev) { return "2 x AMD FirePro D700 (OpenCL 1.2)"; }
static enum ggml_backend_dev_type kind(ggml_backend_dev_t dev) { return GGML_BACKEND_DEVICE_TYPE_ACCEL; }
static void memory(ggml_backend_dev_t dev, size_t *avail, size_t *total) { *avail = *total = 0; }
static void properties(ggml_backend_dev_t dev, struct ggml_backend_dev_props *props) {
    *props = (struct ggml_backend_dev_props){.name = NAME, .description = description(dev), .type = kind(dev),
                                              .caps.mmap_support = true};
}
static ggml_backend_buffer_type_t host(ggml_backend_dev_t dev) { return p_ggml_backend_cpu_buffer_type(); }
static bool accepts(ggml_backend_dev_t dev, ggml_backend_buffer_type_t buft) { return p_ggml_backend_buft_is_host(buft); }

static ggml_backend_t create(ggml_backend_dev_t dev, const char *params) {
    static ggml_guid id = {0xFC, 0xD7, 0x00, 0x02, 0x41, 0x39, 0x46, 0xbc, 0x8e, 0x70, 0x82, 0x47, 0xfc, 0x43, 0xde, 0x25};
    ggml_backend_t backend = calloc(1, sizeof *backend);
    if (!backend) return NULL;
    backend->guid = &id;
    backend->device = dev;
    backend->iface = (struct ggml_backend_i){.get_name = backend_name, .free = destroy, .graph_compute = compute};
    backend->context = calloc(1, sizeof(struct state));
    if (!backend->context) { free(backend); return NULL; }
    return backend;
}

static const char *reg_name(ggml_backend_reg_t reg) { return NAME; }
static size_t count(ggml_backend_reg_t reg) { return 1; }
static ggml_backend_dev_t device(ggml_backend_reg_t reg, size_t index) {
    static struct ggml_backend_device dev = {.iface = {
        .get_name = device_name, .get_description = description, .get_memory = memory, .get_type = kind,
        .get_props = properties, .init_backend = create, .get_buffer_type = host,
        .supports_op = supports, .supports_buft = accepts
    }};
    dev.reg = reg;
    return index == 0 ? &dev : NULL;
}

__declspec(dllexport) ggml_backend_reg_t ggml_backend_init(void) {
    static struct ggml_backend_reg registry = {
        .api_version = GGML_BACKEND_API_VERSION,
        .iface = {.get_name = reg_name, .get_device_count = count, .get_device = device},
    };
    return bind_runtime() && discover() ? &registry : NULL;
}
