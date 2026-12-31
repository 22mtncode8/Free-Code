import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { setupVoice, voiceBytes } from '../src/plugins/media/voice-setup.mjs';
import { speechPlugin } from '../src/plugins/media/audio.mjs';

const home = join(tmpdir(), 'free-code-voice-unit');
const fail = () => assert.fail('Unexpected download');
const base = { home, paths: {}, language: 'ru', obtain: fail, unpack: fail };

test('speech setup prefers a working custom Piper and otherwise checks Windows without downloading', async () => {
  const paths = { piper: 'custom.exe', piperModel: 'voice.onnx' };
  const checked = [];
  const probe = async (engine, settings, language) => checked.push({ engine, settings, language });
  const result = await setupVoice({ ...base, paths }, { probe, windows: false });
  assert.deepEqual(result.paths, {});
  assert.deepEqual(checked, [{ engine: 'piper', settings: paths, language: 'ru' }]);
  assert.match(result.component, /Piper/);
  const local = await setupVoice({ ...base, language: 'ja' }, { probe, windows: true });
  assert.equal(checked.at(-1).engine, 'sapi');
  assert.equal(checked.at(-1).language, 'ja');
  assert.match(local.component, /Windows/);
  assert.deepEqual(local.paths, {});
});

test('speech setup obtains a pinned Windows engine, language-specific model and adjacent config', async () => {
  let largest = 0;
  for (const language of ['ru', 'en', 'uk', 'kk', 'de', 'es', 'fr', 'it', 'pl', 'pt', 'tr']) {
    const received = [];
    const obtain = async spec => {
      received.push(spec);
      assert.match(spec.url, /^https:\/\/(github\.com\/rhasspy\/piper\/releases\/download\/2023\.11\.14-2|huggingface\.co\/rhasspy\/piper-voices\/resolve\/[a-f0-9]{40})\//);
      assert.match(spec.sha, /^[a-f0-9]{64}$/);
      assert.ok(spec.bytes > 1000);
      return join(home, 'runtime', 'packages', spec.file);
    };
    const unpack = async ({ folder, check, bytes, archive }) => {
      assert.equal(bytes, 38846222);
      assert.equal(typeof check, 'function');
      await obtain(archive);
      return join(home, 'runtime', folder);
    };
    let checked;
    const result = await setupVoice({ ...base, language, obtain, unpack }, { windows: true, async probe(engine, settings) {
      if (engine === 'sapi') throw Error('No matching voice');
      checked = settings;
    } });
    assert.equal(received.length, 3);
    largest = Math.max(largest, received.reduce((n, item) => n + item.bytes, 0));
    const model = received.find(item => item.file.endsWith('.onnx'));
    assert.equal(model.file.slice(0, 2), language);
    assert.ok(received.find(item => item.file === model.file + '.json'));
    assert.equal(result.paths.piperModel, join(home, 'runtime', 'packages', model.file));
    assert.deepEqual(checked, result.paths);
    assert.match(result.component, /Piper/);
  }
  assert.equal(voiceBytes, largest);
});

test('speech uses eSpeak NG from the same package if neither Windows nor a Piper model covers the language', async () => {
  for (const language of ['be', 'ko', 'ja', 'zh', 'ar', 'hi']) {
    const attempts = [];
    const paths = { piper: join(home, 'runtime', 'piper-2023.11.14-2', 'piper', 'piper.exe'), piperModel: 'previous.onnx' };
    const unpack = async ({ archive, folder }) => {
      assert.equal(archive.bytes, 22477236);
      return join(home, 'runtime', folder);
    };
    const result = await setupVoice({ ...base, paths, language, unpack }, {
      windows: true,
      async probe(engine, settings, code) {
        attempts.push(engine);
        assert.equal(code, language);
        if (engine === 'sapi') throw Error('No matching voice');
      },
    });
    assert.deepEqual(attempts, ['sapi', 'espeak']);
    assert.equal(result.backend, 'espeak');
    assert.equal(result.paths.piperModel, '');
    assert.match(result.component, /eSpeak NG/);
  }
});

test('a silent probe does not mark the plugin ready or execute an unchecked managed binary', async t => {
  const paths = { piper: join(home, 'runtime', 'piper-2023.11.14-2', 'piper', 'piper.exe'),
    piperModel: join(home, 'runtime', 'packages', 'ru_RU-denis-medium.onnx') };
  const engines = [];
  t.mock.method(speechPlugin.tools[0], 'run', async (args, ctx) => {
    engines.push(args.engine);
    const wav = Buffer.alloc(4096);
    wav.write('RIFF');
    wav.write('WAVE', 8);
    await writeFile(await ctx.output(args.output), wav);
  });
  const options = { ...base, paths, obtain: async spec => join(home, 'runtime', 'packages', spec.file),
    unpack: async ({ folder }) => join(home, 'runtime', folder) };
  await assert.rejects(setupVoice(options, { windows: true }), /тестовую озвучку/);
  assert.deepEqual(engines, ['sapi', 'piper']);
});

test('speech setup rejects an invalid extracted engine and cancelled requests before launch', async t => {
  const root = await mkdtemp(join(tmpdir(), 'fc-voice-invalid-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  await writeFile(join(root, 'piper.exe'), 'not a program');
  const absent = async engine => {
    assert.equal(engine, 'sapi');
    throw Error('No installed voice');
  };
  await assert.rejects(setupVoice({ ...base, obtain: async spec => spec.file,
    unpack: async ({ check }) => check(root) }, { probe: absent, windows: true }), /Piper/);
  await assert.rejects(setupVoice({ ...base, signal: AbortSignal.abort() }, { probe: fail }), { name: 'AbortError' });
  await assert.rejects(setupVoice({ ...base, language: 'unknown' }, { probe: absent, windows: true }), /unknown/);
  await assert.rejects(setupVoice(base, { probe: fail, windows: false }), /Windows x64/);
});

test('speech setup tests a Windows voice by writing a WAV without playing it', {
  skip: process.platform !== 'win32' || process.env.FREE_CODE_SAPI_TEST !== '1',
}, async () => {
  assert.match((await setupVoice(base)).component, /Windows/);
});
