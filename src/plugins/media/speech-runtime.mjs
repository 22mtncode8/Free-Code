import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { checksum, packageTools } from '../../setup/download.mjs';
import { piperRuntime, verifyEngine } from './voice-setup.mjs';

// Keep only the CPU kernels selected by ggml, their dependencies and the CLI.
// No server, microphone, benchmark or example application is installed.
const kernels = new Map([
  ['ggml-base.dll', '8d39c07aa87336605b9f635a620dca54717a05ee469a0a8360a98548c13f79f0'],
  ['ggml-cpu-alderlake.dll', 'ad8f82b0844638d32ae3430164253c2959c6ced3df91dfe537bf4a4659a78192'],
  ['ggml-cpu-cannonlake.dll', 'ee77279108cabd969f343d59e1b276cd4865e253fd9a95ff2964a3ffc8deb1e1'],
  ['ggml-cpu-cascadelake.dll', '5fc36128c3fd4bdd9695a15a6fb107f0ddae8dfdfff5ebeb2c164cb86fab6c44'],
  ['ggml-cpu-haswell.dll', '4f73242546d21ac9d969d7f0b65b59425b6735f200a282217e4bcdb1241b7412'],
  ['ggml-cpu-icelake.dll', '0c81fb0c1eb667d16704db6769746452204765948e0acccf5a4ac0c24d48de87'],
  ['ggml-cpu-sandybridge.dll', '7359322839c10611644a5f4905ae2bf94727f0d75199f7952c0156bbc07428a4'],
  ['ggml-cpu-skylakex.dll', '1677c24c9dfc47e78af1a23151c39d7275198bc6195c6d3c6b303ab845527d48'],
  ['ggml-cpu-sse42.dll', '12750ca1f363f89aac65897eec07e263f529fd4935d0ee12922663c7904b95e2'],
  ['ggml-cpu-x64.dll', 'c693e520294a5c4c664676d32a5adbd4dd4afc737abd7f722299833d46807ad1'],
  ['ggml.dll', '854b3c776bf7b5dfe12dc64206a81fece241582d49adff87346b934e1f006361'],
  ['whisper-cli.exe', '5d6dfed3346283b7deda6059540903c9fcffb438bdb9691dbbef8703215e74ab'],
  ['whisper.dll', '9b97c86cc0980bf630c673916b2ab7a3f8f591bc8ed59361210d21d111b61e79'],
]);
const whisper = {
  folder: 'whisper-b5907', component: 'whisper.cpp CPU', bytes: 11683328,
  archive: {
    name: 'whisper.cpp CPU', file: 'whisper-b5907-x64.zip', bytes: 9168428,
    url: 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip',
    sha: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b',
  },
  stripRoot: true, entries: [...kernels.keys()].map(file => 'Release/' + file),
};

async function verifyWhisper(root, signal) {
  const invalid = () => Error('Не совпадает состав или контрольная сумма whisper.cpp');
  const dir = await lstat(root);
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw invalid();
  const names = await readdir(root);
  if (names.length !== kernels.size) throw invalid();
  for (const name of names) {
    signal?.throwIfAborted();
    const file = join(root, name);
    const info = await lstat(file);
    if (!kernels.has(name) || !info.isFile() || info.nlink !== 1 || info.size > whisper.bytes ||
        await checksum(file, signal) !== kernels.get(name)) throw invalid();
  }
}

export const speechArchives = { tts: piperRuntime, asr: whisper };
export const speechBytes = { tts: piperRuntime.archive.bytes, asr: whisper.archive.bytes };

export async function speechRuntime(home, role, signal, progress, install = false) {
  signal?.throwIfAborted();
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Требуется Windows x64');
  if (role !== 'tts' && role !== 'asr') throw Error('Неизвестный тип речевой модели');
  const piper = role === 'tts';
  const spec = piper ? piperRuntime : whisper;
  const check = dir => piper ? verifyEngine(dir, signal) : verifyWhisper(dir, signal);
  const root = join(home, 'runtime', spec.folder);
  if (install) await packageTools({ home, signal, progress }).unpack({ ...spec, check });
  else await check(root);
  return piper ? join(root, 'piper', 'piper.exe') : join(root, 'whisper-cli.exe');
}
