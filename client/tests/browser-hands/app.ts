// The Electron side of browser-hands-electron.test.ts: every hand of electron/browser-window-input.ts on a made-up page in a
// window shown as the operator's is (behind, without the keyboard) and again as the front one, with an app menu that holds the
// keys an app's does. Its answer: `<HANDS_DIR>/result.json`.
import { app, BrowserWindow, clipboard, Menu } from 'electron'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { dragAt, hoverAt, insertText, pressAt, pressKey, pressKeys, turnWheel, type InputPage } from '../../electron/browser-window-input'

const dir = process.env.HANDS_DIR!
app.setPath('userData', path.join(dir, 'userData'))
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const finish = (value: unknown) => { fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(value)); app.exit(0) }

const PAGE = `<!doctype html><meta charset="utf-8"><style>body{margin:0}#f{position:absolute;left:10px;top:10px;width:300px;height:80px}#b{position:absolute;left:10px;top:110px;width:100px;height:30px}
#c{position:absolute;left:10px;top:160px}#d{position:absolute;left:350px;top:10px;width:60px;height:40px;background:#fcc}#t{position:absolute;left:500px;top:10px;width:120px;height:80px;background:#cfc}
#m{position:absolute;left:350px;top:160px;width:40px;height:40px;background:#ccf}</style>
<textarea id="f">いろは にほへ</textarea><button id="b">押す</button><canvas id="c" width="200" height="150" style="background:#eee"></canvas>
<div id="d" draggable="true">札</div><div id="t">ここへ</div><div id="m">動く</div>
<script>
const log = []
const f = document.getElementById('f')
for (const t of ['click', 'dblclick', 'contextmenu', 'mouseover']) document.addEventListener(t, e => log.push(t + ' ' + e.target.id + ' ' + e.isTrusted), true)
addEventListener('keydown', e => log.push('key ' + (e.metaKey ? 'Meta+' : '') + (e.ctrlKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + e.key + ' ' + e.isTrusted), true)
document.getElementById('c').addEventListener('wheel', e => log.push('wheel ' + Math.sign(e.deltaY) + ' ' + e.isTrusted))
document.getElementById('d').addEventListener('dragstart', e => { e.dataTransfer.setData('text/plain', '札'); log.push('dragstart') })
document.getElementById('d').addEventListener('dragend', () => log.push('dragend'))
const t = document.getElementById('t')
t.addEventListener('dragover', e => e.preventDefault())
t.addEventListener('drop', e => { e.preventDefault(); log.push('drop ' + e.dataTransfer.getData('text/plain')) })
let held = null
document.getElementById('m').addEventListener('mousedown', e => { held = [e.clientX, e.clientY]; log.push('held') })
addEventListener('mouseup', e => { log.push('up ' + e.clientX + ',' + e.clientY); held = null })
</script>`

async function main() {
  const menuSaid: string[] = []
  const item = (accelerator: string) => ({ label: accelerator, accelerator, click: () => { menuSaid.push(accelerator) } })
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'App', submenu: ['Command+Q', 'Command+H', 'Command+,'].map(item) },
    { label: 'File', submenu: ['Command+N', 'Command+W', 'Command+M', 'Command+S', 'Command+P', 'Command+R', 'Command+F'].map(item) },
    { label: 'Edit', submenu: ['Command+A', 'Command+Z', 'Command+Shift+Z', 'Command+B', 'Command+Alt+I'].map(item) },
  ]))
  const quits: string[] = []
  app.on('before-quit', e => { e.preventDefault(); quits.push('quit') })
  app.on('window-all-closed', () => quits.push('all-closed'))
  const other = new BrowserWindow({ width: 400, height: 300, title: 'the app' })
  await other.loadURL('data:text/html,<input id=i autofocus>')

  const passes: Record<string, unknown> = {}
  for (const place of ['behind', 'front'] as const) {
    menuSaid.length = 0
    const win = new BrowserWindow({ width: 900, height: 600, show: false, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } })
    win.on('close', () => quits.push('window-closed'))
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PAGE))
    if (place === 'behind') { win.setAlwaysOnTop(true, 'normal', -1); win.showInactive() } else { win.show(); win.focus() }
    await wait(500)
    const dbg = win.webContents.debugger
    dbg.attach('1.3')
    const drags = new Set<(data: unknown) => void>()
    dbg.on('message', (_e, method, params) => { if (method === 'Input.dragIntercepted') for (const l of drags) l(params as never) })
    let stopped = false
    const page: InputPage = {
      still: () => !stopped, contents: win.webContents as never,
      debugger: { command: (m, p) => dbg.sendCommand(m, p).then(() => true, () => false), told: (_name, l) => { drags.add(l as never); return () => { drags.delete(l as never) } } },
    }
    const js = (code: string) => win.webContents.executeJavaScript(code) as Promise<unknown>
    const took = async () => { await wait(150); return js('log.splice(0)') as Promise<string[]> }
    const text = async (keys: Array<() => unknown>, start = 'いろは にほへ') => {
      await js(`f.value = ${JSON.stringify(start)}; f.focus(); f.setSelectionRange(f.value.length, f.value.length)`)
      for (const k of keys) { await k(); await wait(60) }
      await js('log.length = 0')
      return js('f.value')
    }
    const keys = (name: string) => () => { const p = name.split('+'), key = p.pop()!; return pressKeys(page, { mod: p.includes('Mod'), alt: p.includes('Alt'), shift: p.includes('Shift'), key }) }
    const said: Record<string, unknown> = {}
    await took()
    pressAt(page, 40, 120); said.click = await took()
    pressAt(page, 40, 120, { times: 2 }); said.twice = await took()
    pressAt(page, 40, 120, { button: 'right' }); said.right = await took()
    hoverAt(page, 380, 30); said.hover = await took()
    turnWheel(page, { x: 100, y: 200, by: 120 }); said.wheel = await took()
    said.dragOwn = [await dragAt(page, { x: 370, y: 180 }, { x: 600, y: 300 }), await took()]
    said.dragPage = [await dragAt(page, { x: 380, y: 30 }, { x: 550, y: 50 }), await took()]
    const cut = dragAt(page, { x: 370, y: 180 }, { x: 600, y: 300 }); setTimeout(() => { stopped = true }, 60)
    said.dragStopped = [await cut, await took()]
    stopped = false
    const cutPage = dragAt(page, { x: 380, y: 30 }, { x: 550, y: 50 }); drags.add(() => { stopped = true })
    said.dragPageStopped = [await cutPage, await took()]
    stopped = false
    pressAt(page, 40, 120); said.clickAfterDrags = await took()

    const X = () => insertText(page, 'X')
    said.text = {
      all: await text([keys('Mod+A'), X]), undo: await text([X, keys('Mod+Z')]), shiftLeft: await text([keys('Shift+ArrowLeft'), keys('Shift+ArrowLeft'), X]),
      lineStart: await text([keys('Mod+ArrowLeft'), X]), lineAll: await text([keys('Mod+Shift+ArrowLeft'), X]), word: await text([keys('Alt+ArrowLeft'), X], 'one two'),
      wordGone: await text([keys('Alt+Backspace')], 'one two'), lineGone: await text([keys('Mod+Backspace')], 'one two'),
      back: await text([() => pressKey(page, 'Backspace')], 'abc'), del: await text([() => pressKey(page, 'ArrowLeft'), () => pressKey(page, 'Delete')], 'abc'),
      space: await text([() => pressKey(page, 'Space')], 'abc'), home: await text([() => pressKey(page, 'Home'), X], 'abc'), enter: await text([() => pressKey(page, 'Enter'), X], 'abc'),
      newline: await text([keys('Shift+Enter'), X], 'abc'), two: await text([() => insertText(page, '一\n二')], ''),
    }
    clipboard.writeText('本人の物')
    const heard: Record<string, unknown> = {}
    for (const name of ['Mod+Q', 'Mod+W', 'Mod+H', 'Mod+M', 'Mod+N', 'Mod+S', 'Mod+P', 'Mod+R', 'Mod+F', 'Mod+B', 'Mod+Shift+Z', 'Mod+Alt+I', 'Mod+Tab', 'Mod+Space', 'Mod+Shift+3', 'Alt+Tab', 'Mod+ArrowDown', 'Mod+Enter']) {
      await js('f.focus()')
      await keys(name)()
      heard[name] = await took()
    }
    said.heard = heard
    said.app = { menu: [...menuSaid], quits: [...quits], visible: !win.isDestroyed() && win.isVisible(), minimized: win.isMinimized(), focused: win.isFocused(), otherVisible: other.isVisible(), clipboard: await clipboard.readText(), windows: BrowserWindow.getAllWindows().length }
    // The other way in: what the menu would hear of a key that is not kept to the page (that this test can see it at all).
    menuSaid.length = 0
    if (place === 'front') {
      for (const script of ['tell application "System Events" to keystroke "n" using command down']) await new Promise<void>(resolve => execFile('osascript', ['-e', script], { timeout: 15_000 }, (error, _out, err) => { said.controlSaid = error ? String(err || error).slice(0, 200) : 'ok'; resolve() }))
    }
    await wait(500)
    said.control = [...menuSaid]
    passes[place] = said
    win.destroy()
  }
  finish(passes)
}
void app.whenReady().then(main).catch(error => finish({ error: String(error?.stack ?? error) }))
