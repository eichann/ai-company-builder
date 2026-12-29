const { app, BrowserWindow } = require('electron')
const { execSync } = require('node:child_process')
const front = () => execSync('lsappinfo info -only name "$(lsappinfo front)"').toString().trim().split('=')[1]
const mode = process.env.MODE
if (mode !== 'none') app.setActivationPolicy(mode.split(':')[0])
if (mode.includes(':ready')) app.on('will-finish-launching', () => app.setActivationPolicy(mode.split(':')[0]))
app.whenReady().then(async () => {
  if (mode.includes(':ready')) app.setActivationPolicy(mode.split(':')[0])
  const win = new BrowserWindow({ width: 600, height: 400 })
  await win.loadURL('data:text/html,<input autofocus>')
  await new Promise(r => setTimeout(r, 2000))
  const early = front()
  app.setActivationPolicy('regular')
  await new Promise(r => setTimeout(r, 2000))
  const image = await win.webContents.capturePage()
  console.log('[probe]', mode, 'front while quiet:', early, '| after regular:', front(), '| visible:', win.isVisible(), '| shot:', !image.isEmpty())
  app.exit(0)
})
