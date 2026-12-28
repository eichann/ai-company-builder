// The Electron side of browser-hands-electron.test.ts: the drag and the select and delete keys of
// electron/browser-window-input.ts on a made-up page, in a window shown as the operator's is (behind, without the keyboard),
// with an app menu that holds the keys an app's does. Its answer: `<HANDS_DIR>/result.json`.
import { app, BrowserWindow, clipboard, Menu } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { dragAt, insertText, pressAt, pressEditKey, type InputPage } from '../../electron/browser-window-input'
import { osAbilities } from '../../electron/os-abilities'
import { BROWSER_KEYS, isBrowserPlainKey, type BrowserEditKey } from '../../shared/browser-browse'

const dir = process.env.HANDS_DIR!
app.setPath('userData', path.join(dir, 'userData'))
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const finish = (value: unknown) => { fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(value)); app.exit(0) }

const PAGE = `<!doctype html><meta charset="utf-8"><style>body{margin:0}#f{position:absolute;left:10px;top:10px;width:300px;height:80px;font:20px/24px monospace;padding:0;border:0}
#d{position:absolute;left:350px;top:10px;width:60px;height:40px;background:#fcc}#t{position:absolute;left:500px;top:10px;width:120px;height:80px;background:#cfc}
#m{position:absolute;left:350px;top:160px;width:40px;height:40px;background:#ccf;user-select:none}</style>
<textarea id="f"></textarea><button id="b" style="position:absolute;left:10px;top:120px">押す</button><div id="d" draggable="true">札</div><div id="t">ここへ</div><div id="m">動く</div>
<script>
const log = []
let heard = 0
addEventListener('keydown', () => heard++)
const f = document.getElementById('f')
document.getElementById('d').addEventListener('dragstart', e => e.dataTransfer.setData('text/plain', '札'))
const t = document.getElementById('t')
t.addEventListener('dragover', e => e.preventDefault())
t.addEventListener('drop', e => { e.preventDefault(); log.push('drop ' + e.dataTransfer.getData('text/plain')) })
document.getElementById('m').addEventListener('mousedown', () => log.push('held'))
addEventListener('mouseup', e => log.push('up ' + e.clientX + ',' + e.clientY))
</script>`

async function main() {
  const menu: string[] = []
  const item = (accelerator: string) => ({ label: accelerator, accelerator, click: () => { menu.push(accelerator) } })
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'App', submenu: ['CommandOrControl+A', 'Backspace', 'Delete', 'Home', 'End', 'Shift+Left', 'Shift+Right', 'Shift+Up', 'Shift+Down', 'Shift+Home', 'Shift+End'].map(item) }]))
  const win = new BrowserWindow({ width: 900, height: 600, show: false, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } })
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PAGE))
  win.setAlwaysOnTop(true, 'normal', -1)
  win.showInactive()
  await wait(500)
  const dbg = win.webContents.debugger
  dbg.attach('1.3')
  const drags = new Set<(data: unknown) => void>()
  dbg.on('message', (_e, method, params) => { if (method === 'Input.dragIntercepted') for (const l of drags) l(params) })
  let stopped = false
  const page: InputPage = {
    still: () => !stopped, contents: win.webContents as never,
    debugger: { command: (m, p) => dbg.sendCommand(m, p).then(() => true, () => false), told: (_name, l) => { drags.add(l as never); return () => { drags.delete(l as never) } } },
  }
  const js = (code: string) => win.webContents.executeJavaScript(code) as Promise<unknown>
  const took = async () => { await wait(150); return js('log.splice(0)') as Promise<string[]> }
  /** The field holding `start` with the caret at `at`, the keys pressed, then X typed. */
  const text = async (start: string, at: number, keys: BrowserEditKey[], typed = 'X') => {
    await js(`f.value = ${JSON.stringify(start)}; f.focus(); f.setSelectionRange(${at}, ${at})`)
    for (const k of keys) { await pressEditKey(page, k, osAbilities().editsByCommand); await wait(60) }
    if (typed) await insertText(page, typed)
    await wait(60)
    return js('f.value')
  }
  // Only compared: what is on this computer's clipboard is neither written over nor kept.
  const copied = await clipboard.readText()
  const said: Record<string, unknown> = {}
  said.all = await text('one\ntwo', 7, ['Mod+A'])
  said.cleared = await text('one\ntwo', 7, ['Mod+A', 'Backspace'], '')
  said.back = await text('abc', 3, ['Backspace'], '')
  said.del = await text('abc', 0, ['Delete'], '')
  said.left = await text('abc', 3, ['Shift+ArrowLeft', 'Shift+ArrowLeft'])
  said.right = await text('abc', 0, ['Shift+ArrowRight', 'Shift+ArrowRight'])
  said.up = await text('ab\ncd', 5, ['Shift+ArrowUp'])
  said.down = await text('ab\ncd', 0, ['Shift+ArrowDown'])
  said.home = await text('one\ntwo', 7, ['Home'])
  said.end = await text('one\ntwo', 0, ['End'])
  said.toHome = await text('one\ntwo', 7, ['Shift+Home'])
  said.toEnd = await text('one\ntwo', 0, ['Shift+End'])

  // Where nothing on the page does anything with them: the page hears each, and none is handed on to the menu.
  const unhandled: number[] = []
  for (const focus of ['document.activeElement.blur()', "document.getElementById('b').focus()"]) {
    await js(`${focus}; heard = 0`)
    for (const k of BROWSER_KEYS) if (!isBrowserPlainKey(k)) await pressEditKey(page, k, osAbilities().editsByCommand)
    await wait(300)
    unhandled.push(await js('heard') as number)
  }
  said.unhandled = unhandled
  const open = async () => true
  await js(`f.value = 'abcdef'; f.blur()`); await took()
  said.select = [await dragAt(page, { x: 11, y: 22 }, { x: 200, y: 22 }, open), await js('f.value.slice(f.selectionStart, f.selectionEnd)')]
  await js('f.setSelectionRange(0, 0); f.blur()'); await took()
  said.slide = [await dragAt(page, { x: 370, y: 180 }, { x: 600, y: 300 }, open), await took()]
  said.carry = [await dragAt(page, { x: 380, y: 30 }, { x: 550, y: 50 }, open), await took()]
  said.shut = [await dragAt(page, { x: 380, y: 30 }, { x: 550, y: 50 }, async () => false), await took()]
  const cut = dragAt(page, { x: 370, y: 180 }, { x: 600, y: 300 }, open); setTimeout(() => { stopped = true }, 60)
  said.cut = [await cut, await took()]
  stopped = false
  pressAt(page, 370, 180); said.after = await took()
  // Zoomed (⌘+, kept per site): a drag's points are still the page's own.
  win.webContents.setZoomFactor(1.25)
  await wait(300); await took()
  said.zoomed = [await dragAt(page, { x: 370, y: 180 }, { x: 600, y: 300 }, open), await took(), await dragAt(page, { x: 380, y: 30 }, { x: 550, y: 50 }, open), await took()]
  win.webContents.setZoomFactor(1)
  said.app = { menu, focused: win.isFocused(), clipboardSame: await clipboard.readText() === copied }
  finish(said)
}
void app.whenReady().then(main).catch(error => finish({ error: String(error?.stack ?? error) }))
