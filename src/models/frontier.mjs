// A split GGUF is opened through its first shard. llama.cpp discovers the rest
// by filename. Preserve the upstream basenames, and verify every part separately.
export const frontierModels = [
  {
    id:'q38-27',name:'Qwen3.8 27B',role:'analysis',context:16384,
    repo:'unsloth/Qwen3.8-27B-GGUF',revision:'4af51b3542f775b0a8e4b310bfb3f17e01c306c9',
    source:'https://huggingface.co/Qwen/Qwen3.8-27B',
    parts:[
      {filename:'Qwen3.8-27B-UD-Q4_K_M.gguf',bytes:16564259744,
      sha:'1bce504dfecd84153666928a41d8a66706f0158d3a317bc5196b72819d7dc529'}
    ],
    projector:{filename:'mmproj-F16.gguf',bytes:927607488,
      sha:'cbb841a9ee0636b2ec172f5bb8df2ea8dfeb01e90fe7c6126581d662a0b4e43e'}
  },
  {
    id:'q4-35',name:'Qwen4 35B A3B',role:'analysis',context:16384,
    repo:'ggml-org/Qwen4-35B-A3B-GGUF',revision:'3491e7cd686ae33d406931faf76db98fc6cb9c06',
    source:'https://huggingface.co/Qwen/Qwen4-35B-A3B',
    parts:[
      {filename:'Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf',bytes:10948032,
      sha:'3541f3a49fa532033534566924d059f408365636fb0bb7e43743e3a1868e972c'},
      {filename:'Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf',bytes:27989660224,
      sha:'5adee87dac6970b651dae0221d822f8ffbe99f3dbd49b9f654c750ae091a0634'},
      {filename:'Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf',bytes:4897230240,
      sha:'70d8ede707bb6c36bdd91c3d728b76378e61a991177cdcc7b65bee70dde5f5e7'}
    ],
    projector:{filename:'mmproj-Qwen4-35B-A3B-Q8_0.gguf',bytes:614194208,
      sha:'a9a7a9f782a7865bf7df063814d0c7914d4c726979c397f9bcad7bd8a79cc491'}
  },
  {
    id:'ds41-flash',name:'DeepSeek V4.1 Flash 1214',role:'analysis',context:16384,
    repo:'unsloth/DeepSeek-V4.1-Flash-1214-GGUF',revision:'d84dcdef7b153330554f89c54070152486b12b8f',
    source:'https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214',
    parts:[
      {filename:'UD-Q4_K_XL/DeepSeek-V4.1-Flash-1214-UD-Q4_K_XL-00001-of-00009.gguf',bytes:5782086,
      sha:'e2fde950acb6b31e84794cb4430c167704cd87d0205842b1820b52ac3e6026db'},
      {filename:'UD-Q4_K_XL/DeepSeek-V4.1-Flash-1214-UD-Q4_K_XL-00002-of-00009.gguf',bytes:48129640000,
      sha:'f95d71216fe4f7be7cd1136da2ed6b191f630a85c8a304996a57fee0a7798a3b'},
      {filename:'UD-Q4_K_XL/DeepSeek-V4.1-Flash-1214-UD-Q4_K_XL-00003-of-00009.gguf',bytes:48129640000,
      sha:'cfde8f1257371746882aa6c5607e7c43fa5533092ea997717c78942c9718c4f4'},
      {filename:'UD-Q4_K_XL/DeepSeek-V4.1-Flash-1214-UD-Q4_K_XL-00004-of-00009.gguf',bytes:48129640000,
      sha:'b38e21a8410c3469bd4d6aa3945b053e9ff7b90def7585623974041b20609dfd'},
      {filename:'UD-Q4_K_XL/DeepSeek-V4.1-Flash-1214-UD-Q4_K_XL-00005-of-00009.gguf',bytes:48129640000,
      sha:'f11db50070237bd026832b1fd09198599c48db827477623c2ddf7ce8b595eae3'},
      {filename:'UD-Q4_K_XL/DeepSeek-V4.1-Flash-1214-UD-Q4_K_XL-00006-of-00009.gguf',bytes:48129640000,
      sha:'4bf43867d04eafd64811334ff93700c14735c817b872211c4e28d9507fb72163'},
      {filename:'UD-Q4_K_XL/DeepSeek-V4.1-Flash-1214-UD-Q4_K_XL-00007-of-00009.gguf',bytes:48129640000,
      sha:'7ddf3f304582eded15d3e0a29fca9f0178f9ce05480278defd638c7ac86f2e19'},
      {filename:'UD-Q4_K_XL/DeepSeek-V4.1-Flash-1214-UD-Q4_K_XL-00008-of-00009.gguf',bytes:208902215392,
      sha:'0028dae06aef88321440d5177aee668f07075ab3b271984696aada010c3e0f02'},
      {filename:'UD-Q4_K_XL/DeepSeek-V4.1-Flash-1214-UD-Q4_K_XL-00009-of-00009.gguf',bytes:9165923392,
      sha:'236422663bfd974e31a8819ff16aa132ab80a94ad3dba19aa9989380501222ce'}
    ],
    projector:{filename:'mmproj-F16.gguf',bytes:971004064,
      sha:'d3db8c80ef06a912622e9560d4a72e68f226a4c08e0c4779d475fbb001d7b24e'}
  },
  {
    id:'coder-next',name:'Qwen3 Coder Next 80B A3B',role:'code',context:16384,
    repo:'unsloth/Qwen3-Coder-Next-GGUF',revision:'ce09c67b53bc8739eef83fe67b2f5d293c270632',
    source:'https://huggingface.co/Qwen/Qwen3-Coder-Next',
    parts:[
      {filename:'Qwen3-Coder-Next-Q4_K_M.gguf',bytes:48528320544,
      sha:'9e6032d2f3b50a60f17ce8bf5a1d85c71af9b53b89c7978020ae7c660f29b090'}
    ]
  }
].map(entry=>({...entry,bytes:entry.parts.reduce((n,part)=>n+part.bytes,0)}))
