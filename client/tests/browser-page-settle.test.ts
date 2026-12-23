// The window's page settling after an operator's action (electron/features/browser/page-settle.ts): a window closed
// meanwhile ends the action as failed and never throws (the macOS CI on main, 2026-12-23: "Object has been destroyed").
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { settlePage, type SettlingPage } from '../electron/features/browser/page-settle'

/** A page like Electron's: once destroyed, every question but `isDestroyed` throws. */
function page(o: { loadingFor?: number } = {}) {
  let destroyed = false
  let loading = o.loadingFor ?? 0
  const alive = () => { if (destroyed) throw new TypeError('Object has been destroyed') }
  const p: SettlingPage & { destroy(): void } = {
    isDestroyed: () => destroyed,
    isLoading: () => { alive(); return loading-- > 0 },
    once: () => { alive() },
    removeListener: () => { alive() },
    destroy: () => { destroyed = true },
  }
  return p
}

const instant = async () => {}

test('a window closed during the first moment after an action: no throw, the action ends as failed', async () => {
  const p = page()
  const pause = async () => { p.destroy() }
  assert.equal(await settlePage(p, new AbortController().signal, true, { pause, settleMs: 1000 }), false)
})

test('a window closed while its page loads: no throw, failed', async () => {
  const p = page({ loadingFor: 100 })
  let pauses = 0
  const pause = async () => { if (++pauses === 3) p.destroy() }
  assert.equal(await settlePage(p, new AbortController().signal, false, { pause, settleMs: 60_000 }), false)
})

test('a window that stays: settled once its page stopped loading', async () => {
  const p = page({ loadingFor: 2 })
  assert.equal(await settlePage(p, new AbortController().signal, true, { pause: instant, settleMs: 60_000 }), true)
})
