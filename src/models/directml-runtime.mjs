import path from 'node:path'
import { lstat, realpath, readdir } from 'node:fs/promises'
import { checksum, packageTools } from '../setup/download.mjs'
import { setupDMLRuntime, verifyDMLRuntime, dmlFolder, dmlArchive } from '../setup/image-directml.mjs'

const genai = {
  name:'ONNX Runtime GenAI · DirectML 0.14.1',
  file:'microsoft.ml.onnxruntimegenai.directml.0.14.1.nupkg',
  url:'https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntimegenai.directml/0.14.1/microsoft.ml.onnxruntimegenai.directml.0.14.1.nupkg',
  bytes:4931998, sha:'fc6a5bd9183bbcea2dde6be64a2da80bb15952033e95a9729429e5368fef0f29'
}
const dll = {
  file:'onnxruntime-genai.dll', bytes:6285112,
  sha:'a2932dbfbf2a8129f9b52aafb5c9d582ec2578152a389016f027872f1da97593'
}
const genaiFolder = 'genai-0.14.1'
const native = 'runtimes/win-x64/native'
const name = 'Phi-3 Mini 4K · DirectML'
const base = 'https://huggingface.co/microsoft/Phi-3-mini-4k-instruct-onnx/resolve/5f5f794c1c23c9d5ee142af85df02a6cc52d6945/directml/directml-int4-awq-block-128/'
const folder = 'phi3-dml-5f5f794'
const files = [
  ['added_tokens.json',306,'f8e5a880c6c563a126d9efacb654e105fc4b66f21e5a540f04436e9487a955fb'],
  ['config.json',919,'132bb3dca45e641008dce2ba8bbbf3fd877cf8b76a7c18919e0bae1ef13a20ce'],
  ['genai_config.json',1622,'6fd7debe68ca2ec0ae5b167f310ef073ef4775e0743a0db5c4836659e887060a'],
  ['model.onnx',2109332,'21e1c8ca461e8affb8344832c0cae22c9125cde31ca8b58e16f4b70cb840d4c6'],
  ['special_tokens_map.json',599,'810adc6e6c6ef2f56c285ef930d243358a3a9f05e36a01c5a10bafc6fac4609b'],
  ['tokenizer.json',1937869,'072ab882d6c7192a42f78790945d16c064691321a73251a4b18f6a380f0fbe39'],
  ['tokenizer.model',499723,'9e556afd44213b6bd1be2b850ebbbd98f5481437a8021afaf58ee7fb1818d347'],
  ['tokenizer_config.json',3441,'32f66c2bab499baaa8341819ad9a13342f957501ce1e989bcb90853a01336cc0'],
  ['model.onnx.data',2131292928,'7a08116579987852a8287bef1a4c39441bb151cd25ddba202a6631deaa7b04c1']
].map(([file,bytes,sha])=>({name:name+' · '+file, file, bytes, sha, folder, url:base+file}))

export const directMLDownloads = Object.freeze([dmlArchive,genai,...files].map(spec=>Object.freeze({...spec})))
export const directMLModel = Object.freeze({
  id:'phi-dml', name, bytes:directMLDownloads.reduce((sum,f)=>sum+f.bytes,0)
})

async function directory(parent, subpath) {
  let dir=parent
  for (const part of subpath.split('/')) {
    dir=path.join(dir,part)
    const stat=await lstat(dir)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Небезопасный путь DirectML')
  }
  return dir
}

async function verify(dir,{file,bytes,sha},signal) {
  const full=path.join(dir,file)
  const stat=await lstat(full)
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink!==1 || stat.size!==bytes || await checksum(full,signal)!==sha) {
    throw Error('Не прошла проверка DirectML · '+file)
  }
}

async function checkGenAI(root,signal) {
  const dir=await directory(root,native)
  await verify(dir,dll,signal)
  // GenAI may look for its dependencies beside itself. Only allow the extracted DLL.
  if ((await readdir(dir)).some(file=>file!==dll.file)) throw Error('Посторонние файлы ONNX Runtime GenAI')
  return path.join(dir,dll.file)
}

export async function install({home,modelHome=home,signal,progress}) {
  const {unpack}=packageTools({home,signal,progress})
  const {obtain}=packageTools({home:modelHome,signal,progress})
  await setupDMLRuntime({unpack,signal})
  await unpack({archive:genai,folder:genaiFolder,bytes:8000000,component:genai.name,
    entries:[native+'/'+dll.file,'LICENSE','ThirdPartyNotices.txt'], check:root=>checkGenAI(root,signal)})
  for (const spec of files) await obtain(spec)
}

// Executables stay in the profile. Weights can live in a registered library.
// Re-verify before every cold start, including the ONNX graph and external weights.
export async function verifiedPaths(home,signal,modelHome=home) {
  const runtime=await directory(await realpath(home),'runtime')
  const dml=await directory(runtime,dmlFolder)
  await verifyDMLRuntime(dml,signal)
  const genaiPath=await checkGenAI(await directory(runtime,genaiFolder),signal)
  const weights=await directory(await realpath(modelHome),'runtime')
  const model=await directory(weights,'packages/'+folder)
  for (const spec of files) await verify(model,spec,signal)
  if ((await readdir(model)).some(file=>!files.some(spec=>spec.file===file))) {
    throw Error('Посторонние файлы в папке Phi-3')
  }
  return {dml:path.join(dml,'onnxruntime','capi'),genai:genaiPath,model}
}
