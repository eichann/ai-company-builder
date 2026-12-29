/**
 * The company map for the member's AI (`.claude/rules/records.md` "Who is
 * acting"). Mounted at /api/records-ai. Authenticated by a record token
 * (`Authorization: Bearer acb_rec_…`, issued to the member's app per chat
 * turn — routes/records.ts `POST /me/record-tokens`), never by a session:
 * everything done here is recorded as the member's AI (actor kind `ai`),
 * whatever the request body says. A `read` token only looks up.
 *
 *   GET  /types   GET /my-turn   GET /ai-turn   POST /query   GET /item/:recordId
 *   GET  /item/:recordId/history
 *   (these look-ups add `people`: id → display name of the company members they name, services/people-names.ts)
 *   POST /item                                  (act) — with the AI's defaults (`createByAi`); `defaultFolder` = the consultation's department; never the whole company (records.md)
 *   POST /decisions                             (act) record a decision (services/decisions.ts)
 *   POST /item/:recordId/actions/:action         (act)
 *   POST /item/:recordId/file-links (+ /remove)  (act) link a file later / remove it (types letting the AI act)
 *
 *   GET  /minutes/:recordId/text[?paged=1] the minutes as outside text (tool minutes_read; G7, minutes.md):
 *                                         the assignee or an attendee, read now from Google with
 *                                         the member's own permission; never stored or logged
 *   POST /minutes/:recordId/finish        (act) 「議事録を読み終える」 with what the reading found (services/minutes.ts `createMeetingFindings`)
 *   POST /minutes/:recordId/bundle        (act) refused for every token: 403 AI_LINKS_BY_CARD (kept for released apps; minutes.md)
 *
 *   GET  /plugins                         the running plugins' operations this AI may call (tools, P7)
 *   POST /plugins/:pluginId/records/:recordId/operations/:operation   a plugin's typed operation
 *        (refresh: read; update and log_meeting: act — Codex's read tokens cannot write)
 *   POST /plugins/:pluginId/create/:operation   a create of a record (create_deal; act) — never auto:
 *        it becomes an approval request (202) that a person approves
 *   GET  /plugins/:pluginId/operations/:operationId
 *   POST /plugins/:pluginId/calls/:call   a contract-3 connector's read (plugins.md "Contract 3"; a read token is enough: they only read)
 *   GET  /approvals   GET /approvals/:approvalId   approval requests, read only (approvals.md)
 *
 *   POST /outbound-recipients             verified mail recipients of a meeting / まとまり (read; tool mail_recipients)
 *   POST /outbound                        a mail draft (act; mail_draft_create)
 *   GET  /outbound/:messageId             the member's own draft (read; mail_draft_show)
 *   PUT  /outbound/:messageId             a new version of it (act; mail_draft_update)
 *   POST /outbound/:messageId/attachments a PDF attached (act; the tools' `attachments`)
 *   DELETE /outbound/:messageId/attachments/:sha256   a file taken off (act)
 *   There is deliberately no send, resolve, discard or typed address here
 *   (outbound-mail.md): sending reaches outside and is a person's, with their session.
 *
 *   /google/drive/*                       Google Drive (picked files only): routes/google-drive.ts,
 *                                         the Google connector's own module (google-drive.md)
 *
 * Execution runs (S10b, records.md "Execution runs"): a token bound to a run is
 * refused as soon as the run is claimed again (its generation is old) — fencing,
 * in recordAiTokens.authenticate; and every create / outside operation made with
 * it needs an `Idempotency-Key` header (keyedWrite): the same key never repeats
 * the effect, and an answer that was lost leaves the run waiting for a person.
 *
 * Undo only of the member's own recent change in a turn they started (records.md "The AI at the member's request"):
 *   POST /item/:recordId/undo             (act) { version, expectedVersion, note? }
 * No 「もう一度作る」 and nothing it can approve, send back or withdraw for
 * the AI: a person does those (their app's screens; routes/approvals.ts, session
 * only). A create is never re-sent.
 */
import { Hono } from 'hono'
import type { Context } from 'hono'
import { services } from '../composition'
import type { Outcome, Refusal } from '../services/outcome'
import { RECORD_NOT_FOUND } from '../services/records'
import type { Member } from '../services/access'
import { aiActor, holderAgain, keyedWrite, noteEffect, stepRunCreateRefusal, stepUndoRefusal } from './record-ai-auth'
import { withComputed } from './record-ai-computed'
import type { RecordTokenHolder } from '../services/record-ai-tokens'
import { answer, refusal } from './respond'
import { attachmentBodyLimit, documentAsk, linkedAsk } from './mail-attachments'
import { aiActs, aiReads, serviceBody } from './guards'
import { APPROVAL_KINDS_HEADER, approvalKindsOf } from '../../shared/types/approvals'
import { storedWriteOutcome, WriteEffect } from '../../shared/core/send-outcome'

export const recordsAiRoute = new Hono()
const { records, recordEngine, pluginOperations, decisions, approvals, minutes, outboundMail, peopleNames, aiRuns, pluginImport, pluginSteps, calendar } = services

const DECISION_NOT_YET = { error: 'この仕事はまだ本人だけのものなので、「決めたこと」は残せません。決めた事は、本人に伝える文に書いてください', code: 'NOT_IN_STEP' }

/** A look-up's answer with `people` (id → name) for the company members it names (services/people-names.ts). */
function named<T>(c: Context, member: Member, result: Outcome<T>) {
  if (!result.ok) return refusal(c, result)
  return c.json({ success: true, data: peopleNames.withPeople(member, result.value) }, 200)
}

recordsAiRoute.get('/types', aiReads, async (c) => {
  const h = c.var.holder
  const result = records.types(h.member, h.run?.id)
  // Whether the consultation AI may propose a calendar event, riding on what each turn reads first.
  return answer(c, result.ok ? { ok: true, value: { ...result.value, calendarEntries: await calendar.entriesOffered(h.member.companyId) } } : result)
})

recordsAiRoute.get('/my-turn', aiReads, (c) => {
  const h = c.var.holder
  return named(c, h.member, records.myTurn(h.member))
})

recordsAiRoute.get('/ai-turn', aiReads, (c) => {
  const h = c.var.holder
  return named(c, h.member, records.aiTurn(h.member))
})

recordsAiRoute.post('/decisions', aiActs, serviceBody, async (c) => {
  const h = c.var.holder
  const body = c.var.body
  return keyedWrite(c, h, 'decision', body, async (now) => {
    const actor = aiActor(c, now)
    // A decision is read by its folder's people: none of a record that is still its person's alone.
    if (pluginSteps.callOf(now.member, actor).unpressed) return c.json(DECISION_NOT_YET, 403)
    const result = await decisions.record(now.member, actor, body)
    return answer(c, result, result.ok && result.value.created ? 201 : 200)
  })
})

recordsAiRoute.get('/minutes/:recordId/text', aiReads, async (c) => {
  const h = c.var.holder
  c.header('Cache-Control', 'no-store')
  // `paged=1`: an app that reads the minutes in parts (minutes.md "Long minutes"); an older app asks without it.
  return answer(c, await minutes.text(h.member, c.req.param('recordId'), {
    paged: c.req.query('paged') === '1',
    // The token read again after Google answered: revoked, fenced, stopped or out of its run's grant → nothing leaves.
    current: () => { const now = holderAgain(c, h, 'read'); return now instanceof Response ? null : now.member },
  }))
})

recordsAiRoute.post('/minutes/:recordId/finish', aiActs, serviceBody, async (c) => {
  const h = c.var.holder
  c.header('Cache-Control', 'no-store')
  // The token read again after Google answered, and inside the write: revoked, fenced or stopped → nothing is kept.
  return answer(c, await minutes.finishReading(h.member, aiActor(c, h), c.req.param('recordId'), c.var.body, () => {
    const now = holderAgain(c, h)
    return now instanceof Response ? null : now.member
  }))
})

recordsAiRoute.post('/minutes/:recordId/bundle', aiActs, serviceBody, async (c) => {
  const h = c.var.holder
  const { kind, source, conversationId, runId } = aiActor(c, h)
  return answer(c, await minutes.linkBundle(h.member, { kind, source, conversationId, runId }, c.req.param('recordId'), c.var.body))
})

recordsAiRoute.post('/query', aiReads, serviceBody, async (c) => {
  const h = c.var.holder
  const { type } = (c.var.body ?? {}) as { type?: unknown }
  const first = records.query(h.member, c.var.body)
  if (!first.ok || typeof type !== 'string') return named(c, h.member, first)
  // A list copied from an outside system (plugin-list-read.ts): what changed there is read, only for a consultation — a
  // run nobody is there for is no opening — and waited for a little; the answer says where it stands.
  const outside = pluginImport.listOnUse(h.member, type, { start: h.run === null, reads: first.value.total > 0 })
  if (outside === null) return named(c, h.member, first)
  if (outside.state !== 'reading') return named(c, h.member, { ...first, value: { ...first.value, outside } })
  await pluginImport.listRead(h.member.companyId, AI_READ_WAIT_MS)
  // The token read again after the wait: revoked, fenced or stopped meanwhile → nothing is answered.
  const now = holderAgain(c, h, 'read')
  if (now instanceof Response) return now
  const again = records.query(now.member, c.var.body)
  if (!again.ok) return named(c, now.member, again)
  const then = pluginImport.listOnUse(now.member, type, { start: false, reads: again.value.total > 0 })
  return named(c, now.member, { ...again, value: { ...again.value, ...(then ? { outside: then } : {}) } })
})

/** How long the AI waits for a record or a list copied from an outside system to be read again there before it goes on. */
const AI_READ_WAIT_MS = 3000

recordsAiRoute.get('/item/:recordId', aiReads, async (c) => {
  const h = c.var.holder
  // A record copied from an outside system is read again there first (at most AI_READ_WAIT_MS; then the AI goes on with
  // what ACB has, told when it was last read). Its token is asked again before the read leaves and before it is written.
  const outside = await pluginImport.refreshOnUse(h.member, c.req.param('recordId'), {
    waitMs: AI_READ_WAIT_MS, actor: { held: () => !(holderAgain(c, h, 'read') instanceof Response) },
  }).catch(() => ({ readAt: null }))
  // The token read again after git answered: revoked, fenced or stopped meanwhile → the missing-record answer.
  const got = await records.get(h.member, c.req.param('recordId'), () => {
    const now = holderAgain(c, h, 'read')
    return now instanceof Response ? null : now.member
  })
  if (!got.ok) return refusal(c, got)
  // After the last await, read once more: the findings (「会議で分かったこと」) are for the member as they are now, and only
  // ever in this answer to their AI, never stored by a cache (minutes.ts `findingsBeside`).
  const now = holderAgain(c, h, 'read')
  if (now instanceof Response) return now
  const run = now.run
  const findings = minutes.findingsBeside(now.member, got.value, run,
    meetingId => run !== null && aiRuns.routeRefusal(now.member, run.id, 'GET /minutes/:recordId/text', { recordId: meetingId }) === null)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: { ...peopleNames.withPeople(now.member, got.value), ...(findings ? { meetingFindings: findings } : {}), ...(outside.readAt ? { outsideReadAt: outside.readAt } : {}) } }, 200)
})

recordsAiRoute.get('/item/:recordId/history', aiReads, (c) => {
  const h = c.var.holder
  return named(c, h.member, recordEngine.history(h.member, c.req.param('recordId')))
})

recordsAiRoute.post('/item', aiActs, serviceBody, async (c) => {
  const h = c.var.holder
  const body = c.var.body
  const outOfStep = await stepRunCreateRefusal(c, h, (body as { type?: unknown } | null)?.type)
  if (outOfStep) return outOfStep
  return keyedWrite(c, h, 'record-create', body, async (now) => {
    // The AI's defaults (personal for the member alone, else the consultation's department): records.md.
    const place = await recordEngine.checkPlace(now.member, body, true)
    if (!place.ok) return answer(c, place)
    // The place check awaited the repository: the holder is read again before the create (Codex follow-up round 1).
    const after = holderAgain(c, now)
    if (after instanceof Response) return after
    const filled = await withComputed(c, after, body, 'create')
    if (!filled.ok) return answer(c, filled)
    // The answer was computed after that: the holder once more, with no await before the create.
    const last = holderAgain(c, after)
    if (last instanceof Response) return last
    const actor = aiActor(c, last)
    const result = recordEngine.createByAi(last.member, actor, filled.value.body, filled.value.held, pluginSteps.callOf(last.member, actor))
    return answer(c, result, result.ok && result.value.reused ? 200 : 201)
  })
})

recordsAiRoute.post('/item/:recordId/actions/:action', aiActs, serviceBody, async (c) => {
  const h = c.var.holder
  const filled = await withComputed(c, h, c.var.body, 'act')
  if (!filled.ok) return answer(c, filled)
  const now = holderAgain(c, h)
  if (now instanceof Response) return now
  return answer(c, await recordEngine.act(now.member, aiActor(c, now), c.req.param('recordId'), c.req.param('action'), filled.value.body, filled.value.held))
})

// The member's own recent change taken back at their request (the engine decides: a member's turn, their own entry, recent).
recordsAiRoute.post('/item/:recordId/undo', aiActs, serviceBody, async (c) => {
  const held = await stepUndoRefusal(c, c.var.holder, c.req.param('recordId'), (c.var.body as { version?: unknown } | null)?.version)
  if (held) return held
  const h = holderAgain(c, c.var.holder)
  if (h instanceof Response) return h
  return answer(c, recordEngine.undo(h.member, aiActor(c, h), c.req.param('recordId'), c.var.body))
})

recordsAiRoute.post('/item/:recordId/file-links', aiActs, serviceBody, async (c) => {
  const h = c.var.holder
  return answer(c, recordEngine.fileLink(h.member, aiActor(c, h), c.req.param('recordId'), 'link', c.var.body))
})

recordsAiRoute.post('/item/:recordId/file-links/remove', aiActs, serviceBody, async (c) => {
  const h = c.var.holder
  return answer(c, recordEngine.fileLink(h.member, aiActor(c, h), c.req.param('recordId'), 'unlink', c.var.body))
})

// The operations the app turns into this AI's tools (a read token: reads only).
recordsAiRoute.get('/plugins', aiReads, async (c) => {
  const h = c.var.holder
  return answer(c, await services.plugins.aiTools(h.member, h.scope, h.run?.id ?? null, h.conversationId))
})

/** A plugin operation's answer withheld from a token gone meanwhile: the missing-record answer, its effect kept apart. */
function withheld(r: Outcome<unknown>): Refusal {
  const missing: Refusal = { ok: false, kind: 'not-found', body: { error: RECORD_NOT_FOUND.error, code: RECORD_NOT_FOUND.code } }
  if (!r.ok) return r.effect ? { ...missing, effect: r.effect } : missing
  const v = (typeof r.value === 'object' && r.value !== null ? r.value : {}) as { operation?: { id?: unknown; state?: unknown }; approval?: { id?: unknown } }
  if (v.operation && typeof v.operation.id === 'string') {
    const effect = WriteEffect.ofSend(storedWriteOutcome('plugin-write', v.operation.state), { kind: 'plugin-operation', id: v.operation.id })
    return effect ? { ...missing, effect } : missing
  }
  if (v.approval && typeof v.approval.id === 'string') return { ...missing, effect: WriteEffect.madeHere({ kind: 'approval', id: v.approval.id }) }
  return missing
}

// A plugin's typed operation: a read token may only run operations that read (refresh).
recordsAiRoute.post('/plugins/:pluginId/records/:recordId/operations/:operation', aiReads, serviceBody, async (c) => {
  const h = c.var.holder
  const reads = services.plugins.operationKind(h.member.companyId, c.req.param('pluginId'), c.req.param('operation')) === 'read'
  if (h.scope !== 'act' && !reads) {
    return c.json({ error: 'この AI は読むことだけができます', code: 'READ_ONLY_TOKEN' }, 403)
  }
  const body = c.var.body
  const run = async (cur: RecordTokenHolder = h) => {
    // Needing approval: the request is made (202) — the AI asks, a person approves (routes/approvals.ts, session only).
    const r0 = await approvals.runOrRequest(cur.member, aiActor(c, cur), c.req.param('pluginId'), c.req.param('recordId'), c.req.param('operation'), body)
    // The token read again after the outside system answered (Codex round 2): revoked, fenced or stopped meanwhile →
    // the missing-record answer; what was sent or asked stays known to the run's key (`effect`), never in the body.
    const r: Outcome<unknown> = holderAgain(c, h, 'read') instanceof Response ? withheld(r0) : r0
    const requested = r.ok && typeof r.value === 'object' && r.value !== null && (r.value as { outcome?: unknown }).outcome === 'approval-requested'
    noteEffect(c, r)
    return answer(c, r, requested ? 202 : 200)
  }
  // A read changes nothing outside: no key needed.
  return reads ? run() : keyedWrite(c, h, 'plugin-operation', body, run)
})

recordsAiRoute.post('/plugins/:pluginId/calls/:call', aiReads, serviceBody, async (c) => {
  const h = c.var.holder
  return answer(c, await services.pluginCalls.read(h.member, aiActor(c, h), c.req.param('pluginId'), c.req.param('call'), c.var.body))
})

// Approval requests, read only: the AI lists and shows them (「承認待ちを見せて」); it has no way to approve.
recordsAiRoute.get('/approvals', aiReads, async (c) => {
  const h = c.var.holder
  return answer(c, await approvals.list(h.member, { scope: c.req.query('scope'), state: c.req.query('state') }, approvalKindsOf(c.req.header(APPROVAL_KINDS_HEADER))))
})

recordsAiRoute.get('/approvals/:approvalId', aiReads, async (c) => {
  const h = c.var.holder
  return answer(c, await approvals.get(h.member, c.req.param('approvalId'), approvalKindsOf(c.req.header(APPROVAL_KINDS_HEADER))))
})

// A create of a record (create_deal; milestone 4): writes, so an act token only. Never auto: an approval request (202).
recordsAiRoute.post('/plugins/:pluginId/create/:operation', aiActs, serviceBody, async (c) => {
  const h = c.var.holder
  const body = c.var.body
  return keyedWrite(c, h, 'plugin-create', body, async (now) => {
    const r = await approvals.createOrRequest(now.member, aiActor(c, now), c.req.param('pluginId'), c.req.param('operation'), body)
    const requested = r.ok && typeof r.value === 'object' && r.value !== null && (r.value as { outcome?: unknown }).outcome === 'approval-requested'
    return answer(c, r, requested ? 202 : 200)
  })
})

recordsAiRoute.get('/plugins/:pluginId/operations/:operationId', aiReads, async (c) => {
  const h = c.var.holder
  return answer(c, await pluginOperations.get(h.member, c.req.param('pluginId'), c.req.param('operationId')))
})

// Outbound mail: the AI drafts (refs from mail_recipients only); it can never send.
recordsAiRoute.post('/outbound-recipients', aiReads, serviceBody, async (c) => {
  const h = c.var.holder
  return answer(c, await outboundMail.recipients(h.member, c.var.body, h.run?.id ?? null))
})

recordsAiRoute.post('/outbound', aiActs, serviceBody, async (c) => {
  const h = c.var.holder
  const body = c.var.body
  return keyedWrite(c, h, 'mail-draft', body, async (now) => {
    const result = await outboundMail.create(now.member, aiActor(c, now), body)
    return answer(c, result, result.ok && result.value.reused ? 200 : 201)
  })
})

recordsAiRoute.get('/outbound/:messageId', aiReads, (c) => {
  const h = c.var.holder
  return answer(c, outboundMail.get(h.member, c.req.param('messageId')))
})

recordsAiRoute.put('/outbound/:messageId', aiActs, serviceBody, async (c) => {
  const h = c.var.holder
  const body = c.var.body
  return keyedWrite(c, h, 'mail-draft-version', body, async (now) => answer(c, await outboundMail.update(now.member, aiActor(c, now), c.req.param('messageId'), body)))
})

// The PDF a company Skill wrote, attached by the AI (outbound-mail.md "Attachments"). It still cannot
// send, and it cannot download a file: the person opens it from the card with their session.
recordsAiRoute.post('/outbound/:messageId/attachments', aiActs, attachmentBodyLimit, serviceBody, async (c) => {
  const h = c.var.holder
  const body = c.var.body
  // A record's document asked for the draft: nothing is written, so nothing is kept to be answered again.
  const ask = documentAsk(body)
  if (ask !== undefined) return answer(c, await outboundMail.askDocument(h.member, c.req.param('messageId'), ask))
  const linked = linkedAsk(body)
  if (linked) return keyedWrite(c, h, 'mail-draft-version', body, async (now) => answer(c, await outboundMail.attachLinked(now.member, aiActor(c, now), c.req.param('messageId'), linked, c.req.raw.signal)))
  return keyedWrite(c, h, 'mail-draft-version', body, async (now) => answer(c, outboundMail.attach(now.member, aiActor(c, now), c.req.param('messageId'), body)))
})

recordsAiRoute.delete('/outbound/:messageId/attachments/:sha256', aiActs, async (c) => {
  const h = c.var.holder
  const sha256 = c.req.param('sha256')
  const expected = c.req.query('expectedVersion')
  return keyedWrite(c, h, 'mail-draft-version', { sha256, expectedVersion: expected ?? null }, async (now) =>
    answer(c, outboundMail.detach(now.member, aiActor(c, now), c.req.param('messageId'), sha256, expected)))
})
