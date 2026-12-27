// Runs main.ts against a made-up form on this computer: the same host name, sent to 127.0.0.1.
import { app, BrowserWindow } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'

const dir = process.env.FORM_TRIAL_DIR!
app.commandLine.appendSwitch('host-rules', `MAP * 127.0.0.1:${process.env.FORM_PORT}`)
const cert = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const print = `sha256/${crypto.createHash('sha256').update(cert.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(r.certificate.fingerprint === print ? 0 : -3)))
const got: string[] = []
https.createServer({ key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }, (req, res) => {
  let body = ''
  req.on('data', d => { body += d })
  req.on('end', () => {
    if (req.method === 'POST') got.push(body)
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...(req.url === '/forms/' ? { 'set-cookie': 'sid=1; Secure; Path=/' } : {}) })
    res.end(req.method === 'POST' ? '<p>回答を記録しました' : req.url?.includes('viewform')
      ? `<form method="post" action="/forms/d/e/abc123abc123abc123/formResponse"><input name="entry.1001"><input type="hidden" name="entry.1002_year" value="2027"><input type="hidden" name="partialResponse" value='[[null,"x"],1234567]'><button id="go">送信</button></form>${req.headers.cookie?.includes('sid') ? 'login' : 'none'}`
      : '<a id="out" href="/document/u/0/">文書</a><p>一覧')
  })
}).listen(Number(process.env.FORM_PORT), '127.0.0.1')
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
const press = async (w: BrowserWindow, id: string) => {
  const at = await w.webContents.executeJavaScript(`(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`) as [number, number]
  for (const type of ['mouseDown', 'mouseUp'] as const) w.webContents.sendInputEvent({ type, x: Math.round(at[0]), y: Math.round(at[1]), button: 'left', clickCount: 1 })
}
const end = (v: unknown) => { fs.writeFileSync(path.join(dir, 'check.json'), JSON.stringify(v)); app.exit(0) }
setTimeout(() => end({ error: 'timed out', got }), 80_000)
async function run() {
  await import('./main')
  await app.whenReady()
  while (!BrowserWindow.getAllWindows().length) await wait(100)
  const first = BrowserWindow.getAllWindows()[0]
  await wait(4000)
  await press(first, 'out')
  await wait(1500)
  const stayed = new URL(first.webContents.getURL()).pathname
  fs.writeFileSync(path.join(dir, 'form.txt'), 'https://docs.google.com/forms/d/e/abc123abc123abc123/viewform')
  await wait(9000)
  const held = BrowserWindow.getAllWindows().find(w => w !== first)
  if (!held) return end({ error: 'no second window', stayed })
  const login = await held.webContents.executeJavaScript('document.body.innerText') as string
  await held.webContents.executeJavaScript('document.querySelector("input").value = "見本商事"')
  await press(held, 'go')
  await wait(3000)
  const stopped = got.length
  fs.writeFileSync(path.join(dir, 'send-ok'), '')
  if (!held.isDestroyed()) await press(held, 'go')
  await wait(4000)
  end({ stayed, login, stopped, passed: got.length - stopped, page: held.isDestroyed() ? null : await held.webContents.executeJavaScript('document.body.innerText') })
}
void run().catch(e => end({ error: String(e), got }))
