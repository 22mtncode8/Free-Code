import test from 'node:test'
import assert from 'node:assert/strict'
import { pythonDraftAdvice, pythonDraftBlocker } from '../src/diagnostics/python-draft.mjs'

const task='Сделай мне игру на Python для двух игроков. Проверь и открой игру.'
const create=(content,path='project/main.py')=>({tool:'files.create',args:{path,content}})
const board=[
  'import tkinter as tk',
  'root = tk.Tk()',
  'canvas = tk.Canvas(root, width=320, height=240)',
  'canvas.create_rectangle(1, 2, 30, 40)',
  'root.mainloop()'
].join('\n')
const resize='from PIL import Image, ImageTk\nsmall = photo.resize((80, 80), Image.ANTIALIAS)'

test('a static canvas for a playable game gets only a short fixed advisory',()=>{
  const call=create(board+'\n'+resize+'\n# private-source')
  const original=structuredClone(call)
  const note=pythonDraftAdvice(task+' private-task',call)
  assert.match(note,/input|controls/i)
  assert.match(note,/rules/i)
  assert.match(note,/--self-test/)
  assert.match(note,/Image\.Resampling\.LANCZOS/)
  assert.ok(note.length<430)
  assert.doesNotMatch(note,/private|project\/|photo|resize|[а-я]/iu)
  assert.deepEqual(call,original)
  const en=pythonDraftAdvice('Build a playable game in Python.',create(board))
  assert.match(en,/controls|input/i)
  assert.doesNotMatch(en,/test|Pillow/)
  assert.match(pythonDraftAdvice('Create a game and verify it.',create(board)),/--self-test/)
})

test('drawing, examples, tests, source-only, and non-interactive requests are left alone',()=>{
  for(const text of ['Создай игровое поле на Python.', 'Сделай заставку для игры.', 'Создай статичную картинку игры.',
    'Сделай игру на Python без ввода пользователя.', 'Напиши только код игры.',
    'Сделай демо игры на Python.', 'Напиши тесты игры.', 'Напиши тесты на игру.', 'Сделай картинку про игру.',
    'Create game art in Python.', 'Write tests for a game.', 'Create an illustration of a game.',
    'Create a game board.', 'Build a game with no interaction.', 'Make a game demo.',
    'Write a game tutorial.', 'Create a game, source only.', 'Draw a game screen.',
    'Create a Python animation.', 'Explain how to build a game.'])
    assert.equal(pythonDraftAdvice(text,create(board)),'',text)
  for(const file of ['tests/run.py','demo.py','render_test.py','test_ui.py','examples/ui.py','game.py.txt'])
    assert.equal(pythonDraftAdvice(task,create(board+'\n'+resize,file)),'',file)
})

test('real input, delegated logic and incomplete library files suppress static-game advice',()=>{
  for(const marker of ['canvas.bind("<Button-1>", click)','root.bind_all("<Key>", move)',
    'canvas.tag_bind("piece", "<Button-1>", click)', 'tk.Button(root, command=play)',
    'root.after(30, update)', 'keyboard = input()', 'from . import controller', 'import gameplay',
    'from local.logic import Game', 'import sys, controller', 'from tkinter import ttk\nimport tools',
    'from importlib import import_module', 'handler = __import__("game")'])
    assert.equal(pythonDraftAdvice(task,create(board+'\n'+marker)),'',marker)
  for(const snippet of ['root.mainloop()',board.replace('root.mainloop()',''),board.replace('import tkinter as tk','import something as tk')])
    assert.equal(pythonDraftAdvice(task,create(snippet)),'')
  assert.ok(pythonDraftAdvice(task,create(board+'\n# canvas.bind()\nlabel = "command=action"')))
})

test('Pillow advice requires an explicit Image import and a real unguarded legacy constant',()=>{
  const prompt='Создай приложение на Python для работы с фото.'
  assert.match(pythonDraftAdvice(prompt,create(resize)),/Image\.Resampling\.LANCZOS/)
  assert.match(pythonDraftAdvice(prompt,create(resize.replace('ANTIALIAS','CUBIC'))),/Image\.Resampling\.BICUBIC/)
  assert.match(pythonDraftAdvice(prompt,create(resize.replace('ANTIALIAS','LINEAR'))),/Image\.Resampling\.BILINEAR/)
  for(const source of ['photo.resize(shape, Image.ANTIALIAS)', 'from other import Image\nphoto.resize(shape, Image.ANTIALIAS)',
    'from PIL import ImageTk\nphoto.resize(shape, Image.ANTIALIAS)', 'from PIL import Image as Pic\nImage.ANTIALIAS',
    'from PIL import Image\n# Image.ANTIALIAS', 'from PIL import Image\ns = "Image.ANTIALIAS"',
    'from PIL import Image\ns = """\nImage.ANTIALIAS\n"""', 'from PIL import Image\nImage.ANTIALIAS = 1',
    'from PIL import Image\nx = Image.Resampling.LANCZOS if modern else Image.ANTIALIAS',
    'from PIL import Image\nif hasattr(Image, "ANTIALIAS"):\n    x = Image.ANTIALIAS'])
    assert.equal(pythonDraftAdvice(prompt,create(source)),'',source)
})

test('wrong actions and oversized input cannot trigger a draft correction',()=>{
  for(const call of [null,{}, {tool:'code.edit',args:create(board).args},create(null),
    create(board,'x.js'),create(board,'a'.repeat(2200)+'.py'),create(board+'\n'+' '.repeat(65536))])
    assert.equal(pythonDraftAdvice(task,call),'')
  assert.equal(pythonDraftAdvice(task+' '.repeat(8192),create(board)),'')
  assert.equal(pythonDraftAdvice(task,create(board+'\n'+'x'.repeat(1025))),'')
  assert.equal(pythonDraftAdvice(task,create('\n'.repeat(65536))),'')
  assert.equal(pythonDraftAdvice(null,create(board)),'')
})

const photo=[
  'import tkinter as tk',
  'from PIL import Image, ImageTk',
  'pic = Image.open("token.png")',
  'pic = pic.resize((50, 50), Image.Resampling.LANCZOS)',
  'icon = ImageTk.PhotoImage(pic)',
  'root = tk.Tk()',
  'def tile(x):',
  '    button = tk.Button(root, image=icon, command=lambda: print(f"Tile {x}"))',
  'root.mainloop()'
].join('\n')
test('print-only game, early PhotoImage and a broken Pillow import receive one correction',()=>{
  const first=create(photo.replace('Image.Resampling.LANCZOS','Image.ANTIALIAS'))
  const badImport=create(photo.replace('import Image, ImageTk','import Image, ImageTk, ImageResampling')
    .replace('Image.Resampling.LANCZOS','ImageResampling.LANCZOS'))
  for(const call of [first,badImport]) {
    const note=pythonDraftAdvice(task,call)
    assert.match(note,/controls|input/)
    assert.match(note,/--self-test/)
    assert.match(note,/Tk\(\).*before.*PhotoImage/)
    assert.match(note,/Image\.Resampling\.LANCZOS/)
    assert.ok(note.length<430)
  }
  assert.equal(pythonDraftBlocker(first),'tk-image-order')
  assert.equal(pythonDraftBlocker(badImport),'pillow-import')
  assert.match(pythonDraftAdvice(task,badImport),/ImageResampling/)
  assert.equal(pythonDraftBlocker(create(resize)),'')
  assert.equal(pythonDraftBlocker(create(board)),'')
})

test('do not assume order in callbacks, guarded imports, custom initialization or delegated input',()=>{
  const callback=photo.replace('icon =','def load():\n    icon =')
  for(const source of [
    callback,photo.replace('icon =','root = tk.Tk()\nicon ='),
    photo.replace('icon =','setup_ui()\nicon ='),photo.replace('icon =','import controller\nicon ='),
    photo.replace('PhotoImage(pic)','PhotoImage(pic, master=owner)'),
    photo.replace('icon =','tk.Frame()\nicon ='),
    'from PIL.Image import Resampling as ImageResampling\npixel = ImageResampling.LANCZOS',
    'try:\n    from PIL import ImageResampling\nexcept ImportError:\n    pass',
    '# from PIL import ImageResampling\nname = "from PIL import ImageResampling"'
  ]) {
    assert.equal(pythonDraftBlocker(create(source)),'',source)
    assert.doesNotMatch(pythonDraftAdvice(task,create(source)),/PhotoImage|ImageResampling/,source)
  }
  for(const handler of ['choose', 'lambda: choose(x)', 'lambda: print(choose(x))', 'lambda: (print(x), choose(x))',
    'lambda: print(f"{choose(x)}")']) {
    const source=callback.replace(/lambda: print\(.*\)\)/,handler+')')
    assert.doesNotMatch(pythonDraftAdvice(task,create(source)),/controls|input/,handler)
  }
  assert.equal(pythonDraftAdvice('Создай демо игры.',create(callback)),'')
})

test('a fresh flat frame appended while drawing on a different image gets an advisory only',()=>{
  const animation='Сделай анимацию на Python. Сохрани ролик.gif.'
  const source=[
    'from PIL import Image, ImageDraw',
    'image = Image.new("RGB", (w, h), "white")',
    'draw = ImageDraw.Draw(image)',
    'def render(x):',
    '    draw.point((x, 1))',
    'frames = []',
    'for i in range(40):',
    '    frame = Image.new("RGB", (w, h), "white")',
    '    render(i)',
    '    frames.append(frame)',
    'frames[0].save("out.gif", save_all=True, append_images=frames[1:], duration=40)'
  ].join('\n')
  assert.match(pythonDraftAdvice(animation,create(source)),/frame.*draw|draw.*frame/i)
  assert.equal(pythonDraftBlocker(create(source)),'')
  for(const variant of [
    source.replace('    render(i)','    draw = ImageDraw.Draw(frame)\n    render(i)'),
    source.replace('    render(i)','    render(i, frame)'),
    source.replace('    render(i)','    frame.paste(image)'),
    source.replace('append(frame)','append(image.copy())'),
    source.replace('frame = Image.new("RGB", (w, h), "white")','frame = Image.new("RGB", (w, h), (i, i, i))'),
    source.replace('    render(i)','    render(i)\n    frame = image.copy()')
  ]) assert.equal(pythonDraftAdvice(animation,create(variant)),'',variant)
  assert.equal(pythonDraftAdvice('Сделай обычную картинку на Python.',create(source)),'')
})

test('an offline export should not open a second viewer',()=>{
  const launch="subprocess.Popen(['start', OUTPUT_GIF], shell=True)"
  const script="import subprocess\nframes[0].save(OUTPUT_GIF, save_all=True)\n"
  const prompt='Создай анимацию на Python и сохрани GIF.'
  assert.match(pythonDraftAdvice(prompt,create(script+launch)),/preview/i)
  assert.equal(pythonDraftAdvice(task,create(script+launch)),'')
  assert.equal(pythonDraftAdvice(prompt,create(script+'# '+launch)),'')
  assert.equal(pythonDraftAdvice(prompt,create('"""\n'+launch+'\n"""\n'+script)),'')
  assert.match(pythonDraftAdvice(prompt,create('"""\nExport animation\n"""\n'+script+launch)),/preview/i)
  assert.equal(pythonDraftAdvice(prompt,create(script+"subprocess.Popen(['ffmpeg', OUTPUT_GIF])")),'')
  assert.equal(pythonDraftBlocker(create(script+launch)),'')
})

test('a passive grid of Tk image labels alone does not provide gameplay',()=>{
  const labels=[
    'import tkinter as tk','from PIL import Image, ImageTk','root=tk.Tk()',
    'for row in range(8):','    cell=tk.Label(root, image=photo)',
    '    cell.grid(row=row, column=0)','root.mainloop()'
  ].join('\n')
  assert.match(pythonDraftAdvice(task,create(labels)),/controls/)
  assert.equal(pythonDraftAdvice(task,create(labels.replace('root.mainloop()', "root.bind('<Button-1>', select)\nroot.mainloop()"))),'')
  assert.equal(pythonDraftAdvice('Создай на Python просмотр изображения.',create(labels)),'')
})

test('a single drawing context still targets the old image after reassignment',()=>{
  const prompt='Создай анимацию на Python. Сохрани GIF.'
  const blank="surface = Image.new('RGBA', (W, H), (255, 255, 255, 255))"
  const source=['from PIL import Image, ImageDraw',blank,'pen = ImageDraw.Draw(surface)',
    'def render(x):','    pen.point((x, 1))','frames = []','for i in range(60):',
    '    '+blank,'    render(i)','    frames.append(surface.copy())',
    'frames[0].save("result.gif", save_all=True, append_images=frames[1:])'].join('\n')
  assert.match(pythonDraftAdvice(prompt,create(source)),/ImageDraw\.Draw.*loop/)
  assert.equal(pythonDraftBlocker(create(source)),'')
  for(const fixed of [
    source.replace('    render(i)','    pen = ImageDraw.Draw(surface)\n    render(i)'),
    source.replace('    render(i)','    render(i, surface)'),
    source.replace('    render(i)','    surface.paste(tile)\n    render(i)'),
    source.replace('    '+blank,'    surface = Image.new("RGB", (W, H), (i, i, i))'),
    source.replace('    '+blank,'    surface = base.copy()'),
    source.replace('    '+blank,''),
    source.replace('    '+blank,'    pass\ndef unrelated():\n    '+blank),
    source.replace('    frames.append','def unrelated():\n    frames.append'),
    source.replace('append(surface.copy())','append(other.copy())')
  ]) assert.equal(pythonDraftAdvice(prompt,create(fixed)),'',fixed)
})

test('a lone Tk binding with a TODO and only a selection print is advisory',()=>{
  const source=board+[
    '',"root.bind('<Button-1>', self.handle)",'def handle(self, event):',
    '    col = event.x // 60','    row = event.y // 60','    if self.items[row][col] is not None:',
    '        print(f"Selected {self.items[row][col]}")','        # TODO: implement interaction'
  ].join('\n')
  assert.match(pythonDraftAdvice(task,create(source)),/controls/)
  assert.equal(pythonDraftBlocker(create(source)),'')
  for(const fixed of [
    source.replace('# TODO','self.play(row, col) # TODO'),
    source.replace('# TODO','self.selection = col # TODO'),
    source.replace('# TODO','self.items[row][col] = None # TODO'),
    source.replace('self.items[row][col]}','self.play(row, col)}'),
    source.replace('self.handle','self.other'),
    source.replace('# TODO','# note'),
    source+"\nroot.bind('<Key>', move)",source+'\nimport controller'
  ]) assert.equal(pythonDraftAdvice(task,create(fixed)),'',fixed)
  assert.equal(pythonDraftAdvice('Создай демо игры на Python.',create(source)),'')
})
