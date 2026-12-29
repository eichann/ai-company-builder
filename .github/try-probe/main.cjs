// One-off measurements in a real Electron (removed afterwards): what a session's webRequest can see and hold.
const { app, BrowserWindow, session } = require('electron')
const http = require('node:http')
const crypto = require('node:crypto')
const say = (...a) => console.log('[probe]', ...a)
const arrived = []
const PAGE = `<!DOCTYPE html><title>p</title><body><form id=f method=post enctype=multipart/form-data action=/form-multipart target=t><input name=a value=1><input type=file name=up id=up></form><form id=g method=post action=/form-urlencoded target=t><input name=password value=x></form><iframe name=t></iframe>`
const SW = `self.addEventListener('install',e=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(clients.claim()));self.onmessage=e=>fetch('/from-sw',{method:'POST',body:'sw'}).then(()=>e.source.postMessage('ok'),x=>e.source.postMessage(String(x)))`
const server = http.createServer((req, res) => {
  const chunks = []
  req.on('data', c => chunks.push(c)); req.on('end', () => {
    arrived.push(`${req.method} ${req.url} ${Buffer.concat(chunks).length}`)
    if (req.url === '/redirect') { res.writeHead(307, { location: '/redirected' }); return res.end() }
    res.setHeader('access-control-allow-origin', '*')
    res.setHeader('content-type', req.url.endsWith('.js') ? 'text/javascript' : 'text/html')
    res.end(req.url === '/sw.js' ? SW : req.url === '/w.js' ? `fetch('/from-worker',{method:'POST',body:'w'}).then(()=>postMessage('ok'),e=>postMessage(String(e)))` : PAGE)
  })
})
server.on('upgrade', (req, sock) => {
  arrived.push(`UPGRADE ${req.url}`)
  const k = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${k}\r\n\r\n`)
})
const port = 18555
const origin = `http://outside.test:${port}`
app.commandLine.appendSwitch('host-resolver-rules', `MAP outside.test 127.0.0.1`)
app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', origin)
if (process.env.PROBE_BLINK) app.commandLine.appendSwitch('disable-blink-features', process.env.PROBE_BLINK)

const seen = []
app.on('session-created', ses => {
  say('session-created', ses === undefined ? 'undefined' : 'ok')
  ses.webRequest.onBeforeRequest((d, cb) => {
    const up = d.uploadData?.map(u => u.blobUUID ? `blob` : u.file ? `file` : `bytes:${u.bytes?.length}`)
    seen.push(`${d.method} ${d.url.replace(origin, '')} ${d.resourceType} upload=${JSON.stringify(up)}`)
    setTimeout(() => cb({}), 30)
  })
})
const run = (win, code) => win.webContents.executeJavaScript(`Promise.race([(async()=>{${code}})(), new Promise(r=>setTimeout(()=>r('timeout'),5000))]).catch(e=>'threw '+e.message)`, true)
const step = async (win, name, code) => {
  const s = seen.length, a = arrived.length
  const out = await run(win, code)
  await new Promise(r => setTimeout(r, 500))
  say(name, '| page:', JSON.stringify(out), '| webRequest:', seen.slice(s).join(' ; ') || 'NOTHING', '| server:', arrived.slice(a).join(' ; ') || 'nothing')
}
void app.whenReady().then(async () => {
  await new Promise(r => server.listen(port, '127.0.0.1', r))
  say('default session hooked by event:', !!session.defaultSession)
  const before = session.fromPartition('probe'); say('after fromPartition returns')
  const win = new BrowserWindow({ show: false, webPreferences: { session: before, sandbox: true } })
  say('same wrapper', win.webContents.session === before, win.webContents.session.webRequest === before.webRequest)
  await win.loadURL(origin + '/')
  await step(win, 'empty post', `await fetch('/empty',{method:'POST'}); return 1`)
  await step(win, 'string post', `await fetch('/string',{method:'POST',body:'a=1'}); return 1`)
  await step(win, 'blob post', `await fetch('/blob',{method:'POST',body:new Blob(['hello'])}); return 1`)
  await step(win, 'formdata blob', `const f=new FormData(); f.append('a','1'); f.append('up',new Blob(['hello']),'x.txt'); await fetch('/fd',{method:'POST',body:f}); return 1`)
  await step(win, 'big blob', `await fetch('/bigblob',{method:'POST',body:new Blob([new Uint8Array(3e6)])}); return 1`)
  await step(win, 'stream post', `const s=new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('abc'));c.close()}}); await fetch('/stream',{method:'POST',body:s,duplex:'half'}); return 1`)
  win.webContents.debugger.attach('1.3')
  const dbg = win.webContents.debugger
  const fs = require('node:fs'), file = require('node:path').join(require('node:os').tmpdir(), 'probe-up.txt'); fs.writeFileSync(file, 'from a file')
  const { root } = await dbg.sendCommand('DOM.getDocument')
  const { nodeId } = await dbg.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: '#up' })
  await dbg.sendCommand('DOM.setFileInputFiles', { files: [file], nodeId })
  await step(win, 'form multipart with file', `document.getElementById('f').submit(); await new Promise(r=>setTimeout(r,800)); return 1`)
  await step(win, 'form urlencoded', `document.getElementById('g').submit(); await new Promise(r=>setTimeout(r,800)); return 1`)
  await step(win, 'xhr', `const x=new XMLHttpRequest(); x.open('POST','/xhr',false); x.send('x'); return x.status`)
  await step(win, 'beacon', `return navigator.sendBeacon('/beacon','b')`)
  await step(win, 'beacon blob', `return navigator.sendBeacon('/beaconblob',new Blob(['bb']))`)
  await step(win, 'keepalive', `await fetch('/keep',{method:'POST',body:'k',keepalive:true}); return 1`)
  await step(win, 'ping', `const a=document.createElement('a'); a.href='#x'; a.ping='/ping'; document.body.append(a); a.click(); return 1`)
  await step(win, '307', `await fetch('/redirect',{method:'POST',body:'r'}); return 1`)
  await step(win, 'worker', `return await new Promise(r=>{const w=new Worker('/w.js'); w.onmessage=e=>r(e.data)})`)
  await step(win, 'shared worker exists', `return typeof SharedWorker`)
  await step(win, 'service worker', `if(!navigator.serviceWorker) return 'no api'; await navigator.serviceWorker.register('/sw.js'); const reg=await navigator.serviceWorker.ready; return await new Promise(r=>{navigator.serviceWorker.onmessage=e=>r(e.data); reg.active.postMessage('go')})`)
  await step(win, 'websocket', `return await new Promise(r=>{const w=new WebSocket('ws://outside.test:${port}/ws'); w.onopen=()=>r('open'); w.onerror=()=>r('error')})`)
  say('apis', await run(win, `return [typeof WebTransport, typeof RTCPeerConnection, typeof navigator.serviceWorker, typeof WebSocketStream].join()`))
  say('apis in iframe', await run(win, `const f=document.createElement('iframe'); document.body.append(f); return [typeof f.contentWindow.RTCPeerConnection, typeof f.contentWindow.WebTransport].join()`))
  // What the hook sees when DevTools' interception rewrites a request, as the product does.
  await dbg.sendCommand('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
  let rewrite = {}
  dbg.on('message', (_e, m, p) => { if (m === 'Fetch.requestPaused') void dbg.sendCommand('Fetch.continueRequest', { requestId: p.requestId, ...rewrite }) })
  rewrite = { method: 'POST', postData: Buffer.from('rewritten').toString('base64') }
  await step(win, 'cdp GET rewritten to POST', `await fetch('/was-get'); return 1`)
  rewrite = { postData: Buffer.from('other body').toString('base64') }
  await step(win, 'cdp body rewritten', `await fetch('/body',{method:'POST',body:'shown'}); return 1`)
  rewrite = { url: origin + '/moved' }
  await step(win, 'cdp url rewritten', `await fetch('/orig',{method:'POST',body:'u'}); return 1`)
  app.exit(0)
}).catch(e => { say('failed', e.stack); app.exit(1) })
