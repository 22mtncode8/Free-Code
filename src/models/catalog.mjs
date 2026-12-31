// Each GGUF and its optional vision projector are pinned to the same repository revision.
// Sizes and SHA-256 are the LFS metadata of the exact objects served by Hugging Face.
import { frontierModels } from './frontier.mjs'

export const models = [
  {
    id:'q35-08', name:'Qwen3.5 0.8B', role:'analysis', context:4096,
    repo:'unsloth/Qwen3.5-0.8B-GGUF', revision:'6ab461498e2023f6e3c1baea90a8f0fe38ab64d0',
    filename:'Qwen3.5-0.8B-Q4_K_M.gguf', bytes:532517120,
    sha:'bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517',
    projector:{bytes:204987232,sha:'56e4c6cfe73b0c82e3e82bc518d7591997e61d81f723fc41a586f4fa69ea2453'}
  },
  {
    id:'q35-2', name:'Qwen3.5 2B', role:'analysis', context:8192,
    repo:'unsloth/Qwen3.5-2B-GGUF', revision:'f6d5376be1edb4d416d56da11e5397a961aca8ae',
    filename:'Qwen3.5-2B-Q4_K_M.gguf', bytes:1280835840,
    sha:'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
    projector:{bytes:668227264,sha:'7035e9cb8d7c6a9681d07eef9a364783e86ea4cd73faab2eabb4f43a101830c7'}
  },
  {
    id:'q35-4', name:'Qwen3.5 4B', role:'analysis', context:8192,
    repo:'unsloth/Qwen3.5-4B-GGUF', revision:'e87f176479d0855a907a41277aca2f8ee7a09523',
    filename:'Qwen3.5-4B-Q4_K_M.gguf', bytes:2740937888,
    sha:'00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4',
    projector:{bytes:672423616,sha:'cd88edcf8d031894960bb0c9c5b9b7e1fea6ebee02b9f7ce925a00d12891f864'}
  },
  {
    id:'q35-9', name:'Qwen3.5 9B', role:'analysis', context:12288,
    repo:'unsloth/Qwen3.5-9B-GGUF', revision:'3885219b6810b007914f3a7950a8d1b469d598a5',
    filename:'Qwen3.5-9B-Q4_K_M.gguf', bytes:5680522464,
    sha:'03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8',
    projector:{bytes:918166080,sha:'f70dc3509053962b0d0d3ee8a7eacebf5d60aa560cad78254ae8698516ae029f'}
  },
  {
    id:'q36-27', name:'Qwen3.6 27B', role:'analysis', context:16384,
    repo:'unsloth/Qwen3.6-27B-GGUF', revision:'82d411acf4a06cfb8d9b073a5211bf410bfc29bf',
    filename:'Qwen3.6-27B-Q4_K_M.gguf', bytes:16817244384,
    sha:'5ed60d0af4650a854b1755bd392f9aef4872643dc25a254bc68043fa638392a0',
    projector:{bytes:927607360,sha:'eacf610d1ee4bd5ed0197a0777dd8f4fceb8eefa27009067c7d496cb68fbde45'}
  },
  {
    id:'m3-3', name:'Ministral 3 · 3B', role:'analysis', context:8192,
    repo:'unsloth/Ministral-3-3B-Instruct-2512-GGUF', revision:'7564922f37fa5bbb62b87f09a55c12f1f91d7a6a',
    filename:'Ministral-3-3B-Instruct-2512-Q4_K_M.gguf', bytes:2146497824,
    sha:'fd46fc371ff0509bfa8657ac956b7de8534d7d9baaa4947975c0648c3aa397f4',
    projector:{bytes:840296608,sha:'5ddb0f568242657aa527c6dadafd5d0fd55438d68d7b40830dc502b8d7231b88'}
  },
  {
    id:'m3-8', name:'Ministral 3 · 8B', role:'analysis', context:8192,
    repo:'unsloth/Ministral-3-8B-Instruct-2512-GGUF', revision:'3731507ec3e867db16d620f73e14d689125758f4',
    filename:'Ministral-3-8B-Instruct-2512-Q4_K_M.gguf', bytes:5198386720,
    sha:'5dbc3647eb563b9f8d3c70ec3d906cce84b86bb35c5e0b8a36e7df3937ab7174',
    projector:{bytes:857077920,sha:'35f84351450a8935b4bb8f683c123f9a4949699baaf9e206db7816cd7b78f74d'}
  },
  {
    id:'m3-14', name:'Ministral 3 · 14B', role:'analysis', context:12288,
    repo:'unsloth/Ministral-3-14B-Instruct-2512-GGUF', revision:'9b948841b705cc11285ff274b84ba6c885908b19',
    filename:'Ministral-3-14B-Instruct-2512-Q4_K_M.gguf', bytes:8239067840,
    sha:'76ce697c065f2e40f1e8e958118b02cab38e2c10a6015f7d7908036a292dc8c8',
    projector:{bytes:878053536,sha:'b0d2d17d39fa1fff5c1177b672c351cac55fb15b9794f03a8a551df185bffc10'}
  },
  {
    id:'coder-05', name:'Qwen2.5 Coder 0.5B', role:'code', context:4096,
    repo:'Qwen/Qwen2.5-Coder-0.5B-Instruct-GGUF', revision:'ebb2015119c907b064c512bf053e945850b5875f',
    filename:'qwen2.5-coder-0.5b-instruct-q4_k_m.gguf', bytes:491400064,
    sha:'1d9614638d18024d0fbb36575a15f1302a3adf044df10345688ec4f6e1c4ff32'
  },
  {
    id:'coder-15', name:'Qwen2.5 Coder 1.5B', role:'code', context:8192,
    repo:'Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF', revision:'f86cb2c1fa58255f8052cc32aeede1b7482d4361',
    filename:'qwen2.5-coder-1.5b-instruct-q4_k_m.gguf', bytes:1117320768,
    sha:'cc324af070c2ecbfd324a30884d2f951a7ff756aba85cb811a6ec436933bb046'
  },
  {
    id:'coder-7', name:'Qwen2.5 Coder 7B', role:'code', context:8192,
    repo:'Qwen/Qwen2.5-Coder-7B-Instruct-GGUF', revision:'13fb94bfda8c8cf22497dc57b78f391a9acb426a',
    filename:'qwen2.5-coder-7b-instruct-q4_k_m.gguf', bytes:4683073536,
    sha:'509287f78cb4d4cf6b3843734733b914b2c158e43e22a7f4bf5e963800894d3c'
  },
  {
    id:'coder-14', name:'Qwen2.5 Coder 14B', role:'code', context:12288,
    repo:'Qwen/Qwen2.5-Coder-14B-Instruct-GGUF', revision:'d0a692ef765eefbf2fabb130b3cb2e8917e3d225',
    filename:'qwen2.5-coder-14b-instruct-q4_k_m.gguf', bytes:8988110272,
    sha:'c1e659736d89ac1065fb495330fb824d94001974a4bfa78e7270e43476a8d940'
  },
  {
    id:'coder-30', name:'Qwen3 Coder 30B A3B', role:'code', context:16384,
    repo:'unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF', revision:'b17cb02dd882d5b6ab62fc777ad2995f19668350',
    filename:'Qwen3-Coder-30B-A3B-Instruct-Q4_K_M.gguf', bytes:18556689568,
    sha:'fadc3e5f8d42bf7e894a785b05082e47daee4df26680389817e2093056f088ad'
  },
  ...frontierModels
]

export function modelAssets(entry,vision=false) {
  const base='https://huggingface.co/'+entry.repo+'/resolve/'+entry.revision+'/'
  const parts=entry.parts || [entry]
  const weights=parts.map(({filename,bytes,sha},i)=>({
    name:entry.name+(parts.length>1?' · '+(i+1)+'/'+parts.length:''),
    url:base+filename,file:filename.split('/').pop(),bytes,sha
  }))
  const p=vision && entry.projector
  const projector=p?{
    name:entry.name+' · Vision',url:base+(p.filename||'mmproj-F16.gguf'),
    file:entry.id+'-'+(p.filename||'mmproj-F16.gguf'),bytes:p.bytes,sha:p.sha
  }:null
  return {weights,projector}
}

export function modelFiles(entry,vision=false) {
  const {weights,projector}=modelAssets(entry,vision)
  return projector?[...weights,projector]:weights
}

export async function obtainWeights(entry,vision,obtain) {
  const {weights,projector}=modelAssets(entry,vision)
  let gguf
  for (const spec of weights) {
    const file=await obtain(spec)
    gguf??=file
  }
  return {gguf,mmproj:projector?await obtain(projector):''}
}
