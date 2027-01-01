/**
 * SQLite storage of writes within frames (ports/browser-frames.ts), bound to one company — built only by the company
 * handle (adapters/sqlite/company-data.ts), every statement limited to `companyId`. Every state move is a
 * compare-and-set; the CHECKs and triggers of db/schema/browser-frames.ts refuse anything else.
 */
import type Database from 'better-sqlite3'
import { BROWSER_RESULTS } from '../../../shared/core/browser-result'
import type { BrowserFrameRepository, BrowserRequestChange, BrowserRequestRow, FramePressRow, FrameRow, FrameRunRow, FrameRunStep, FrameDraftTrialResultRow, FrameTrialResultRow, FrameWriteRow } from '../../ports/browser-frames'

type RunDb = {
  id: string; user_id: string; host: string; device_id: string | null; conversation_id: string | null; source: string
  skill: string | null; declaration_hash: string | null; files: string | null; approval_seq: number | null; plan_hash: string; approval_token_hash: string | null; state: string
  approval: string | null; approved_at: string | null; end_reason: string | null; created_at: string; expires_at: string; ended_at: string | null
}
interface RunStepDb { run_id: string; record_id: string; plugin_id: string; step: string; arrival: number; list_id: string | null; list_row: number | null; result: string | null }
const RUN_COLUMNS = 'id, user_id, host, device_id, conversation_id, source, skill, declaration_hash, files, approval_seq, plan_hash, approval_token_hash, state, approval, approved_at, end_reason, created_at, expires_at, ended_at'
const toRun = (r: RunDb): FrameRunRow => ({
  id: r.id, userId: r.user_id, host: r.host, deviceId: r.device_id, conversationId: r.conversation_id, source: r.source as FrameRunRow['source'],
  skill: r.skill, declarationHash: r.declaration_hash, files: r.files, approvalSeq: r.approval_seq, planHash: r.plan_hash, approvalTokenHash: r.approval_token_hash, state: r.state as FrameRunRow['state'],
  approval: r.approval as FrameRunRow['approval'], approvedAt: r.approved_at, endReason: r.end_reason, createdAt: r.created_at,
  expiresAt: r.expires_at, endedAt: r.ended_at,
})

/**
 * A frame's query as the column keeps it (agent-browser.md "A query value not fixed"). The column's CHECK (added in place,
 * so it cannot change) allows only `A–Z a–z 0–9 . _ ~ = & -`; a value placeholder (`={n}`, `={x}`, the whole value) is kept
 * as `==n` / `==x` — a spelling the query grammar never allows (a value never begins with `=`), so the two forms never
 * meet. An older server reading such a row asks the grammar, which refuses it: the frame then fits nothing (safe side).
 */
const PLACEHOLDER_STORED: ReadonlyArray<[string, string]> = [['={n}', '==n'], ['={x}', '==x']]
export const storedFrameQuery = (query: string | null): string | null => (query === null ? null
  : query.split('&').map(p => PLACEHOLDER_STORED.reduce((s, [from, to]) => (s.endsWith(from) && s.indexOf('=') === s.length - from.length ? s.slice(0, -from.length) + to : s), p)).join('&'))
export const frameQueryFromStored = (stored: string | null): string | null => (stored === null ? null
  : stored.split('&').map(p => PLACEHOLDER_STORED.reduce((s, [from, to]) => (s.endsWith(to) && s.indexOf('=') === s.length - to.length ? s.slice(0, -to.length) + from : s), p)).join('&'))

type WriteDb = {
  seq: number; frame_idx: number; state: string; reason: string | null; permitted_at: string; permitted_mono_ms: number | null
  permitted_boot: string | null; settled_at: string | null
}
const toWrite = (r: WriteDb): FrameWriteRow => ({
  seq: r.seq, frameIdx: r.frame_idx, state: r.state as FrameWriteRow['state'], reason: r.reason, permittedAt: r.permitted_at,
  permittedMonoMs: r.permitted_mono_ms, permittedBoot: r.permitted_boot, settledAt: r.settled_at,
})

type PressDb = {
  seq: number; frame_idx: number; fingerprint: string; press_token_hash: string; state: string; registered_at: string; expires_at: string
  registered_mono_ms: number; registered_boot: string; pressed_by: string | null; pressed_at: string | null; used_write: number | null
}
const toPress = (r: PressDb): FramePressRow => ({
  seq: r.seq, frameIdx: r.frame_idx, fingerprint: r.fingerprint, pressTokenHash: r.press_token_hash, state: r.state as FramePressRow['state'],
  registeredAt: r.registered_at, expiresAt: r.expires_at, registeredMonoMs: r.registered_mono_ms, registeredBoot: r.registered_boot,
  pressedBy: r.pressed_by, pressedAt: r.pressed_at, usedWrite: r.used_write,
})

type TrialDb = {
  run_id: string; user_id: string; device_id: string | null; skill: string; declaration_hash: string; files: string; approval_seq: number
  outcome: string; code: string | null; frame_idx: number | null; card: string | null; at: string
}
const TRIAL_COLUMNS = 'run_id, user_id, device_id, skill, declaration_hash, files, approval_seq, outcome, code, frame_idx, card, at'
const toTrial = (r: TrialDb): FrameTrialResultRow => ({
  runId: r.run_id, userId: r.user_id, deviceId: r.device_id, skill: r.skill, declarationHash: r.declaration_hash, files: r.files,
  approvalSeq: r.approval_seq, outcome: r.outcome as FrameTrialResultRow['outcome'], code: r.code, frame: r.frame_idx,
  card: r.card === null ? null : JSON.parse(r.card) as string[], at: r.at,
})

type DraftTrialDb = {
  run_id: string; user_id: string; device_id: string | null; draft_id: string; draft_version: string
  outcome: string; code: string | null; frame_idx: number | null; card: string | null; at: string
}
const DRAFT_TRIAL_COLUMNS = 'run_id, user_id, device_id, draft_id, draft_version, outcome, code, frame_idx, card, at'
const toDraftTrial = (r: DraftTrialDb): FrameDraftTrialResultRow => ({
  runId: r.run_id, userId: r.user_id, deviceId: r.device_id, draftId: r.draft_id, draftVersion: r.draft_version,
  outcome: r.outcome as FrameDraftTrialResultRow['outcome'], code: r.code, frame: r.frame_idx,
  card: r.card === null ? null : JSON.parse(r.card) as string[], at: r.at,
})

type RequestDb = {
  id: string; user_id: string; origin: string; capability: string; item: string; host: string; pages: number; version: number; payload_digest: string
  parts: string; state: string; press_token_hash: string | null; pressed_version: number | null; pressed_by: string | null; pressed_at: string | null
  pressed_mono_ms: number | null; pressed_boot: string | null; press_batch: string | null; sending_run_id: string | null; admitted_at: string | null
  page_states: string; read_back: string; end_reason: string | null; created_at: string; ended_at: string | null
}
const REQUEST_COLUMNS = `id, user_id, origin, capability, item, host, pages, version, payload_digest, parts, state, press_token_hash, pressed_version,
  pressed_by, pressed_at, pressed_mono_ms, pressed_boot, press_batch, sending_run_id, admitted_at, page_states, read_back, end_reason, created_at, ended_at`
const toRequest = (r: RequestDb): BrowserRequestRow => ({
  id: r.id, userId: r.user_id, origin: r.origin, capability: r.capability, item: r.item, host: r.host, pages: r.pages, version: r.version,
  payloadDigest: r.payload_digest, parts: JSON.parse(r.parts) as string[], state: r.state as BrowserRequestRow['state'], pressTokenHash: r.press_token_hash,
  pressedVersion: r.pressed_version, pressedBy: r.pressed_by, pressedAt: r.pressed_at, pressedMonoMs: r.pressed_mono_ms, pressedBoot: r.pressed_boot,
  pressBatch: r.press_batch, sendingRunId: r.sending_run_id, admittedAt: r.admitted_at, pageStates: JSON.parse(r.page_states) as BrowserRequestRow['pageStates'],
  readBack: r.read_back as BrowserRequestRow['readBack'], endReason: r.end_reason, createdAt: r.created_at, endedAt: r.ended_at,
})
/** A change's columns (JSON for the arrays), in a fixed order. */
const REQUEST_CHANGE_COLUMNS: ReadonlyArray<[keyof BrowserRequestChange, string]> = [
  ['state', 'state'], ['version', 'version'], ['payloadDigest', 'payload_digest'], ['parts', 'parts'], ['pressTokenHash', 'press_token_hash'],
  ['pressedVersion', 'pressed_version'], ['pressedBy', 'pressed_by'], ['pressedAt', 'pressed_at'], ['pressedMonoMs', 'pressed_mono_ms'],
  ['pressedBoot', 'pressed_boot'], ['pressBatch', 'press_batch'], ['sendingRunId', 'sending_run_id'], ['admittedAt', 'admitted_at'],
  ['pageStates', 'page_states'], ['readBack', 'read_back'], ['endReason', 'end_reason'], ['endedAt', 'ended_at'],
]

/**
 * A write (`w`) of the ledger (`l`) in doubt: permitted or unknown, or refused — the site's error proves nothing was saved
 * only once the app read it again and found it unchanged (agent-browser.md "Sent is not done") — of a run whose app keeps
 * the promise (an older app never reads a refusal again, and rows from before stay as they were), and not once a later write
 * of that run to the same target was done; with no answer of the person. One text for the permits' question and the list.
 */
const WRITE_IN_DOUBT = `(w.state IN ('permitted', 'unknown') OR (w.state = 'refused'
            AND EXISTS (SELECT 1 FROM browser_frame_promises p WHERE p.company_id = l.company_id AND p.run_id = l.run_id)
            AND NOT EXISTS (SELECT 1 FROM browser_frame_refusal_checks k WHERE k.company_id = l.company_id AND k.run_id = l.run_id AND k.seq = l.seq)
            AND NOT EXISTS (SELECT 1 FROM browser_write_ledger l2 JOIN browser_frame_writes w2 ON w2.company_id = l2.company_id AND w2.run_id = l2.run_id AND w2.seq = l2.seq
              WHERE l2.company_id = l.company_id AND l2.run_id = l.run_id AND l2.target = l.target AND l2.seq > l.seq AND w2.state IN ('done', 'verified'))))
          AND NOT EXISTS (SELECT 1 FROM browser_frame_write_confirms c WHERE c.company_id = l.company_id AND c.run_id = l.run_id AND c.seq = l.seq)`

export function sqliteBrowserFrameRepository(conn: Database.Database, companyId: string): BrowserFrameRepository {
  const insertFrame = (runId: string, f: Omit<FrameRow, 'used'>) => {
    conn.prepare('INSERT INTO browser_frames (company_id, run_id, idx, method, path, query, fields, max, promise, confirm) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(companyId, runId, f.idx, f.method, f.path, storedFrameQuery(f.query), f.fields, f.max, f.promise, f.confirm)
  }
  const markOf = (r: RunStepDb): FrameRunStep => ({ recordId: r.record_id, pluginId: r.plugin_id, step: r.step, arrival: r.arrival, list: r.list_id !== null && r.list_row !== null ? { id: r.list_id, row: r.list_row } : null })
  return {
    insertRunStep(runId, m, createdAt) {
      conn.prepare(`INSERT INTO browser_frame_run_steps (company_id, run_id, record_id, plugin_id, step, arrival, list_id, list_row, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(companyId, runId, m.recordId, m.pluginId, m.step, m.arrival, m.list?.id ?? null, m.list?.row ?? null, createdAt)
    },
    runStep(runId) {
      const r = conn.prepare('SELECT * FROM browser_frame_run_steps WHERE company_id = ? AND run_id = ?').get(companyId, runId) as RunStepDb | undefined
      return r ? markOf(r) : null
    },
    setRunStepResult(runId, result) {
      conn.prepare('UPDATE browser_frame_run_steps SET result = ? WHERE company_id = ? AND run_id = ?').run(result, companyId, runId)
    },
    worksOfStep(recordId, pluginId, step) {
      const runs = conn.prepare(`SELECT s.*, r.state FROM browser_frame_run_steps s JOIN browser_frame_runs r ON r.company_id = s.company_id AND r.id = s.run_id
        WHERE s.company_id = ? AND s.record_id = ? AND s.plugin_id = ? AND s.step = ? ORDER BY r.created_at, r.rowid`).all(companyId, recordId, pluginId, step) as Array<RunStepDb & { state: string }>
      const writes = conn.prepare(`SELECT w.state, l.target, l.account, c.answer FROM browser_frame_writes w
        LEFT JOIN browser_write_ledger l ON l.company_id = w.company_id AND l.run_id = w.run_id AND l.seq = w.seq
        LEFT JOIN browser_frame_write_confirms c ON c.company_id = w.company_id AND c.run_id = w.run_id AND c.seq = w.seq
        WHERE w.company_id = ? AND w.run_id = ? ORDER BY w.seq`)
      return runs.map(r => ({
        ...markOf(r), runId: r.run_id, ended: r.state === 'ended', result: r.result === null ? null : BROWSER_RESULTS.find(x => x === r.result) ?? 'other',
        writes: (writes.all(companyId, r.run_id) as Array<{ state: FrameWriteRow['state']; target: string | null; account: string | null; answer: 'done' | 'not_done' | null }>)
          .map(w => ({ state: w.state, target: w.target, account: w.account, confirmed: w.answer })),
      }))
    },
    sendsForStep(of, host, target, exceptRun, exceptListOf) {
      return conn.prepare(`SELECT w.permitted_at AS permittedAt, w.settled_at AS settledAt,
          w.state = 'unknown' AND w.reason IS 'no-answer' AS unanswered,
          r.user_id AS userId, (w.state IN ('done', 'verified') OR EXISTS (SELECT 1 FROM browser_frame_write_confirms y
            WHERE y.company_id = l.company_id AND y.run_id = l.run_id AND y.seq = l.seq AND y.answer = 'done')) AS done, l.run_id AS runId, l.seq AS seq FROM browser_write_ledger l
        JOIN browser_frame_writes w ON w.company_id = l.company_id AND w.run_id = l.run_id AND w.seq = l.seq
        JOIN browser_frame_runs r ON r.company_id = l.company_id AND r.id = l.run_id
        JOIN plugin_step_consultations s ON s.company_id = r.company_id AND s.user_id = r.user_id AND s.conversation_id = r.conversation_id
        WHERE l.company_id = ? AND l.host = ? AND l.target = ? AND l.run_id <> ? AND s.record_id = ? AND s.plugin_id = ? AND s.step = ?
          AND (w.state IN ('permitted', 'done', 'verified', 'unknown') OR (w.state = 'refused'
            AND NOT EXISTS (SELECT 1 FROM browser_frame_refusal_checks k WHERE k.company_id = l.company_id AND k.run_id = l.run_id AND k.seq = l.seq)))
          AND NOT EXISTS (SELECT 1 FROM browser_frame_write_confirms c WHERE c.company_id = l.company_id AND c.run_id = l.run_id AND c.seq = l.seq AND c.answer = 'not_done')
          AND NOT EXISTS (SELECT 1 FROM browser_requests row JOIN browser_requests now ON now.company_id = row.company_id AND now.user_id = row.user_id AND now.origin = row.origin
            WHERE row.company_id = l.company_id AND row.sending_run_id = l.run_id AND now.user_id = ? AND now.id = ?)
        ORDER BY l.rowid`)
        .all(companyId, host, target, exceptRun, of.recordId, of.pluginId, of.step, exceptListOf?.userId ?? null, exceptListOf?.applicationId ?? null)
        .map(x => { const s = x as { permittedAt: string; settledAt: string | null; unanswered: number; userId: string; done: number; runId: string; seq: number }; return { ...s, unanswered: s.unanswered === 1, done: s.done === 1 } })
    },
    insertTrial(runId, createdAt) {
      conn.prepare('INSERT INTO browser_frame_trials (company_id, run_id, created_at) VALUES (?, ?, ?)').run(companyId, runId, createdAt)
    },
    isTrial(runId) {
      return conn.prepare('SELECT 1 FROM browser_frame_trials WHERE company_id = ? AND run_id = ?').get(companyId, runId) !== undefined
    },
    trialResult(runId) {
      const r = conn.prepare(`SELECT ${TRIAL_COLUMNS} FROM browser_frame_trial_results WHERE company_id = ? AND run_id = ?`).get(companyId, runId) as TrialDb | undefined
      return r ? toTrial(r) : null
    },
    insertTrialResult(t) {
      return conn.prepare(`INSERT OR IGNORE INTO browser_frame_trial_results (company_id, ${TRIAL_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(companyId, t.runId, t.userId, t.deviceId, t.skill, t.declarationHash, t.files, t.approvalSeq, t.outcome, t.code, t.frame, t.card === null ? null : JSON.stringify(t.card), t.at).changes === 1
    },
    trialResults(skill, userId, limit) {
      return (conn.prepare(`SELECT ${TRIAL_COLUMNS} FROM browser_frame_trial_results WHERE company_id = ? AND skill = ? AND (? IS NULL OR user_id = ?)
        ORDER BY at DESC, rowid DESC LIMIT ?`).all(companyId, skill, userId, userId, limit) as TrialDb[]).map(toTrial)
    },
    runDraft(runId) {
      const r = conn.prepare('SELECT draft_id, draft_version FROM browser_frame_run_drafts WHERE company_id = ? AND run_id = ?').get(companyId, runId) as
        { draft_id: string; draft_version: string } | undefined
      return r ? { draftId: r.draft_id, draftVersion: r.draft_version } : null
    },
    insertDraftRun(runId, draftId, draftVersion, createdAt) {
      conn.prepare('INSERT INTO browser_frame_draft_runs (company_id, run_id, draft_id, draft_version, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(companyId, runId, draftId, draftVersion, createdAt)
    },
    draftRun(runId) {
      const r = conn.prepare('SELECT draft_id, draft_version FROM browser_frame_draft_runs WHERE company_id = ? AND run_id = ?').get(companyId, runId) as
        { draft_id: string; draft_version: string } | undefined
      return r ? { draftId: r.draft_id, draftVersion: r.draft_version } : null
    },
    draftTrialResults(draftId, userId, limit) {
      return (conn.prepare(`SELECT ${DRAFT_TRIAL_COLUMNS} FROM browser_draft_trial_results WHERE company_id = ? AND draft_id = ? AND user_id = ?
        ORDER BY at DESC, rowid DESC LIMIT ?`).all(companyId, draftId, userId, limit) as DraftTrialDb[]).map(toDraftTrial)
    },
    request(id) {
      const row = conn.prepare(`SELECT ${REQUEST_COLUMNS} FROM browser_requests WHERE company_id = ? AND id = ?`).get(companyId, id) as RequestDb | undefined
      return row ? toRequest(row) : null
    },
    requestAt(origin, capability, item) {
      const row = conn.prepare(`SELECT ${REQUEST_COLUMNS} FROM browser_requests WHERE company_id = ? AND origin = ? AND capability = ? AND item = ?`)
        .get(companyId, origin, capability, item) as RequestDb | undefined
      return row ? toRequest(row) : null
    },
    requestsOfOrigin(origin) {
      return (conn.prepare(`SELECT ${REQUEST_COLUMNS} FROM browser_requests WHERE company_id = ? AND origin = ? ORDER BY created_at, id`).all(companyId, origin) as RequestDb[]).map(toRequest)
    },
    requestsSentBy(runId) {
      return (conn.prepare(`SELECT ${REQUEST_COLUMNS} FROM browser_requests WHERE company_id = ? AND sending_run_id = ? ORDER BY admitted_at, id`).all(companyId, runId) as RequestDb[]).map(toRequest)
    },
    insertRequest(r) {
      conn.prepare(`INSERT INTO browser_requests (company_id, id, user_id, origin, capability, item, host, pages, version, payload_digest, parts, state, page_states, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'drafted', ?, ?)`)
        .run(companyId, r.id, r.userId, r.origin, r.capability, r.item, r.host, r.pages, r.payloadDigest, JSON.stringify(r.parts), JSON.stringify(Array(r.pages).fill('none')), r.createdAt)
    },
    updateRequest(id, from, fromVersion, change) {
      const set: string[] = []
      const values: unknown[] = []
      for (const [key, column] of REQUEST_CHANGE_COLUMNS) {
        if (!(key in change)) continue
        const v = change[key]
        set.push(`${column} = ?`)
        values.push(Array.isArray(v) ? JSON.stringify(v) : v)
      }
      if (set.length === 0) return false
      return conn.prepare(`UPDATE browser_requests SET ${set.join(', ')} WHERE company_id = ? AND id = ? AND state = ? AND version = ?`)
        .run(...values, companyId, id, from, fromVersion).changes === 1
    },
    requestWrite(runId, seq) {
      const row = conn.prepare('SELECT request_id, page FROM browser_request_writes WHERE company_id = ? AND run_id = ? AND seq = ?').get(companyId, runId, seq) as { request_id: string; page: number } | undefined
      return row ? { requestId: row.request_id, page: row.page } : null
    },
    requestCard(tokenHash) {
      const row = conn.prepare('SELECT user_id, registered_mono_ms, registered_boot, list_approval_seq FROM browser_request_cards WHERE company_id = ? AND token_hash = ?').get(companyId, tokenHash) as
        { user_id: string; registered_mono_ms: number; registered_boot: string; list_approval_seq: number | null } | undefined
      return row ? { userId: row.user_id, registeredMonoMs: row.registered_mono_ms, registeredBoot: row.registered_boot, listApprovalSeq: row.list_approval_seq } : null
    },
    insertRequestCard(c) {
      conn.prepare('INSERT INTO browser_request_cards (company_id, token_hash, user_id, registered_mono_ms, registered_boot, created_at, list_approval_seq) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(companyId, c.tokenHash, c.userId, c.registeredMonoMs, c.registeredBoot, c.createdAt, c.listApprovalSeq)
    },
    insertRequestWrite(runId, seq, requestId, page) {
      conn.prepare('INSERT INTO browser_request_writes (company_id, run_id, seq, request_id, page) VALUES (?, ?, ?, ?, ?)').run(companyId, runId, seq, requestId, page)
    },
    presses(runId) {
      return (conn.prepare(`SELECT seq, frame_idx, fingerprint, press_token_hash, state, registered_at, expires_at, registered_mono_ms, registered_boot,
        pressed_by, pressed_at, used_write FROM browser_frame_presses WHERE company_id = ? AND run_id = ? ORDER BY seq`).all(companyId, runId) as PressDb[]).map(toPress)
    },
    insertPress(runId, p) {
      conn.prepare(`INSERT INTO browser_frame_presses (company_id, run_id, seq, frame_idx, fingerprint, press_token_hash, state, registered_at, expires_at,
        registered_mono_ms, registered_boot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(companyId, runId, p.seq, p.frameIdx, p.fingerprint, p.pressTokenHash, p.state, p.registeredAt, p.expiresAt, p.registeredMonoMs, p.registeredBoot)
    },
    resendPress(runId, seq) {
      return (conn.prepare('SELECT target, seen FROM browser_frame_resend_presses WHERE company_id = ? AND run_id = ? AND seq = ?').get(companyId, runId, seq) as { target: string; seen: string } | undefined) ?? null
    },
    insertResendPress(runId, seq, row) {
      conn.prepare('INSERT INTO browser_frame_resend_presses (company_id, run_id, seq, target, seen) VALUES (?, ?, ?, ?, ?)').run(companyId, runId, seq, row.target, row.seen)
    },
    setPressState(runId, seq, from, to, change = {}) {
      return conn.prepare(`UPDATE browser_frame_presses SET state = ?, pressed_by = COALESCE(?, pressed_by), pressed_at = COALESCE(?, pressed_at),
        used_write = COALESCE(?, used_write) WHERE company_id = ? AND run_id = ? AND seq = ? AND state = ?`)
        .run(to, change.pressedBy ?? null, change.pressedAt ?? null, change.usedWrite ?? null, companyId, runId, seq, from).changes === 1
    },
    run(runId) {
      const r = conn.prepare(`SELECT ${RUN_COLUMNS} FROM browser_frame_runs WHERE company_id = ? AND id = ?`).get(companyId, runId) as RunDb | undefined
      return r ? toRun(r) : null
    },
    liveRunOn(host) {
      const r = conn.prepare(`SELECT ${RUN_COLUMNS} FROM browser_frame_runs WHERE company_id = ? AND host = ? AND state <> 'ended'`).get(companyId, host) as RunDb | undefined
      return r ? toRun(r) : null
    },
    unsettledRunsOf(userId) {
      return (conn.prepare(`SELECT ${RUN_COLUMNS} FROM browser_frame_runs r WHERE r.company_id = ? AND r.user_id = ? AND (r.state <> 'ended'
          OR EXISTS (SELECT 1 FROM browser_frame_writes w WHERE w.company_id = ? AND w.run_id = r.id AND w.state = 'permitted'))
        ORDER BY r.created_at, r.id`).all(companyId, userId, companyId) as RunDb[]).map(toRun)
    },
    runsInFlightOn(host) {
      return (conn.prepare(`SELECT ${RUN_COLUMNS} FROM browser_frame_runs r WHERE r.company_id = ? AND r.host = ?
          AND EXISTS (SELECT 1 FROM browser_frame_writes w WHERE w.company_id = ? AND w.run_id = r.id AND w.state = 'permitted')
        ORDER BY r.created_at, r.id`).all(companyId, host, companyId) as RunDb[]).map(toRun)
    },
    insertRun(run, frames) {
      conn.prepare(`INSERT INTO browser_frame_runs (company_id, ${RUN_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        companyId, run.id, run.userId, run.host, run.deviceId, run.conversationId, run.source, run.skill, run.declarationHash, run.files, run.approvalSeq,
        run.planHash, run.approvalTokenHash, run.state, run.approval, run.approvedAt, run.endReason, run.createdAt, run.expiresAt, run.endedAt,
      )
      for (const f of frames) insertFrame(run.id, f)
    },
    addFrame: insertFrame,
    frames(runId) {
      return (conn.prepare('SELECT idx, method, path, query, fields, max, used, promise, confirm FROM browser_frames WHERE company_id = ? AND run_id = ? ORDER BY idx')
        .all(companyId, runId) as FrameRow[]).map(f => ({ ...f, query: frameQueryFromStored(f.query) }))
    },
    promise(runId) {
      const r = conn.prepare('SELECT content FROM browser_frame_promises WHERE company_id = ? AND run_id = ?').get(companyId, runId) as { content: string } | undefined
      return r ? r.content : null
    },
    insertPromise(runId, content, createdAt) {
      return conn.prepare('INSERT OR IGNORE INTO browser_frame_promises (company_id, run_id, content, created_at) VALUES (?, ?, ?, ?)')
        .run(companyId, runId, content, createdAt).changes === 1
    },
    promiseAdds(runId) {
      return (conn.prepare('SELECT content FROM browser_frame_promise_adds WHERE company_id = ? AND run_id = ? ORDER BY seq')
        .all(companyId, runId) as Array<{ content: string }>).map(r => r.content)
    },
    insertPromiseAdd(runId, seq, content, addedBy, addedAt) {
      conn.prepare('INSERT INTO browser_frame_promise_adds (company_id, run_id, seq, content, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(companyId, runId, seq, content, addedBy, addedAt)
    },
    refusalChecks(runId) {
      return (conn.prepare('SELECT seq FROM browser_frame_refusal_checks WHERE company_id = ? AND run_id = ? ORDER BY seq')
        .all(companyId, runId) as Array<{ seq: number }>).map(r => r.seq)
    },
    insertRefusalCheck(runId, seq, checkedAt) {
      return conn.prepare('INSERT OR IGNORE INTO browser_frame_refusal_checks (company_id, run_id, seq, checked_at) VALUES (?, ?, ?, ?)')
        .run(companyId, runId, seq, checkedAt).changes === 1
    },
    writes(runId) {
      return (conn.prepare(`SELECT seq, frame_idx, state, reason, permitted_at, permitted_mono_ms, permitted_boot, settled_at
        FROM browser_frame_writes WHERE company_id = ? AND run_id = ? ORDER BY seq`).all(companyId, runId) as WriteDb[]).map(toWrite)
    },
    setRunState(runId, from, to, change) {
      const sets = ['state = ?']
      const values: unknown[] = [to]
      if (change.approval !== undefined) { sets.push('approval = ?', 'approved_at = ?'); values.push(change.approval, change.approvedAt ?? null) }
      if (change.endReason !== undefined) { sets.push('end_reason = ?'); values.push(change.endReason) }
      if (change.endedAt !== undefined) { sets.push('ended_at = ?'); values.push(change.endedAt) }
      return conn.prepare(`UPDATE browser_frame_runs SET ${sets.join(', ')} WHERE company_id = ? AND id = ? AND state = ?`)
        .run(...values, companyId, runId, from).changes === 1
    },
    takeUnit(runId, idx) {
      return conn.prepare('UPDATE browser_frames SET used = used + 1 WHERE company_id = ? AND run_id = ? AND idx = ? AND used < max')
        .run(companyId, runId, idx).changes === 1
    },
    insertWrite(runId, w) {
      conn.prepare(`INSERT INTO browser_frame_writes (company_id, run_id, seq, frame_idx, state, permitted_at, permitted_mono_ms, permitted_boot)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(companyId, runId, w.seq, w.frameIdx, w.state, w.permittedAt, w.permittedMonoMs, w.permittedBoot)
    },
    confirms(runId) {
      return (conn.prepare('SELECT seq, answer, confirmed_by, confirmed_at FROM browser_frame_write_confirms WHERE company_id = ? AND run_id = ? ORDER BY seq')
        .all(companyId, runId) as Array<{ seq: number; answer: 'done' | 'not_done'; confirmed_by: string; confirmed_at: string }>)
        .map(r => ({ seq: r.seq, answer: r.answer, confirmedBy: r.confirmed_by, confirmedAt: r.confirmed_at }))
    },
    made(runId) {
      return (conn.prepare('SELECT seq, frame_idx, made FROM browser_frame_made WHERE company_id = ? AND run_id = ? ORDER BY seq')
        .all(companyId, runId) as Array<{ seq: number; frame_idx: number; made: string }>)
        .map(r => ({ seq: r.seq, frameIdx: r.frame_idx, made: r.made }))
    },
    insertMade(runId, row, recordedAt) {
      conn.prepare('INSERT INTO browser_frame_made (company_id, run_id, seq, frame_idx, made, recorded_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(companyId, runId, row.seq, row.frameIdx, row.made, recordedAt)
    },
    insertConfirm(runId, row) {
      return conn.prepare(`INSERT OR IGNORE INTO browser_frame_write_confirms (company_id, run_id, seq, answer, confirmed_by, confirmed_at)
        VALUES (?, ?, ?, ?, ?, ?)`).run(companyId, runId, row.seq, row.answer, row.confirmedBy, row.confirmedAt).changes === 1
    },
    insertLedger(row, recordedAt) {
      conn.prepare(`INSERT INTO browser_write_ledger (company_id, run_id, seq, user_id, host, account, target, recorded_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(companyId, row.runId, row.seq, row.userId, row.host, row.account, row.target, recordedAt)
    },
    ledgerDoubts(host, account, target, exceptRun) {
      return (conn.prepare(`SELECT l.run_id, l.seq, l.target, w.state, w.permitted_at, f.method, f.path, f.query, f.fields
        FROM browser_write_ledger l
        JOIN browser_frame_writes w ON w.company_id = l.company_id AND w.run_id = l.run_id AND w.seq = l.seq
        JOIN browser_frames f ON f.company_id = w.company_id AND f.run_id = w.run_id AND f.idx = w.frame_idx
        WHERE l.company_id = ? AND l.host = ? AND l.account = ? AND (? IS NULL OR l.target = ?)
          AND ${WRITE_IN_DOUBT} AND (? IS NULL OR w.state <> 'refused' OR l.run_id <> ?)
        ORDER BY w.permitted_at, l.run_id, l.seq`).all(companyId, host, account, target ?? null, target ?? null, exceptRun ?? null, exceptRun ?? null) as Array<{
        run_id: string; seq: number; target: string; state: 'permitted' | 'unknown' | 'refused'; permitted_at: string
        method: FrameRow['method']; path: string; query: string | null; fields: string
      }>).map(r => ({
        runId: r.run_id, seq: r.seq, target: r.target, state: r.state, permittedAt: r.permitted_at,
        frame: { method: r.method, path: r.path, query: frameQueryFromStored(r.query), fields: r.fields },
      }))
    },
    writesInDoubt() {
      return (conn.prepare(`SELECT l.run_id, l.seq FROM browser_write_ledger l
        JOIN browser_frame_writes w ON w.company_id = l.company_id AND w.run_id = l.run_id AND w.seq = l.seq
        WHERE l.company_id = ? AND ${WRITE_IN_DOUBT} ORDER BY w.permitted_at, l.run_id, l.seq`)
        .all(companyId) as Array<{ run_id: string; seq: number }>).map(r => ({ runId: r.run_id, seq: r.seq }))
    },
    setWriteState(runId, seq, from, to, change) {
      return conn.prepare('UPDATE browser_frame_writes SET state = ?, settled_at = ?, reason = COALESCE(?, reason) WHERE company_id = ? AND run_id = ? AND seq = ? AND state = ?')
        .run(to, change.settledAt, change.reason ?? null, companyId, runId, seq, from).changes === 1
    },
  }
}
