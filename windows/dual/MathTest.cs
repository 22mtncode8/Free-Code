// Standalone x64 test, no model files required. Compile with csc /platform:x64.
// Usage: MathTest.exe <trusted b13837 ggml-base.dll> <quant.cl>
// Run against the same source and ggml release used by the backend.
using System;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using Ptr = System.IntPtr;

[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
internal static class MathTest {
    const string CL = "OpenCL.dll";
    static readonly Ptr Null = Ptr.Zero;
    static readonly string[] Names = { "fc_mul", "fc_prefill" };

    [DllImport(CL)] static extern int clGetPlatformIDs(uint n, [Out] Ptr[] ids, out uint count);
    [DllImport(CL)] static extern int clGetDeviceIDs(Ptr platform, ulong type, uint n, [Out] Ptr[] ids, out uint count);
    [DllImport(CL)] static extern int clGetDeviceInfo(Ptr dev, uint info, Ptr n, [Out] byte[] buf, Ptr len);
    [DllImport(CL)] static extern Ptr clCreateContext(Ptr props, uint n, Ptr[] ids, Ptr cb, Ptr user, out int err);
    [DllImport(CL)] static extern Ptr clCreateCommandQueue(Ptr ctx, Ptr dev, ulong props, out int err);
    [DllImport(CL)] static extern Ptr clCreateProgramWithSource(Ptr c, uint n,
        [MarshalAs(UnmanagedType.LPArray, ArraySubType=UnmanagedType.LPStr)] string[] s, Ptr len, out int err);
    [DllImport(CL)] static extern int clBuildProgram(Ptr p, uint n, Ptr[] devs, string options, Ptr cb, Ptr user);
    [DllImport(CL)] static extern int clGetProgramBuildInfo(Ptr prog, Ptr dev, uint what, Ptr n, [Out] byte[] buf, Ptr len);
    [DllImport(CL)] static extern Ptr clCreateKernel(Ptr p, string name, out int err);
    [DllImport(CL)] static extern Ptr clCreateBuffer(Ptr ctx, ulong flags, Ptr bytes, Ptr src, out int err);
    [DllImport(CL)] static extern int clSetKernelArg(Ptr kernel, uint arg, Ptr n, ref Ptr data);
    [DllImport(CL)] static extern int clSetKernelArg(Ptr kernel, uint arg, Ptr n, ref uint data);
    [DllImport(CL)] static extern int clEnqueueNDRangeKernel(Ptr q, Ptr k, uint dim, Ptr off,
        Ptr[] global, Ptr[] local, uint count, Ptr wait, Ptr ev);
    [DllImport(CL)] static extern int clEnqueueReadBuffer(Ptr q, Ptr m, uint block, Ptr off,
        Ptr n, [Out] float[] data, uint count, Ptr wait, Ptr ev);
    [DllImport(CL)] static extern int clReleaseMemObject(Ptr mem);
    [DllImport(CL)] static extern int clReleaseKernel(Ptr k);
    [DllImport(CL)] static extern int clReleaseProgram(Ptr p);
    [DllImport(CL)] static extern int clReleaseCommandQueue(Ptr q);
    [DllImport(CL)] static extern int clReleaseContext(Ptr ctx);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern Ptr LoadLibraryEx(string path, Ptr reserved, uint flags);
    [DllImport("kernel32.dll", CharSet=CharSet.Ansi, ExactSpelling=true)]
    static extern Ptr GetProcAddress(Ptr mod, string symbol);

    // ggml_type_traits in ggml/include/ggml.h, pinned to llama.cpp b13837 x64.
    [StructLayout(LayoutKind.Explicit)]
    struct Layout {
        [FieldOffset(8)] public long Block;
        [FieldOffset(24)] public long Bytes;
        [FieldOffset(40)] public Ptr ToFloat;
    }
    delegate Ptr GetTraits(int type);
    delegate void ToFloat(byte[] from, [Out] float[] to, long len);
    static GetTraits traits;
    static Ptr context, queue;
    static readonly Ptr[] Kernels = new Ptr[2];
    static int checks;
    static double maxError;

    static void Check(int err) {
        if (err != 0) throw new Exception("OpenCL error " + err);
    }

    static Ptr Copy(Array data, ulong access) {
        var pinned = GCHandle.Alloc(data, GCHandleType.Pinned);
        try {
            int err;
            var buf = clCreateBuffer(context, access | 32, (Ptr)Buffer.ByteLength(data),
                pinned.AddrOfPinnedObject(), out err); // CL_MEM_COPY_HOST_PTR
            Check(err);
            return buf;
        } finally { pinned.Free(); }
    }

    static void Run(int which, Ptr[] buffers, int k, int rows, int n, int type, float[] output) {
        var kernel = Kernels[which];
        var dims = new uint[] { (uint)k, (uint)rows, (uint)n, (uint)type };
        for (uint i = 0; i < 3; i++) Check(clSetKernelArg(kernel, i, (Ptr)8, ref buffers[i]));
        for (uint i = 0; i < 4; i++) Check(clSetKernelArg(kernel, i + 3, (Ptr)4, ref dims[i]));
        var global = which == 0 ? new Ptr[] { (Ptr)(rows * 64), (Ptr)((n + 3) / 4) }
            : new Ptr[] { (Ptr)((rows + 31) / 32 * 16), (Ptr)((n + 31) / 32 * 16) };
        var local = which == 0 ? new Ptr[] { (Ptr)64, (Ptr)1 } : new Ptr[] { (Ptr)16, (Ptr)16 };
        Check(clEnqueueNDRangeKernel(queue, kernel, 2, Null, global, local, 0, Null, Null));
        Check(clEnqueueReadBuffer(queue, buffers[2], 1, Null, (Ptr)Buffer.ByteLength(output),
            output, 0, Null, Null));
    }

    static void Case(int type, int k, int rows, int n) {
        var layout = (Layout)Marshal.PtrToStructure(traits(type), typeof(Layout));
        int block = type == 8 ? 32 : 256;
        int bytes = type == 8 ? 34 : type == 12 ? 144 : type == 13 ? 176 : 210;
        if (layout.Block != block || layout.Bytes != bytes || layout.ToFloat == Null || k % block != 0)
            throw new Exception("Incompatible ggml layout " + type);
        var decode = (ToFloat)Marshal.GetDelegateForFunctionPointer(layout.ToFloat, typeof(ToFloat));

        // Randomize all quant bits but bound each scale to a finite binary16.
        // Include subnormals and both signs for the symmetric formats.
        var random = new Random(type + k * rows + n);
        var weights = new byte[rows * (k / block) * bytes];
        random.NextBytes(weights);
        for (int i = 0; i < weights.Length; i += bytes) {
            int offset = i + (type == 14 ? 208 : 0);
            int sign = type == 8 || type == 14 ? 128 * random.Next(2) : 0;
            weights[offset + 1] = (byte)(sign + random.Next(type == 8 ? 0x24 : 0x14));
            if (type == 12 || type == 13) weights[offset + 3] = (byte)random.Next(0x24);
        }
        var x = new float[n * k];
        for (int i = 0; i < x.Length; i++) x[i] = (float)(random.NextDouble() * 2 - 1);
        var reference = new float[rows * k];
        decode(weights, reference, reference.Length);
        if (reference.All(v => v == 0)) throw new Exception("All-zero ggml reference");

        var buffers = new Ptr[3];
        try {
            buffers[0] = Copy(weights, 4);
            buffers[1] = Copy(x, 4);
            for (int z = 0; z < Kernels.Length; z++) {
                // Initialization catches missing writes, padding catches partial-tile overruns.
                var output = Enumerable.Repeat(float.NaN, rows * n + 32 * (rows + 32) + 32 * n).ToArray();
                buffers[2] = Copy(output, 2);
                Run(z, buffers, k, rows, n, type, output);
                Check(clReleaseMemObject(buffers[2]));
                buffers[2] = Null;
                for (int j = rows * n; j < output.Length; j++) {
                    if (!float.IsNaN(output[j])) throw new Exception(Names[z] + " overwrote padding");
                }
                for (int j = 0; j < rows * n; j++) {
                    int r = (j % rows) * k, t = (j / rows) * k;
                    double expected = 0, l1 = 0;
                    for (int i = 0; i < k; i++) {
                        double term = (double)reference[r + i] * x[t + i];
                        expected += term;
                        l1 += Math.Abs(term);
                    }
                    // Scale by sum of magnitudes so cancellation near zero remains well-defined.
                    double error = Math.Abs(expected - output[j]) / Math.Max(l1, 1e-8);
                    if (!(error <= 2e-6))
                        throw new Exception(String.Format("{0} type={1} K={2} rows={3} n={4} index={5} " +
                            "expected={6} actual={7} normalized error={8}",
                            Names[z], type, k, rows, n, j, expected, output[j], error));
                    maxError = Math.Max(maxError, error);
                    checks++;
                }
            }
        } finally {
            foreach (var buf in buffers) if (buf != Null) clReleaseMemObject(buf);
        }
    }

    static void Device(Ptr dev, int index, string source) {
        int err;
        var name = new byte[512];
        Check(clGetDeviceInfo(dev, 0x102B, (Ptr)name.Length, name, Null));
        Console.WriteLine("GPU {0}: {1}", index, Encoding.ASCII.GetString(name).TrimEnd('\0'));
        var ids = new Ptr[] { dev };
        Ptr program = Null;
        try {
            context = clCreateContext(Null, 1, ids, Null, Null, out err);
            Check(err);
            queue = clCreateCommandQueue(context, dev, 0, out err);
            Check(err);
            program = clCreateProgramWithSource(context, 1, new string[] { source }, Null, out err);
            Check(err);
            int status = clBuildProgram(program, 1, ids, "-cl-std=CL1.2", Null, Null);
            if (status != 0) {
                var log = new byte[65536];
                Check(clGetProgramBuildInfo(program, dev, 0x1183, (Ptr)log.Length, log, Null));
                Console.Error.WriteLine(Encoding.ASCII.GetString(log).TrimEnd('\0'));
                Check(status);
            }
            for (int i = 0; i < Names.Length; i++) {
                Kernels[i] = clCreateKernel(program, Names[i], out err);
                Check(err);
            }
            foreach (int type in new int[] { 8, 12, 13, 14 }) {
                foreach (int n in new int[] { 1, 2, 3, 4, 5, 15, 16, 17, 31, 32, 33, 65 })
                    Case(type, type == 8 ? 288 : 512, 37, n);
                Case(type, type == 8 ? 32 : 256, 1, 1);
                Case(type, 3584, 113, 1);
                Case(type, 3584, 11, 7);
            }
        } finally {
            foreach (var k in Kernels) if (k != Null) clReleaseKernel(k);
            if (program != Null) clReleaseProgram(program);
            if (queue != Null) clReleaseCommandQueue(queue);
            if (context != Null) clReleaseContext(context);
            Array.Clear(Kernels, 0, Kernels.Length);
            queue = context = Null;
        }
    }

    static int Main(string[] args) {
        try {
            if (args.Length != 2 || Ptr.Size != 8)
                throw new Exception("Usage (x64): MathTest.exe <trusted b13837 ggml-base.dll> <quant.cl>");
            var dll = LoadLibraryEx(Path.GetFullPath(args[0]), Null, 0x900);
            if (dll == Null) throw new Exception("Cannot load ggml-base.dll: " + Marshal.GetLastWin32Error());
            var get = GetProcAddress(dll, "ggml_get_type_traits");
            traits = (GetTraits)Marshal.GetDelegateForFunctionPointer(get, typeof(GetTraits));
            string source = File.ReadAllText(args[1]);
            int devices = 0;
            uint np, nd;
            Check(clGetPlatformIDs(0, null, out np));
            var platforms = new Ptr[np];
            Check(clGetPlatformIDs(np, platforms, out np));
            foreach (var platform in platforms) {
                int status = clGetDeviceIDs(platform, 4, 0, null, out nd);
                if (status == -1) continue; // CL_DEVICE_NOT_FOUND
                Check(status);
                var gpus = new Ptr[nd];
                Check(clGetDeviceIDs(platform, 4, nd, gpus, out nd));
                foreach (var dev in gpus) Device(dev, devices++, source);
            }
            if (devices < 2) throw new Exception("Need at least two OpenCL GPUs");
            Console.WriteLine("Passed {0} checks on {1} GPUs. Max normalized error {2:E4}", checks, devices, maxError);
            return 0;
        } catch (Exception ex) {
            Console.Error.WriteLine(ex);
            return 1;
        }
    }
}
