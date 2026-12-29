// One-off check in a real Electron (removed after it ran): are the guards in place for the app's own ESM code?
import { app, BrowserWindow, dialog, session, shell } from 'electron'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

const root = process.env.ACB_TRY_ROOT
const say = (name, value) => console.log(`[smoke] ${name}: ${value}`)
const connect = (host, port) => new Promise(done => {
  const s = net.connect({ host, port })
  s.once('connect', () => { s.destroy(); done('connected') })
  s.once('error', e => done(e.message))
  s.setTimeout(8000, () => { s.destroy(); done('timeout') })
})
const tried = async fn => { try { return String(await fn()) } catch (e) { return `refused ${e.cause?.message ?? e.message}` } }

// Not a top-level await: `ready` waits for the main module to finish loading.
void app.whenReady().then(async () => {
say('userData', app.getPath('userData'))
say('home', app.getPath('home'))
say('documents', app.getPath('documents'))
say('protocol', app.setAsDefaultProtocolClient('ai-company-builder'))
say('save dialog patched', /tell\(\)/.test(dialog.showSaveDialog.toString()))
say('open dialog patched', /tell\(\)/.test(dialog.showOpenDialog.toString()))
await shell.openExternal('https://example.com/')
say('external', fs.readFileSync(path.join(root, 'logs', 'refused.log'), 'utf8').includes('not opened https://example.com/'))
say('tcp outside', await connect('example.com', 443))
say('tcp other local port', await connect('127.0.0.1', 3001))
say('fetch outside', await tried(async () => (await fetch('https://example.com/')).status))
const ses = session.fromPartition('smoke')
await ses.setProxy({ mode: 'pac_script', pacScript: `data:application/x-ns-proxy-autoconfig;base64,${Buffer.from('function FindProxyForURL(){return "DIRECT"}').toString('base64')}` })
say('site window session outside', await tried(async () => (await ses.fetch('https://example.com/')).status))
say('site window session ip', await tried(async () => (await ses.fetch('https://1.1.1.1/')).status))

const win = new BrowserWindow({ show: false })
await win.loadFile(path.join(root, 'app', 'client', 'index.html'))
await new Promise(r => setTimeout(r, 1500))
say('title', win.getTitle())
say('label', await win.webContents.executeJavaScript("getComputedStyle(document.body, '::after').content"))
app.exit(0)
}).catch(e => { say('failed', e.stack); app.exit(1) })
