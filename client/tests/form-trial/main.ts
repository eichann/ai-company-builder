import { app, BrowserWindow } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const here = process.env.FORM_TRIAL_DIR!
const client = process.env.FORM_TRIAL_CLIENT!
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-form-trial-'))
app.setPath('userData', temp)
const HOST = 'docs.google.com'
const START = '/forms/'
const say = (line: string) => fs.appendFileSync(path.join(here, 'result.txt'), `${new Date().toISOString()} ${line}\n`)
const place = (u: string) => { try { const x = new URL(u); return x.hostname + x.pathname.split('/').map(s => (/\d|.{16}/.test(s) ? '{番号}' : s)).join('/') + (x.search ? '?…' : '') } catch { return '?' } }
const kind = (v: string) => (v === '' ? '空' : /^-?\d+$/.test(v) ? `数字${v.length}桁` : /^[[{]/.test(v) ? `まとまり ${v.replace(/"(?:[^"\\]|\\.)*"/g, '"…"').replace(/-?\d{3,}/g, '#').slice(0, 300)}` : `文字${[...v].length}字`)
function shape(body: string | undefined) {
  if (body === undefined) return ['中身を読めなかった']
  const at = new URLSearchParams(body)
  const names = [...at.keys()]
  return names.length === 1 && at.get(names[0]) === '' ? [`フォームの形ではない（${body.length}字、先頭 ${kind(body)}）`] : names.map((n, i) => `${n.slice(0, 80)} = ${kind([...at.values()][i])}`)
}
const parts = ['www.gstatic.com', 'ssl.gstatic.com', 'fonts.gstatic.com', 'fonts.googleapis.com', 'lh3.googleusercontent.com', 'lh4.googleusercontent.com', 'lh5.googleusercontent.com', 'lh6.googleusercontent.com', 'apis.google.com']
const site = {
  host: HOST, level: 'write' as const, within: [START], assetHosts: parts, scriptHosts: ['www.gstatic.com', 'ssl.gstatic.com', 'apis.google.com'],
  loginHelpers: [], signIns: [{ host: 'accounts.google.com', pathPrefixes: ['/'] }],
}

void app.whenReady().then(async () => {
  const { createBrowserWindowShell } = await import(path.join(client, 'electron/browser-window.ts')) as typeof import('../../electron/browser-window')
  const shell = createBrowserWindowShell({
    log: { warn: (...a: unknown[]) => say(`窓の守り：${a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`) },
    askSend: async (_w, about) => {
      const goes = fs.existsSync(path.join(here, 'send-ok'))
      say(`送ろうとした：押した言葉「${about.pressed ?? 'なし'}」、${about.nth}つ目 → ${goes ? '通した' : '止めた'}`)
      return goes
    },
  })
  const watch = (name: string, w: { webContents: Electron.WebContents }) => {
    w.webContents.on('did-navigate', (_e, u, status) => say(`${name}：${place(u)} (${status})`))
    w.webContents.on('did-navigate-in-page', (_e, u, main) => { if (main) say(`${name}：画面の中で ${place(u)}`) })
  }
  const blocked = (found: unknown) => say(`足りない読み込み先：${JSON.stringify(found)}`)
  const first = shell.open({ partition: 'form-trial', site, openedBy: 'person', onClosed: () => say('1つ目の窓を閉じた'), onBlocked: blocked } as never) as unknown as { webContents: Electron.WebContents }
  watch('ログインの窓', first)
  say('1つ目の窓を開いた')
  let opening = false
  setInterval(() => {
    const file = path.join(here, 'form.txt')
    if (opening || !fs.existsSync(file)) return
    const url = fs.readFileSync(file, 'utf8').trim()
    fs.rmSync(file)
    if (!url.startsWith(`https://${HOST}${START}`)) { say('フォームのアドレスが範囲の外。開かない'); return }
    opening = true
    const held = shell.open({ partition: `form-trial-held-${Date.now()}`, site, openedBy: 'person', loginFrom: 'form-trial', onClosed: () => { opening = false; say('送らない窓を閉じた') }, onBlocked: blocked } as never) as unknown as { webContents: Electron.WebContents; record: { start(o: unknown): Promise<boolean> } }
    watch('送らない窓', held)
    void held.record.start({
      observe: (o: { kind: string; method?: string; url?: string; stopped?: boolean; body?: string }) => {
        if (o.kind !== 'held') return
        say(`${o.stopped ? '止めた' : '通した'}：${o.method} ${place(o.url!)}\n    ${shape(o.body).join('\n    ')}`)
      },
      ended: (why: string) => say(`送らない窓が終わった：${why}`),
      socketRefused: () => say('つなぎっぱなしの通信を断った'),
    }).then(async ok => {
      say(ok ? '送らない窓：止める確かめが済み、開いた' : '送らない窓：始められなかった')
      if (ok) await held.webContents.loadURL(url).catch((e: Error) => say(`フォームを開けなかった：${e.message.slice(0, 60)}`))
    })
  }, 500)
})
app.on('window-all-closed', () => app.quit())
app.on('quit', () => { try { fs.rmSync(temp, { recursive: true, force: true }) } catch { /* 消えなければ OS が消す */ } say(`終了。窓は ${BrowserWindow.getAllWindows().length} つ`) })
