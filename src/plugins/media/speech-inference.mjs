import { constants } from 'node:fs';
import { copyFile, lstat, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, join, relative } from 'node:path';
import { checksum } from '../../setup/download.mjs';
import { destination, encode, execute, string } from './common.mjs';

// Windows Piper widens each byte of a path. Keep Unicode in the OS-level cwd
// and stage verified external weights only when relative arguments are unsafe.
async function modelPath({ item, option, signal }, cwd) {
  const source = asset => item.files.find(f => f.sha === asset.sha && f.bytes === asset.bytes).file;
  const links = option.assets.map(a => relative(cwd, join(item.root, source(a))));
  if (links.every((file, i) => /^[ -~]+$/.test(file) && source(option.assets[i]) === option.assets[i].file)) return links[0];
  for (const asset of option.assets) {
    signal?.throwIfAborted();
    const target = join(cwd, asset.file);
    await copyFile(join(item.root, source(asset)), target, constants.COPYFILE_EXCL);
    if (await checksum(target, signal) !== asset.sha) throw Error('Ошибка проверки временной копии модели');
  }
  return option.assets[0].file;
}

async function say(job, cwd, text) {
  const model = await modelPath(job, cwd);
  job.assertAccess?.();
  const data = relative(cwd, join(dirname(job.program), 'espeak-ng-data'));
  await execute(job, job.program, ['-m', model, '-f', 'result.wav', '--espeak_data', data], {
    cwd, input: text.replace(/[\x00-\x1f]+/g, ' ') + '\n',
  });
  const file = join(cwd, 'result.wav');
  const handle = await open(file, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(4096));
    if (bytesRead <= 1024 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE' ||
        (await handle.stat()).size < 1024) throw Error('Piper не создал звуковой файл');
  } finally { await handle.close(); }
}

function silence() {
  const data = Buffer.alloc(44 + 32000);
  data.write('RIFF');
  data.writeUInt32LE(data.length - 8, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(16000, 24);
  data.writeUInt32LE(32000, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(data.length - 44, 40);
  return data;
}

async function transcribe(job, cwd, language, file) {
  const model = await modelPath(job, cwd);
  job.assertAccess?.();
  await execute(job, job.program, ['-m', model, '-ng', '-l', language, '-otxt', '-of', 'result', '-f', file], {
    cwd, timeout: 900000, onData: () => {},
  });
  const transcript = join(cwd, 'result.txt');
  const info = await lstat(transcript).catch(error => {
    if (error.code === 'ENOENT') throw Error('Не удалось распознать аудио. Проверьте формат и целостность записи.');
    throw error;
  });
  if (!info.isFile() || info.size > 4 * 1024 * 1024) throw Error('Не удалось сохранить расшифровку');
  return transcript;
}

export async function probeSpeech(job) {
  const dir = await mkdtemp(join(job.home, 'speech-test-'));
  try {
    if (job.option.role === 'tts') {
      await say(job, dir, 'Проверка голоса');
      const wav = await readFile(join(dir, 'result.wav'), { signal: job.signal });
      if (!wav.subarray(512).some(Boolean)) throw Error('В тесте озвучки получена тишина');
    } else {
      await writeFile(join(dir, 'sample.wav'), silence(), { flag: 'wx' });
      await transcribe(job, dir, 'ru', 'sample.wav');
    }
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
}

async function recording(ctx, name) {
  const file = await ctx.input(string(name));
  const ext = extname(file).toLowerCase();
  const info = await lstat(file);
  if (!info.isFile() || info.size < 12 || info.size > 128 * 1024 * 1024) throw Error('Нужна запись до 128 МБ');
  const handle = await open(file, 'r');
  try {
    const { buffer } = await handle.read(Buffer.alloc(12));
    const header = buffer.toString('latin1');
    const valid = ext === '.wav' && header.startsWith('RIFF') && header.endsWith('WAVE') ||
      ext === '.mp3' && (header.startsWith('ID3') || buffer[0] === 255 && (buffer[1] & 224) === 224) ||
      ext === '.flac' && header.startsWith('fLaC');
    if (!valid) throw Error('Для распознавания нужен файл WAV, MP3 или FLAC соответствующего формата');
  } finally { await handle.close(); }
  return { file, ext };
}

export async function runSpeech(job, args, ctx) {
  const voice = job.option.role === 'tts';
  const output = await destination(ctx, args.output, voice ? '.wav' : '.txt');
  const text = voice ? string(args.text, 5000) : '';
  const input = voice ? null : await recording(ctx, args.input);
  const language = args.language ?? 'ru';
  if (!voice && !/^(?:auto|[a-z]{2})$/.test(string(language, 4))) throw Error('Укажите код языка или auto');
  const bytes = await encode(ctx, output, async target => {
    const cwd = dirname(target);
    job.assertAccess();
    if (voice) await say(job, cwd, text);
    else {
      const file = 'audio' + input.ext;
      await copyFile(input.file, join(cwd, file), constants.COPYFILE_EXCL);
      const transcript = await transcribe(job, cwd, language, file);
      if (!(await readFile(transcript, 'utf8')).trim()) throw Error('Речь не обнаружена');
    }
    job.assertAccess();
  }, job.home);
  return { output: args.output, model: job.option.name, engine: voice ? 'piper' : 'whisper.cpp', bytes };
}
