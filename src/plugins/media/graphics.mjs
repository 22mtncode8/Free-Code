import { crc32, deflateSync } from 'node:zlib';
import { setImmediate } from 'node:timers/promises';
import { extname } from 'node:path';
import { localUrl, object } from '../../validate.mjs';
import { localImage } from '../../setup/diffusion.mjs';
import { renderSitePhoto } from '../../site-photo.mjs';
import { destination, encode, ffmpeg, number, save, string } from './common.mjs';

const signature = Buffer.from('89504e470d0a1a0a', 'hex');

function chunk(type, data) {
  const block = Buffer.alloc(12 + data.length);
  block.writeUInt32BE(data.length);
  block.write(type, 4);
  data.copy(block, 8);
  block.writeUInt32BE(crc32(block.subarray(4, -4)), 8 + data.length);
  return block;
}

function numbers(...values) {
  const buf = Buffer.alloc(4 * values.length);
  values.forEach((v, i) => buf.writeUInt32BE(v, i * 4));
  return buf;
}

async function png(frames, width, height, count, fps) {
  const blocks = [signature, chunk('IHDR', Buffer.concat([numbers(width, height), Buffer.from([8, 6, 0, 0, 0])]))];
  if (count > 1) blocks.push(chunk('acTL', numbers(count, 0)));
  const stride = 4 * width;
  const rows = Buffer.alloc((stride + 1) * height);
  let index = 0, sequence = 0, bytes = 0;
  for await (const frame of frames) {
    for (let y = 0; y < height; y++) frame.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
    const data = deflateSync(rows, { level: 4 });
    if (count > 1) {
      const control = Buffer.concat([numbers(sequence++, width, height, 0, 0), Buffer.from([0, 1, 0, fps, 0, 0])]);
      blocks.push(chunk('fcTL', control));
    }
    blocks.push(index++ ? chunk('fdAT', Buffer.concat([numbers(sequence++), data])) : chunk('IDAT', data));
    bytes += data.length;
    if (bytes > 64 * 1024 * 1024) throw new Error('Анимация больше 64 МБ. Уменьшите разрешение или выберите MP4.');
  }
  blocks.push(chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(blocks);
}

function rgb(value) {
  if (!/^#[a-fA-F0-9]{6}$/.test(string(value, 7))) throw new Error('Укажите цвет в виде #RRGGBB.');
  return Buffer.from(value.slice(1), 'hex');
}

function rgba(r, g, b) {
  return new Uint32Array(Uint8Array.of(r, g, b, 255).buffer)[0];
}

// Some small local models serialize valid numeric arguments as JSON strings.
// Keep the same bounds and reject units, exponents, empty strings and booleans.
function scalar(value) {
  return typeof value === 'string' && /^-?\d{1,10}(?:\.\d{1,8})?$/.test(value.trim()) ? Number(value) : value;
}

export function drawingArgs(args) {
  const parsed = { ...args };
  for (const key of ['width', 'height', 'fps', 'seconds', 'steps', 'seed']) {
    if (key in parsed) parsed[key] = scalar(parsed[key]);
  }
  for (const key of ['top', 'bottom']) {
    if (parsed[key] === '0' || parsed[key] === 0) parsed[key] = '#000000';
  }
  if (typeof parsed.layers === 'string') {
    const raw = parsed.layers.trim();
    if (raw.startsWith('[')) {
      try { parsed.layers = JSON.parse(raw); } catch { /* Validated by render. */ }
    } else if (/(?:^|[\\/])(?:cube|куб)(?:[-_ ]?\d+)?\.png$/iu.test(parsed.output)
      && /shape\s*:\s*cube(?:\||[,}])/i.test(raw)) {
      // Qwen can echo the schema in place of a layer. Only recover a cube
      // when both the output name and the chosen shape identify it.
      parsed.layers = [{ shape:'cube', x:50, y:50, w:62, h:72, color:'#729df4' }];
    }
  }
  return parsed;
}

function layer(item) {
  object(item, 'фигура');
  item = { ...item };
  for (const key of ['x', 'y', 'w', 'h', 'dx', 'dy', 'cycles', 'phase']) {
    if (key in item) item[key] = scalar(item[key]);
  }
  const shape = item.shape ?? 'ellipse';
  const motion = item.motion ?? 'still';
  if (!['ellipse', 'rect', 'triangle', 'cube'].includes(shape)) throw new Error('Фигуры: ellipse, rect, triangle, cube.');
  if (!['still', 'bounce', 'orbit', 'slide', 'pulse'].includes(motion)) throw new Error('Движение: still, bounce, orbit, slide, pulse.');
  const base = rgb(item.color ?? '#ffda79');
  return {
    shape, motion, color: rgba(...base),
    light: rgba(...base.map(c => c + (255 - c) * 0.35)),
    shade: rgba(...base.map(c => c * 0.63)),
    x: number(item.x, -100, 200, 50), y: number(item.y, -100, 200, 50),
    w: number(item.w, 0.1, 200, 10), h: number(item.h, 0.1, 200, 10),
    dx: number(item.dx, -200, 200, 15), dy: number(item.dy, -200, 200, 15),
    cycles: number(item.cycles, 1, 12, 1, true), phase: number(item.phase, 0, 1, 0),
  };
}

function draw(pixels, width, height, item, time) {
  const { motion, dx, dy, shape, color } = item;
  const t = (time * item.cycles + item.phase) % 1;
  const angle = 2 * Math.PI * t;
  let { x, y, w, h } = item;
  if (motion === 'bounce') {
    y -= 4 * dy * t * (1 - t);
    const squash = 0.19 * Math.max(0, 1 - Math.min(t, 1 - t) * 22);
    y += h * squash / 2;
    h *= 1 - squash;
    w /= 1 - squash;
  } else if (motion === 'orbit') {
    x += dx * Math.cos(angle);
    y += dy * Math.sin(angle);
  } else if (motion === 'slide') {
    x += dx * (1 - Math.cos(angle)) / 2;
    y += dy * (1 - Math.cos(angle)) / 2;
  } else if (motion === 'pulse') {
    w *= 1 + 0.22 * Math.sin(angle);
    h *= 1 + 0.22 * Math.sin(angle);
  }
  x *= width / 100;
  y *= height / 100;
  const rx = w * width / 200, ry = h * height / 200;
  for (let j = Math.max(0, Math.ceil(y - ry - 0.5)); j < Math.min(height, y + ry - 0.5); j++) {
    const d = (j + 0.5 - y) / ry;
    if (shape === 'cube') {
      const half = rx * Math.min(1, 2 * (1 - Math.abs(d)));
      const cap = rx * Math.min(1, Math.max(0, -2 * d));
      const at = v => j * width + Math.max(0, Math.min(width, Math.round(x + v)));
      pixels.fill(color, at(-half), at(-cap));
      pixels.fill(item.shade, at(cap), at(half));
      pixels.fill(item.light, at(-Math.min(cap, half)), at(Math.min(cap, half)));
      continue;
    }
    const half = rx * (shape === 'rect' ? 1 : shape === 'triangle' ? (d + 1) / 2 : Math.sqrt(Math.max(0, 1 - d * d)));
    const from = Math.max(0, Math.round(x - half)), to = Math.min(width, Math.round(x + half));
    if (from < to) pixels.fill(color, j * width + from, j * width + to);
  }
}

function landscape() {
  const items = [];
  for (let i = 0; i < 38; i++) items.push({
    x: (i * 43.1) % 99, y: (i * 17.4) % 45, w: 0.25, h: 0.35,
    color: '#ffd7ca', motion: 'pulse', phase: (i % 7) / 7,
  });
  items.push({ x: 65, y: 42, w: 20, h: 26, color: '#ffcb82', motion: 'slide', dx: 0, dy: -9 });
  for (const [j, color] of ['#ad6084', '#654575', '#342c59'].entries()) {
    for (let i = 0; i < 6; i++) {
      items.push({ shape: 'triangle', x: i * 23 - j * 7, y: 72 + j * 8, w: 56, h: 34 + (i * 29 + j * 17) % 48, color });
    }
  }
  items.push({ shape: 'rect', x: 50, y: 89, w: 100, h: 22, color: '#242449' });
  for (let i = 0; i < 14; i++) items.push({ shape: 'rect', x: 63 + Math.sin(i * 19) * 5,
    y: 79 + i * 1.5, w: 16 - i * 0.85, h: 0.36, motion: 'slide', dx: 3, dy: 0,
    phase: i / 14, color: i < 6 ? '#fd9c90' : '#985989' });
  return items;
}

async function render(args, ctx, animated) {
  args = drawingArgs(args);
  const target = await destination(ctx, args.output, ...(animated ? ['.apng', '.png', '.mp4'] : ['.png']));
  const mp4 = extname(target).toLowerCase() === '.mp4';
  const width = number(args.width, 64, 1920, animated ? 480 : 1200, true);
  const height = number(args.height, 64, 1920, animated ? 360 : 900, true);
  if (mp4 && (width % 2 || height % 2)) throw new Error('Для MP4 нужны чётные размеры кадра.');
  const fps = animated ? number(args.fps, 1, 30, 18, true) : 1;
  const count = animated ? Math.max(2, Math.round(fps * number(args.seconds, 0.2, 30, 3))) : 1;
  if (width * height * count > (mp4 ? 400 : 100) * 1e6) throw new Error('Уменьшите длину, частоту или размер кадров.');
  const items = args.layers ?? landscape();
  if (!Array.isArray(items) || items.length > 100) throw new Error('Поле layers должно содержать массив до 100 фигур. Пример: [{"shape":"cube","x":50,"y":50,"w":62,"h":72,"color":"#729df4"}].');
  const layers = items.map(layer);
  const top = rgb(args.top ?? '#251e54'), bottom = rgb(args.bottom ?? '#ff9e7a');
  const sky = new Uint32Array(width * height);
  for (let y = 0; y < height; y++) {
    const amount = Math.min(1, y / (height - 1) * (args.layers ? 1 : 1.65));
    sky.fill(rgba(...top.map((c, i) => c + (bottom[i] - c) * amount)), y * width, (y + 1) * width);
  }
  async function* frames() {
    for (let i = 0; i < count; i++) {
      await setImmediate();
      ctx.signal?.throwIfAborted();
      const pixels = sky.slice();
      for (const item of layers) draw(pixels, width, height, item, i / count);
      yield Buffer.from(pixels.buffer);
    }
  }
  const bytes = mp4
    ? await encode(ctx, target, file => ffmpeg(ctx, ['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', width + 'x' + height,
      '-r', String(fps), '-i', 'pipe:0', '-c:v', 'libx264', '-threads', '3', '-preset', 'veryfast',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file], { input: frames() }))
    : await save(ctx, target, await png(frames(), width, height, count, fps));
  return { output: args.output, width, height, frames: count, seconds: animated ? count / fps : 0, bytes };
}

async function generate(args, ctx) {
  // This flag is set by the application, never by plugin arguments.
  if (ctx.websitePhoto) return renderSitePhoto(ctx,string(args.prompt,4000));
  args = drawingArgs(args);
  const target = await destination(ctx, args.output, '.png');
  const width = number(args.width, 128, 1536, 512, true);
  const height = number(args.height, 128, 1536, 512, true);
  if (width % 8 || height % 8) throw new Error('Размеры изображения должны быть кратны 8.');
  const prompt = string(args.prompt, 4000);
  const seed = number(args.seed, -1, 4294967295, -1, true);
  const native = !!ctx.assignedImage || ctx.settings.sdEngine === 'native' ||
    (ctx.settings.sdEngine !== 'webui' && ctx.components?.image?.backend === 'native');
  if (native) {
    const result = await localImage(ctx, target, { prompt, width, height, seed,
      steps: number(args.steps, 1, 80, 20, true), negative: args.negative ? string(args.negative, 2000) : '' });
    return { output: args.output, ...result };
  }
  const url = new URL(localUrl(ctx.settings.sdUrl || 'http://127.0.0.1:7860') + '/');
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  const timeout = AbortSignal.timeout(600_000);
  const response = await fetch(new URL('sdapi/v1/txt2img', url), {
    method: 'POST', redirect: 'error', signal: ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ width, height, prompt, steps: number(args.steps, 1, 80, 20, true),
      negative_prompt: args.negative ? string(args.negative, 2000) : '', seed }),
  }).catch(error => {
    ctx.signal?.throwIfAborted();
    if (error.name === 'TimeoutError') throw new Error('Истекло время ожидания изображения от Stable Diffusion WebUI.');
    throw new Error('Не удалось подключиться к Stable Diffusion WebUI. Запустите локальный сервер с --api и проверьте его адрес в настройках. Простые фигуры можно рисовать без сервера.');
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Stable Diffusion WebUI: HTTP ' + response.status + '. Проверьте запуск с --api.');
  }
  const chunks = [];
  let size = 0;
  for await (const block of response.body) {
    size += block.length;
    if (size > 32 * 1024 * 1024) throw new Error('Ответ WebUI превышает 32 МБ.');
    chunks.push(block);
  }
  const image = JSON.parse(Buffer.concat(chunks).toString('utf8')).images?.[0];
  if (typeof image !== 'string') throw new Error('WebUI не вернул изображение.');
  const file = Buffer.from(image.replace(/^data:image\/png;base64,/, ''), 'base64');
  if (!file.subarray(0, 8).equals(signature) || file.length < 45 || file.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('Включите выдачу изображений в формате PNG в настройках WebUI.');
  }
  return { output: args.output, bytes: await save(ctx, target, file) };
}

const canvas = {
  width: 'ширина 64–1920', height: 'высота 64–1920', top: 'верх фона #RRGGBB', bottom: 'низ фона #RRGGBB',
  layers: 'JSON array, max 100. Shapes: cube, ellipse, rect, triangle. Position and size in %. Example: [{"shape":"cube","x":50,"y":50,"w":62,"h":72,"color":"#729df4"}]',
};

export const animationPlugin = {
  id: 'animation', name: 'Анимация', category: 'Медиа', icon: 'clapperboard',
  description: 'Зацикленные сцены из фигур в APNG без зависимостей или в MP4 через FFmpeg.',
  instructions: 'Опиши свою сцену массивом layers от заднего плана к переднему. Для MP4 укажи чётные размеры.',
  tools: [{ name: 'animation.render', description: 'Отрисовать анимацию с движением отдельных фигур.',
    args: { output: 'новый .apng, .png или .mp4', ...canvas, seconds: '0.2–30 (3)', fps: '1–30 (18)',
      layers: canvas.layers + ' Поля каждой фигуры: motion:still|bounce|orbit|slide|pulse, dx и dy в %, cycles:1–12, phase:0–1.' },
    permissions: ['write', 'media'], run: (args, ctx) => render(args, ctx, true) }],
};

export const imagePlugin = {
  id: 'image', name: 'Изображения', category: 'Медиа', icon: 'image',
  description: 'Рисуйте фигуры и создавайте PNG по описанию. Free Code сам настроит локальный Stable Diffusion.',
  instructions: 'Use image.draw for simple geometric shapes. Use image.generate for a text description, preferably in English. Default size 512×512. No manual setup needed.',
  tools: [
    { name: 'image.draw', description: 'Нарисовать PNG по слоям и цветам.',
      args: { output: 'новый .png', ...canvas }, permissions: ['write', 'media'], run: (args, ctx) => render(args, ctx, false) },
    { name: 'image.generate', description: 'Создать PNG по описанию с помощью Stable Diffusion.',
        args: { output: 'новый .png', prompt: 'описание сцены', negative: 'Фото и WebUI, необязательно', width: '128–1536, кратно 8',
          height: '128–1536, кратно 8', steps: '1–80 для Фото и WebUI', seed: 'целое, по умолчанию −1' },
      permissions: ['write', 'media', 'imageApi'], run: generate },
  ],
};
