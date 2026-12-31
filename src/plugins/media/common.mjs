import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { pipeline } from 'node:stream/promises';

export function number(value, min, max, fallback, integer = false) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`Ожидалось ${integer ? 'целое ' : ''}число от ${min} до ${max}.`);
  }
  return value;
}

export function string(value, max = 1024) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) {
    throw new Error(`Ожидалась непустая строка до ${max} символов.`);
  }
  return value;
}

export async function destination(ctx, output, ...extensions) {
  if (!extensions.includes(extname(string(output)).toLowerCase())) {
    throw new Error(`Укажите файл с расширением ${extensions.join(' или ')}.`);
  }
  return ctx.output(output);
}

export async function save(ctx, path, data) {
  ctx.signal?.throwIfAborted();
  await writeFile(path, data, { flag: 'wx' });
  return data.length;
}

// Keep partial encoder output outside the project. Never replace a file
// another task created between path validation and publication.
export async function encode(ctx, target, render, base = tmpdir()) {
  const dir = await mkdtemp(join(base, 'free-code-'));
  try {
    const file = join(dir, 'result' + extname(target));
    await render(file);
    ctx.signal?.throwIfAborted();
    const { size } = await stat(file);
    if (!size) throw new Error('Внешняя программа создала пустой файл.');
    await copyFile(file, target, constants.COPYFILE_EXCL);
    return size;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function execute(ctx, program, args, { input, onData, observe, timeout = 300_000, cwd } = {}) {
  ctx.signal?.throwIfAborted();
  const child = spawn(program, args, { windowsHide: true, signal: ctx.signal, shell: false, cwd });
  let failure;
  const fail = err => {
    failure ??= err;
    child.kill('SIGKILL');
  };
  const timer = setTimeout(() => fail(new Error('Превышено время обработки медиа.')), timeout);
  const chunks = [];
  let length = 0, errors = '';
  child.stdout.on('data', data => {
    if (failure) return;
    try {
      if (onData) return onData(data);
      length += data.length;
      if (length > 1024 * 1024) throw new Error('Превышен размер ответа программы.');
      // Only a new, verified sampling step extends the render deadline.
      if (observe?.(data) === true) timer.refresh();
      chunks.push(data);
    } catch (error) { fail(error); }
  });
  child.stderr.setEncoding('utf8').on('data', text => { errors = (errors + text).slice(-2000); });
  const done = new Promise(resolve => {
    child.on('error', error => {
      failure ??= error.code === 'ENOENT'
        ? new Error(`Программа ${program} не найдена. Проверьте путь в настройках.`)
        : error;
    });
    child.on('close', resolve);
  });
  const writing = pipeline(typeof input === 'string' ? [input] : input ?? [], child.stdin)
    .catch(error => { if (!['EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(error.code)) fail(error); });
  try {
    const code = await done;
    await writing;
    ctx.signal?.throwIfAborted();
    if (failure) throw failure;
    if (code !== 0) throw new Error(`${program} (${code}): ${errors.trim().slice(-1200)}`);
    return Buffer.concat(chunks).toString('utf8');
  } finally { clearTimeout(timer); }
}

export function ffmpeg(ctx, args, options) {
  return execute(ctx, ctx.settings.ffmpeg || 'ffmpeg',
    ['-nostdin', '-v', 'error', '-n', '-filter_complex_threads', '2', ...args], options);
}
