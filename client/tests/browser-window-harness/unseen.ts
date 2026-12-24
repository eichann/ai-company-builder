// Imported first by a harness that opens the app's real windows on a machine somebody is using: its windows are drawn
// see-through and let the mouse through, nothing takes the front, and no notice or dialog is ever shown (each is answered
// by its first button). A harness that is about the front itself cannot use it.
import { app, BrowserWindow, dialog } from 'electron'

if (process.platform === 'darwin') { app.setActivationPolicy('accessory'); app.dock?.hide() }
app.focus = () => {}
app.on('browser-window-created', (_e, win) => { win.setOpacity(0); win.setIgnoreMouseEvents(true) })
BrowserWindow.prototype.show = function () { this.showInactive() }
BrowserWindow.prototype.focus = () => {}
Object.assign(dialog, {
  showMessageBox: async () => ({ response: 0, checkboxChecked: false }), showMessageBoxSync: () => 0, showErrorBox: () => {},
  showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showOpenDialogSync: () => undefined,
  showSaveDialog: async () => ({ canceled: true, filePath: '' }), showSaveDialogSync: () => '', showCertificateTrustDialog: async () => {},
})
