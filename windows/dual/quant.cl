// OpenCL C 1.2. Layouts follow ggml b13837, ggml/src/ggml-common.h.
// Four consecutive values always share their scale. vload_half converts
// stored binary16 to float and does not require half-precision arithmetic.

// Q4_K and Q5_K share a 16-byte header. Fetch packed quants as words.
// Shifts and masks preserve all four lanes on a little-endian device.
inline float4 unpack45(__global const uchar *b, uint g, uint col, uint extra) {
    uint4 header = *((__global const uint4 *)b);
    float2 factors = vload_half2(0, (__global const half *)b);
    uint shift = (g & 3) * 8;
    uint a = (header.y >> shift) & 255;
    uint c = (header.z >> shift) & 255;
    uint p = (header.w >> shift) & 255;
    uint scale = g < 4 ? a & 63 : (p & 15) | ((a >> 6) << 4);
    uint bias = g < 4 ? c & 63 : (p >> 4) | ((c >> 6) << 4);
    uint low = ((__global const uint *)(b + 16 + extra))[(g >> 1) * 8 + col];
    uint bits = (low >> ((g & 1) * 4)) & 0x0F0F0F0Fu;
    if (extra) {
        uint high = ((__global const uint *)(b + 16))[col];
        bits |= ((high >> g) & 0x01010101u) << 4;
    }
    return factors.x * scale * convert_float4(as_uchar4(bits)) - factors.y * bias;
}

inline float4 unpack4(__global const uchar *row, uint k, uint type) {
    if (type == 8) { // Q8_0
        __global const uchar *b = row + (k >> 5) * 34;
        ushort2 bits = vload2(0, (__global const ushort *)(b + 2 + (k & 31)));
        return vload_half(0, (__global const half *)b) * convert_float4(as_char4(bits));
    }

    uint group = (k >> 5) & 7;
    uint column = k & 31;
    if (type == 14) { // Q6_K
        __global const uchar *b = row + (k >> 8) * 210;
        uint bank = group >> 2;
        uint lo = as_uint(vload2(0, (__global const ushort *)(b + bank * 64 + (group & 1) * 32 + column)));
        uint hi = as_uint(vload2(0, (__global const ushort *)(b + 128 + bank * 32 + column)));
        uint bits = ((lo >> ((group & 2) * 2)) & 0x0F0F0F0Fu)
                  | (((hi >> ((group & 3) * 2)) & 0x03030303u) << 4);
        float scale = vload_half(104, (__global const half *)b)
            * ((__global const char *)b)[192 + ((k >> 4) & 15)];
        return scale * (convert_float4(as_uchar4(bits)) - 32.0f);
    }

    uint extra = type == 13 ? 32 : 0;
    return unpack45(row + (k >> 8) * (144 + extra), group, column >> 2, extra);
}

inline uint row_bytes(uint K, uint type) {
    if (type == 8) return (K >> 5) * 34;
    return (K >> 8) * (type == 12 ? 144 : type == 13 ? 176 : 210);
}

// Specialize decoding outside the hot loop. Q6_K pairs two low nibbles
// with each high byte, yielding four values 32 columns apart per lane.
inline float token_dot(__global const uchar *w, __global const float *x, uint K, uint lane, uint type) {
    float sum = 0.0f;
    uint l = lane & 31, bank = lane >> 5;
    if (type == 8) {
        for (uint k = 4 * lane; k < K; k += 256)
            sum += dot(unpack4(w, k, 8), vload4(0, x + k));
    } else if (type == 14) {
        uint col = l + bank * 128;
        for (uint k = 0; k < K; k += 256, w += 210) {
            uint qi = l + bank * 64;
            uint a = w[qi], b = w[qi + 32], h = w[128 + lane];
            uint4 lo = (uint4)(a & 15, b & 15, a >> 4, b >> 4);
            uint4 hi = ((uint4)(h, h >> 2, h >> 4, h >> 6) & 3) << 4;
            __global const char *s = (__global const char *)(w + 192 + bank * 8 + (l >> 4));
            float4 scale = (float4)(s[0], s[2], s[4], s[6]);
            float4 v = vload_half(104, (__global const half *)w) * scale * (convert_float4(lo | hi) - 32.0f);
            __global const float *p = x + k + col;
            sum += dot(v, (float4)(p[0], p[32], p[64], p[96]));
        }
    } else {
        uint extra = type == 13 ? 32 : 0;
        for (uint k = 0; k < K; k += 256, w += 144 + extra) {
            float4 v = unpack45(w, lane >> 3, lane & 7, extra);
            sum += dot(v, ((__global const float4 *)(x + k))[lane]);
        }
    }
    return sum;
}

// One group per weight row and up to four input tokens. Both buffers are
// local to one card's row slice. The host joins the output along 'rows'.
__attribute__((reqd_work_group_size(64, 1, 1)))
__kernel void fc_mul(__global const uchar *weights, __global const float *x,
                     __global float *out, uint K, uint rows, uint n, uint type) {
    uint row = get_group_id(0), lane = get_local_id(0), first = get_group_id(1) * 4;
    __global const uchar *w = weights + (size_t)row * row_bytes(K, type);
    x += (size_t)first * K;

    __local float single[64];
    if (n == 1) {
        float acc;
        if (type == 12) acc = token_dot(w, x, K, lane, 12);
        else if (type == 14) acc = token_dot(w, x, K, lane, 14);
        else if (type == 13) acc = token_dot(w, x, K, lane, 13);
        else acc = token_dot(w, x, K, lane, 8);
        single[lane] = acc;
        for (uint step = 32; step; step >>= 1) {
            barrier(CLK_LOCAL_MEM_FENCE);
            if (lane < step) single[lane] += single[lane + step];
        }
        if (lane == 0) out[row] = single[0];
        return;
    }

    float4 sum = 0.0f;
    for (uint k = 4 * lane; k < K; k += 256) {
        float4 v = unpack4(w, k, type);
        sum.x += dot(v, vload4(0, x + k));
        if (first + 1 < n) sum.y += dot(v, vload4(0, x + K + k));
        if (first + 2 < n) sum.z += dot(v, vload4(0, x + 2 * K + k));
        if (first + 3 < n) sum.w += dot(v, vload4(0, x + 3 * K + k));
    }

    __local float4 scratch[64];
    scratch[lane] = sum;
    for (uint step = 32; step; step >>= 1) {
        barrier(CLK_LOCAL_MEM_FENCE);
        if (lane < step) scratch[lane] += scratch[lane + step];
    }
    if (lane == 0) {
        size_t pos = (size_t)first * rows + row;
        out[pos] = scratch[0].x;
        if (first + 1 < n) out[pos + rows] = scratch[0].y;
        if (first + 2 < n) out[pos + 2 * rows] = scratch[0].z;
        if (first + 3 < n) out[pos + 3 * rows] = scratch[0].w;
    }
}

// Prompt processing. A group computes 32 rows x 32 tokens, loading each
// weight and activation once per tile. The padded stride avoids LDS bank
// conflicts when transposing the tile during the coalesced global reads.
__attribute__((reqd_work_group_size(16, 16, 1)))
__kernel void fc_prefill(__global const uchar *weights, __global const float *x,
                         __global float *out, uint K, uint rows, uint n, uint type) {
    __local float wt[32][33], xt[32][33];
    uint u = get_local_id(0), v = get_local_id(1), lane = v * 16 + u;
    uint r = get_group_id(0) * 32, t = get_group_id(1) * 32;
    uint i = lane >> 3, j = (lane & 7) * 4;
    float2 a = 0.0f, b = 0.0f;
    for (uint k = 0; k < K; k += 32) {
        float4 wv = 0.0f, xv = 0.0f;
        if (r + i < rows)
            wv = unpack4(weights + (size_t)(r + i) * row_bytes(K, type), k + j, type);
        if (t + i < n) xv = vload4(0, x + (size_t)(t + i) * K + k + j);
        wt[j][i] = wv.x;
        wt[j + 1][i] = wv.y;
        wt[j + 2][i] = wv.z;
        wt[j + 3][i] = wv.w;
        xt[j][i] = xv.x;
        xt[j + 1][i] = xv.y;
        xt[j + 2][i] = xv.z;
        xt[j + 3][i] = xv.w;
        barrier(CLK_LOCAL_MEM_FENCE);
        for (uint s = 0; s < 32; ++s) {
            float2 w = (float2)(wt[s][u], wt[s][u + 16]);
            a += w * xt[s][v];
            b += w * xt[s][v + 16];
        }
        barrier(CLK_LOCAL_MEM_FENCE);
    }
    if (r + u < rows && t + v < n) {
        size_t pos = (size_t)(t + v) * rows + r + u;
        out[pos] = a.x;
        if (r + u + 16 < rows) out[pos + 16] = a.y;
        if (t + v + 16 < n) {
            out[pos + (size_t)16 * rows] = b.x;
            if (r + u + 16 < rows) out[pos + (size_t)16 * rows + 16] = b.y;
        }
    }
}
