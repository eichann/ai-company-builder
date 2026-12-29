// Measurement: what a script in an opaque frame gets to the site's server while the window is in the AI's mode.
import { app } from 'electron'
import https from 'node:https'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { browserPartition } from '../../electron/features/browser/controller'
import { port, prepare, tls, wait } from './common'

prepare(['op.test'])
process.on('uncaughtException', error => { console.log('PROBE network uncaught', error.stack); app.exit(1) })
console.log('PROBE network start')
const hits: string[] = []
const attempts = (t: string) => `<form id="s" method="post" action="https://op.test/p/${t}-form-self"></form><script>
const u = n => 'https://op.test/p/${t}-' + n
fetch(u('fetch-get'), { mode: 'no-cors' }).catch(() => {})
fetch(u('fetch-post'), { method: 'POST', mode: 'no-cors', body: 'x' }).catch(() => {})
fetch(u('keepalive'), { method: 'POST', mode: 'no-cors', body: 'x', keepalive: true }).catch(() => {})
try { const x = new XMLHttpRequest(); x.open('POST', u('xhr')); x.send('x') } catch {}
try { navigator.sendBeacon(u('beacon'), 'x') } catch {}
try { new WebSocket('wss://op.test/p/${t}-ws') } catch {}
new Image().src = u('img')
try { const w = new Worker(URL.createObjectURL(new Blob(["fetch('https://op.test/p/${t}-worker-post',{method:'POST',mode:'no-cors',body:'x'}).catch(()=>{});fetch('https://op.test/p/${t}-worker-get',{mode:'no-cors'}).catch(()=>{});postMessage(1)"]))); w.onmessage = () => { new Image().src = 'https://op.test/p/${t}-worker-ran-marker' } } catch {}
setTimeout(() => { try { document.getElementById('s').submit() } catch {} }, 500)
</script>`
const top = (how: string) => how === 'form'
  ? `<form id="t" method="post" target="_top" action="https://op.test/p/top-form"></form><script>setTimeout(() => document.getElementById('t').submit(), 100)</script>`
  : `<script>setTimeout(() => { try { top.location = 'https://op.test/p/top-location' } catch {} }, 100)</script>`

https.createServer(tls, (req, res) => {
  if (String(req.url).startsWith('/p/')) hits.push(`${req.method} ${req.url}`)
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'access-control-allow-origin': '*' })
  res.end('<!doctype html><meta charset="utf-8"><title>probe</title><p>page</p>')
}).on('upgrade', (req, socket) => { hits.push(`UPGRADE ${req.url}`); socket.destroy() }).listen(port, '127.0.0.1')

app.whenReady().then(async () => {
  const shell = createBrowserWindowShell({ show: false, log: { warn: line => console.log(String(line)) } })
  const win = shell.open({ partition: browserPartition('user-1', 'company-1', 'op.test'), site: { host: 'op.test', level: 'write', assetHosts: [] }, onClosed: () => {} })
  await wait(3000)
  const page = win.webContents
  const add = (sandbox: string, html: string) => page.executeJavaScript(`{ const f = document.createElement('iframe'); f.setAttribute('sandbox', ${JSON.stringify(sandbox)}); f.srcdoc = ${JSON.stringify(html).replace(/</g, '\\u003c')}; document.body.appendChild(f) } 1`, true)
  const run = async (name: string, sandbox: string, html: string) => {
    console.log('PROBE network entering', name)
    console.log('PROBE network entered', name, await win.browse.enter(() => false))
    hits.length = 0
    await add(sandbox, html)
    await wait(3000)
    console.log('PROBE network', name, JSON.stringify({ clean: win.browse.pageClean(), url: page.getURL(), hits }))
    await win.browse.leave()
    await page.loadURL('https://op.test/').catch(() => {})
    await wait(500)
  }
  const all = 'allow-scripts allow-forms allow-popups allow-top-navigation'
  await run('opaque frame', all, attempts('a'))
  await run('nested opaque frame', all, `<iframe sandbox="${all}" srcdoc="${attempts('n').replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe>`)
  await run('top form', all, top('form'))
  await run('top location', all, top('location'))
  app.exit(0)
}).catch(error => { console.log('PROBE error', error instanceof Error ? error.stack : String(error)); app.exit(1) })
