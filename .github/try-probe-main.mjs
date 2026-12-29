import { app, BrowserWindow } from 'electron'
import * as all from 'electron'
import { execSync } from 'node:child_process'
const front = () => execSync('lsappinfo info -only name "$(lsappinfo front)"').toString().trim().split('=')[1]
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 600, height: 400 })
  await win.loadURL('data:text/html,hi')
  await new Promise(r => setTimeout(r, 2000))
  console.log('[probe]', process.env.MODE, 'patched seen by ESM:', BrowserWindow !== globalThis.__real, 'default:', all.default.BrowserWindow !== globalThis.__real, '| front:', front(), '| visible:', win.isVisible())
  app.exit(0)
})
