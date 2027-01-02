import path from 'node:path'
import { lstat } from 'node:fs/promises'
import { animationOutput } from './diagnostics/animation-output.mjs'

// No imports or subprocesses. Only a fixed set of package names can enter a
// local prompt, never a user's path, executable name, or directory listing.
export async function pythonFeatures(executable) {
  if(!executable) return ''
  const root=path.join(path.dirname(executable),'Lib')
  const known=[['Pillow','site-packages/PIL'],['tkinter','tkinter'],['pygame','site-packages/pygame']]
  const names=[]
  for(const [name,folder] of known) {
    let dir=root,found=true
    for(const segment of ['',...folder.split('/')]) {
      dir=path.join(dir,segment)
      if(!await lstat(dir).then(s=>s.isDirectory()&&!s.isSymbolicLink(),()=>false)) {found=false;break}
    }
    if(found && await lstat(path.join(dir,'__init__.py')).then(s=>s.isFile(),()=>false)) names.push(name)
  }
  return names.length?'System Python packages detected by filename only: '+names.join(', ')+'. Confirm by running the script.':''
}

export function animationExport(text) {
  return /анимаци|\banimation\b/iu.test(text) &&
    /сохран\p{L}*\s+(?:готов\p{L}*\s+)?(?:анимац|гиф|видео|ролик)|(?:сохрани|сохранить|экспортир\p{L}*|save|export|render).{0,80}(?:\b(?:gif|mp4|mov|webm|apng|webp|animation|video)\b|видеофайл)|\.(?:gif|mp4|mov|webm|apng|webp)\b/iu.test(text)
}

// Narrow execution recovery for explicit Python deliverables. This is not a
// semantic completion verifier and never expands permissions or tool budgets.
export function pythonDeliverable(text) {
  return /^(?:(?:пожалуйста|please)[, ]+)?(?:создай|сделай|напиши|разработай|create|make|build|write|develop)(?=\s)/iu.test(text.trim()) &&
    /python|питон/iu.test(text) && /игр|программ|приложени|анимаци|скрипт|\b(?:game|program|app|animation|script)\b/iu.test(text) &&
    !/[?？]|только.*(?:код|пример|объясни)|не (?:создавай|сохраняй|запускай)|(?:напиши|создай|сделай) (?:мне )?(?:пошагов\p{L}+ )?(?:инструкцию|план|руководство|как )|\b(?:only|example|explain|tutorial|instructions|do not run|don['’]t run)\b/iu.test(text)
}

// Match the requested result, not phrases such as "open source" or a request
// to open a project folder. An explicit opt-out overrides any positive phrase.
function noOpening(text) {
  return /не\s+(?:(?:надо|нужно|следует)\s+)?(?:открыва|показыва|запуска|воспроизвод)|без\s+(?:предпросмотр|открытия|запуска)/iu.test(text) ||
    /\b(?:do not|don['’]t|never|no|without)\s+(?:(?:a|the|auto(?:matic(?:ally)?)?)\s+)?(?:open|launch|show|preview|play)/iu.test(text)
}

export function windowRequest(text) {
  return !animationExport(text) && !noOpening(text) && !/консоль|терминал|\b(?:console|terminal)\b/iu.test(text) &&
    /игр|приложени|оконн|интерфейс|\b(?:game|gui|window|app)\b/iu.test(text) &&
    (/(?:открой|покажи)\s+(?:мне\s+)?(?:окно|игру|приложение|е[её]|его|шахматы)(?!\p{L})/iu.test(text) ||
      /\b(?:open|launch|show)\s+(?:me\s+)?(?:the\s+)?(?:game|app|application|gui|window|it)\b(?!\s+(?:folder|directory|code|source)\b)/iu.test(text) ||
      /(?:и\s+открой|\band\s+(?:open|launch))\s*(?:$|[.!])/iu.test(text))
}

export function previewRequest(text) {
  return animationExport(text) && !noOpening(text) &&
    (/(?:открой|покажи|воспроизведи)\s+(?:мне\s+)?(?:е[её]|его|результат|анимацию|гиф(?:ку)?|видео|ролик|gif)(?!\p{L})/iu.test(text) ||
      /\b(?:open|preview|play|show)\s+(?:me\s+)?(?:the\s+)?(?:it|animation|gif|video|result|output)\b(?!\s+(?:folder|directory|code|source)\b)/iu.test(text) ||
      /(?:открой|\b(?:open|preview|play))\s+["«']?[^\s"»']+\.(?:gif|webp|apng|mov|mp4|webm|mkv|avi)\b/iu.test(text) ||
      /(?:и\s+открой|\band\s+(?:open|preview|play))\s*(?:$|[.!])/iu.test(text))
}

export function wantsVerticalMotion(text) {
  return /прыга|подпрыг|подскок|отскок|\b(?:bounc\w*|jump\w*|hopping)\b/iu.test(text) &&
    !/без\s+(?:под)?прыг|без\s+(?:прыж|отскок)|не\s+(?:долж\p{L}*\s+)?прыг|только вверх|\b(?:no|without|avoid|never)\s+(?:a\s+)?(?:bounc|jump)|\bup(?:ward)? only\b/iu.test(text)
}

// A GIF can confirm timing, but update rectangles are only a rough cue.
// Never infer that a particular object or scene was visually inspected.
export function animationConcern(text,media) {
  if(media?.format!=='gif')return
  const times=[...text.matchAll(/(?:^|[\s,])(?:на|длительностью|продолжительностью|for|lasting)\s+([1-9]\d{0,2}(?:[.,]\d{1,2})?)\s*(?:секунд\p{L}*|сек|с|seconds?|secs?|s)(?!\p{L})/giu)]
  if(times.length===1 && media.durationMs && !/на кадр|per frame|на кажд|для кажд|\beach\b/iu.test(text)) {
    const wanted=Number(times[0][1].replace(',','.'))*1000
    if(Math.abs(wanted-media.durationMs)>Math.max(100,wanted*.03))return {
      label:'Длительность GIF отличается от запрошенной',
      hint:'The GIF lasts '+media.durationMs+' ms. The user asked for '+wanted+' ms. Check frame count and delay in milliseconds.'
    }
  }
  const motion=media.motion
  if(motion && !motion.verticalReversal && wantsVerticalMotion(text))return {
    label:'По изменениям кадров GIF не удалось подтвердить подъём и спуск',
    hint:'GIF update regions show no clear vertical reversal. Longest frame '+motion.longestFrameMs+
      ' ms. Check the motion in your program. Keep the subject visible, rising and falling before contact. In Pillow, y increases downwards. Keep the shadow on the ground.'
  }
}

// An interactive REPL has no input channel in the agent terminal. Never
// guess the missing arguments or run a command on behalf of the model.
export function emptyPythonRun(call) {
  if(call?.tool!=='terminal.run' || typeof call.args?.command!=='string' ||
      !/(?:^|[\\/])(?:python(?:3(?:\.\d+)?)?|py)(?:\.exe)?$/i.test(call.args.command.trim()))return false
  const {args}=call.args
  return !Array.isArray(args) || !args.length || args.some(arg=>typeof arg!=='string') || !args[0].trim()
}

function relativeScript(root,sources) {
  if(sources.size!==1) return
  const [file]=sources
  const relative=path.relative(root,file).split(path.sep).join('/')
  if(relative.length<=260 && !/^(?:\.\.(?:\/|$)|-)|[\x00-\x1f]/.test(relative) && !path.isAbsolute(relative))return relative
}

// Observe ordinary tool receipts only. A successful interpreter probe, import,
// compilation or unrelated command is not evidence that the program ran.
export function pythonEvidence(text,root,tools=[]) {
  const render=animationExport(text)
  const gui=windowRequest(text)
  const requested=gui || /запусти|выполни|\b(?:run|execute)\b/iu.test(text) ||
    /\blaunch\b/iu.test(text) && !noOpening(text)
  const canRun=tools.some(t=>t.name==='terminal.run')
  const canOpen=tools.some(t=>t.name==='terminal.openPython')
  const sources=new Set(),existing=new Set(),exports=new Map()
  const guiFiles=new Map()
  const testRequested=gui && /проверь|протестируй|\b(?:test|verify|check)\b/iu.test(text) &&
    !/не\s+(?:проверяй|тестируй)|\b(?:no tests?|skip tests?|do not test)\b/iu.test(text)
  const key=name=>path.resolve(root,name)
  let ran=false,failed=false,attempted=false,openAttempted=false,opened=false,since,verified,tested
  const invalidate=()=>{
    ran=false
    opened=false
    since=verified=tested=undefined
    exports.clear()
  }
  return {
    async inspect(ctx,allowRead) {
      verified=undefined
      if(!ran || !exports.size || !Number.isSafeInteger(since)) return
      for(const name of [...exports.values()].slice(0,8)) {
        if(!allowRead()) return
        const media=await animationOutput(ctx,name,since,{motion:wantsVerticalMotion(text)})
        if(media && allowRead()) {
          verified=media
          return media
        }
      }
    },
    launchAdvice(call) {
      if(emptyPythonRun(call)) return 'The Python command has no argument list. Specify a JSON array with the saved relative entry path. Never start an interactive shell.'
      if(!gui || !canOpen || openAttempted || failed || !guiFiles.size || !call?.args)return ''
      const {command,args,path:name}=call.args
      if(call.tool==='terminal.run' && /^python3?(?:\.exe)?$/i.test(command) && Array.isArray(args) &&
          args.length===1 && typeof args[0]==='string' && guiFiles.has(key(args[0]))) {
        return 'This file opens an interactive window. A bare terminal.run would wait for it to close. Use terminal.openPython for the window. Reserve terminal.run for finite checks.'
      }
      if(testRequested && canRun && call.tool==='terminal.openPython' && typeof name==='string' &&
        guiFiles.get(key(name)) && tested!==key(name) && !attempted) {
        return 'The saved entry declares --self-test. Run that finite check with terminal.run before opening the window. Verify exit code and output.'
      }
      return ''
    },
    guiOnly(call) {
      const code=call?.args?.content
      // Only a draft for the first file. Never reject a requested GUI-only
      // program or suppress execution of user-provided files based on a guess.
      return render && !sources.size && call?.tool==='files.create' && /\.py$/i.test(call.args.path) &&
        typeof code==='string' && /(?:\.mainloop\s*\(|\bpygame\.display\.(?:flip|update)\s*\()/i.test(code) &&
        !/(?:\.(?:save|savefig|mimsave|imwrite|write_videofile|write_bytes)\s*\(|VideoWriter|ffmpeg|\.(?:gif|webp|mp4|apng|webm|mov)\b)/i.test(code)
    },
    next() {
      const file=relativeScript(root,sources)
      const example=file?' Required call shape: '+JSON.stringify({tool:'terminal.run',args:{command:'python',args:[file]}})+'.':''
      if(!render) {
        if(!sources.size) return ''
        if(gui && canOpen && !openAttempted && !failed) return 'Verify the program with a finite self-test if requested. Then use terminal.openPython with path to the saved GUI entry script. A test does not open the game. Do not start a second copy.'
        if(!gui && requested && canRun && !ran && !attempted && !failed) return 'Run the saved program with terminal.run using a project-relative script path. Inspect the exit code and output.'+example
        return ''
      }
      if(!sources.size) return 'Write a complete finite Python file exporter using files.create. It must SAVE an animated file. Unless another format is requested, use Pillow GIF with save_all=True, 40 ms per frame. Use a fresh opaque canvas per frame unless transparency is requested. Save beside the script, then exit without starting a viewer. Verify key positions and timing.'
      if(ran && !exports.size) return 'Now use files.list for the output directory to verify that the animation was saved.'
      if(!ran && !failed && canRun) return 'Run the saved script using terminal.run when permitted. Its timeout is for the whole render, not the animation duration.'+example
      if(ran && !verified && !failed) return 'A filename is not a verified animation. Check that the exported file has multiple changing frames. Check which images you append and save, then correct the program and run it again if needed. If the file cannot be verified, report that limitation.'
      const issue=animationConcern(text,verified)
      if(issue && !failed) return issue.hint+' Correct the saved Python source with code.edit, then render and verify again when permitted. Do not claim completion if unresolved.'
      if(verified) return 'Free Code verified an output file. Preview is handled by the app. Do not start a viewer or claim visual quality without reviewing it.'
      return ''
    },
    record({tool,args},unsuccessful,result) {
      failed ||= unsuccessful
      if(tool==='terminal.openPython') {
        openAttempted=true
        attempted=true
        if(!render && !unsuccessful && result?.started && result.windowVerified &&
          args.path===result.path && sources.has(key(args.path))) { opened=true;ran=true }
        return
      }
      if(tool==='terminal.run') {
        if(typeof args.command!=='string' || !/(?:^|[\\/])(?:python(?:3(?:\.\d+)?)?|py)(?:\.exe)?$/i.test(args.command) ||
          !Array.isArray(args.args) || !args.args.every(arg=>typeof arg==='string')) return
        const script=args.args.find(arg=>!/^-(?:[IBEsSuO]+|3(?:\.\d+)?|-)$/.test(arg))
        if(typeof script==='string' && !script.startsWith('-') && sources.has(key(script))) {
          attempted=true
          if(!opened) {
            invalidate()
            ran=!unsuccessful && result?.exitCode===0
            since=result?.startedAt
            if(ran && args.args.includes('--self-test'))tested=key(script)
          }
        }
        return
      }
      if(unsuccessful) return
      if(render && tool==='files.list' && Array.isArray(result)) {
        for(const name of result) if(typeof name==='string' && /\.(?:gif|mp4|mov|webm|webp|apng|avi|mkv)$/i.test(name)) {
          const file=key(path.join(args.path||'.',name))
          if(!ran)existing.add(file)
          else if(!existing.has(file))exports.set(file,path.relative(root,file).split(path.sep).join('/'))
        }
      }
      if(tool==='files.move' || tool==='files.trash') {
        const original=key(tool==='files.move'?args.from:args.path)
        if(exports.delete(original))verified=undefined
        guiFiles.delete(original)
        if(!sources.delete(original)) return
        if(tool==='files.move' && /\.py$/i.test(args.to)) sources.add(key(args.to))
        invalidate()
      }
      if((tool==='files.create' || tool==='code.edit') && /\.py$/i.test(args.path)) {
        invalidate()
        if(gui && tool==='files.create' && /(?:\.mainloop\s*\(|\bpygame\.display\.(?:flip|update)\s*\()/.test(args.content))
          guiFiles.set(key(args.path),/["']--self-test["']/.test(args.content))
        if((tool==='files.create'?args.content:args.after).trim()) sources.add(key(args.path))
        else sources.delete(key(args.path))
      }
    },
    retry(reply) {
      const missingRun=gui?canOpen && !openAttempted:canRun && !attempted && (requested || render)
      return (!sources.size || missingRun || (render && ran && !exports.size)) && !failed && !/[?？]|не установлен|недоступ|не могу|нет доступа|пришлите|уточните|missing|unavailable|cannot|please provide/iu.test(reply)
    },
    warning() {
      if(!sources.size) return 'Создание или изменение исходника .py не подтверждено'
      if((requested || render) && !ran) return 'Успешный запуск программы на Python не подтверждён'
      if(gui && !opened)return 'Открытие окна программы на Python не подтверждено'
      if(render && !verified)return 'Сохранение файла анимации после запуска не подтверждено'
      if(render)return animationConcern(text,verified)?.label
    }
  }
}
export const executionReminder='Implement the requested project in a .py file using the available file tools. A geometric preset or instructions alone cannot deliver Python source. Check the interpreter and dependencies before execution. Use the saved program and verify the requested result. If blocked, report the specific reason. Respect all original constraints and permissions.'

export function misplacedAction(reply,text,tools) {
  const task=text.trim().replace(/^(?:в окне|in (?:the )?window)\s+[«"“][^»"”\r\n]+[»"”][, :]*\s*/iu,'')
  if (!/^(?:(?:пожалуйста|please|сам|самостоятельно|сначала)[, ]+)*(?:найди|нажми|перетащи|перемести|открой|создай|сделай|запусти|find|click|drag|move|open|create|make|run)(?=\s)/iu.test(task)) return false
  const name=/\{\s*"tool"\s*:\s*"([\w.]+)"/.exec(reply)?.[1]
  return !!name && tools.some(t=>t.name===name)
}
