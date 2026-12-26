// What every list harness starts with (./list.ts, ./sample-through.ts): Electron out of sight, the sites it may reach, and
// one result file, `<BROWSER_TEST_DIR>/result.json`.
import { app } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { startSites, type Sites } from './sites'

export const dir = process.env.BROWSER_TEST_DIR!
const [port, evilPort, udpPort] = (process.env.BROWSER_TEST_PORTS ?? '').split(',').map(Number)
// Never the app in front on the Mac it runs on.
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.commandLine.appendSwitch('host-rules', `MAP op.test 127.0.0.1:${port}`)
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setPath('userData', path.join(dir, 'userData'))
// Only this harness trusts its own certificate, for the test host only (production code never sets a certificate check).
const certificate = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const fingerprint = `sha256/${crypto.createHash('sha256').update(certificate.raw).digest('base64')}`
app.on('session-created', s => s.setCertificateVerifyProc((r, cb) => cb(r.hostname === 'op.test' && r.certificate.fingerprint === fingerprint ? 0 : -3)))

export const shell = createBrowserWindowShell({ show: false, log: { warn: line => { console.log(String(line)) } } })

/** `scenarios` one after another, each by its name in the result: what it says, or why it did not go through. */
export function runScenarios(scenarios: Readonly<Record<string, (sites: Sites) => Promise<unknown>>>): void {
  app.on('window-all-closed', () => {})
  app.whenReady().then(async () => {
    const sites = await startSites(dir, { site: port, evil: evilPort, udp: udpPort })
    const result: Record<string, unknown> = {}
    for (const [name, run] of Object.entries(scenarios)) {
      const from = Date.now()
      result[name] = await run(sites).catch((error: unknown) => ({ error: error instanceof Error ? error.stack : String(error) }))
      // Shown by the test when the harness does not finish.
      console.log(name, Date.now() - from, 'ms')
    }
    const file = path.join(dir, 'result.json')
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(result))
    fs.renameSync(`${file}.tmp`, file)
    app.exit(0)
  }).catch(error => { console.error(error); app.exit(1) })
}
