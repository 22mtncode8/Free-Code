// Optional integration test. Runs from a hash-verified b13837 directory.
// It uses the real GGML dispatcher and both cards, without downloading a model.
#include "accelerator.c"

#define REQUIRE(expr) do { if (!(expr)) { fprintf(stderr, "line %d: %s\n", __LINE__, #expr); return 1; } } while (0)
#define TEST_API(X) X(ggml_get_type_traits) X(ggml_new_tensor_2d) X(ggml_mul_mat)
TEST_API(DECLARE)
DECLARE(ggml_backend_load_all_from_path)

static bool bind_test(void) {
    HMODULE library = GetModuleHandleW(L"ggml-base.dll");
    TEST_API(RESOLVE)
    library = GetModuleHandleW(L"ggml.dll");
    RESOLVE(ggml_backend_load_all_from_path)
    return true;
}

static cl_command_queue blocked;

// Simulate the second driver rejecting work after the first queue was flushed.
// The production module never includes this test hook.
static __typeof__(&clEnqueueNDRangeKernel) enqueue;
static cl_int CL_API_CALL refuse(cl_command_queue queue, cl_kernel kernel, cl_uint dim,
        const size_t *offset, const size_t *global, const size_t *local, cl_uint count,
        const cl_event *wait, cl_event *event) {
    if (queue == blocked) return CL_OUT_OF_RESOURCES;
    return enqueue(queue, kernel, dim, offset, global, local, count, wait, event);
}

static HMODULE local_library(const wchar_t *file) {
    wchar_t path[32768];
    DWORD size = GetFullPathNameW(file, 32768, path, NULL);
    return size && size < 32768 ? LoadLibraryExW(path, NULL,
        LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32) : NULL;
}

int main(void) {
    REQUIRE(local_library(L"ggml-base.dll"));
    REQUIRE(local_library(L"ggml.dll"));
    REQUIRE(bind_test());
    p_ggml_backend_load_all_from_path(".");
    ggml_backend_reg_t reg = ggml_backend_init();
    REQUIRE(reg);
    ggml_backend_t accel = create(device(reg, 0), NULL);
    REQUIRE(accel);
    struct state *s = accel->context;
    struct ggml_context *ctx = p_ggml_init((struct ggml_init_params){.mem_size = 8 * MIB});
    REQUIRE(ctx);
    const int K = 512, M = 578;
    const enum ggml_type format = GGML_TYPE_Q4_K;
    const struct ggml_type_traits *trait = p_ggml_get_type_traits(format);
    struct ggml_tensor *w = p_ggml_new_tensor_2d(ctx, format, K, M);
    struct ggml_backend_buffer buffer = {.buft = p_ggml_backend_cpu_buffer_type(),
        .usage = GGML_BACKEND_BUFFER_USAGE_WEIGHTS, .size = w->nb[1] * M};
    w->buffer = &buffer;
    float row[512];
    for (int i = 0; i < M; ++i) {
        for (int j = 0; j < K; ++j) row[j] = sinf((i * 3 + j * 2) * 0.01f);
        trait->from_float_ref(row, (char *)w->data + i * w->nb[1], K);
    }
    struct ggml_cgraph *graph = p_ggml_new_graph_custom(ctx, 1, false);
    const int batches[] = {1, 16, 33, 128, 33, 1};
    for (unsigned trial = 0; trial < sizeof(batches)/sizeof(batches[0]); ++trial) {
        int n = batches[trial];
        struct ggml_tensor *x = p_ggml_new_tensor_2d(ctx, GGML_TYPE_F32, K, n);
        float *input = x->data;
        for (int i = 0; i < n*K; ++i) input[i] = cosf(i * 0.018f);
        struct ggml_tensor *op = p_ggml_mul_mat(ctx, w, x);
        op->flags |= GGML_TENSOR_FLAG_COMPUTE;
        REQUIRE(supports(accel->device, op));
        // With just one token the next row's stride is intentionally unused.
        const int stride = n == 1 ? 0 : 1;
        op->nb[stride] += 4;
        REQUIRE(!supports(accel->device, op));
        op->nb[stride] -= 4;
        p_ggml_graph_clear(graph);
        p_ggml_graph_add_node(graph, op);
        if (trial == 4) {
            blocked = s->pair.g[1].queue;
            enqueue = p_clEnqueueNDRangeKernel;
            p_clEnqueueNDRangeKernel = refuse;
        }
        REQUIRE(compute(accel, graph) == GGML_STATUS_SUCCESS);
        float *actual = op->data;
        if (trial < 4) {
            REQUIRE(!s->disabled && s->pair.operations == trial + 1);
            REQUIRE(s->pair.used == w->nb[1] * (M/2));
            double worst = 0;
            for (int i = 0; i < M; i++) {
                trait->to_float((const char *)w->data + i*w->nb[1], row, K);
                for (int t = 0; t < n; t++) {
                    double dot = 0, scale = 0;
                    for (int j = 0; j < K; j++) {
                        double product = (double)row[j] * input[t*K+j];
                        dot += product;
                        scale += fabs(product);
                    }
                    REQUIRE(isfinite(actual[t*M+i]));
                    double error = fabs(dot - actual[t*M+i]) / fmax(scale, 1.0);
                    if (error > worst) worst = error;
                }
            }
            printf("2 GPU, n=%d, %d rows, maximum relative error %.3g\n", n, M, worst);
            REQUIRE(worst < 0.00001);
        } else {
            REQUIRE(s->disabled && !s->pair.cache && !s->pair.g[0].queue && !s->pair.g[1].queue);
            struct ggml_tensor *expected = p_ggml_mul_mat(ctx, w, x);
            expected->flags |= GGML_TENSOR_FLAG_COMPUTE;
            p_ggml_graph_clear(graph);
            p_ggml_graph_add_node(graph, expected);
            REQUIRE(p_ggml_backend_graph_compute(s->cpu, graph) == GGML_STATUS_SUCCESS);
            REQUIRE(memcmp(actual, expected->data, sizeof(float) * M * n) == 0);
            printf("CPU after second queue failure, n=%d: matched\n", n);
        }
    }
    destroy(accel);
    // A strict profile must surface a late allocation failure and stop.
    p_clEnqueueNDRangeKernel = enqueue;
    REQUIRE(SetEnvironmentVariableW(L"FREE_CODE_REQUIRE_DUAL", L"1"));
    accel = create(device(reg, 0), NULL);
    REQUIRE(accel);
    s = accel->context;
    s->initialized = prepare(&s->pair);
    REQUIRE(s->initialized);
    s->pair.limit = 1024;
    struct ggml_tensor *x = p_ggml_new_tensor_2d(ctx, GGML_TYPE_F32, K, 1);
    struct ggml_tensor *op = p_ggml_mul_mat(ctx, w, x);
    op->flags |= GGML_TENSOR_FLAG_COMPUTE;
    p_ggml_graph_clear(graph);
    p_ggml_graph_add_node(graph, op);
    REQUIRE(compute(accel, graph) == GGML_STATUS_FAILED);
    REQUIRE(s->disabled && !s->cpu && !s->pair.cache && !s->pair.g[0].context && !s->pair.g[1].context);
    destroy(accel);
    puts("Strict GPU mode: rejected insufficient memory without a CPU retry");
    p_ggml_free(ctx);
    return 0;
}
