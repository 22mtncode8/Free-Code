import { destination, encode, execute, ffmpeg, number, string } from './common.mjs';
import { object } from '../../validate.mjs';
import { stat } from 'node:fs/promises';

// No playlists, concat scripts or network protocols. Explicitly disallow
// QuickTime references to other local files by keeping enable_drefs off (default).
const formats = ['-protocol_whitelist', 'file', '-format_whitelist',
  'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpegts,mpeg,flv,wav,mp3,ogg,flac,aac'];
const access = ['read', 'write', 'media'];

export { formats, inspect };

async function inspect(ctx, input, kind = 'video') {
  const path = await ctx.input(string(input));
  const result = await execute(ctx, ctx.settings.ffprobe || 'ffprobe', [
    '-v', 'error', ...formats, '-show_entries',
    'format=duration:stream=codec_type,width,height,duration:stream_disposition=attached_pic:stream_side_data=rotation', '-of', 'json', '-i', path,
  ], { timeout: 20_000 });
  const { streams, format } = JSON.parse(result);
  const stream = streams?.find(s => s.codec_type === kind && !s.disposition?.attached_pic);
  if (!stream) throw new Error('В файле отсутствует дорожка ' + kind + ': ' + input);
  if (kind === 'video' && stream.width * stream.height > 4096 * 2304) throw new Error('Поддерживается видео до 4K.');
  const duration = Number(stream.duration || format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Не удалось определить длительность ' + input);
  const rotated = stream.side_data_list?.some(data => Math.abs(data.rotation % 180) === 90);
  const [width, height] = rotated ? [stream.height, stream.width] : [stream.width, stream.height];
  return { path, duration, width, height, audio: streams.some(s => s.codec_type === 'audio') };
}

// Gather one value per second. Fixed-size frames make the result independent
// of OS pipe chunk sizes and prevent buffering the whole source in memory.
async function measure(ctx, source, start, duration, audio) {
  const values = new Float64Array(Math.ceil(duration));
  const frame = Buffer.alloc(audio ? 8000 : 96 * 54);
  const previous = Buffer.alloc(frame.length);
  let fill = 0, index = 0;
  function consume(size) {
    const second = audio ? index : Math.floor(index / 3);
    if (second >= values.length) return;
    let sum = 0;
    if (audio) {
      for (let i = 0; i + 1 < size; i += 2) sum += frame.readInt16LE(i) ** 2;
      values[second] = Math.sqrt(2 * sum / size);
    } else {
      if (index) {
        for (let i = 0; i < size; i++) sum += Math.abs(frame[i] - previous[i]);
        values[second] = Math.max(values[second], sum / size);
      }
      frame.copy(previous);
    }
    index++;
    fill = 0;
  }
  await ffmpeg(ctx, ['-ss', String(start), ...formats, '-threads', '2', '-i', source.path, '-t', String(duration),
    ...(audio ? ['-vn', '-ac', '1', '-ar', '4000', '-f', 's16le']
      : ['-an', '-vf', 'fps=3,scale=96:54,format=gray', '-f', 'rawvideo']), 'pipe:1'], {
    onData(data) {
      for (let offset = 0; offset < data.length;) {
        const size = Math.min(data.length - offset, frame.length - fill);
        data.copy(frame, fill, offset, offset + size);
        offset += size;
        fill += size;
        if (fill === frame.length) consume(fill);
      }
    },
  });
  if (audio && fill > 1) consume(fill);
  const max = Math.max(1, ...values);
  return values.map(v => v / max);
}

// Use integer milliseconds for overlap checks so adjacent fractional clips
// remain eligible regardless of the order in which the peaks are ranked.
export function selectClips(peaks, { start, duration, seconds, count }) {
  const left = Math.round(start * 1000), right = left + Math.floor(duration * 1000);
  const length = Math.min(right - left, Math.round(seconds * 1000));
  const candidates = peaks.map(point => {
    object(point, 'точка heatmap');
    return { time: number(point.time, 0, Number.MAX_SAFE_INTEGER), score: number(point.score, 0, Number.MAX_SAFE_INTEGER) };
  }).filter(p => p.time >= start && p.time < start + duration)
    .sort((a, b) => b.score - a.score || a.time - b.time);
  const clips = [];
  for (const { time, score } of candidates) {
    const pos = Math.min(right - length, Math.max(left, Math.round(time * 1000 - 0.4 * length)));
    if (clips.every(c => Math.abs(Math.round(c.start * 1000) - pos) >= length)) {
      clips.push({ start: pos / 1000, duration: length / 1000, peak: time, score });
      if (clips.length === count) break;
    }
  }
  return clips;
}

async function highlights(args, ctx, source) {
  source ??= await inspect(ctx, args.input);
  if (source.duration < 0.04) throw new Error('Видеофайл короче одного кадра.');
  const start = number(args.start, 0, source.duration - 0.04, 0);
  const duration = Math.min(number(args.duration, 1, 1800, 1800), source.duration - start);
  const seconds = number(args.seconds, 1, 120, 12);
  const count = number(args.count, 1, 12, 3, true);
  const heatmap = args.heatmap ?? [];
  if (!Array.isArray(heatmap) || heatmap.length > 10_000) throw new Error('Ожидается массив heatmap до 10 000 точек.');
  let peaks, selection, method;
  if (heatmap.length) {
    peaks = heatmap;
    selection = 'heatmap';
    method = 'Пики повторных просмотров по переданным данным heatmap.';
  } else {
    const cuts = await measure(ctx, source, start, duration, false);
    const sound = source.audio ? await measure(ctx, source, start, duration, true) : [];
    peaks = Array.from(cuts, (cut, i) => ({
      time: start + i, score: +(source.audio ? 0.55 * (sound[i] || 0) + 0.45 * cut : cut).toFixed(3),
    })).filter(p => p.score > 0.001);
    selection = 'activity';
    method = 'Относительные пики громкости и изменений изображения, без статистики просмотров.';
  }
  const clips = selectClips(peaks, { start, duration, seconds, count });
  if (heatmap.length && !clips.length) throw new Error('Нет точек heatmap в выбранном интервале.');
  return { clips, analyzed: { start, duration }, total: source.duration, audio: source.audio, selection, method };
}

function segment(source, item) {
  object(item, 'отрезок');
  if (source.duration < 0.04) throw new Error('Видеофайл короче одного кадра.');
  const start = number(item.start, 0, source.duration - 0.04, 0);
  const duration = Math.min(number(item.duration, 0.04, 300, Math.min(30, source.duration - start)), source.duration - start);
  return { source, start, duration: Math.floor(duration * 1000) / 1000 };
}

// Breaks belong to the assembled content timeline, not to the source file
// or to the already extended export. Keep the two sets of times distinct.
export function planAds(length, adSeconds, args, defaults = {}) {
  number(length, 0.04, 300);
  number(adSeconds, 0.04, 300);
  const { adPlacement: placement = args.adInterval !== undefined ? 'interval' : defaults.placement ?? 'end' } = args;
  if (!['end', 'middle', 'interval'].includes(placement)) throw new Error('Проверьте время вставки рекламы.');
  if (placement !== 'interval' && args.adInterval !== undefined) throw new Error('Интервал задаётся только для повторяющейся рекламы.');
  const cuts = [];
  if (placement === 'end') {
    cuts.push(length);
  } else if (placement === 'middle') {
    if (length < 2 / 30) throw new Error('Ролик слишком короткий для рекламы в середине.');
    cuts.push(length / 2);
  } else {
    const interval = number(args.adInterval === undefined ? defaults.interval ?? 30 : args.adInterval, 1, 300, undefined, true);
    // An interval landing at the very end is not a mid-roll.
    for (let time = interval; time <= length - 1 / 30; time += interval) cuts.push(time);
    if (!cuts.length) throw new Error('Уменьшите интервал рекламы. Он должен быть короче готовой нарезки.');
  }
  const total = Math.round((length + adSeconds * cuts.length) * 1000) / 1000;
  if (total > 300) throw new Error('Монтаж с рекламой ограничен пятью минутами. Увеличьте интервал или сократите ролик.');
  return { placement, cuts, total, starts: cuts.map((cut, i) => +((cut + i * adSeconds).toFixed(4))) };
}

// Split once, after stacking the secondary and mixing the voice, so both
// pause for the ad and continue at the original frame and sample afterwards.
function contentStreams(filters, video, audio, cuts) {
  const segments = Array.from({ length: cuts.length + 1 }, (_, i) => i);
  const frames = cuts.map(time => Math.round(time * 30)).join('|');
  const samples = cuts.map(time => Math.round(time * 44100)).join('|');
  filters.push(video + 'segment=frames=' + frames + segments.map(i => '[sv' + i + ']').join(''));
  filters.push(audio + 'asegment=samples=' + samples + segments.map(i => '[sa' + i + ']').join(''));
  return segments.map(i => {
    filters.push('[sv' + i + ']settb=1/30,setpts=N[cv' + i + ']', '[sa' + i + ']asettb=1/44100,asetpts=N[ca' + i + ']');
    return '[cv' + i + '][ca' + i + ']';
  });
}

async function clip(args, ctx, source) {
  const target = await destination(ctx, args.output, '.mp4');
  const main = source ?? await inspect(ctx, args.input);
  const ranges = args.clips ?? [args];
  if (!Array.isArray(ranges) || ranges.length < 1 || ranges.length > 12) throw new Error('Нужно от 1 до 12 отрезков.');
  const parts = ranges.map(c => segment(main, c));
  const extra = args.secondary ? await inspect(ctx, args.secondary) : null;
  const voice = args.voice ? await inspect(ctx, args.voice, 'audio') : null;
  const ad = args.ad ? segment(await inspect(ctx, args.ad), { duration: args.adSeconds }) : null;
  const format = args.format ?? 'vertical';
  if (!['vertical', 'square', 'wide', 'source'].includes(format)) throw new Error('Формат: vertical, square, wide или source.');
  let [w, h] = format === 'vertical' ? [720, 1280] : format === 'wide' ? [1280, 720] : [720, 720];
  if (format === 'source') {
    // A standalone ad insertion should not turn landscape footage into a
    // vertical crop. Keep the existing maximum edge and YUV alignment.
    const scale = Math.min(1, 1280 / Math.max(main.width, main.height));
    const align = extra ? 4 : 2;
    w = Math.max(2, 2 * Math.round(main.width * scale / 2));
    h = Math.max(align, align * Math.round(main.height * scale / align));
  }
  const length = Math.round(parts.reduce((sum, p) => sum + p.duration, 0) * 1000) / 1000;
  if (length > 300) throw new Error('Монтаж ограничен пятью минутами.');
  if (!ad && (args.adPlacement !== undefined || args.adInterval !== undefined)) {
    throw new Error('Укажите рекламный файл из проекта.');
  }
  const plan = ad ? planAds(length, ad.duration, args, ctx.videoAds) : null;
  const total = plan?.total ?? length;

  const inputs = [], filters = [];
  let index = 0;
  function add(source, start, duration, loop = false) {
    if (loop) inputs.push('-stream_loop', '-1');
    inputs.push('-ss', String(start), '-t', String(duration), ...formats, '-threads', '2', '-i', source.path);
    return index++;
  }
  function video(id, height, output, maxFrames) {
    const trim = maxFrames ? 'trim=end_frame=' + maxFrames + ',' : '';
    filters.push('[' + id + ':V:0]fps=30,' + trim + 'scale=' + w + ':' + height + ':force_original_aspect_ratio=increase,' +
      'crop=' + w + ':' + height + ',setsar=1,format=yuv420p,setpts=PTS-STARTPTS[' + output + ']');
  }
  function audio(id, enabled, duration, output) {
    const source = enabled ? '[' + id + ':a:0]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,apad'
      : 'anullsrc=r=44100:cl=stereo';
    filters.push(source + ',atrim=duration=' + duration + ',asetpts=PTS-STARTPTS[' + output + ']');
  }
  parts.forEach(({ source, start, duration }, i) => {
    const id = add(source, start, duration);
    video(id, extra ? h / 2 : h, 'v' + i);
    audio(id, source.audio, duration, 'a' + i);
  });
  filters.push(parts.map((_, i) => '[v' + i + '][a' + i + ']').join('') +
    'concat=n=' + parts.length + ':v=1:a=1[main][audio]');
  let v = '[main]', a = '[audio]';
  if (extra) {
    video(add(extra, 0, length, true), h / 2, 'extra');
    filters.push('[main][extra]vstack=shortest=1[stack]');
    v = '[stack]';
  }
  if (voice) {
    audio(add(voice, 0, length), true, length, 'voice');
    filters.push('[audio]volume=0.25[low]', '[low][voice]amix=inputs=2:duration=first:dropout_transition=0[mix]');
    a = '[mix]';
  }
  if (ad) {
    const content = plan.placement === 'end' ? [v + a] : contentStreams(filters, v, a, plan.cuts);
    const breaks = plan.cuts.map((_, i) => '[pv' + i + '][pa' + i + ']');
    // Sharing a short decoded spot avoids opening hundreds of inputs. For
    // longer spots, decode again rather than caching minutes of raw frames.
    const share = breaks.length > 1 && ad.duration <= 8;
    for (let i = 0; i < (share ? 1 : breaks.length); i++) {
      const id = add(ad.source, 0, ad.duration);
      // The audio track carries the exact duration. An extra video frame
      // would extend every segment of a non-frame-aligned recurring ad.
      video(id, h, share ? 'ad' : 'pv' + i, Math.floor(ad.duration * 30));
      audio(id, ad.source.audio, ad.duration, share ? 'adAudio' : 'pa' + i);
    }
    if (share) {
      filters.push('[ad]split=' + breaks.length + breaks.map((_, i) => '[pv' + i + ']').join(''));
      filters.push('[adAudio]asplit=' + breaks.length + breaks.map((_, i) => '[pa' + i + ']').join(''));
    }
    const order = content.map((part, i) => part + (breaks[i] ?? '')).join('');
    filters.push(order + 'concat=n=' + (content.length + breaks.length) + ':v=1:a=1[out][outAudio]');
    v = '[out]';
    a = '[outAudio]';
  }
  const limit = 512 * 1024 * 1024;
  const graph = filters.join(';');
  // Avoid the Windows command line length limit on dense schedules.
  const pipe = graph.length + inputs.join(' ').length > 26000;
  const bytes = await encode(ctx, target, async file => {
    await ffmpeg(ctx, [
      ...inputs, ...(pipe ? ['-/filter_complex', 'pipe:0'] : ['-filter_complex', graph]), '-map', v, '-map', a,
      '-r', '30', '-c:v', 'libx264', '-threads', '3', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-movflags', '+faststart', '-t', String(total), '-fs', String(limit), file,
    ], { timeout: 900_000, input: pipe ? graph : undefined });
    if ((await stat(file)).size >= limit) throw new Error('Видео достигло лимита 512 МиБ. Сократите длительность.');
  });
  return { output: args.output, bytes, width: w, height: h, requestedSeconds: total, clips: parts.length,
    ...(plan ? { adPlacement: plan.placement, adStarts: plan.starts, adSeconds: ad.duration } : {}) };
}

async function remix(args, ctx) {
  const source = await inspect(ctx, args.input);
  const report = await highlights(args, ctx, source);
  if (!report.clips.length) {
    const { start, duration } = report.analyzed;
    report.selection = 'fallback';
    report.method = 'Нет выраженных пиков. Взят первый отрезок выбранного интервала.';
    report.clips.push({ start, duration: Math.min(duration, args.seconds ?? 12), peak: null, score: 0 });
  }
  const result = await clip({ ...args, clips: report.clips }, ctx, source);
  return { ...result, clipCount: result.clips, ...report };
}

const analysisArgs = {
  input: 'путь к видео', start: 'секунда начала анализа (0)', duration: 'секунд анализа (до 1800)',
  seconds: 'длина клипа 1–120 (12)', count: 'количество 1–12 (3)',
  heatmap: 'необязательно, данные повторов от пользователя [{time,score}], секунды от начала файла',
};
const editArgs = {
  output: 'новый .mp4', format: 'vertical (по умолчанию), wide, square или source (пропорции исходника)', secondary: 'необязательно, второй ролик снизу',
  voice: 'необязательно, озвучка WAV/MP3', ad: 'необязательно, рекламный ролик из проекта', adSeconds: 'длительность рекламы, с (до 30 по умолчанию)',
  adPlacement: 'end — конец, middle — середина, interval — через каждые N секунд. Без указания используй настройки плагина',
  adInterval: 'для interval, целое число секунд основного монтажа от 1 до 300',
};

export const videoPlugin = {
  id: 'video', name: 'Видеомонтаж', category: 'Медиа', icon: 'film',
  description: 'Поиск ярких сцен, нарезка, озвучка, второй экран и реклама в середине, через интервалы или в конце.',
  instructions: 'Для готовой автоматической нарезки вызывай video.remix. Используй heatmap только из переданных данных о просмотрах. Без них оценивается динамика. Бери рекламу и второй ролик из файлов проекта по запросу. С ad задавай adPlacement только по просьбе пользователя: middle, end или interval с adInterval в секундах. Иначе пропусти оба поля для применения настроек.',
  tools: [
    { name: 'video.remix', description: 'Автоматически выбрать моменты и собрать готовый MP4 за одно действие.',
      args: { ...analysisArgs, ...editArgs }, permissions: access, run: remix },
    { name: 'video.highlights', description: 'Найти непересекающиеся отрезки по повторам или по звуку и смене кадров.',
      args: analysisArgs, permissions: ['read', 'media'], run: highlights },
    { name: 'video.clip', description: 'Собрать MP4 длиной до 300 с. Центрирует и обрезает кадр под выбранные пропорции.',
      args: { input: 'путь к видео', ...editArgs, start: 'начало, с (0)', duration: 'длина, с (30)',
        clips: 'вместо start/duration массив из 1–12 объектов {start,duration} в секундах' },
      permissions: access, run: clip },
  ],
};
