import path from 'node:path'
import { lstat, readFile, mkdtemp, rm } from 'node:fs/promises'
import { execute } from '../plugins/media/common.mjs'
import { checkedModel, verifyRuntime } from './image-runtime.mjs'
import { ortCode } from './image-ort.mjs'

// Microsoft's wheel is a ZIP. Only the native libraries and notices are extracted.
// Free Code uses the pinned ONNX Runtime C API directly, without installing Python.
const runtime = {
  name: 'ONNX Runtime DirectML',
  file: 'onnxruntime_directml-1.24.4-cp314-cp314-win_amd64.whl',
  url: 'https://files.pythonhosted.org/packages/b7/04/816932a3ade867a687e406716ca76e0774c6b921545b45818e3ebfcc54ce/onnxruntime_directml-1.24.4-cp314-cp314-win_amd64.whl',
  bytes: 25571098,
  sha: '51d86bb949488e572b00422f344990a4a81d982416d73b6c0e4ced2bcd423d19'
}
const folder = 'dml-1.24.4'
export const dmlBytes = runtime.bytes
export { folder as dmlFolder, runtime as dmlArchive }
const libraries = {
  'DirectML.dll': '13af15778e6e587169e5990ce8c51fd9964ca7ece8000df2a8b4f6b3fbd5f34a',
  'onnxruntime.dll': '3153de3c4f0a98a3dda5351f2561219cd75c42af7c8a8dd6db8ed17b6d22697a',
  'onnxruntime_providers_shared.dll': 'd7ca6ef9dc3689bfcf24625139722f660add057945890ac7f50c43184e5cbce3'
}

const fast = modelFiles('https://huggingface.co/FraserB-dev/sdxs-512-dreamshaper-onnx/resolve/3499c53119eb820acad96c0ff7fd4d6e924acade',
  'sdxs-3499c53','SDXS-512 DreamShaper',{
    vae_decoder: ['vae_decoder/model.onnx',2476411,'56637f3a6aba783a85b5ae1b1dca88597488925701a01ab6893a519504ba2ca7'],
    unet: ['unet/model.onnx',631766742,'dc12fc91a6db6afc69d9309f08b6cfb65eda681ff3d9bb068f33b864eef7295e'],
    vocab: ['tokenizer/vocab.json',1059962,'e089ad92ba36837a0d31433e555c8f45fe601ab5c221d4f607ded32d9f7a4349'],
    merges: ['tokenizer/merges.txt',524619,'9fd691f7c8039210e0fced15865466c65820d09b63988b0174bfe25de299051a'],
    text_encoder: ['text_encoder/model.onnx',246307621,'fc1e701fcb8b2c880a9944381b22ad997297a5b63e1bf5cbe64b4ffe744615ca']
  })
const photo = modelFiles('https://huggingface.co/axodoxian/realistic_vision_onnx/resolve/434f8f94da2e18e5ba28c517900912d2dc95c2c7',
  'rv14-434f8f9','Realistic Vision 1.4',{
    text_encoder: ['text_encoder/model.onnx',246417740,'f90eaff7ccc09c36735349c3d91989cacea3196c9c6a54fca0dcb62ae3bbd102'],
    merges: ['tokenizer/merges.txt',573514,'0bc7695944744789d6fd6d0ab754bcbbb9e36f1c182df0a006d619ce70a1e052'],
    vocab: ['tokenizer/vocab.json',1109372,'fd67774a869730a6b27bf53d3e434e72054f2a825873c7af3bece183bb1f791e'],
    unet: ['unet/model.onnx',1747867521,'377a13a4a28677d59da3e5f79835d461df142b2be38e2c2f656e56963736949f'],
    vae_decoder: ['vae_decoder/model.onnx',99094718,'9343d86c48db111b79685281e9d760c65e71fefe46a6175bba7aef6996e5059e']
  })
function modelFiles(base,prefix,name,files) {
  const assets={}
  for (const [key,[file,bytes,sha]] of Object.entries(files)) {
    assets[key]={name:name+' · '+file,url:base+'/'+file,file:prefix+'-'+file.replace('/','-'),bytes,sha}
  }
  return {name,assets}
}
export function directMLFiles(quality,probeOnly=false) {
  const {assets}=quality==='photo'?photo:fast
  return [runtime,...(probeOnly?[assets.vae_decoder]:Object.values(assets))]
}
export function directMLSize(quality,probeOnly=false) {
  return directMLFiles(quality,probeOnly).reduce((sum,item)=>sum+item.bytes,0)
}

// OpenAI CLIP byte-level BPE. Preserve the final EOT even when the prompt exceeds
// the encoder's 77 positions. The model's own pinned vocabulary supplies the IDs.
export function clipTokens(text,vocab,merges) {
  const ranks=new Map(merges.split(/\r?\n/).slice(1).map((pair,i)=>[pair,i]))
  let next=256
  const symbols=Array.from({length:256},(_,i)=>String.fromCodePoint(
    i>=33&&i<=126 || i>=161&&i<=172 || i>=174 ? i : next++))
  const ids=[49406]
  for (const [word] of text.normalize('NFC').toLowerCase().matchAll(/'s|'t|'re|'ve|'m|'ll|'d|\p{L}+|\p{N}|[^\s\p{L}\p{N}]+/gu)) {
    const pieces=Array.from(Buffer.from(word.slice(0,512)),byte=>symbols[byte])
    pieces[pieces.length-1]+='</w>'
    while (pieces.length>1) {
      let best=Infinity, pair
      for (let i=0;i<pieces.length-1;i++) {
        const key=pieces[i]+' '+pieces[i+1]
        const rank=ranks.get(key)
        if (rank<best) { best=rank; pair=key }
      }
      if (!pair) break
      for (let i=0;i<pieces.length-1;i++) {
        if (pieces[i]+' '+pieces[i+1]===pair) pieces.splice(i,2,pieces[i]+pieces[i+1])
      }
    }
    for (const piece of pieces) {
      const id=vocab[piece]
      if (!Number.isInteger(id)) throw Error('CLIP · неизвестный токен')
      ids.push(id)
      if (ids.length===76) return [...ids,49407]
    }
  }
  while (ids.length<77) ids.push(49407)
  return ids
}

export async function verifyDMLRuntime(root,signal) {
  for (const dir of [root,path.join(root,'onnxruntime')]) {
    const stat=await lstat(dir)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Проверьте папку DirectML')
  }
  await verifyRuntime(path.join(root,'onnxruntime','capi'),signal,libraries)
}

// Fixed host code, with model paths and token IDs passed as UTF-8 JSON on stdin.
// The child owns all ONNX sessions and exits on cancellation, releasing VRAM.
const host = `$ErrorActionPreference='Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$data = [Console]::In.ReadToEnd() | ConvertFrom-Json
$ProgressPreference='SilentlyContinue'
try {
  Add-Type -TypeDefinition $data.script -ReferencedAssemblies 'System.dll','System.Core.dll','System.Drawing.dll'
  [FreeCodeDml]::Init($data.dir)
  if ($data.gpu) {
    Write-Output ([FreeCodeDml]::Device())
    # Adapter zero is the same DXGI device passed to DirectML. A linked second
    # board does not increase the memory available to this inference.
    $capacity=[FreeCodeDml]::DedicatedBytes
    if ($capacity -ge 2GB) {
      $counter=$null
      try {
        $counter=Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory -OperationTimeoutSec 3 |
          Where-Object Name -eq ([FreeCodeDml]::MemoryCounter)
      } catch { }
      $required=if ($data.photo) { 3GB } else { 1408MB }
      if ($counter -and ($capacity -lt $required + $counter.DedicatedUsage)) { throw 'FC_LOW_VRAM' }
    }
  }
  if ($data.probe) {
    [FreeCodeDml]::Probe($data.vae_decoder,$data.photo)
  } else {
    [FreeCodeDml]::Generate($data.text_encoder,$data.unet,$data.vae_decoder,$data.tokens,$data.seed,$data.gpu,
      $data.width,$data.height,$data.output,$data.photo,$data.steps,[bool]$data.probeUnet)
  }
} catch {
  Write-Output ('FC_ERROR:' + $_.Exception.GetBaseException().Message)
}`
async function run(ctx,cwd,params,observe) {
  const args=['-NoProfile','-NonInteractive','-OutputFormat','Text','-EncodedCommand',Buffer.from(host,'utf16le').toString('base64')]
  const program=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const dir=path.join(ctx.home,'runtime',folder,'onnxruntime','capi')
  const input=JSON.stringify({script:ortCode,dir,...params})
  const log=await execute(ctx,program,args,{cwd,input,observe,timeout:params.probe?180000:3600000})
  const fault=log.match(/^FC_ERROR:([\s\S]*)/m)
  if (fault) {
    const message=fault[1].trim()
    if (params.gpu && /FC_LOW_VRAM|8007000e|out of memory/i.test(message)) {
      throw Object.assign(Error('Недостаточно свободной видеопамяти для DirectML'),{code:'LOW_VRAM'})
    }
    if (params.gpu && /887a000[567]/i.test(message)) {
      throw Object.assign(Error('DirectML · видеодрайвер прервал вычисления'),{code:'GPU_RESET'})
    }
    throw Error('ONNX Runtime · '+message.slice(-600))
  }
  if (params.gpu) {
    if ((!params.probeUnet && !log.includes('decoder · DirectML')) || (!params.probe && !log.includes('unet · DirectML'))) {
      throw Error('Нет подтверждения работы DirectML')
    }
    return log.split(/\r?\n/)[0].trim()
  }
}

export async function setupDMLRuntime({unpack,signal}) {
  return unpack({archive:runtime,folder,component:runtime.name,entries:['onnxruntime/capi/*.dll','onnxruntime/LICENSE',
    'onnxruntime/ThirdPartyNotices.txt'],bytes:42000000,check:root=>verifyDMLRuntime(root,signal)})
}

export async function setupDirectML(ctx,quality,withDevice=work=>work()) {
  const {home,obtain,progress}=ctx
  const {name,assets}=quality==='photo'?photo:fast
  await setupDMLRuntime(ctx)
  const vae_decoder=await obtain(assets.vae_decoder)
  progress({phase:'test',component:'DirectML · '+name})
  const cwd=await mkdtemp(path.join(home,'dml-test-'))
  let gpuName
  try {
    gpuName=await withDevice(()=>run(ctx,cwd,{gpu:true,probe:true,vae_decoder,photo:quality==='photo'}))
  } finally { await rm(cwd,{recursive:true,force:true}) }
  return {
    gpuName,name,
    async install() {
      for (const spec of Object.values(assets)) if (spec!==assets.vae_decoder) await obtain(spec)
    },
    async testPhoto() {
      progress({phase:'test',component:'DirectML · '+name+' · U-Net'})
      const renderer=await onnxRenderer(ctx,'photo')
      const dir=await mkdtemp(path.join(home,'dml-test-'))
      try {
        await renderer.testUnet(dir)
      } finally { await rm(dir,{recursive:true,force:true}) }
    }
  }
}

export async function onnxRenderer(ctx,quality) {
  const {assets,name}=quality==='photo'?photo:fast
  await verifyDMLRuntime(path.join(ctx.home,'runtime',folder),ctx.signal)
  const files={}
  for (const [key,spec] of Object.entries(assets)) files[key]=await checkedModel(ctx.weightHome||ctx.home,spec,ctx.signal)
  const vocab=JSON.parse(await readFile(files.vocab,'utf8'))
  const merges=await readFile(files.merges,'utf8')
  const encode=(prompt,negative='')=>{
    const tokens=clipTokens(prompt,vocab,merges)
    if (quality==='photo') tokens.unshift(...clipTokens(negative,vocab,merges))
    return tokens
  }
  return {
    name,
    testUnet:dir=>run(ctx,dir,{...files,gpu:true,photo:true,probeUnet:true,tokens:encode('a pine forest'),seed:42,steps:1}),
    render:(output,gpu,{prompt,negative,width,height,seed,steps},observe)=>run(ctx,path.dirname(output),
      {...files,output,gpu,tokens:encode(prompt,negative),width,height,seed,steps,photo:quality==='photo'},observe)
  }
}
