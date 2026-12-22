/**
 * The order 「ブラウザ操作」's 準備の1枚 tells things in (shared/core/browser-readiness.ts): one next thing only, the person's
 * own step (registering this PC) before anything an admin does, and the admin's PC check last — so an admin who opens the
 * PCs page to enable it has, by then, every other request of that person in front of them. The facts' agreement with the
 * write gate is tests/integration/browser-readiness.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { browserWriteReadiness, type BrowserReadinessFacts } from '../../../shared/core/browser-readiness'

const READY: BrowserReadinessFacts = { pc: 'enabled', companyOn: true, site: 'write', aiStopped: false, personWrites: true, skill: 'ok' }
const next = (f: Partial<BrowserReadinessFacts>) => {
  const r = browserWriteReadiness({ ...READY, ...f }, '2026-12-24T00:00:00.000Z')
  return r.ready ? 'ready' : `${r.next.condition}/${r.next.who}`
}

describe('the browser 準備の1枚 tells one next thing, in a fixed order', () => {
  it('nothing missing: ready, with when it was read', () => {
    expect(browserWriteReadiness(READY, '2026-12-24T00:00:00.000Z')).toEqual({ ready: true, checkedAt: '2026-12-24T00:00:00.000Z' })
    expect(next({ skill: null })).toBe('ready')
  })

  it('this PC unregistered or stopped comes before everything an admin does', () => {
    expect(next({ pc: 'none', companyOn: false, personWrites: false })).toBe('pc-not-registered/you')
    expect(next({ pc: 'revoked', site: 'none' })).toBe('pc-stopped/you')
  })

  it('the admin\'s check of this PC comes after every other missing thing', () => {
    expect(next({ pc: 'pending', personWrites: false })).toBe('person-read-only/admin')
    expect(next({ pc: 'pending', skill: 'not-approved' })).toBe('skill-not-approved/admin')
    expect(next({ pc: 'pending' })).toBe('pc-waiting/admin')
  })

  it('the company and the site before the person, the AI stop between them, the Skill after', () => {
    expect(next({ companyOn: false, site: 'read', personWrites: false })).toBe('company-off/admin')
    expect(next({ site: 'read', personWrites: false })).toBe('site-read-only/admin')
    expect(next({ aiStopped: true, personWrites: false, skill: 'not-found' })).toBe('ai-stopped/admin')
    expect(next({ personWrites: false, skill: 'ambiguous' })).toBe('person-read-only/admin')
    expect(next({ skill: 'unreadable' })).toBe('skill-unreadable/maker')
  })
})
