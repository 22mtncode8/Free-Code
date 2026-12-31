using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using System.Globalization;
using System.ComponentModel;

public static class FreeCodeDirectML {
    const string Gen = "onnxruntime-genai.dll";
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr LoadLibraryExW(string path, IntPtr reserved, uint flags);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetDefaultDllDirectories(uint flags);
    [DllImport(Gen)] static extern IntPtr OgaResultGetError(IntPtr result);
    [DllImport(Gen)] static extern void OgaDestroyResult(IntPtr result);
    [DllImport(Gen)] static extern void OgaDestroyString(IntPtr text);
    [DllImport(Gen)] static extern IntPtr OgaCreateModel(byte[] path, out IntPtr model);
    [DllImport(Gen)] static extern IntPtr OgaModelGetDeviceType(IntPtr model, out IntPtr result);
    [DllImport(Gen)] static extern IntPtr OgaCreateTokenizer(IntPtr model, out IntPtr tokenizer);
    [DllImport(Gen)] static extern IntPtr OgaCreateTokenizerStream(IntPtr tokenizer, out IntPtr stream);
    [DllImport(Gen)] static extern IntPtr OgaCreateSequences(out IntPtr sequences);
    [DllImport(Gen)] static extern IntPtr OgaTokenizerEncode(IntPtr tokenizer, byte[] text, IntPtr sequences);
    [DllImport(Gen)] static extern UIntPtr OgaSequencesGetSequenceCount(IntPtr sequences, UIntPtr index);
    [DllImport(Gen)] static extern IntPtr OgaCreateGeneratorParams(IntPtr model, out IntPtr parameters);
    [DllImport(Gen)] static extern IntPtr OgaGeneratorParamsSetSearchNumber(IntPtr parameters, string key, double value);
    [DllImport(Gen)] static extern IntPtr OgaGeneratorParamsSetSearchBool(IntPtr parameters, string key, [MarshalAs(UnmanagedType.I1)] bool value);
    [DllImport(Gen)] static extern IntPtr OgaCreateGenerator(IntPtr model, IntPtr parameters, out IntPtr generator);
    [DllImport(Gen)] static extern IntPtr OgaGenerator_AppendTokenSequences(IntPtr generator, IntPtr sequences);
    [DllImport(Gen)] [return: MarshalAs(UnmanagedType.I1)] static extern bool OgaGenerator_IsDone(IntPtr generator);
    [DllImport(Gen)] static extern IntPtr OgaGenerator_GenerateNextToken(IntPtr generator);
    [DllImport(Gen)] static extern IntPtr OgaGenerator_GetNextTokens(IntPtr generator, out IntPtr tokens, out UIntPtr count);
    [DllImport(Gen)] static extern IntPtr OgaTokenizerStreamDecode(IntPtr stream, int token, out IntPtr piece);
    [DllImport(Gen)] static extern void OgaDestroyGenerator(IntPtr generator);
    [DllImport(Gen)] static extern void OgaDestroyGeneratorParams(IntPtr parameters);
    [DllImport(Gen)] static extern void OgaDestroySequences(IntPtr sequences);
    [DllImport(Gen)] static extern void OgaDestroyTokenizerStream(IntPtr stream);
    [DllImport(Gen)] static extern void OgaDestroyTokenizer(IntPtr tokenizer);
    [DllImport(Gen)] static extern void OgaDestroyModel(IntPtr model);
    [DllImport(Gen)] static extern void OgaShutdown();

    static byte[] Bytes(string value) { return Encoding.UTF8.GetBytes(value + "\0"); }
    static string Read(IntPtr ptr) {
        if (ptr == IntPtr.Zero) return "";
        int n = 0;
        while (n < 1048576 && Marshal.ReadByte(ptr, n) != 0) n++;
        var bytes = new byte[n];
        Marshal.Copy(ptr, bytes, 0, n);
        return Encoding.UTF8.GetString(bytes);
    }
    static void Check(IntPtr result) {
        if (result == IntPtr.Zero) return;
        try { throw new InvalidOperationException(Read(OgaResultGetError(result))); }
        finally { OgaDestroyResult(result); }
    }

    static string Encode(string value) {
        return Convert.ToBase64String(Encoding.UTF8.GetBytes(value));
    }
    static string Decode(string value) {
        return Encoding.UTF8.GetString(Convert.FromBase64String(value));
    }
    static void Load(string root, string genai) {
        if (!SetDefaultDllDirectories(0x800)) throw new Win32Exception();
        foreach (var name in new string[] {"DirectML.dll", "onnxruntime_providers_shared.dll", "onnxruntime.dll", Gen}) {
            string target = name == Gen ? genai : Path.Combine(root,name);
            // Search the trusted module directory and System32, never the project or PATH.
            if (LoadLibraryExW(target, IntPtr.Zero, 0x900) == IntPtr.Zero)
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Load failure: " + name);
        }
    }

    // One model per worker. No conversation or KV cache is shared across requests.
    public static void Serve() {
        IntPtr model=IntPtr.Zero, tokenizer=IntPtr.Zero;
        try {
            string dml=Decode(Console.ReadLine());
            string genai=Decode(Console.ReadLine());
            string root=Decode(Console.ReadLine());
            Load(dml,genai);
            Check(OgaCreateModel(Bytes(root), out model));
            IntPtr device;
            Check(OgaModelGetDeviceType(model, out device));
            string name;
            try { name = Read(device); }
            finally { OgaDestroyString(device); }
            if (name != "DirectML") throw new InvalidOperationException("DirectML is not active: "+name);
            Check(OgaCreateTokenizer(model, out tokenizer));
            Console.WriteLine("FC.ready DirectML");
            string line;
            while ((line=Console.ReadLine()) != null) {
                var parts=line.Split(' ');
                Generate(model,tokenizer,Decode(parts[2]),Int32.Parse(parts[0]),Double.Parse(parts[1],CultureInfo.InvariantCulture));
                Console.WriteLine("FC.done");
            }
        } catch (Exception ex) {
            Console.WriteLine("FC.error "+Encode(ex.Message));
        } finally {
            if (tokenizer!=IntPtr.Zero) OgaDestroyTokenizer(tokenizer);
            if (model!=IntPtr.Zero) OgaDestroyModel(model);
            if (model!=IntPtr.Zero) OgaShutdown();
        }
    }

    static void Generate(IntPtr model, IntPtr tokenizer, string prompt, int maxTokens, double temperature) {
        IntPtr stream=IntPtr.Zero, sequences=IntPtr.Zero, parameters=IntPtr.Zero, generator=IntPtr.Zero;
        try {
            Check(OgaCreateTokenizerStream(tokenizer, out stream));
            Check(OgaCreateSequences(out sequences));
            Check(OgaTokenizerEncode(tokenizer,Bytes(prompt),sequences));
            int length = (int)OgaSequencesGetSequenceCount(sequences, UIntPtr.Zero).ToUInt32();
            if (length >= 4096) throw new InvalidOperationException("Phi-3: prompt exceeds 4096 tokens.");
            Check(OgaCreateGeneratorParams(model,out parameters));
            Check(OgaGeneratorParamsSetSearchNumber(parameters,"max_length",Math.Min(4096,length+maxTokens)));
            Check(OgaGeneratorParamsSetSearchNumber(parameters,"repetition_penalty",1.1));
            Check(OgaGeneratorParamsSetSearchBool(parameters,"do_sample",temperature>0));
            if (temperature>0) {
                Check(OgaGeneratorParamsSetSearchNumber(parameters,"temperature",temperature));
                Check(OgaGeneratorParamsSetSearchNumber(parameters,"top_k",40));
                Check(OgaGeneratorParamsSetSearchNumber(parameters,"top_p",0.95));
            }
            Check(OgaCreateGenerator(model,parameters,out generator));
            Check(OgaGenerator_AppendTokenSequences(generator,sequences));
            while (!OgaGenerator_IsDone(generator)) {
                Check(OgaGenerator_GenerateNextToken(generator));
                // Copy only the newest token from the GPU, not the full conversation.
                IntPtr tokens;
                UIntPtr count;
                Check(OgaGenerator_GetNextTokens(generator,out tokens,out count));
                if (count.ToUInt64()!=1 || tokens==IntPtr.Zero) throw new InvalidOperationException("Missing Phi-3 token.");
                int token=Marshal.ReadInt32(tokens);
                if (token==32000 || token==32001 || token==32006 || token==32007 || token==32010) break;
                IntPtr piece;
                Check(OgaTokenizerStreamDecode(stream,token,out piece));
                string text=Read(piece);
                if (text.Length>0) Console.WriteLine("FC.token "+Encode(text));
            }
        } finally {
            if (generator!=IntPtr.Zero) OgaDestroyGenerator(generator);
            if (parameters!=IntPtr.Zero) OgaDestroyGeneratorParams(parameters);
            if (sequences!=IntPtr.Zero) OgaDestroySequences(sequences);
            if (stream!=IntPtr.Zero) OgaDestroyTokenizerStream(stream);
        }
    }
}
