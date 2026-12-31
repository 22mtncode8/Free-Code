export const ortCode = String.raw`using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;
using System.Linq;
using System.Drawing;
using System.Drawing.Imaging;
using System.Drawing.Drawing2D;
using Ptr = System.IntPtr;

// ONNX Runtime v1.24.4 on Windows x64. ABI slots are pinned to OrtApi v24:
// https://github.com/microsoft/onnxruntime/blob/v1.24.4/include/onnxruntime/core/session/onnxruntime_c_api.h
public static class FreeCodeDml {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern Ptr LoadLibraryEx(string path, Ptr reserved, uint flags);
  [DllImport("kernel32.dll", CharSet=CharSet.Ansi, ExactSpelling=true)]
  static extern Ptr GetProcAddress(Ptr module, string symbol);

  delegate Ptr GetBase();
  delegate Ptr GetApi(uint version);
  delegate Ptr ErrorText(Ptr error);
  delegate Ptr CreateEnv(int level, string id, out Ptr env);
  delegate Ptr Create(out Ptr obj);
  delegate Ptr Option(Ptr obj, int value);
  delegate Ptr Disable(Ptr obj);
  delegate Ptr PathOption(Ptr obj, [MarshalAs(UnmanagedType.LPWStr)] string path);
  delegate Ptr CreateSession(Ptr env, [MarshalAs(UnmanagedType.LPWStr)] string path, Ptr options, out Ptr session);
  delegate Ptr CreateMemory(int allocator, int memoryType, out Ptr memory);
  delegate Ptr CreateTensor(Ptr memory, Ptr buffer, UIntPtr bytes, long[] shape, UIntPtr rank, int type, out Ptr result);
  delegate Ptr Run(Ptr session, Ptr options, Ptr[] names, Ptr[] inputs, UIntPtr count, Ptr[] outputNames, UIntPtr outputCount, Ptr[] outputs);
  delegate Ptr EndProfile(Ptr session, Ptr allocator, out Ptr profileName);
  delegate Ptr Free(Ptr allocator, Ptr memory);
  delegate void Release(Ptr obj);
  static Ptr api,env,memory,ort;
  static T Native<T>(Ptr fn) { return (T)(object)Marshal.GetDelegateForFunctionPointer(fn,typeof(T)); }
  static T Api<T>(int slot) { return Native<T>(Marshal.ReadIntPtr(api,slot*Ptr.Size)); }
  static void Check(Ptr status) {
    if (status==Ptr.Zero) return;
    var message=Marshal.PtrToStringAnsi(Api<ErrorText>(2)(status));
    Api<Release>(93)(status);
    throw new Exception(message);
  }
  static Ptr Load(string dir,string file) {
    var p=LoadLibraryEx(Path.Combine(dir,file),Ptr.Zero,0x00000900);
    if(p==Ptr.Zero) throw new Exception(file+" · Win32 "+Marshal.GetLastWin32Error());
    return p;
  }
  public static void Init(string dir) {
    Load(dir,"DirectML.dll");
    ort=Load(dir,"onnxruntime.dll");
    var table=Native<GetBase>(GetProcAddress(ort,"OrtGetApiBase"))();
    api=Native<GetApi>(Marshal.ReadIntPtr(table))(24);
    if(api==Ptr.Zero) throw new Exception("ONNX Runtime API 24");
    Check(Api<CreateEnv>(3)(3,"FreeCode",out env));
    Check(Api<CreateMemory>(69)(1,0,out memory));
  }
  // The runtime uses DXGI device index zero by default. Reject software devices.
  [DllImport("dxgi.dll")] static extern int CreateDXGIFactory1(ref Guid guid,out Ptr result);
  delegate int Adapter(Ptr factory,uint index,out Ptr result);
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]
  struct Description {
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=128)] public string Name;
    public uint Vendor,Device,SubSys,Revision;
    public UIntPtr DedicatedVideo,DedicatedSystem,SharedSystem;
    public long Luid;
    public uint Flags;
  }
  delegate int Describe(Ptr adapter,out Description result);
  public static string MemoryCounter {get; private set;}
  public static ulong DedicatedBytes {get; private set;}
  public static string Device() {
    var id = new Guid("770aae78-f26f-4dba-a829-253c83d1b387");
    Ptr factory,adapter;
    Marshal.ThrowExceptionForHR(CreateDXGIFactory1(ref id,out factory));
    try {
      var get=Native<Adapter>(Marshal.ReadIntPtr(Marshal.ReadIntPtr(factory),12*Ptr.Size));
      Marshal.ThrowExceptionForHR(get(factory,0,out adapter));
      try {
        Description info;
        var describe=Native<Describe>(Marshal.ReadIntPtr(Marshal.ReadIntPtr(adapter),10*Ptr.Size));
        Marshal.ThrowExceptionForHR(describe(adapter,out info));
        if((info.Flags&2)!=0) throw new Exception("No hardware adapter");
        MemoryCounter=String.Format("luid_0x{0:X8}_0x{1:X8}_phys_0",(uint)(info.Luid>>32),(uint)info.Luid);
        DedicatedBytes=info.DedicatedVideo.ToUInt64();
        return info.Name.Trim();
      } finally { Marshal.Release(adapter); }
    } finally { Marshal.Release(factory); }
  }
  class Tensor : IDisposable {
    public readonly Ptr name,value;
    GCHandle buffer;
    public Tensor(string key,Array array,params long[] shape) {
      name=Marshal.StringToHGlobalAnsi(key);
      buffer=GCHandle.Alloc(array,GCHandleType.Pinned);
      int dtype=array is float[] ? 1 : array is int[] ? 6 : array is ushort[] ? 10 : 7;
      Check(Api<CreateTensor>(49)(memory,buffer.AddrOfPinnedObject(),(UIntPtr)Buffer.ByteLength(array),
        shape,(UIntPtr)shape.Length,dtype,out value));
    }
    public void Dispose() {
      Api<Release>(96)(value);
      buffer.Free();
      Marshal.FreeHGlobal(name);
    }
  }
  class Session : IDisposable {
    Ptr options,session;
    readonly Tensor[] inputs;
    readonly Tensor output;
    readonly string profile;
    public Session(string file,string tag,bool gpu,Tensor result,params Tensor[] feeds) {
      inputs=feeds;
      output=result;
      Check(Api<Create>(10)(out options));
      Check(Api<Option>(13)(options,0));  // DirectML requires sequential execution.
      Check(Api<Disable>(17)(options));   // Disable memory pattern optimizations.
      Check(Api<Option>(24)(options,Math.Min(8,Environment.ProcessorCount)));
      if(gpu) {
        profile=tag;
        Check(Api<PathOption>(14)(options,profile));
        Check(Native<Option>(GetProcAddress(ort,"OrtSessionOptionsAppendExecutionProvider_DML"))(options,0));
      }
      Check(Api<CreateSession>(7)(env,file,options,out session));
    }
    public void RunOnce() {
      Check(Api<Run>(9)(session,Ptr.Zero,inputs.Select(x=>x.name).ToArray(),inputs.Select(x=>x.value).ToArray(),
        (UIntPtr)inputs.Length,new Ptr[]{output.name},(UIntPtr)1,new Ptr[]{output.value}));
    }
    public void ConfirmDevice() {
      if(profile==null)return;
      Ptr allocator,fileName;
      Check(Api<Create>(78)(out allocator));
      Check(Api<EndProfile>(110)(session,allocator,out fileName));
      var trace=File.ReadAllText(Marshal.PtrToStringAnsi(fileName));
      Check(Api<Free>(76)(allocator,fileName));
      if(!trace.Contains("DmlExecutionProvider")) throw new Exception("DirectML did not execute "+profile);
      Console.WriteLine(profile+" · DirectML");
    }
    public void Dispose(){
      if(session!=Ptr.Zero) Api<Release>(95)(session);
      if(options!=Ptr.Zero) Api<Release>(100)(options);
      foreach(var input in inputs)input.Dispose();
      output.Dispose();
    }
  }

  const int Latent=4*64*64, Pixels=3*512*512, Context=77*768;
  static Array Values(int length,bool half) {
    return half ? (Array)new ushort[length] : new float[length];
  }
  static float[] Decode(string model,Array sample,bool gpu,bool half) {
    // On older DirectML drivers a successful call can return a blank tensor.
    // Keep the denoised latents. Recreate only the small decoder on a bad
    // buffer, never retry a device reset or an allocation failure.
    for(int attempt=0;attempt<(gpu?3:1);attempt++) {
      var image=Values(Pixels,half);
      using(var decoder=new Session(model,"decoder",gpu,new Tensor("sample",image,1,3,512,512),
        new Tensor("latent_sample",sample,1,4,64,64))) {
        decoder.RunOnce();
        decoder.ConfirmDevice();
      }
      if(half && ((ushort[])image).Any(v=>(v&0x7c00)==0x7c00)) continue;
      var pixels=half ? ((ushort[])image).Select(Float).ToArray() : (float[])image;
      if(!pixels.Any(v=>float.IsNaN(v)||float.IsInfinity(v)) && Color(pixels.Max())-Color(pixels.Min())>=2)
        return pixels;
    }
    throw new Exception("Invalid decoder output");
  }
  // Realistic Vision's Olive graph exposes binary16 tensors. The .NET Framework
  // bundled with Windows does not provide System.Half.
  [StructLayout(LayoutKind.Explicit)] struct Bits {
    [FieldOffset(0)] public uint raw;
    [FieldOffset(0)] public float value;
  }
  static ushort Half(float f) {
    uint bits=new Bits{value=f}.raw;
    uint sign=(bits>>16)&0x8000, abs=bits&0x7fffffff;
    if(abs>=0x47800000)throw new Exception("FP16 overflow");
    if(abs<0x38800000)return (ushort)(sign | (uint)Math.Round(Math.Abs(f)*16777216.0));
    return (ushort)(sign|((abs-0x38000000+0x1000)>>13));
  }
  static float Float(ushort h) {
    int sign=(h&0x8000)==0 ? 1 : -1;
    int exponent=(h>>10)&31;
    if(exponent==31)throw new Exception("Invalid FP16 output");
    if(exponent==0)return sign*(h&1023)/16777216f;
    return sign*new Bits{raw=(uint)(((h&0x7fff)<<13)+0x38000000)}.value;
  }
  // SDXS uses a single Euler step at t=999 with guidance 1.
  static Array Fast(string file,Array context,float[] noise,bool gpu) {
    var sample=new float[Latent];
    var eps=new float[Latent];
    const double sigma=14.614646911621094;
    for(int i=0;i<Latent;i++)sample[i]=(float)(noise[i]*sigma/Math.Sqrt(1+sigma*sigma));
    using(var unet=new Session(file,"unet",gpu,new Tensor("out_sample",eps,1,4,64,64),
      new Tensor("sample",sample,1,4,64,64),new Tensor("timestep",new long[]{999},1),
      new Tensor("encoder_hidden_states",context,1,77,768))) {
      unet.RunOnce();
      unet.ConfirmDevice();
    }
    for(int i=0;i<Latent;i++)sample[i]=(float)(sigma*(noise[i]-eps[i]));
    return sample;
  }
  // Discrete scaled-linear beta schedule from Realistic Vision's scheduler.
  // Evaluate the two guidance branches sequentially. Batching them doubles
  // peak attention memory and can overload older DirectX 12 adapters.
  static Array Photo(string file,Array context,float[] latents,bool gpu,int steps) {
    var sigmas=new double[1000];
    double alpha=1;
    for(int i=0;i<1000;i++){
      double beta=Math.Sqrt(0.00085)+(Math.Sqrt(.012)-Math.Sqrt(.00085))*i/999;
      alpha*=1-beta*beta;
      sigmas[i]=Math.Sqrt((1-alpha)/alpha);
    }
    var sample=new ushort[Latent];
    var eps=new ushort[Latent];
    var embedding=new ushort[Context];
    var baseline=new float[Latent];
    var time=new ushort[1];
    for(int i=0;i<Latent;i++)latents[i]*=(float)sigmas[999];
    using(var unet=new Session(file,"unet",gpu,new Tensor("out_sample",eps,1,4,64,64),
      new Tensor("sample",sample,1,4,64,64),new Tensor("timestep",time,1),
      new Tensor("encoder_hidden_states",embedding,1,77,768))) {
      for(int k=0;k<steps;k++){
        int t=999-(int)Math.Round(999.0*k/Math.Max(1,steps-1));
        time[0]=Half(t);
        double sigma=sigmas[t],scale=1/Math.Sqrt(1+sigma*sigma);
        double next=k==steps-1?0:sigmas[999-(int)Math.Round(999.0*(k+1)/(steps-1))];
        for(int i=0;i<Latent;i++)sample[i]=Half((float)(latents[i]*scale));
        Array.Copy(context,0,embedding,0,Context);
        unet.RunOnce();
        for(int i=0;i<Latent;i++)baseline[i]=Float(eps[i]);
        Array.Copy(context,Context,embedding,0,Context);
        unet.RunOnce();
        if(k==0 && (baseline.Max()-baseline.Min()<0.0001f || eps.All(value=>value==eps[0])))
          throw new Exception("Invalid U-Net prediction");
        for(int i=0;i<Latent;i++){
          double guided=baseline[i]+6.0*(Float(eps[i])-baseline[i]);
          latents[i]+=(float)((next-sigma)*guided);
        }
        Console.WriteLine("FC_STEP {0}/{1}",k+1,steps);
      }
      unet.ConfirmDevice();
    }
    return latents.Select(v=>Half(v/0.18215f)).ToArray();
  }
  public static void Probe(string decoder,bool photo) {
    // A non-uniform sample also detects a driver returning an empty buffer.
    var random=new Random(42);
    var sample=Enumerable.Range(0,Latent).Select(i=>(float)random.NextDouble()-0.5f).ToArray();
    Decode(decoder,photo?(Array)sample.Select(Half).ToArray():sample,true,photo);
  }
  public static void Generate(string textModel,string unet,string decoder,int[] tokens,long seed,bool gpu,
      int width,int height,string file,bool photo,int steps,bool probeUnet) {
    var batch=photo?2:1;
    if(tokens.Length!=batch*77)throw new Exception("Invalid CLIP input");
    var context=Values(batch*Context,photo);
    using(var clip=new Session(textModel,"clip",photo&&gpu,new Tensor("last_hidden_state",context,batch,77,768),
      new Tensor("input_ids",tokens,batch,77))) {
      clip.RunOnce();
      clip.ConfirmDevice();
    }
    var rng=new Random(unchecked((int)seed));
    var noise=new float[Latent];
    for(int i=0;i<Latent;i++)
      noise[i]=(float)(Math.Sqrt(-2*Math.Log(1-rng.NextDouble()))*Math.Cos(2*Math.PI*rng.NextDouble()));
    var latents=photo?Photo(unet,context,noise,gpu,steps):Fast(unet,context,noise,gpu);
    // A single photo step is an inference probe, not a fully denoised image.
    // The decoder is tested separately before downloading the larger weights.
    if(probeUnet)return;
    var pixels=Decode(decoder,latents,gpu,photo);
    Save(pixels,width,height,file);
  }
  static int Color(float v) {
    if(float.IsNaN(v)||float.IsInfinity(v)) throw new Exception("Invalid output");
    return Math.Max(0,Math.Min(255,(int)Math.Round((v*0.5+0.5)*255)));
  }
  static void Save(float[] pixels, int width, int height, string dest) {
    const int size=512, plane=size*size;
    byte[] bgr=new byte[3*plane];
    for(int i=0;i<plane;i++){
      bgr[3*i]=(byte)Color(pixels[i+2*plane]);
      bgr[3*i+1]=(byte)Color(pixels[i+plane]);
      bgr[3*i+2]=(byte)Color(pixels[i]);
    }
    using(var picture=new Bitmap(size,size,PixelFormat.Format24bppRgb)) {
      var rect=new Rectangle(0,0,size,size);
      var data=picture.LockBits(rect,ImageLockMode.WriteOnly,PixelFormat.Format24bppRgb);
      Marshal.Copy(bgr,0,data.Scan0,bgr.Length);
      picture.UnlockBits(data);
      if(width==size && height==size) picture.Save(dest,ImageFormat.Png);
      else using(var scaled=new Bitmap(width,height,PixelFormat.Format24bppRgb)) {
        using(var canvas=Graphics.FromImage(scaled)){
          canvas.InterpolationMode=InterpolationMode.HighQualityBicubic;
          float ratio=(float)size/Math.Max(width,height);
          canvas.DrawImage(picture,new Rectangle(0,0,width,height),(size-width*ratio)/2,(size-height*ratio)/2,
             width*ratio,height*ratio,GraphicsUnit.Pixel);
        }
        scaled.Save(dest,ImageFormat.Png);
      }
    }
  }
}`
