const { app, BrowserWindow } = require('electron')
const { execSync } = require('node:child_process')
const front = () => execSync('lsappinfo info -only name "$(lsappinfo front)"').toString().trim().split('=')[1]
const mode = process.env.MODE
if (mode === 'accessory-hidden') app.setActivationPolicy('accessory')
const wait = ms => new Promise(r => setTimeout(r, ms))
app.whenReady().then(async () => {
  await wait(1500)
  const atReady = front()
  let win
  if (mode !== 'nowindow') {
    win = new BrowserWindow({ width: 600, height: 400, show: false })
    await win.loadURL('data:text/html,<input autofocus>')
    win.showInactive()
  }
  await wait(1500)
  const shown = front()
  app.setActivationPolicy('regular')
  await wait(1500)
  const shot = win ? !(await win.webContents.capturePage()).isEmpty() : '-'
  console.log('[probe]', mode, 'at ready:', atReady, '| after showInactive:', shown, '| after regular:', front(), '| shot:', shot)
  app.exit(0)
})
