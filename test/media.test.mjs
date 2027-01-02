import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32, inflateSync } from 'node:zlib';
import { paths } from '../src/paths.mjs';
import { defaults, permissions } from '../src/settings.mjs';
import { plugins } from '../src/plugins/media/index.mjs';
import { execute, ffmpeg } from '../src/plugins/media/common.mjs';
import { installFFmpeg } from '../src/plugins/media/install.mjs';
import { selectClips } from '../src/plugins/media/video.mjs';

const tools = new Map(plugins.flatMap(plugin => plugin.tools.map(tool => [tool.name, tool])));
const run = async (name, args, ctx) => tools.get(name).run(args, ctx);

async function project(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'free-code-media-')));
  t.after(() => rm(root, { force: true, recursive: true }));
  return {
    root, ...paths(root), signal: new AbortController().signal,
    settings: { ...defaults.paths, ffmpeg: process.env.FFMPEG || 'ffmpeg', ffprobe: process.env.FFPROBE || 'ffprobe' },
  };
}

function chunks(buf) {
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const blocks = [];
  let i = 8;
  while (i < buf.length) {
    const n = buf.readUInt32BE(i);
    const type = buf.toString('ascii', i + 4, i + 8);
    const data = buf.subarray(i + 8, i + 8 + n);
    assert.equal(crc32(buf.subarray(i + 4, i + 8 + n)), buf.readUInt32BE(i + 8 + n));
    blocks.push({ type, data });
    i += n + 12;
  }
  assert.equal(blocks.at(-1).type, 'IEND');
  return blocks;
}

test('media: each tool uses registered permissions', () => {
  assert.deepEqual(plugins.map(p => p.id), ['video', 'animation', 'speech', 'sound', 'image']);
  for (const [name, tool] of tools) {
    assert.ok(tool.permissions.every(p => Object.hasOwn(permissions, p)));
    assert.ok(tool.permissions.includes('media'));
    assert.equal(tool.permissions.includes('read'), name.startsWith('video.') && name !== 'video.generate' || name === 'image.edit' || name === 'speech.transcribe');
    assert.equal(tool.permissions.includes('write'), !['video.highlights','video.analyze'].includes(name));
    assert.equal(tool.permissions.includes('imageApi'), name === 'image.generate');
  }
});

test('sound: PCM WAV, amplitude envelope, bounds and exclusive writes', async t => {
  const ctx = await project(t);
  for (const effect of ['ping', 'whoosh', 'noise', 'hit', 'laser']) {
    const output = effect + '.wav';
    const result = await run('sound.effect', { effect, output, seconds: 0.1 }, ctx);
    const wav = await readFile(await ctx.input(output));
    assert.equal(result.bytes, 44 + 4410 * 2);
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    assert.equal(wav.readUInt32LE(24), 44100);
    assert.equal(wav.readUInt32LE(40), wav.length - 44);
    assert.equal(wav.readInt16LE(44), 0);
    assert.equal(wav.readInt16LE(wav.length - 2), 0);
    assert.ok(wav.subarray(44).some(Boolean));
    await assert.rejects(run('sound.effect', { output }, ctx), /уже есть/);
  }
  for (const item of [{ seconds: 31 }, { effect: '__proto__' }, { volume: '0' }, { output: '../outside.wav' }]) {
    await assert.rejects(run('sound.effect', { output: 'bad.wav', ...item }, ctx));
  }
});

test('image and animation: lossless RGBA frames, APNG timing and limits', async t => {
  const ctx = await project(t);
  const scene = { width: 96, height: 64, layers: [{ motion: 'bounce', color: '#1100aa', w: 15, h: 25 }] };
  await run('image.draw', { ...scene, output: 'test.png' }, ctx);
  const image = chunks(await readFile(await ctx.input('test.png')));
  assert.equal(image[0].data.readUInt32BE(0), 96);
  const first = inflateSync(image[1].data);
  assert.equal(first.length, (96 * 4 + 1) * 64);
  const center = 32 * (96 * 4 + 1) + 1 + 48 * 4;
  assert.equal(first.subarray(center, center + 4).toString('hex'), '1100aaff');
  await run('animation.render', { ...scene, output: 'jump.apng', fps: 8, seconds: 1 }, ctx);
  const blocks = chunks(await readFile(await ctx.input('jump.apng')));
  assert.equal(blocks[1].type, 'acTL');
  assert.equal(blocks[1].data.readUInt32BE(0), 8);
  assert.equal(blocks.filter(b => b.type === 'fcTL').length, 8);
  assert.deepEqual(inflateSync(blocks[3].data), first);
  assert.notDeepEqual(inflateSync(blocks[5].data.subarray(4)), first);
  for (const args of [{ width: 1 }, { layers: [{ color: 'x' }] }, { fps: 30, seconds: 30, width: 1920, height: 1920 },
    { output: 'bad.html' }, { layers: [{ motion: 'no' }] }]) {
    await assert.rejects(run('animation.render', { output: 'bad.apng', ...args }, ctx));
  }
  ctx.signal = AbortSignal.abort();
  await assert.rejects(run('animation.render', { output: 'cut.png' }, ctx), { name: 'AbortError' });
  await assert.rejects(ctx.input('cut.png'));
});

test('image.generate: sends JSON to loopback WebUI, refuses redirects, remote URLs and malformed output', async t => {
  const ctx = await project(t);
  await run('image.draw', { output: 'original.png', width: 64, height: 64 }, ctx);
  const png = await readFile(await ctx.input('original.png'));
  const server = createServer(async (req, res) => {
    assert.equal(req.url, '/sdapi/v1/txt2img');
    assert.equal(req.method, 'POST');
    const data = [];
    for await (const chunk of req) data.push(chunk);
    const { prompt, steps } = JSON.parse(Buffer.concat(data).toString());
    assert.equal(steps, 20);
    if (prompt === 'redirect') return res.writeHead(302, { location: '/elsewhere' }).end();
    res.end(JSON.stringify({ images: [prompt === 'bad' ? 'bm90YXBuZw==' : png.toString('base64')] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  ctx.settings.sdUrl = 'http://127.0.0.1:' + server.address().port;
  await run('image.generate', { output: 'new.png', prompt: 'sunset' }, ctx);
  assert.deepEqual(await readFile(await ctx.input('new.png')), png);
  for (const prompt of ['bad', 'redirect']) {
    await assert.rejects(run('image.generate', { output: 'bad.png', prompt }, ctx));
  }
  ctx.settings.sdUrl = 'https://example.com';
  await assert.rejects(run('image.generate', { output: 'bad.png', prompt: 'no' }, ctx), /локальный/);
});

test('media: missing programs, excessive output, process timeout and malformed speech', async t => {
  const ctx = await project(t);
  await assert.rejects(execute(ctx, join(ctx.root, 'no-such-exe'), []), /не найдена/);
  await assert.rejects(execute(ctx, process.execPath, ['-e', 'process.stdout.write("x".repeat(1048577))']), /размер/);
  await assert.rejects(execute(ctx, process.execPath, ['-e', 'setTimeout(()=>{},10000)'], { timeout: 100 }), /время/);
  await assert.rejects(run('speech.say', { output: 'test.wav', text: 'a', engine: 'piper' }, ctx), /ONNX/);
  await assert.rejects(run('speech.say', { output: 'test.wav', text: ' ' }, ctx));
});

test('installer: rejects a corrupt download and modified binaries before execution', {
  skip: process.platform !== 'win32' || process.arch !== 'x64',
}, async t => {
  const { root } = await project(t);
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    const response = new Response('bad archive', { headers: { 'Content-Length': '11' } });
    Object.defineProperty(response, 'url', { value: url });
    return response;
  });
  await assert.rejects(installFFmpeg(root, undefined, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(installFFmpeg(root), /Неверный размер файла/);
  const directory = join(root, 'runtime', 'ffmpeg');
  assert.deepEqual(await readdir(directory), []);
  const bin = join(directory, '9.1', 'bin');
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, 'ffmpeg.exe'), 'changed');
  await assert.rejects(installFFmpeg(root), /SHA-256/);
  assert.equal(fetch.mock.callCount(), 1);
});

test('video.remix: heatmap ranks absolute timestamps, skips overlaps and clamps to the analysis window', () => {
  const heatmap = [
    { time: 19, score: 90 }, { time: 28, score: 94 }, { time: 11, score: 90 },
    { time: 28.1, score: 95 }, { time: 8, score: 100 }, { time: 30, score: 500 },
  ];
  const settings = { start: 10, duration: 20, seconds: 5, count: 3 };
  assert.deepEqual(selectClips(heatmap, settings), [
    { start: 25, duration: 5, peak: 28.1, score: 95 },
    { start: 10, duration: 5, peak: 11, score: 90 },
    { start: 17, duration: 5, peak: 19, score: 90 },
  ]);
  assert.equal(selectClips(heatmap, { ...settings, count: 1 }).length, 1);
  assert.deepEqual(selectClips(heatmap, { ...settings, duration: 2 }), [
    { start: 10, duration: 2, peak: 11, score: 90 },
  ]);
  for (const point of [null, {}, { time: -1, score: 0 }, { time: 12, score: '90' }, { time: Infinity, score: 1 }]) {
    assert.throws(() => selectClips([point], settings));
  }
});

test('video: real rendering, scene change, audio peaks, silent secondary, voiceover and ad', {
  skip: process.env.FREE_CODE_MEDIA_TEST !== '1', timeout: 90_000,
}, async t => {
  const ctx = await project(t);
  const out = await ctx.output('source.mp4');
  await ffmpeg(ctx, ['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=4', '-f', 'lavfi', '-i',
    'sine=frequency=250:duration=4', '-filter:a', 'volume=if(between(t\\,1\\,2)\\,1\\,0):eval=frame',
    '-c:v', 'libx264', '-c:a', 'aac', out]);
  await run('animation.render', { output: 'second.mp4', width: 128, height: 128, fps: 12, seconds: 1 }, ctx);
  await run('sound.effect', { output: 'speech.wav', seconds: 1 }, ctx);
  const { clips } = await run('video.highlights', { input: 'source.mp4', seconds: 1, count: 2 }, ctx);
  assert.equal(clips[0].peak, 1);
  assert.equal(clips.length, 2);
  assert.ok(Math.abs(clips[0].start - clips[1].start) >= 1);
  const { audio } = await run('video.highlights', { input: 'second.mp4', seconds: 1 }, ctx);
  assert.equal(audio, false);
  await run('video.clip', { input: 'source.mp4', clips, secondary: 'second.mp4', ad: 'second.mp4',
    voice: 'speech.wav', output: 'final.mp4' }, ctx);
  const result = JSON.parse(await execute(ctx, ctx.settings.ffprobe, ['-v', 'error', '-of', 'json',
    '-show_entries', 'stream=codec_name,width,height:format=duration', await ctx.input('final.mp4')]));
  assert.equal(result.streams[0].width, 720);
  assert.equal(result.streams[0].height, 1280);
  assert.equal(result.streams[1].codec_name, 'aac');
  assert.ok(Math.abs(Number(result.format.duration) - 3) < 0.1);
  const remix = await run('video.remix', {
    input: 'source.mp4', count: 2, seconds: 1, output: 'remix.mp4', secondary: 'second.mp4',
    voice: 'speech.wav', ad: 'second.mp4', adSeconds: 0.5,
    heatmap: [{ time: 0, score: 2 }, { time: 3.8, score: 100 }, { time: 3.7, score: 40 }],
  }, ctx);
  assert.equal(remix.selection, 'heatmap');
  assert.equal(remix.clipCount, 2);
  assert.deepEqual(remix.clips.map(c => c.start), [3, 0]);
  assert.equal(remix.output, 'remix.mp4');
  const duration = await execute(ctx, ctx.settings.ffprobe, ['-v', 'error', '-of', 'csv=p=0',
    '-show_entries', 'format=duration', await ctx.input(remix.output)]);
  assert.ok(Math.abs(Number(duration) - 2.5) < 0.1);
  const auto = await run('video.remix', { input: 'source.mp4', seconds: 1, count: 1, output: 'auto.mp4' }, ctx);
  assert.equal(auto.selection, 'activity');
  assert.equal(auto.clips[0].peak, 1);
  await ffmpeg(ctx, ['-f', 'lavfi', '-i', 'color=s=128x128:r=30:d=0.4', await ctx.output('short.mp4')]);
  const short = await run('video.remix', { input: 'short.mp4', output: 'short-remix.mp4' }, ctx);
  assert.equal(short.selection, 'fallback');
  assert.equal(short.clips.length, 1);
  assert.equal(short.clips[0].duration, 0.4);
  await assert.rejects(run('video.remix', { input: 'short.mp4', heatmap: [{ time: 8, score: 1 }], output: 'outside.mp4' }, ctx), /heatmap/);
  await run('video.clip', { input: 'second.mp4', start: 0.1, duration: 0.5, output: 'silent.mp4' }, ctx);
  await assert.rejects(run('video.clip', { input: 'source.mp4', clips: [null], output: 'bad.mp4' }, ctx), /отрезок/);
  await writeFile(await ctx.output('illegal.m3u8'), '#EXTM3U\n#EXTINF:4,\nsource.mp4\n#EXT-X-ENDLIST\n');
  await assert.rejects(run('video.highlights', { input: 'illegal.m3u8' }, ctx));
});

test('speech: Windows SAPI voices write real WAV without playback', {
  skip: process.platform !== 'win32' || process.env.FREE_CODE_SAPI_TEST !== '1',
}, async t => {
  const ctx = await project(t);
  const { output } = await run('speech.say', { output: 'тест.wav', text: 'Привет, мир!' }, ctx);
  const wav = await readFile(await ctx.input(output));
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.ok(wav.length > 5000 && wav.subarray(1000).some(Boolean));
});
