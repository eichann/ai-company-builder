import { app } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const dir = process.env.BROWSER_TEST_DIR!
export const port = Number(process.env.BROWSER_TEST_PORT)
export const tls = { key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) }
export const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
export function prepare(hosts: string[]) {
  app.commandLine.appendSwitch('host-rules', hosts.map(h => `MAP ${h} 127.0.0.1:${port}`).join(', '))
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
  app.setPath('userData', path.join(dir, 'userData'))
  const fingerprint = `sha256/${crypto.createHash('sha256').update(new crypto.X509Certificate(tls.cert).raw).digest('base64')}`
  app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(hosts.includes(r.hostname) && r.certificate.fingerprint === fingerprint ? 0 : -3)))
  app.on('window-all-closed', () => {})
  setTimeout(() => { console.log('PROBE timeout'); app.exit(1) }, 200_000)
}
