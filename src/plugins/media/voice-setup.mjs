import { createHash } from 'node:crypto';
import { lstat, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { checksum } from '../../setup/download.mjs';
import { speechPlugin, piperVersion as version, espeakLanguages } from './audio.mjs';

const folder = 'piper-' + version;
const unpackedBytes = 38846222;
const archive = {
  name: 'Piper', file: folder + '-windows-amd64.zip',
  url: 'https://github.com/rhasspy/piper/releases/download/' + version + '/piper_windows_amd64.zip',
  bytes: 22477236, sha: 'f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea',
};

// Pin the ONNX file and its matching JSON together. Each folder contains a
// MODEL_CARD with the training data attribution and applicable license.
export const repository = 'https://huggingface.co/rhasspy/piper-voices/resolve/375a0fe641dea077c2a47b4e9a056d6da521eed3/';
const voices = {
  ru: ['ru_RU-denis-medium', 63201294, '15fab56e11a097858ee115545d0f697fc2a316c41a291a5362349fb870411b0a',
    4823, '831c860dac0b5073eaa81610a0a638ec23d90a6cf8e5f871b4485c2cec3767c8'],
  en: ['en_US-ljspeech-medium', 63531379, '6f52a751e2349abe7a76735eb09dc1875298c77ea2342ffd2fef79ff81b87f22',
    4972, '141d612cc0a95ed7efc1ca936b845c2364967f2e9217c5dbfcf69fc4d6c65860'],
  uk: ['uk_UA-lada-x_low', 20628813, 'f8d015d3fc19ea6bd8ac3ca1fd0c0fbac5054c609599ee73799235fd2cf5c786',
    4186, '2df74b622e78930e8a62432d1cc8380f79f34f02c8c58ebd68e6ccbc857d80aa'],
  kk: ['kk_KZ-raya-x_low', 28130791, '75552af00254baee9f85b976877e039f9530ea86ddb83d70262b72925785a0aa',
    4167, 'b8a239282afd4094e19a1aab0d44623e3bc4c7b4150d57c39ce972193c9e70e3'],
  de: ['de_DE-thorsten-medium', 63201294, '7e64762d8e5118bb578f2eea6207e1a35a8e0c30595010b666f983fc87bb7819',
    4819, '974adee790533adb273a1ac88f49027d2a1b8f0f2cf4905954a4791e79264e85'],
  es: ['es_ES-davefx-medium', 63201294, '6658b03b1a6c316ee4c265a9896abc1393353c2d9e1bca7d66c2c442e222a917',
    4817, '0e0dda87c732f6f38771ff274a6380d9252f327dca77aa2963d5fbdf9ec54842'],
  fr: ['fr_FR-siwis-medium', 63201294, '641d1ab097da2b81128c076810edb052b385decc8be3381814802a64a73baf99',
    4875, '39479916c2db192b5ac9764daddd0c744d83e023ad890c6976c0633ae4df8959'],
  it: ['it_IT-paola-medium', 63511038, '6fc918b5a0ea6137382833dddfa567bffbe6a5060c02043c87192ee59c04210c',
    7099, 'aea19c0a7fce29fbc359b93f10e7902854401e4c95ae2ea328ae516b15d296cf'],
  pl: ['pl_PL-gosia-medium', 63201294, '38f66464240ed74f186e6b7dc13c6e3b22e023426299f25c2b3cc9dfa9373fbc',
    4814, '1aefb31a9d53ffe44a8163ff73ec833acb7a6253848f6bb0403d8a66f9c7510d'],
  pt: ['pt_BR-faber-medium', 63201294, '858555e3a064209c57088fe6bd70c4c3dc54d03eaa00c45d5ecaf43a33f95aa7',
    4855, '7e694de195ae3fc36dd732c445eb04fb49b649854893cb5506b978f0d50a1d6f'],
  tr: ['tr_TR-fahrettin-medium', 63201294, '39081c47270180e8a0dfac69b07bf329fb6d039fcc1279dbe26c2daf2848b190',
    5022, '93741b234acc5f123430a0e343f619e01cfda6b1dc0970ee80bce7da22b1a09b'],
};
export const voiceSizes = Object.fromEntries([...Object.keys(voices), ...Object.keys(espeakLanguages)].map(language => {
  const [, bytes = 0, , configSize = 0] = voices[language] || [];
  return [language, archive.bytes + bytes + configSize];
}));
export const voiceBytes = Math.max(...Object.values(voiceSizes));

const samples = {
  ru: 'Проверка голоса', en: 'Voice test', uk: 'Перевірка голосу', be: 'Праверка голасу',
  kk: 'Дауысты тексеру', de: 'Sprachtest', es: 'Prueba de voz', fr: 'Test de la voix', it: 'Prova della voce',
  pl: 'Próba głosu', pt: 'Teste de voz', tr: 'Ses denemesi', ar: 'اختبار الصوت', hi: 'आवाज़ की जाँच',
  zh: '语音测试', ja: 'おんせいテスト', ko: '음성 테스트',
};

// Cover DLLs and phoneme data as well as the executable when reusing an install.
export async function verifyEngine(root, signal) {
  const dir = await lstat(root);
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw Error('Неверная папка Piper');
  const files = [];
  const invalid = () => Error('Не совпадает контрольная сумма Piper');
  let size = 0;
  async function visit(dir, prefix) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      signal?.throwIfAborted();
      const file = join(dir, entry.name);
      const name = prefix + entry.name;
      if (entry.isSymbolicLink()) throw invalid();
      if (entry.isDirectory()) await visit(file, name + '/');
      else {
        const info = await lstat(file);
        size += info.size;
        if (!info.isFile() || info.nlink !== 1 || size > unpackedBytes || files.length >= 361) throw invalid();
        files.push(name + ' ' + await checksum(file, signal));
      }
    }
  }
  await visit(root, '');
  const digest = createHash('sha256').update(files.sort().join('\n')).digest('hex');
  if (digest !== '0d9c887bb84dba4c7d93f351e65d659fcfa431cb490653aed07b225945f726b7') throw invalid();
}

export const piperRuntime = { archive, folder, bytes: unpackedBytes, component: 'Piper' };
export const russianVoice = voices.ru;

async function probeVoice(engine, settings, language, signal, home) {
  const dir = await mkdtemp(join(tmpdir(), 'free-code-voice-'));
  try {
    const file = join(dir, 'sample.wav');
    await speechPlugin.tools[0].run({ engine, output: 'sample.wav', text: samples[language] || 'Free Code' },
      { settings, signal, language, home, output: async () => file });
    const wav = await readFile(file, { signal });
    if (wav.length <= 1024 || wav.toString('ascii', 0, 4) !== 'RIFF' ||
      wav.toString('ascii', 8, 12) !== 'WAVE' || !wav.subarray(512).some(Boolean)) {
      throw Error('Не удалось получить тестовую озвучку');
    }
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
}

export async function setupVoice({ home, paths, signal, progress = () => {}, obtain, unpack, language = 'ru' },
  { probe = probeVoice, windows = process.platform === 'win32' && process.arch === 'x64' } = {}) {
  const managed = join(home, 'runtime', folder, 'piper', 'piper.exe');
  signal?.throwIfAborted();
  // Never run an existing managed executable until the entire tree is checked.
  if (paths.piperModel && (!paths.piper || relative(managed, paths.piper))) {
    progress({ phase: 'test', component: 'Piper' });
    try {
      await probe('piper', paths, language, signal, home);
      return { paths: {}, component: 'Piper' };
    } catch { signal?.throwIfAborted(); }
  }

  if (!windows) throw Error('Автоустановка доступна для Windows x64');
  const system = 'Windows · ' + language.toUpperCase();
  progress({ phase: 'test', component: system });
  try {
    await probe('sapi', paths, language, signal, home);
    return { paths: paths.piperModel ? { piperModel: '' } : {}, component: system };
  } catch (error) {
    signal?.throwIfAborted();
    if (!Object.hasOwn(voices, language) && !Object.hasOwn(espeakLanguages, language)) {
      throw Error('Нет подходящего голоса Windows или Piper · ' + language, { cause: error });
    }
  }

  const root = await unpack({ ...piperRuntime, check: dir => verifyEngine(dir, signal) });
  if (Object.hasOwn(espeakLanguages, language)) {
    const component = 'eSpeak NG · ' + language.toUpperCase();
    progress({ phase: 'test', component });
    await probe('espeak', {}, language, signal, home);
    return { paths: paths.piperModel ? { piperModel: '' } : {}, component, backend: 'espeak' };
  }

  const [name, bytes, sha, configSize, configSha] = voices[language];
  const [locale, speaker, quality] = name.split('-');
  const component = 'Piper · ' + name;
  const file = name + '.onnx';
  const url = repository + [language, locale, speaker, quality, file].join('/');
  const piperModel = await obtain({ file, name: component, url, bytes, sha });
  const config = await obtain({ file: file + '.json', name: component, url: url + '.json', bytes: configSize, sha: configSha });
  if (config !== piperModel + '.json') throw Error('Конфигурация Piper должна находиться рядом с моделью');
  const settings = { piper: join(root, 'piper', 'piper.exe'), piperModel };
  progress({ phase: 'test', component });
  await probe('piper', settings, language, signal, home);
  return { paths: settings, component };
}
