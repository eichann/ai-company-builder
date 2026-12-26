// A site's window over the stand-in for Electron, for the tests that ask the shell's real code without a real window
// (browser-window-guards.test.ts, browser-window-gate.test.ts, browser-window-pages.test.ts).
import assert from 'node:assert/strict'
import { register } from 'node:module'
import type * as Fake from './electron'
import type { BrowserWorkHooks } from '../../shared/browser-frame-writes'
import type { BrowserWindowSpec } from '../../electron/features/browser/controller'

const FAKE = new URL('./electron.ts', import.meta.url).href
register(`data:text/javascript,${encodeURIComponent(`export const resolve = (s, c, next) => (s === 'electron' ? { url: ${JSON.stringify(FAKE)}, shortCircuit: true } : next(s, c))`)}`)
export const engine = await import(FAKE) as typeof Fake
export const { createBrowserWindowShell } = await import('../../electron/browser-window')

export const SITE = { host: 'op.test', level: 'all', assetHosts: [] } as unknown as BrowserWindowSpec['site']
const HELPER = { host: 'helper.test', pathPrefix: '/check/', frame: true, post: true }
const SIGN_IN = { host: 'idp.test', pathPrefixes: ['/'] }
let made = 0
/** A login no other test uses. */
export const newPartition = () => `acb-browser-t${++made}`

export const until = async (ok: () => boolean) => { for (let i = 0; i < 400 && !ok(); i++) await new Promise(r => setTimeout(r, 5)); assert.ok(ok(), 'it came') }
export async function opened(spec: Partial<BrowserWindowSpec> = {}, options: Parameters<typeof createBrowserWindowShell>[0] = {}) {
  const log: string[] = []
  const shell = createBrowserWindowShell({ show: false, log: { warn: (line: string) => { log.push(line) } }, ...options })
  const partition = spec.partition ?? newPartition()
  const window = shell.open({ partition, site: { ...SITE, loginHelpers: [HELPER], signIns: [SIGN_IN] } as BrowserWindowSpec['site'], openedBy: 'person', onClosed: () => {}, ...spec })
  const contents = window.webContents as unknown as Fake.FakeContents
  await until(() => contents.loads.length > 0)
  const ses = engine.sessions.get(partition)!
  const from = (more: Record<string, unknown> = {}) => ({ webContentsId: contents.id, webContents: contents, frame: contents.mainFrame, ...more })
  return { shell, window, contents, ses, partition, log, from, win: engine.BrowserWindow.made.find(w => w.webContents === contents)! }
}

/** The operator's use of the window, and the site's own second window asked for by a real press. */
export async function operated(work?: BrowserWorkHooks & { accountMarker?: string }, options: Parameters<typeof opened>[1] = {}, spec: Partial<BrowserWindowSpec> = {}) {
  const w = await opened(spec, options)
  assert.equal(await w.window.browse.enter(() => false, work), true, 'the operator has the window')
  const press = () => w.contents.emit('input-event', {}, { type: 'mouseDown' })
  const second = (url: string, asked: Record<string, unknown> = {}) => {
    press()
    const answer = w.contents.opens!({ url, referrer: '' })
    assert.equal(answer.action, 'allow')
    const own = new engine.FakeContents(w.ses)
    // Electron hands back what it was told to make the page with, and what the site asked for.
    assert.equal(answer.createWindow!({ ...asked, ...answer.overrideBrowserWindowOptions, webContents: own }), own)
    return { contents: own, win: engine.BrowserWindow.made.find(x => x.webContents === own)! }
  }
  return { ...w, press, second }
}
