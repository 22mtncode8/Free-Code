import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root=fileURLToPath(new URL('../',import.meta.url))
const icon=path.join(root,'public','app.ico')

test('each advertised Windows title and taskbar size has its own full-resolution PNG',async()=>{
  const data=await readFile(icon)
  const html=await readFile(path.join(root,'public','index.html'),'utf8')
  const sizes=/<link rel="icon"[^>]*sizes="([^"]+)"[^>]*href="\/app.ico"/.exec(html)[1].split(' ')
  assert.equal(data.readUInt32LE(0),65536)
  assert.equal(data.readUInt16LE(4),sizes.length)
  for (const n of [16,20,24,28,32,40,48,64,96,128,256]) assert.ok(sizes.includes(n+'x'+n))
  let offset=6+sizes.length*16
  for (const [i,size] of sizes.entries()) {
    const index=6+i*16
    const width=data[index] || 256
    assert.equal(size,width+'x'+width)
    assert.equal(data[index+1],data[index])
    assert.equal(data.readUInt16LE(index+6),32)
    assert.equal(data.readUInt32LE(index+12),offset)
    assert.equal(data.subarray(offset,offset+8).toString('hex'),'89504e470d0a1a0a')
    assert.equal(data.readUInt32BE(offset+16),width)
    assert.equal(data.readUInt32BE(offset+20),width)
    offset+=data.readUInt32LE(index+8)
  }
  assert.equal(offset,data.length)
})

// A real but never-shown native window; no user applications or desktop settings are touched.
test('Windows extracts the exact DPI frames and refuses to set a different process window icon',
  {skip:process.platform!=='win32' || !process.env.FREE_CODE_TEST_NATIVE},async t=>{
    const temp=await mkdtemp(path.join(os.tmpdir(),'fc-window-icon-'))
    t.after(()=>rm(temp,{recursive:true,force:true}))
    const probe=path.join(temp,'probe.cs')
    const exe=path.join(temp,'probe.exe')
    await writeFile(probe,PortableProbe)
    const compiler=path.join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
    const options={cwd:temp,encoding:'utf8',windowsHide:true,timeout:30000}
    execFileSync(compiler,['/nologo','/target:exe','/platform:x64','/codepage:65001','/main:Probe',
      '/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll','/win32icon:'+icon,
      '/out:'+exe,path.join(root,'windows','Launcher.cs'),probe],options)
    assert.equal(execFileSync(exe,[icon],options).trim(),'OK 16')
  })

const PortableProbe=String.raw`
using System;
using System.Drawing;
using System.Diagnostics;
using System.Windows.Forms;
using System.Runtime.InteropServices;
internal class Probe {
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr kind, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    static void Check(bool value, string msg) { if (!value) throw new Exception(msg); }
    [STAThread] static int Main(string[] args) {
        try {
            var dummy = new NativeWindow();
            dummy.CreateHandle(new CreateParams());
            try {
                var h = dummy.Handle;
                int pid = Process.GetCurrentProcess().Id;
                int count = 0;
                foreach (uint dpi in new uint[]{96,120,144,168,192,240,288,384}) {
                    for (int kind=0;kind<=1;kind++) {
                        int pixels = kind == 0 ? 16 : 32;
                        int expected = (int)(dpi*pixels/96);
                        var handle = WindowIcon.Load(args[0], pixels, dpi);
                        Check(handle!=IntPtr.Zero, "failed to load frame");
                        using (var bitmap = Icon.FromHandle(handle).ToBitmap()) {
                            Check(bitmap.Width==expected && bitmap.Height==expected, "wrong icon geometry");
                            int white=0, black=0;
                            for (int y=0;y<expected;y++) for (int x=0;x<expected;x++) {
                                var p=bitmap.GetPixel(x,y);
                                if (p.A>245 && p.R>220) white++;
                                if (p.A>245 && p.R<30) black++;
                            }
                            Check(white>expected*expected*.02 && black>expected*expected*.22, "insufficient contrast");
                        }
                        var type=new IntPtr(kind);
                        var before = SendMessage(h,0x7f,type,IntPtr.Zero);
                        WindowIcon.Apply(h, pid+1, kind, handle);
                        Check(SendMessage(h,0x7f,type,IntPtr.Zero)==before, "wrong PID accepted");
                        WindowIcon.Apply(h, pid, kind, handle);
                        Check(SendMessage(h,0x7f,type,IntPtr.Zero)==handle, "window icon not applied");
                        count++;
                    }
                }
                Check(!IsWindowVisible(h), "probe window became visible");
                Console.WriteLine("OK "+count);
                return 0;
            } finally { dummy.DestroyHandle(); }
        } catch (Exception ex) { Console.Error.WriteLine(ex); return 1; }
    }
}
`
