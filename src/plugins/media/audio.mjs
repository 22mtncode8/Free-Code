import { basename, dirname, join, relative } from 'node:path';
import { checksum } from '../../setup/download.mjs';
import { destination, encode, execute, number, save, string } from './common.mjs';

export const piperVersion = '2023.11.14-2';
export const espeakLanguages = { be: 'be', ko: 'ko', hi: 'hi', ar: 'ar', zh: 'cmn', ja: 'ja' };

const effects = {
  whoosh: [240, 2400, 0.9],
  hit: [280, 38, 0.5],
  ping: [1000, 1000, 1.1],
  laser: [1400, 110, 0.4],
  noise: [4000, 4000, 2],
};

function synth(args) {
  const kind = args.effect ?? 'whoosh';
  if (!Object.hasOwn(effects, kind)) throw new Error('Неизвестный звуковой эффект.');
  const defaults = effects[kind];
  const start = number(args.startHz, 20, 10000, defaults[0]);
  const end = number(args.endHz, 20, 10000, defaults[1]);
  const rate = 44100;
  const count = Math.round(number(args.seconds, 0.05, 30, defaults[2]) * rate);
  const gain = number(args.volume, 0, 1, 0.65);
  const out = Buffer.alloc(44 + count * 2);
  out.write('RIFF');
  out.writeUInt32LE(out.length - 8, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(count * 2, 40);
  let phase = 0, filtered = 0;
  for (let i = 0; i < count; i++) {
    const t = i / count;
    const hz = start * Math.pow(end / start, t);
    phase += 2 * Math.PI * hz / rate;
    filtered += (Math.random() * 2 - 1 - filtered) * (1 - Math.exp(-2 * Math.PI * hz / rate));
    let value;
    switch (kind) {
      case 'whoosh': value = 2.8 * filtered * Math.sin(Math.PI * t) ** 2; break;
      case 'hit': value = Math.sin(phase) * Math.exp(-6 * t) + filtered * 3 * Math.exp(-35 * t); break;
      case 'ping': value = (Math.sin(phase) + 0.22 * Math.sin(phase * 2.04)) * Math.exp(-5 * t); break;
      case 'laser': value = Math.tanh(3 * Math.sin(phase)) * (1 - t); break;
      case 'noise': value = filtered; break;
    }
    const fade = Math.min(1, i / 100, (count - i - 1) / 300);
    out.writeInt16LE(Math.round(32767 * gain * fade * Math.tanh(value)), 44 + 2 * i);
  }
  return out;
}

// Text, voice and destination arrive as data on stdin. The command is fixed.
const sapi = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$data = [Console]::In.ReadToEnd() | ConvertFrom-Json
$s = New-Object -ComObject SAPI.SpVoice
if ($data.voice -or $data.language) {
  if ($data.language) {
    $primary = [Globalization.CultureInfo]::GetCultureInfo($data.language).LCID -band 1023
  }
  $voice = $s.GetVoices() | Where-Object {
    if ($data.voice) { $_.GetDescription() -eq $data.voice -or $_.GetAttribute('Name') -eq $data.voice }
    else {
      foreach ($locale in $_.GetAttribute('Language') -split ';') {
        if ($locale -match '^[0-9a-f]{1,8}$' -and ([Convert]::ToInt32($locale, 16) -band 1023) -eq $primary) { return $true }
      }
    }
  } | Select-Object -First 1
  if ($voice) { $s.Voice = $voice }
  elseif ($data.voice) { throw 'Нет указанного голоса SAPI.' }
  else {
    # Windows Settings also installs voices accessible only through OneCore.
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $type = [Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime]
    $voice = $type::AllVoices | Where-Object { $_.Language.Split('-')[0] -eq $data.language } | Select-Object -First 1
    if (!$voice) { throw 'Нет голоса Windows для этого языка.' }
    $synth = $type::new()
    try {
      $synth.Voice = $voice
      if ($data.rate) { $synth.Options.SpeakingRate = [Math]::Pow(2, $data.rate / 10) }
      $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Length -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*'
      } | Select-Object -First 1
      $type = [Windows.Media.SpeechSynthesis.SpeechSynthesisStream,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime]
      $task = $asTask.MakeGenericMethod($type).Invoke($null, @($synth.SynthesizeTextToStreamAsync($data.text)))
      $stream = $task.GetAwaiter().GetResult()
      $reader = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
      $target = [System.IO.File]::Open($data.file, 'CreateNew', 'Write')
      $reader.CopyTo($target)
    } finally {
      if ($target) { $target.Dispose() }
      if ($reader) { $reader.Dispose() }
      if ($stream) { $stream.Dispose() }
      $synth.Dispose()
    }
    return
  }
}
$stream = New-Object -ComObject SAPI.SpFileStream
$stream.Open($data.file, 3, $false)
try {
  $s.AudioOutputStream = $stream
  $s.Rate = $data.rate
  $null = $s.Speak($data.text, 16)
} finally { $stream.Close() }
`;

// Piper bundles eSpeak NG with dictionaries for languages without a compatible
// neural voice. Use its synchronous C API in a separate, short-lived process.
const espeak = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
$data = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
public static class FreeCodeSpeech {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr LoadLibraryW(string file);
    [DllImport("espeak-ng.dll")] static extern int espeak_Initialize(int output, int buffer, string path, int options);
    [DllImport("espeak-ng.dll")] static extern int espeak_SetVoiceByName(string name);
    [DllImport("espeak-ng.dll")] static extern void espeak_SetSynthCallback(Callback callback);
    [DllImport("espeak-ng.dll")] static extern int espeak_Synth(byte[] bytes, UIntPtr size, uint pos, int unit,
        uint end, uint flags, IntPtr id, IntPtr user);
    [DllImport("espeak-ng.dll")] static extern int espeak_Terminate();
    delegate int Callback(IntPtr wave, int count, IntPtr events);

    public static void Render(string lang, string text, string file) {
        if (LoadLibraryW(Path.GetFullPath("espeak-ng.dll")) == IntPtr.Zero) throw new Exception("eSpeak NG DLL");
        // Synchronous PCM callback with no audio playback or process exit.
        int rate = espeak_Initialize(2, 0, ".", 0x8000);
        if (rate <= 0 || espeak_SetVoiceByName(lang) != 0) throw new Exception("eSpeak NG voice: " + lang);
        using (var wav = new BinaryWriter(File.Open(file, FileMode.CreateNew))) {
            wav.Write(new byte[44]);
            Callback copy = (wave, count, events) => {
                if (wave == IntPtr.Zero || count <= 0) return 0;
                var samples = new byte[count * 2];
                Marshal.Copy(wave, samples, 0, samples.Length);
                wav.Write(samples);
                return 0;
            };
            espeak_SetSynthCallback(copy);
            var input = Encoding.UTF8.GetBytes(text.Replace((char)1, ' ') + "\0");
            // UTF-8 input without SSML or embedded control commands.
            int code = espeak_Synth(input, (UIntPtr)input.Length, 0, 1, 0, 1, IntPtr.Zero, IntPtr.Zero);
            espeak_Terminate();
            GC.KeepAlive(copy);
            int length = (int)wav.BaseStream.Length - 44;
            if (code != 0 || length < 1000) throw new Exception("eSpeak NG synthesis failed");
            wav.Seek(0, SeekOrigin.Begin);
            wav.Write(Encoding.ASCII.GetBytes("RIFF")); wav.Write(length + 36);
            wav.Write(Encoding.ASCII.GetBytes("WAVEfmt ")); wav.Write(16); wav.Write((short)1); wav.Write((short)1);
            wav.Write(rate); wav.Write(rate * 2); wav.Write((short)2); wav.Write((short)16);
            wav.Write(Encoding.ASCII.GetBytes("data")); wav.Write(length);
        }
    }
}
'@
[FreeCodeSpeech]::Render($data.language, $data.text, $data.file)
`;

async function speak(args, ctx) {
  const text = string(args.text, 5000);
  if (!args.engine || args.engine === 'piper') {
    const assigned = ctx.speechModels?.tts;
    if (assigned) return assigned(args, ctx);
  }
  const target = await destination(ctx, args.output, '.wav');
  const { piper, piperModel } = ctx.settings;
  const automatic = ctx.components?.speech?.backend === 'espeak' ? 'espeak' : 'sapi';
  const engine = args.engine ?? (ctx.speechModels?.systemVoice ? 'sapi' : piperModel ? 'piper' : automatic);
  if (!['sapi', 'piper', 'espeak'].includes(engine)) throw new Error('Доступные движки: sapi, piper или espeak.');
  const packaged = engine === 'piper' && piper && piperModel && ctx.home &&
    relative(join(ctx.home, 'runtime', 'packages'), dirname(piperModel)) === '';
  const bytes = await encode(ctx, target, async file => {
    if (engine === 'piper') {
      if (!piperModel) throw new Error('Для Piper укажите путь к голосу ONNX в настройках.');
      // Piper 2023 widens each byte of a Windows model path to wchar_t.
      // Keep any non-ASCII profile name in the process cwd, outside argv.
      const cwd = packaged ? dirname(file) : undefined;
      const params = packaged ? ['-m', relative(cwd, piperModel), '-f', basename(file),
        '--espeak_data', relative(cwd, join(dirname(piper), 'espeak-ng-data'))] : ['-m', piperModel, '-f', file];
      await execute(ctx, piper || 'piper', params, { cwd, input: text.replace(/[\r\n]+/g, ' ') + '\n' });
      return;
    }
    if (process.platform !== 'win32') throw new Error('Для озвучки вне Windows настройте Piper.');
    const ps = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const voice = args.voice ? string(args.voice, 200) : '';
    const rate = number(args.rate, -10, 10, 0, true);
    const language = /^[a-z]{2}$/.test(ctx.language) ? ctx.language : /[а-яё]/iu.test(text) ? 'ru' : '';
    let cwd;
    if (engine === 'espeak') {
      if (!Object.hasOwn(espeakLanguages, language)) throw Error('Нет подходящего голоса eSpeak NG · ' + language);
      cwd = join(ctx.home, 'runtime', 'piper-' + piperVersion, 'piper');
      if (await checksum(join(cwd, 'espeak-ng.dll'), ctx.signal) !== '9588480f8197df62fd8461a8431f8eaec6e8e7749c5ffcbe7fee656fe40a2189') {
        throw Error('Не совпадает контрольная сумма eSpeak NG');
      }
    }
    // The bundled Japanese dictionary handles kana. Otherwise it literally
    // speaks "Chinese letter" for each unrecognized kanji.
    let spoken = text;
    if (engine === 'espeak' && language === 'ja') {
      if (/\p{Script=Han}/u.test(text)) throw Error('eSpeak NG では、漢字の読みをひらがなかカタカナで入力してください。');
      spoken = text.normalize('NFKC').replaceAll('。', '. ').replaceAll('、', ', ');
    }
    const script = engine === 'espeak' ? espeak : sapi;
    const locale = engine === 'espeak' ? espeakLanguages[language] : language;
    await execute(ctx, ps, ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { cwd, input: JSON.stringify({ text: spoken, file, voice, rate, language: locale }) });
  }, packaged ? ctx.home : undefined);
  return { output: args.output, engine, bytes };
}

export const speechPlugin = {
  id: 'speech', name: 'Озвучка', category: 'Медиа', icon: 'mic',
  description: 'Озвучивайте текст в WAV и расшифровывайте речь локально в TXT.',
  instructions: 'Для озвучки по умолчанию используй назначенный голос. WAV можно передать в video.clip как voice. Запись расшифровывай только по запросу в новый TXT.',
  tools: [{ name: 'speech.say', description: 'Озвучить текст в новый WAV.',
    args: { text: 'текст до 5000 символов', output: 'новый .wav', engine: 'sapi, piper или espeak (автовыбор)', voice: 'имя голоса SAPI, необязательно', rate: 'скорость SAPI от −10 до 10' },
    permissions: ['write', 'media'], run: speak },
    { name: 'speech.transcribe', description: 'Распознать речь в новый текстовый файл на компьютере.',
      args: { input: 'запись WAV, MP3 или FLAC', output: 'новый .txt', language: 'код языка, например ru, en, или auto. По умолчанию ru' },
      permissions: ['read', 'write', 'media'], async run(args, ctx) {
        const assigned = ctx.speechModels?.asr;
        if (!assigned) throw Error('Назначьте Whisper для распознавания речи в разделе моделей');
        return assigned(args, ctx);
      } }],
};

export const soundPlugin = {
  id: 'sound', name: 'Звуковые эффекты', category: 'Медиа', icon: 'audio-lines',
  description: 'Создание эффектов и фонового шума в WAV без внешних программ.',
  instructions: 'Для перехода используй whoosh, для удара hit, для уведомления ping.',
  tools: [{ name: 'sound.effect', description: 'Синтезировать звуковой эффект 44,1 кГц, моно.',
    args: { output: 'новый .wav', effect: 'whoosh, hit, laser, ping или noise', seconds: '0.05–30', volume: '0–1', startHz: '20–10000', endHz: '20–10000' },
    permissions: ['write', 'media'], async run(args, ctx) {
      const file = await destination(ctx, args.output, '.wav');
      return { output: args.output, bytes: await save(ctx, file, synth(args)) };
    } }],
};
