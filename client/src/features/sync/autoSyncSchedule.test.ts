import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  EMPTY_AUTO_SYNC_STATE,
  RETRY_AFTER_SKIP_MS,
  afterReceive,
  afterSync,
  dueAt,
  needsMemberAfter,
  nextSlotAfter,
  recordRun,
  runDueNow,
  syncButtonTitle,
  syncWaitsForMember,
  type AutoSyncState,
} from './autoSyncSchedule'
import type { ReceiveWait } from '../../../shared/auto-sync'
import { DEFAULT_AUTO_SYNC_SETTINGS, normalizeAutoSyncSettings, type AutoSyncSettings } from '../../shared/lib/autoSyncSettings'

const MIN = 60_000
const at = (day: number, h: number, m = 0) => new Date(2026, 9, day, h, m).getTime()
const settings = (patch: { receive?: Partial<AutoSyncSettings['receive']>; send?: Partial<AutoSyncSettings['send']> } = {}): AutoSyncSettings => ({
  receive: { ...DEFAULT_AUTO_SYNC_SETTINGS.receive, ...patch.receive },
  send: { ...DEFAULT_AUTO_SYNC_SETTINGS.send, ...patch.send },
})
const state = (patch: Partial<AutoSyncState> = {}): AutoSyncState => ({ ...EMPTY_AUTO_SYNC_STATE, ...patch })

test('the owner-approved defaults: receive on every 15 minutes, send off (12:00 and 18:00 when turned on)', () => {
  const d = normalizeAutoSyncSettings(null)
  assert.deepEqual(d.receive, { enabled: true, intervalMinutes: 15 })
  assert.equal(d.send.enabled, false)
  assert.deepEqual(d.send.times, ['12:00', '18:00'])
  assert.deepEqual(normalizeAutoSyncSettings({ receive: { intervalMinutes: 7 }, send: { times: ['25:00', 'x'] } }), d, 'unknown values fall back to the defaults')
})

test('receiving runs at the start, then every interval after its last run', () => {
  const s = settings()
  const open = at(30, 9)
  assert.equal(runDueNow(s, state(), open, open), 'receive')
  const after = recordRun(state(), 'receive', 'ran', open)
  assert.equal(runDueNow(s, after, open + 14 * MIN, open), null)
  assert.equal(runDueNow(s, after, open + 15 * MIN, open), 'receive')
})

test('turned off means never', () => {
  const s = settings({ receive: { enabled: false } })
  assert.equal(runDueNow(s, state(), at(30, 12), at(30, 9)), null)
  assert.equal(dueAt('send', s, state(), at(30, 9)), null)
})

test('runs missed while the app was closed come due once, never one per missed slot or interval', () => {
  const s = settings({ send: { enabled: true, mode: 'times', enabledAt: at(27, 8) } })
  let st = state({ send: { lastRunAt: at(27, 18), lastSkipAt: null }, receive: { lastRunAt: at(27, 18), lastSkipAt: null } })
  const open = at(30, 13) // three days and five 12:00 / 18:00 slots later
  assert.equal(runDueNow(s, st, open, open), 'send')
  st = recordRun(st, 'send', 'ran', open)
  assert.equal(runDueNow(s, st, open + MIN, open), null, 'no burst after the catch-up')
  assert.equal(dueAt('send', s, st, open), at(30, 18), 'the next run is the next slot')
})

test('sending at times never catches up on slots before it was turned on', () => {
  const s = settings({ send: { enabled: true, mode: 'times', enabledAt: at(30, 13) } })
  assert.equal(dueAt('send', s, state(), at(30, 13)), at(30, 18))
  assert.equal(runDueNow(settings({ receive: { enabled: false }, send: { enabled: true, enabledAt: at(30, 13) } }), state(), at(30, 13, 30), at(30, 13)), null)
})

test('sending every N minutes counts from its last run (or from when it was turned on)', () => {
  const s = settings({ send: { enabled: true, mode: 'interval', intervalMinutes: 30, enabledAt: at(30, 9) } })
  assert.equal(dueAt('send', s, state(), at(30, 9)), at(30, 9, 30))
  assert.equal(dueAt('send', s, state({ send: { lastRunAt: at(30, 10), lastSkipAt: null } }), at(30, 9)), at(30, 10, 30))
})

test('time slots: the next one after a moment, across midnight', () => {
  assert.equal(nextSlotAfter(['12:00', '18:00'], at(30, 12)), at(30, 18), 'strictly after')
  assert.equal(nextSlotAfter(['12:00', '18:00'], at(30, 19)), at(31, 12))
  assert.equal(nextSlotAfter([], at(30, 19)), null)
})

test('a skipped run waits before trying again, then runs; a send also counts as a receive', () => {
  const s = settings()
  const open = at(30, 9)
  const skipped = recordRun(state(), 'receive', 'skipped', open)
  assert.equal(runDueNow(s, skipped, open + RETRY_AFTER_SKIP_MS - 1, open), null)
  assert.equal(runDueNow(s, skipped, open + RETRY_AFTER_SKIP_MS, open), 'receive')
  const sent = recordRun(state(), 'send', 'ran', open)
  assert.equal(runDueNow(s, sent, open + MIN, open), null, 'no receive right after a send')
})

test('sending goes first when both are due (it also brings teammates\' changes)', () => {
  const s = settings({ send: { enabled: true, mode: 'interval', intervalMinutes: 30, enabledAt: at(30, 8) } })
  assert.equal(runDueNow(s, state(), at(30, 9), at(30, 9)), 'send')
})

test('only failures the member must resolve stop automatic sync; network trouble retries', () => {
  for (const errorType of ['conflict', 'needs_member', 'protected_config', 'write_denied', 'personal_path', 'local_only_path', 'reserved_path', 'push_too_large']) {
    assert.equal(needsMemberAfter({ success: false, errorType }), true, errorType)
  }
  assert.equal(needsMemberAfter({ success: false, secretDetected: true }), true)
  for (const errorType of ['network', 'auth', 'locked', 'push_failed', 'unknown']) {
    assert.equal(needsMemberAfter({ success: false, errorType }), false, errorType)
  }
})

test('an automatic failure is shown once per kind until a sync succeeds; a manual press always shows its own', () => {
  let st = state()
  const failure = { success: false, errorType: 'network', error: 'つながりません' }
  let r = afterSync(st, failure, { manual: false })
  assert.equal(r.showFailure, true)
  st = r.state
  r = afterSync(st, failure, { manual: false })
  assert.equal(r.showFailure, false, 'no repeat of the same notice')
  assert.equal(afterSync(st, { success: false, errorType: 'auth' }, { manual: false }).showFailure, true, 'another kind is new')
  assert.equal(afterSync(st, failure, { manual: true }).showFailure, true)
  st = afterSync(st, { success: true }, { manual: false }).state
  assert.equal(afterSync(st, failure, { manual: false }).showFailure, true, 'shown again after it was resolved')
})

test('a successful sync ends every wait (the tooltip no longer says it waits)', () => {
  const held = state({ receiveWaits: [{ reason: 'file-open', folder: '', file: '営業部/見積.xlsx' }, { reason: 'local-changes', folder: '' }] })
  const after = afterSync(held, { success: true }, { manual: true }).state
  assert.deepEqual(after.receiveWaits, [])
  assert.doesNotMatch(syncButtonTitle(after, settings()), /受け取/)
})

test('the member cancelling a manual sync means "not now": automatic sync resumes at its next run (owner, 2026-10-30)', () => {
  const open = at(30, 9)
  const s = settings()
  for (const error of ['同期がキャンセルされました', '同期を中止しました（「tool」は、このアプリとは別に管理されているフォルダです。共有せずにこのPCだけに置くこともできます。「サーバーと同期」を押すと選べます）', '同期を中止しました。\n\n管理者だけが変更できます']) {
    for (const errorType of [undefined, 'protected_config', 'write_denied']) {
      const cancelled = { success: false, error, errorType }
      let st = afterSync(state(), cancelled, { manual: true }).state
      assert.equal(st.needsMember, false, `${errorType}: ${error}`)
      st = afterSync(state({ needsMember: true }), cancelled, { manual: true }).state
      assert.equal(st.needsMember, false, 'a cancel also lifts an earlier automatic stop')
      st = recordRun(st, 'receive', 'ran', open)
      assert.equal(runDueNow(s, st, open + 15 * MIN, open), 'receive', 'the next scheduled run happens')
    }
  }
  const stopped = afterSync(state(), { success: false, errorType: 'needs_member', error: '自動で送る途中で…\n\n同期がキャンセルされました' }, { manual: false }).state
  assert.equal(stopped.needsMember, true, 'an automatic send that stopped at a question still waits for the member')
})

test('a stop for the member lasts until a sync succeeds', () => {
  let st = afterSync(state(), { success: false, errorType: 'needs_member' }, { manual: false }).state
  assert.equal(st.needsMember, true)
  st = afterSync(st, { success: false, errorType: 'network' }, { manual: true }).state
  assert.equal(st.needsMember, true, 'an unrelated failure does not lift it')
  st = afterSync(st, { success: true }, { manual: true }).state
  assert.equal(st.needsMember, false)
})

const held = (...waits: ReceiveWait[]) => ({ success: true, received: 0, heldBack: 1, waits })
const EDITED: ReceiveWait = { reason: 'local-changes', folder: '' }
const OPEN: ReceiveWait = { reason: 'file-open', folder: '', file: '営業部/見積.xlsx' }
/** The state as the next start of the app reads it. */
const restarted = (s: AutoSyncState) => JSON.parse(JSON.stringify(s)) as AutoSyncState

test('a receive that waits is said once, also after a restart; it is not the last automatic sync, and the tooltip says it waits', () => {
  for (const [wait, title] of [[EDITED, /受け取っていません（このボタンを押すと受け取ります）/], [OPEN, /開いているファイルがあるため、ほかの人の変更の受け取りを待っています/]] as const) {
    const first = afterReceive(state({ lastAutoSyncAt: at(1, 9) }), held(wait), at(1, 10))
    assert.ok(first.notice, wait.reason)
    assert.equal(first.state.lastAutoSyncAt, at(1, 9), wait.reason)
    assert.match(syncButtonTitle(first.state, settings()), title)
    const again = afterReceive(restarted(first.state), held(wait), at(1, 10, 15))
    assert.equal(again.notice, null, `${wait.reason}: not repeated`)
    const over = afterReceive(again.state, { success: true, received: 2, heldBack: 0 }, at(1, 10, 30))
    assert.equal(over.state.lastAutoSyncAt, at(1, 10, 30))
    assert.match(syncButtonTitle(over.state, settings()), /最後に自動で変更をやり取りした時刻: 10\/1 10:30/)
    assert.ok(afterReceive(over.state, held(wait), at(1, 11)).notice, `${wait.reason}: happening again later is said again`)
  }
})

test('only changes that arrived make a new time: nothing new, or a folder of another server, does not', () => {
  for (const success of [true, false]) {
    assert.equal(afterReceive(state({ lastAutoSyncAt: at(1, 9) }), { success, received: 0, heldBack: 0 }, at(1, 10)).state.lastAutoSyncAt, at(1, 9))
  }
})

test('two folders waiting for different reasons: each is judged by itself, and one not yet said is said once it is the only one', () => {
  const PRIVATE_OPEN: ReceiveWait = { reason: 'file-open', folder: '人事/評価', file: '人事/評価/評価表.xlsx' }
  const both = afterReceive(state(), held(EDITED, PRIVATE_OPEN), at(1, 10))
  assert.match(both.notice?.message ?? '', /サーバーと同期/)
  const fileLeft = afterReceive(both.state, held(PRIVATE_OPEN), at(1, 10, 15))
  assert.match(fileLeft.notice?.message ?? '', /評価表\.xlsx/, 'the member never heard which file to close')
  // Git busy in the private folder says nothing about the company folder, which arrived.
  const busyElsewhere = afterReceive(both.state, { ...held({ reason: 'repository-busy', folder: '人事/評価' }), received: 1 }, at(1, 10, 15))
  assert.doesNotMatch(syncButtonTitle(busyElsewhere.state, settings()), /受け取っていません/)
  assert.ok(afterReceive(busyElsewhere.state, held(EDITED), at(1, 10, 30)).notice)
})

test('git busy for a moment says nothing by itself and does not make an old wait new again', () => {
  const BUSY: ReceiveWait = { reason: 'repository-busy', folder: '' }
  const alone = afterReceive(state(), held(BUSY), at(1, 10))
  assert.equal(alone.notice, null)
  assert.match(syncButtonTitle(alone.state, settings()), /ほかの処理が終わってから/)
  let st = afterReceive(alone.state, held(EDITED), at(1, 10, 15)).state
  st = afterReceive(st, held(BUSY), at(1, 10, 30)).state
  assert.equal(afterReceive(st, held(EDITED), at(1, 10, 45)).notice, null)
})

test('a file open in another app is not a stop for the member: automatic sync goes on', () => {
  assert.equal(needsMemberAfter({ success: false, errorType: 'file_open' }), false)
})

test('the sync button turns amber only while automatic sync is on and waits for the member (「止まっている」の色)', () => {
  assert.equal(syncWaitsForMember(state({ needsMember: true }), settings()), true)
  assert.equal(syncWaitsForMember(state(), settings()), false)
  // Automatic sync switched off by the member: nothing waits, nothing to do.
  assert.equal(syncWaitsForMember(state({ needsMember: true }), settings({ receive: { enabled: false }, send: { enabled: false } })), false)
})
