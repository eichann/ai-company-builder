/**
 * The door's answers, entrance by entrance, in one small world (the snapshot next to this file). Written before the
 * door was split into 「入口 → 本人と範囲 → 出どころごとの道具」 (design 組み直し 12/20, step 1) and kept after it: a
 * reshaping of the door changes no answer, and a change of an answer shows here as a snapshot diff to explain.
 *
 * The world is the door's deps, faked: one company, a plugin version that hands two types narrowly (`hands.bridge`)
 * and one older version that declares nothing on a bridge-1 screen, a record of a type no plugin hands, and a grant
 * or membership that can be taken away while a write is awaited.
 */
import { describe, expect, it } from 'vitest'
import { createOperationsDoor, type OperationsDoorDeps } from '../../src/services/operations/door'
import type { RecordSummary } from '../../shared/types/records'
import type { TypeDefinition } from '../../shared/core/record-types'
import type { Member } from '../../src/services/access'

const rec = (id: string, type: string, fields: Record<string, string | number | null>, state = 'open'): RecordSummary =>
  ({ id, type, typeVersion: 1, title: `${type} ${id}`, summary: '', path: null, state, fields, version: 1, updatedAt: '2026-12-20T00:00:00.000Z' })

const DEAL: TypeDefinition = {
  fields: {
    stage: { label: '段階', kind: 'choice', source: 'server', options: ['a', 'b'] },
    amount: { label: '金額', kind: 'number', source: 'server', money: true },
    score: { label: '点', kind: 'number', source: 'server' },
    owner: { label: '担当', kind: 'person', source: 'server' },
    secret: { label: '内緒', kind: 'text', source: 'server' },
  },
  links: { task: { label: '作業', target: 'task', cardinality: 'many' } },
  rules: {
    on_screen: { when: [{ field: 'stage', op: 'eq', value: 'b' }], need: [{ field: 'score', op: 'filled', value: true }], say: '段階 b には点が要ります' },
    needs_hidden: { when: [{ field: 'stage', op: 'eq', value: 'b' }], need: [{ field: 'score', op: 'filled', value: true }, { field: 'secret', op: 'filled', value: true }], say: '内緒も要ります' },
    when_hidden: { when: [{ field: 'secret', op: 'eq', value: 's1' }], need: [{ field: 'score', op: 'gt', value: 3 }], say: '内緒が s1 なら点は 4 から' },
  },
} as unknown as TypeDefinition
/** What the engine says when the three rules of DEAL are broken (each missing only `score`, so a hidden need reads as met). */
const missingScore = { field: 'score', label: '点', kind: 'number', why: 'need', want: [{ op: 'filled', value: true }], here: true, actions: [] }
const RULES_BROKEN = {
  error: '段階 b には点が要ります（足りない欄: 点）\n内緒も要ります（足りない欄: 点）\n内緒が s1 なら点は 4 から（足りない欄: 点）', code: 'RULE_NOT_MET',
  unmet: [
    { rule: 'needs_hidden', say: '内緒も要ります', missing: [missingScore] },
    { rule: 'on_screen', say: '段階 b には点が要ります', missing: [missingScore] },
    { rule: 'when_hidden', say: '内緒が s1 なら点は 4 から', missing: [missingScore] },
  ],
}
const TASK: TypeDefinition = { label: 'やること', stateLabels: { open: '進行中' }, fields: { note: { label: 'メモ', kind: 'text', source: 'server' } }, links: { deal: { label: '案件', target: 'deal', cardinality: 'one' } }, placeFollows: 'deal' } as unknown as TypeDefinition
const MEMO: TypeDefinition = { label: 'メモ書き', fields: { body: { label: '本文', kind: 'text', source: 'server' } }, links: {} } as unknown as TypeDefinition

/** A mail as outbound mail views it for its author: the from, the addresses and the content's hash are what sending needs. */
const MAIL_VIEW = {
  id: 'outbound_message-000001', state: 'draft', version: 2, hash: 'sha256:abc', channel: 'email', interactionId: null,
  from: 'me@co.example', byMe: true, to: [{ ref: 'r1', email: 'taro@client.example', name: '田中 太郎', source: 'hubspot', firstTime: false }],
  cc: [{ ref: 'r2', email: 'boss@co.example', name: null, source: 'member', firstTime: false }], subject: 'お礼', body: '本日はありがとうございました',
  bodyDeleted: false, linkCount: 0, meetingId: 'meeting-000001', bundleId: 'deal-000001', sentAt: null, providerMessageId: 'gm-1',
  lastChangedBy: 'ai', updatedAt: '2026-12-22T00:00:00.000Z', attachments: [{ name: 'a.pdf', size: 10, sha256: 'f'.repeat(64), bytesDeleted: false, bytesDeletedText: null }],
  basis: { sources: [{ kind: 'record', ref: 'deal-000001' }] }, schedule: null, awaitReply: null,
} as never

function world() {
  const log: string[] = []
  const state = { listed: true, member: true, shelved: true, stale: false, endGrantAfterCheck: false, revokeOnWrite: false, demoteOnWrite: false, unshelveOnWrite: false, demoteOnPage: false, pageMoved: false, uiApp: 3, wordsByHuman: false, outside: false }
  const records = new Map<string, RecordSummary>([
    ['deal-000001', rec('deal-000001', 'deal', { stage: 'a', amount: 300, score: 2, owner: 'u-me', secret: 's1' })],
    ['deal-000002', rec('deal-000002', 'deal', { stage: 'b', amount: 500, score: 5, owner: 'u-other', secret: 's2' })],
    ['task-000001', rec('task-000001', 'task', { note: 'n1' })],
    ['memo-000001', rec('memo-000001', 'memo', { body: 'x' })],
  ])
  const links: Record<string, Array<{ name: string; direction: 'out' | 'in'; to: string }>> = { 'deal-000001': [{ name: 'task', direction: 'out', to: 'task-000001' }, { name: 'memo', direction: 'out', to: 'memo-000001' }], 'task-000001': [{ name: 'deal', direction: 'out', to: 'deal-000001' }] }
  const current = {
    role: 'business', ui: { bridge: 2 }, types: ['deal', 'task'], roles: { lead: {}, helper: {} },
    uses: { operations: { 'svc_update': { via: ['screen', 'plugin'] }, 'svc_gone': { via: ['plugin'] }, 'svc_delete': {} } },
    hands: { bridge: { deal: { fields: ['stage', 'amount', 'score', 'owner'], create: { fields: ['stage'], links: ['task'], state: null, place: 'company' } }, task: { fields: ['note'], create: { fields: ['note'], links: ['deal'], state: 'open', place: 'parent' } } } },
  }
  // 1.1.0: the same on a bridge-4 screen; 1.2.0: bridge 4 without `hands` (every type of its own, every field).
  const manifest = (version: string) => version === '1.0.0' ? current
    : version === '1.1.0' ? { ...current, ui: { bridge: 4 } }
      : version === '1.2.0' ? { ...current, ui: { bridge: 4 }, types: ['deal', 'task'], hands: undefined }
        // 3.0.0: a bridge-4 screen of the app part `state.uiApp` says (outside.page needs OUTSIDE_PAGE_NEEDS_UI_APP).
        : version === '3.0.0' ? { ...current, ui: { bridge: 4, app: state.uiApp } }
        // 3.1.0: a bridge-1 screen that names app part 3 (only its bridge keeps outside.page from it).
        : version === '3.1.0' ? { ...current, ui: { bridge: 1, app: 3 } }
        : { role: 'business', ui: { bridge: 1 }, types: ['deal'], roles: {}, uses: { operations: { 'svc_update': { via: ['plugin'] } } } }
  // Bridge 4 (records.mails): 2.0.0 has a step that drafts mail, 2.1.0 only one that does not.
  const manifestOf = (version: string) => version.startsWith('2.')
    ? { ...manifest('1.0.0'), ui: { bridge: 4 }, steps: { thank: { tools: version === '2.0.0' ? ['records', 'outbound_draft'] : ['records'] } } }
    : manifest(version)
  const me: Member = { companyId: 'co', userId: 'u-me', role: 'member' } as Member
  // A read of the membership turns stale at the next await: a read past it (on what the membership allowed) is logged.
  const fresh = (what: string) => { if (state.stale) log.push(`${what} read after an await since the membership was read`) }
  const readable = (as: Member, id: string) => { fresh('record'); return (as.userId === 'u-me' || (as.userId === 'u-other' && id === 'deal-000001')) && records.has(id) }
  const writeDone = () => { if (state.revokeOnWrite) state.listed = false; if (state.demoteOnWrite) state.member = false; if (state.unshelveOnWrite) state.shelved = false }
  const deps: OperationsDoorDeps = {
    listed: async () => (state.listed ? [{ id: 'p', version: '1.0.0', fingerprint: 'f1', use: 'current' }, { id: 'p', version: '0.9.0', fingerprint: 'f0', use: 'pinned' },
      { id: 'p', version: '1.1.0', fingerprint: 'f11', use: 'pinned' }, { id: 'p', version: '1.2.0', fingerprint: 'f12', use: 'pinned' },
      { id: 'p', version: '2.0.0', fingerprint: 'f2', use: 'pinned' }, { id: 'p', version: '2.1.0', fingerprint: 'f3', use: 'pinned' },
      { id: 'p', version: '3.0.0', fingerprint: 'f30', use: 'pinned' }, { id: 'p', version: '3.1.0', fingerprint: 'f31', use: 'pinned' }] : []),
    // The grant can end right after a check of it (before the next await resolves): only a check with no await
    // between it and the read sees that.
    listedNow: () => { const now = state.listed; if (state.endGrantAfterCheck) queueMicrotask(() => { state.listed = false }); return now },
    // Sealing as plain text that says to whom it was given (adapters/sealed-text.ts is the real one, tested on its own).
    cursors: {
      seal: (plain, context) => `${plain}@${context.split('\n').join('/')}`,
      open: (sealed, context) => (sealed.endsWith(`@${context.split('\n').join('/')}`) ? sealed.slice(0, sealed.lastIndexOf('@')) : null),
    },
    shelf: { find: (_c: string, _p: string, v: string) => (state.shelved ? { pkg: { manifest: manifestOf(v) } } : null) } as never,
    records: {
      query: (_m, body) => {
        fresh('query')
        const b = body as { type: string; sort?: unknown }
        const rows = [...records.values()].filter(r => r.type === b.type)
        return { ok: true, value: { total: rows.length, records: rows, asked: Object.keys(b).sort() } } as never
      },
      get: (m, id) => {
        if (!readable(m, id)) return { ok: false, kind: 'not-found', body: { error: 'ない', code: 'RECORD_NOT_FOUND' } } as never
        return { ok: true, value: { record: records.get(id)!, links: (links[id] ?? []).map(l => ({ name: l.name, direction: l.direction, record: records.get(l.to)! })).concat(id === 'deal-000001' ? [{ name: 'file', direction: 'out', path: 'a.md' } as never] : []) } } as never
      },
      all: (_m, body) => {
        fresh('records')
        const b = body as { type: string; fields?: Record<string, { in?: string[] }> }
        const rows = [...records.values()].filter(r => r.type === b.type && Object.entries(b.fields ?? {}).every(([f, c]) => !c.in || c.in.includes(String(r.fields[f]))))
        return { ok: true, value: { records: rows, complete: true } }
      },
      // The ledger's numbers: 7 now; after 3, the two deals (the core's reading of the ledger is tested on the real one).
      changesAfter: (_m, type, afterSeq) => {
        fresh('changes')
        if (afterSeq === null) return { ok: true, value: { records: [], cursor: 7, more: false } }
        return { ok: true, value: { records: [...records.values()].filter(r => r.type === type), cursor: 7, more: afterSeq < 3 } }
      },
      typeOf: (_m, type) => (fresh('type'), type === 'deal' ? DEAL : type === 'task' ? TASK : type === 'memo' ? MEMO : null),
    },
    listOutside: (_m, type, opts) => {
      fresh('list')
      if (!state.outside) return null
      log.push(`listOutside ${type} ${JSON.stringify(opts)}`)
      return { name: '外の道具', state: opts.start ? 'reading' : 'read', readAt: '2026-01-02T03:04:05.000Z' }
    },
    // The page of the deals the plugin brought in (the core's building of it is tested on the real one).
    // Any record's: the door's own checks (its type, the reading, the screen's app part) are what refuse.
    outsidePage: async (_c, _p, id) => {
      if (state.demoteOnPage) state.member = false
      return id === 'task-000001' ? null : { url: `https://app.example.com/deal/${id}`, still: () => !state.pageMoved }
    },
    names: (_m, ids) => (fresh('names'), Object.fromEntries(ids.filter(i => i.startsWith('u-')).map(i => [i, `name of ${i}`]))),
    holdsRole: (_c, _p, role) => (fresh('roles'), role === 'lead'),
    // lead: the member and another who reads deal-000001; helper: one who reads nothing, and an id that is no member.
    roleHolders: (_c, _p, role) => (fresh('roles'), role === 'lead' ? ['u-other', 'u-me'] : ['u-outside', 'x-gone']),
    checkPlace: async (_m, body) => { log.push(`checkPlace ${JSON.stringify(body)}`); writeDone(); return (body as { folder?: string }).folder === 'nope' ? { ok: false, kind: 'invalid', body: { error: 'その場所には置けません', code: 'BAD_PLACE' } } as never : { ok: true, value: null } },
    create: (m, actor, body, chosen) => {
      log.push(`create ${JSON.stringify({ actor, body, id: chosen.id })}`)
      writeDone()
      const b = body as { type: string; title: string; fields: Record<string, string> }
      if (b.title === 'rule') return { ok: false, kind: 'conflict', body: RULES_BROKEN } as never
      const r = { ...rec(chosen.id, b.type, b.fields), title: b.title }
      records.set(chosen.id, r)
      return { ok: true, value: { record: r } }
    },
    memberNow: (_c, userId) => {
      // Anyone `u-…` is a member (u-stranger one who reads no record here), but u-gone, who left; anyone else is no member.
      if (userId !== me.userId) return userId.startsWith('u-') && userId !== 'u-gone' ? { ...me, userId } as Member : null
      state.stale = false; queueMicrotask(() => { state.stale = true }); return state.member ? me : null
    },
    act: async (_m, actor, id, action, body) => {
      log.push(`act ${JSON.stringify({ actor, id, action, body })}`)
      writeDone()
      if (action === 'nope') return { ok: false, kind: 'forbidden', body: { error: 'x', code: 'NOT_VIA' } } as never
      if (action === 'rule') return { ok: false, kind: 'conflict', body: RULES_BROKEN } as never
      if (action === 'rule_on_screen') return { ok: false, kind: 'conflict', body: { ...RULES_BROKEN, error: '段階 b には点が要ります（足りない欄: 点）', unmet: RULES_BROKEN.unmet.filter(u => u.rule === 'on_screen') } } as never
      if (action === 'conflict') return { ok: false, kind: 'conflict', body: { error: '先に変わりました', code: 'VERSION_CONFLICT' } } as never
      return { ok: true, value: { record: records.get(id)!, entry: { changes: [{ field: 'stage', before: 'a', after: 'b' }, { field: 'secret', before: 's', after: 't' }, { field: 'links.task', before: '', after: 'task-000001' }, { field: 'links.memo', before: '', after: 'memo-000001' }, { field: 'state', before: 'open', after: 'open' }] } } }
    },
    requestApproval: async (_m, actor, pluginId, target, operation, body) => {
      log.push(`requestApproval ${JSON.stringify({ actor, pluginId, target, operation, body })}`)
      writeDone()
      if ((body as { rule?: boolean }).rule) return { ok: false, kind: 'conflict', body: RULES_BROKEN } as never
      if (operation === 'svc_gone') return { ok: false, kind: 'not-found', body: { error: 'x', code: 'OPERATION_NOT_FOUND' } } as never
      return { ok: true, value: { outcome: 'approval-requested', approval: { id: 'ap1', before: 'stale card' }, existing: false } }
    },
    approvalCard: async () => ({ ok: true, value: { approval: { id: 'ap1', card: 'as seen now' } } }),
    // The member's own mails about a record, as outbound mail views them (with what sending needs, which a screen never gets).
    mailsAbout: (m, recordId) => {
      fresh('mails')
      log.push(`mailsAbout ${m.userId} ${recordId}`)
      return [state.wordsByHuman ? { ...(MAIL_VIEW as object), wordsBy: 'human' } as never : MAIL_VIEW]
    },
    // The core's typed operation (plugin-operations.ts `run`, updates only) and its undo: the full view, trimmed by the door.
    runUpdate: async (_m, actor, pluginId, recordId, operation, body) => {
      log.push(`runUpdate ${JSON.stringify({ actor, pluginId, recordId, operation, body })}`)
      writeDone()
      if ((body as { fields: Record<string, unknown> }).fields.amount !== undefined) return { ok: false, kind: 'conflict', body: { error: '承認が要ります', code: 'APPROVAL_REQUIRED', fields: ['amount'] } } as never
      return { ok: true, value: { operation: { id: 'op-00000001', state: 'applied', undoable: true, changes: [{ field: 'stage', before: 'a', after: 'b' }], recordTitle: 'secret title' }, record: { id: recordId, version: 8 } } } as never
    },
    undoLast: async (_m, pluginId, operationId, last) => {
      log.push(`undoLast ${JSON.stringify({ pluginId, operationId, last })}`)
      writeDone()
      if (operationId === 'op-moved-on') return { ok: false, kind: 'conflict', body: { error: 'このあとに変わったため、元に戻せません', code: 'CHANGED_SINCE' } } as never
      if (operationId === 'op-not-here') return { ok: false, kind: 'not-found', body: { error: 'その操作はありません', code: 'OPERATION_RECORD_NOT_FOUND' } } as never
      return { ok: true, value: { operation: { id: 'op-00000002', state: 'applied', undoable: false, changes: [] }, record: { id: last.recordId, version: 9 } } } as never
    },
    // The core's undo rule (plugin-operation-undo.ts `undoableOn`) stands in as its plain part here: the answer's shape is what is pinned.
    undoableOn: async (m, _pluginId, _recordId, ops) => new Map(ops.map(o => {
      const goes = o.operation !== 'undo' && o.state === 'applied' && o.undoneBy === null && o.actorId === m.userId
      return [o.id, { undoable: goes, fields: goes ? Object.keys(JSON.parse(o.fields) as object) : [] }]
    })),
    operationsOn: (m, pluginId, recordId) => {
      fresh('operations')
      if (!readable(m, recordId)) return { ok: false, kind: 'not-found', body: { error: 'ない', code: 'OPERATION_RECORD_NOT_FOUND' } } as never
      const op = (id: string, actorId: string, fields: Record<string, unknown>, state: string, recordVersion: number | null, more: Record<string, unknown> = {}) =>
        ({ id, pluginId, operation: 'svc_update', recordId, actorId, actorKind: 'human', fields: JSON.stringify(fields), state, reason: null, recordVersion, undoneBy: null, createdAt: `2026-12-2${id.slice(-1)}T00:00:00.000Z`, ...more })
      return { ok: true, value: { outside: '外の道具', operations: [
        // Newer than all of them: 60 writes of a field the screen is not handed (they must not take the places shown).
        ...Array.from({ length: 60 }, (_, i) => op(`hidden-${i}9`, 'u-me', { secret: i }, 'applied', null)),
        // It asked a field the screen is not handed too (unchanged there): its reason is not told.
        op('op7', 'u-me', { stage: 'a', secret: 's1' }, 'applied', 1),
        // Another person's (a member who does not read this record), applied: not this member's to write back.
        op('op6', 'u-stranger', { score: 3 }, 'applied', 2),
        op('op5', 'u-gone', { amount: 1 }, 'failed', null),
        op('op4', 'u-me', { stage: 'c' }, 'applied', 3),
        op('op3', 'u-me', { secret: 'x' }, 'applied', 2, { actorKind: 'ai' }),
        op('op2', 'u-stranger', { stage: 'b', secret: 'y' }, 'external-ok', null, { reason: 'records-off' }),
        op('op1', 'u-me', { stage: 'a' }, 'applied', 1, { actorKind: 'ai' }),
      ] } } as never
    },
    // The record's company spreadsheets (services/sheet-copies.ts `statusOf`): asked only after the record was found readable.
    sheetStatus: (_co, pluginId, recordId) => (fresh('sheets'), [{ label: `係数表（${pluginId}・${recordId}）`, status: 'behind' as const }]),
    sheetsLeftOut: () => (fresh('sheets'), []),
    // Version 3's entry is hidden from this reader (a link into another member's .personal/, say).
    // Its 経緯's entries as the reader is shown them (values of a field the screen is not handed among them).
    shownEntries: (m, recordId) => (fresh('ledger'), readable(m, recordId) ? new Map([
      // A source the screen may open (a deal), one of a type it is not given (a memo), one it cannot read.
      [1, { note: '会議で決まったため', changes: [{ field: 'stage', before: null, after: 'a' }], from: ['deal-000002', 'memo-000001', 'meeting-000001'], at: '2026-12-20T01:00:00.000Z', action: 'set_stage', actorId: 'u-me', cause: 'plugin' as const, whole: true }],
      // Its reason may speak of the field the screen is not handed.
      [2, { note: '内緒の欄が x になったため', changes: [{ field: 'secret', before: 'ひみつ', after: 'x' }, { field: 'score', before: 1, after: 3 }, { field: 'place.folder', before: '', after: '人事/内緒' }], from: [], at: '2026-12-20T02:00:00.000Z', action: 'set_secret', actorId: 'x-gone', cause: 'ai' as const, whole: true }],
      // Only a field the screen is not handed and the title line: not told at all.
      [4, { note: '題名を直した', changes: [{ field: 'secret', before: 'x', after: 'y' }, { field: 'record.title', before: '旧', after: '新（内緒の名前）' }], from: [], at: '2026-12-20T04:00:00.000Z', action: 'rename', actorId: 'u-me', cause: 'person' as const, whole: true }],
    ]) : null),
    // The requests about a record the member reads (services/approvals.ts `onRecord`): one decided, one waiting.
    approvalsOn: (m, pluginId, operations, recordId) => {
      fresh('approvals')
      log.push(`approvalsOn ${JSON.stringify({ as: m.userId, pluginId, operations, recordId })}`)
      return recordId !== 'deal-000001' ? [] : [
        { id: 'ap2', operation: 'svc_update', state: 'approved', askedAt: '2026-12-20T02:00:00.000Z', requestedBy: 'u-me', asked: [{ field: 'stage', after: 'b' }, { field: 'secret', after: 't' }], waitingFor: [], outcome: { by: 'u-other', at: '2026-12-20T03:00:00.000Z', note: '確かめました' } },
        { id: 'ap1', operation: 'svc_update', state: 'pending', askedAt: '2026-12-20T01:00:00.000Z', requestedBy: 'u-me', asked: [{ field: 'amount', after: 900 }], waitingFor: ['u-other', 'x-gone'], outcome: null },
      ]
    },
    compute: { run: async () => ({ ok: false, reason: 'error', message: 'not here' }) },
    confirmations: { keep: () => {} },
    now: () => '2026-12-21T00:00:00.000Z',
    works: {
      list: (m, view) => { fresh('works'); return { ok: true, value: { works: [], view, as: m.userId } } },
      create: async (m, body) => { log.push(`works.create ${JSON.stringify(body)}`); return { ok: true, value: { id: 'wk1', as: m.userId } } },
      confirm: async (_m, id, body) => { log.push(`works.confirm ${id} ${JSON.stringify(body)}`); return { ok: true, value: { id, state: 'waiting' } } },
      drop: (_m, id, body) => { log.push(`works.drop ${id} ${JSON.stringify(body)}`); return { ok: true, value: { id, state: 'dropped' } } },
      stop: (_m, id) => { log.push(`works.stop ${id}`); return { ok: true, value: { id, state: 'stopped' } } },
    },
  }
  return { door: createOperationsDoor(deps), me, state, log, records }
}

type Call = { via: 'bridge'; version?: string; op: string; args: Record<string, unknown>; before?: (s: ReturnType<typeof world>['state']) => void } | { via: 'phone'; op: string; args: unknown; before?: (s: ReturnType<typeof world>['state']) => void }

const CALLS: Record<string, Call> = {
  'query a handed type': { via: 'bridge', op: 'records.query', args: { type: 'deal' } },
  'query a type not handed': { via: 'bridge', op: 'records.query', args: { type: 'memo' } },
  'query filtering by a field not handed': { via: 'bridge', op: 'records.query', args: { type: 'deal', fields: { secret: 's1' } } },
  'query sorting by a field not handed': { via: 'bridge', op: 'records.query', args: { type: 'deal', sort: { field: 'secret' } } },
  'query linked to a readable record, one hop': { via: 'bridge', op: 'records.query', args: { type: 'task', linkedTo: { id: 'deal-000001' } } },
  'query linked two hops': { via: 'bridge', op: 'records.query', args: { type: 'task', linkedTo: { id: 'deal-000001', hops: 2 } } },
  'query linked to a record of another type': { via: 'bridge', op: 'records.query', args: { type: 'task', link: { name: 'deal', id: 'memo-000001' } } },
  'query on the old version (every field)': { via: 'bridge', version: '0.9.0', op: 'records.query', args: { type: 'deal', fields: { secret: 's1' } } },
  'get a handed record': { via: 'bridge', op: 'records.get', args: { recordId: 'deal-000001' } },
  'get a record of another type': { via: 'bridge', op: 'records.get', args: { recordId: 'memo-000001' } },
  'get a missing record': { via: 'bridge', op: 'records.get', args: { recordId: 'deal-000009' } },
  'outside page of a record': { via: 'bridge', version: '3.0.0', op: 'outside.page', args: { recordId: 'deal-000001' } },
  'outside page of a record of another type': { via: 'bridge', version: '3.0.0', op: 'outside.page', args: { recordId: 'memo-000001' } },
  'outside page of a record with none': { via: 'bridge', version: '3.0.0', op: 'outside.page', args: { recordId: 'task-000001' } },
  'outside page of a record not read': { via: 'bridge', version: '3.0.0', op: 'outside.page', args: { recordId: 'deal-000009' } },
  'outside page, the member removed meanwhile': { via: 'bridge', version: '3.0.0', op: 'outside.page', args: { recordId: 'deal-000001' }, before: s => { s.demoteOnPage = true } },
  'outside page, the connection changed meanwhile': { via: 'bridge', version: '3.0.0', op: 'outside.page', args: { recordId: 'deal-000001' }, before: s => { s.pageMoved = true } },
  // App 0.9.0 is part 2: it relays a server op unread and would hand the URL to the screen.
  'outside page on a screen for an app that would hand it the URL': { via: 'bridge', version: '3.0.0', op: 'outside.page', args: { recordId: 'deal-000001' }, before: s => { s.uiApp = 2 } },
  'outside page on a bridge-1 screen': { via: 'bridge', version: '3.1.0', op: 'outside.page', args: { recordId: 'deal-000001' } },
  'get on the old version': { via: 'bridge', version: '0.9.0', op: 'records.get', args: { recordId: 'deal-000001' } },
  'count by a handed field': { via: 'bridge', op: 'records.count', args: { type: 'deal', by: 'stage' } },
  'count by a field not handed': { via: 'bridge', op: 'records.count', args: { type: 'deal', by: 'secret' } },
  'count on a bridge-1 screen': { via: 'bridge', version: '0.9.0', op: 'records.count', args: { type: 'deal' } },
  'sum money': { via: 'bridge', op: 'records.sum', args: { type: 'deal', field: 'amount', by: 'stage' } },
  'sum a plain number': { via: 'bridge', op: 'records.sum', args: { type: 'deal', field: 'score' } },
  'sum a choice': { via: 'bridge', op: 'records.sum', args: { type: 'deal', field: 'stage' } },
  'names': { via: 'bridge', op: 'people.names', args: { ids: ['u-me', 'u-other', 'u-nobody'] } },
  'roles': { via: 'bridge', op: 'me.roles', args: {} },
  'act': { via: 'bridge', op: 'records.act', args: { recordId: 'deal-000001', action: 'go', args: { x: 1 }, expectedVersion: 1 } },
  'act not via plugin': { via: 'bridge', op: 'records.act', args: { recordId: 'deal-000001', action: 'nope', expectedVersion: 1 } },
  'act with the engine\'s own refusal': { via: 'bridge', op: 'records.act', args: { recordId: 'deal-000001', action: 'conflict', expectedVersion: 1 } },
  'act on a record of another type': { via: 'bridge', op: 'records.act', args: { recordId: 'memo-000001', action: 'go', expectedVersion: 1 } },
  'act, the grant taken away meanwhile': { via: 'bridge', op: 'records.act', args: { recordId: 'deal-000001', action: 'go', expectedVersion: 1 }, before: s => { s.revokeOnWrite = true } },
  // Still listed, but the package left the shelf: only asking the grant again (not the listing alone) sees it.
  'act, the package off the shelf meanwhile': { via: 'bridge', op: 'records.act', args: { recordId: 'deal-000001', action: 'go', expectedVersion: 1 }, before: s => { s.unshelveOnWrite = true } },
  'act, the member removed meanwhile': { via: 'bridge', op: 'records.act', args: { recordId: 'deal-000001', action: 'go', expectedVersion: 1 }, before: s => { s.demoteOnWrite = true } },
  'create as declared': { via: 'bridge', op: 'records.create', args: { type: 'deal', title: '新しい案件', requestId: 'req-00001', fields: { stage: 'a' }, links: { task: ['task-000001'] } } },
  'create with a field not declared': { via: 'bridge', op: 'records.create', args: { type: 'deal', title: 'x', requestId: 'req-00002', fields: { secret: 'a' } } },
  'create with a folder on a company place': { via: 'bridge', op: 'records.create', args: { type: 'deal', title: 'x', requestId: 'req-00003', folder: 'f' } },
  'create under a readable parent': { via: 'bridge', op: 'records.create', args: { type: 'task', title: '子', requestId: 'req-00004', fields: { note: 'n' }, links: { deal: 'deal-000001' } } },
  'create under a parent of another type': { via: 'bridge', op: 'records.create', args: { type: 'task', title: '子', requestId: 'req-00005', links: { deal: 'memo-000001' } } },
  'create, the grant taken away meanwhile': { via: 'bridge', op: 'records.create', args: { type: 'deal', title: 'x', requestId: 'req-00006' }, before: s => { s.revokeOnWrite = true } },
  'approval request': { via: 'bridge', op: 'approvals.request', args: { recordId: 'deal-000001', operation: 'svc_update', input: { a: 1 } } },
  'approval request not via plugin': { via: 'bridge', op: 'approvals.request', args: { recordId: null, operation: 'svc_delete', input: {} } },
  'approval request for a gone operation': { via: 'bridge', op: 'approvals.request', args: { recordId: null, operation: 'svc_gone', input: {} } },
  'approval request on the old version (whole card)': { via: 'bridge', version: '0.9.0', op: 'approvals.request', args: { recordId: 'deal-000001', operation: 'svc_update', input: {} } },
  'approval request, the member removed meanwhile': { via: 'bridge', op: 'approvals.request', args: { recordId: null, operation: 'svc_update', input: {} }, before: s => { s.demoteOnWrite = true } },
  'history of a handed record': { via: 'bridge', version: '1.1.0', op: 'records.history', args: { recordId: 'deal-000001' } },
  'history of a record of another type': { via: 'bridge', version: '1.1.0', op: 'records.history', args: { recordId: 'memo-000001' } },
  'history of a missing record': { via: 'bridge', version: '1.1.0', op: 'records.history', args: { recordId: 'deal-000009' } },
  'history on a bridge-1 screen': { via: 'bridge', version: '0.9.0', op: 'records.history', args: { recordId: 'deal-000001' } },
  'trail of a handed record': { via: 'bridge', version: '1.1.0', op: 'records.trail', args: { recordId: 'deal-000001' } },
  'trail of a record of another type': { via: 'bridge', version: '1.1.0', op: 'records.trail', args: { recordId: 'memo-000001' } },
  'trail of a missing record': { via: 'bridge', version: '1.1.0', op: 'records.trail', args: { recordId: 'deal-000009' } },
  'changes, first call (only where to start)': { via: 'bridge', version: '1.1.0', op: 'changes.since', args: { type: 'deal' } },
  'changes since a cursor': { via: 'bridge', version: '1.1.0', op: 'changes.since', args: { type: 'deal', cursor: '3@co/p/u-me/deal' } },
  'changes, more left': { via: 'bridge', version: '1.1.0', op: 'changes.since', args: { type: 'deal', cursor: '1@co/p/u-me/deal' } },
  'changes of a type not handed': { via: 'bridge', version: '1.1.0', op: 'changes.since', args: { type: 'memo', cursor: '3@co/p/u-me/memo' } },
  'changes with a cursor given for another type': { via: 'bridge', version: '1.1.0', op: 'changes.since', args: { type: 'task', cursor: '3@co/p/u-me/deal' } },
  'changes with a cursor given to another person': { via: 'bridge', version: '1.1.0', op: 'changes.since', args: { type: 'deal', cursor: '3@co/p/u-other/deal' } },
  'changes with a cursor not sealed': { via: 'bridge', version: '1.1.0', op: 'changes.since', args: { type: 'deal', cursor: '3' } },
  'changes with a cursor not given by the server': { via: 'bridge', version: '1.1.0', op: 'changes.since', args: { type: 'deal', cursor: '2026-12-19T00:00:00.000Z~' } },
  'changes on a bridge-1 screen': { via: 'bridge', version: '0.9.0', op: 'changes.since', args: { type: 'deal', cursor: '3@co/p/u-me/deal' } },
  'linked, held to the handed types (no file, no field)': { via: 'bridge', version: '1.1.0', op: 'records.linked', args: { recordId: 'deal-000001' } },
  'linked, only the plugin types (no file, no field)': { via: 'bridge', version: '1.2.0', op: 'records.linked', args: { recordId: 'deal-000001' } },
  'linked of a record of another type': { via: 'bridge', version: '1.2.0', op: 'records.linked', args: { recordId: 'memo-000001' } },
  'linked of a missing record': { via: 'bridge', version: '1.1.0', op: 'records.linked', args: { recordId: 'deal-000009' } },
  'linked on a bridge-2 screen': { via: 'bridge', op: 'records.linked', args: { recordId: 'deal-000001' } },
  'me': { via: 'bridge', version: '1.1.0', op: 'me.person', args: {} },
  'me, no longer a member': { via: 'bridge', version: '1.1.0', op: 'me.person', args: {}, before: s => { s.member = false } },
  'approvals of a record, hands written (no values, no words)': { via: 'bridge', version: '1.1.0', op: 'approvals.status', args: { recordId: 'deal-000001' } },
  'approvals of a record, every field': { via: 'bridge', version: '1.2.0', op: 'approvals.status', args: { recordId: 'deal-000001' } },
  'approvals of a record of another type': { via: 'bridge', version: '1.2.0', op: 'approvals.status', args: { recordId: 'memo-000001' } },
  'correct, a handed field': { via: 'bridge', version: '1.1.0', op: 'records.correct', args: { recordId: 'deal-000001', operation: 'svc_update', expectedVersion: 7, fields: { stage: 'b' } } },
  'correct, a field not handed (nothing asked)': { via: 'bridge', version: '1.1.0', op: 'records.correct', args: { recordId: 'deal-000001', operation: 'svc_update', expectedVersion: 7, fields: { secret: 't' } } },
  'correct, a field that needs approval': { via: 'bridge', version: '1.1.0', op: 'records.correct', args: { recordId: 'deal-000001', operation: 'svc_update', expectedVersion: 7, fields: { amount: 1 } } },
  'correct, every field (no hands)': { via: 'bridge', version: '1.2.0', op: 'records.correct', args: { recordId: 'deal-000001', operation: 'svc_update', expectedVersion: 7, fields: { secret: 't' } } },
  'correct on a bridge-3 screen': { via: 'bridge', version: '1.0.0', op: 'records.correct', args: { recordId: 'deal-000001', operation: 'svc_update', expectedVersion: 7, fields: { stage: 'b' } } },
  'correct of a missing record': { via: 'bridge', version: '1.1.0', op: 'records.correct', args: { recordId: 'deal-000009', operation: 'svc_update', expectedVersion: 7, fields: { stage: 'b' } } },
  'correct, removed meanwhile': { via: 'bridge', version: '1.1.0', op: 'records.correct', args: { recordId: 'deal-000001', operation: 'svc_update', expectedVersion: 7, fields: { stage: 'b' } }, before: s => { s.demoteOnWrite = true } },
  'correct, the grant taken away meanwhile': { via: 'bridge', version: '1.1.0', op: 'records.correct', args: { recordId: 'deal-000001', operation: 'svc_update', expectedVersion: 7, fields: { stage: 'b' } }, before: s => { s.revokeOnWrite = true } },
  'correct, the package off the shelf meanwhile': { via: 'bridge', version: '1.1.0', op: 'records.correct', args: { recordId: 'deal-000001', operation: 'svc_update', expectedVersion: 7, fields: { stage: 'b' } }, before: s => { s.unshelveOnWrite = true } },
  'undo the last change': { via: 'bridge', version: '1.1.0', op: 'records.undo', args: { recordId: 'deal-000001', operationId: 'op-00000001' } },
  'undo, changed since': { via: 'bridge', version: '1.1.0', op: 'records.undo', args: { recordId: 'deal-000001', operationId: 'op-moved-on' } },
  'undo, not of this record': { via: 'bridge', version: '1.1.0', op: 'records.undo', args: { recordId: 'deal-000001', operationId: 'op-not-here' } },
  'undo of a missing record': { via: 'bridge', version: '1.1.0', op: 'records.undo', args: { recordId: 'deal-000009', operationId: 'op-00000001' } },
  'approvals of a missing record': { via: 'bridge', version: '1.1.0', op: 'approvals.status', args: { recordId: 'deal-000009' } },
  'a work through the bridge': { via: 'bridge', op: 'works.list', args: {} },
  'an unknown op': { via: 'bridge', op: 'records.delete', args: { recordId: 'deal-000001' } },
  'the grant ended right after it was checked': { via: 'bridge', op: 'records.get', args: { recordId: 'deal-000001' }, before: s => { s.endGrantAfterCheck = true } },
  'the grant gone': { via: 'bridge', op: 'records.get', args: { recordId: 'deal-000001' }, before: s => { s.listed = false } },
  'no longer a member': { via: 'bridge', op: 'records.get', args: { recordId: 'deal-000001' }, before: s => { s.member = false } },
  'phone: works mine': { via: 'phone', op: 'works.list', args: {} },
  'phone: works check': { via: 'phone', op: 'works.list', args: { view: 'check' } },
  'phone: request': { via: 'phone', op: 'works.request', args: { words: '競合を調べて\n詳しく', doneWhen: '一覧がある', ref: 'r1' } },
  'phone: request with a source': { via: 'phone', op: 'works.request', args: { words: 'x', doneWhen: 'y', ref: 'r2', source: 'chat' } },
  'phone: confirm': { via: 'phone', op: 'works.confirm', args: { workId: 'wk1', version: 1, place: 'cloud' } },
  'phone: drop': { via: 'phone', op: 'works.drop', args: { workId: 'wk1', version: 1 } },
  'phone: stop': { via: 'phone', op: 'works.stop', args: { workId: 'wk1' } },
  'phone: a record': { via: 'phone', op: 'records.get', args: { recordId: 'deal-000001' } },
  'phone: no args': { via: 'phone', op: 'works.list', args: undefined },
  'phone: no longer a member': { via: 'phone', op: 'works.list', args: {}, before: s => { s.member = false } },
}

describe('口の答えは、口の作りを変えても同じ（入口ごとの答えの写し）', () => {
  it.each(Object.keys(CALLS))('%s', async name => {
    const c = CALLS[name]
    const w = world()
    c.before?.(w.state)
    const answer = c.via === 'bridge'
      ? await w.door.bridge(w.me, { pluginId: 'p', version: c.version ?? '1.0.0', op: c.op, args: c.args })
      : await w.door.phone(w.me, { op: c.op, args: c.args })
    expect({ answer, wrote: w.log }).toMatchSnapshot()
  })
})

describe('決まりの断りは、画面に渡した欄の決まりだけを言う（渡していない欄の中身が分からないように）', () => {
  const call = async (op: string, args: Record<string, unknown>, version = '1.0.0') => {
    const w = world()
    const r = await w.door.bridge(w.me, { pluginId: 'p', version, op, args })
    expect(r.ok).toBe(false)
    return (r as { body: { error: string; unmet: Array<{ rule: string }> } }).body
  }
  const NOT_SHOWN = 'この画面に出ていない欄にも決まりがあります。当たっていないか、ACB でこの仕事を開いて確かめてください。'

  it('操作: 渡していない欄を when か need に持つ決まりは、名前も言葉も出さず、ほかにもあると1行で言う', async () => {
    const body = await call('records.act', { recordId: 'deal-000001', action: 'rule', expectedVersion: 1 })
    expect(body.unmet.map(u => u.rule)).toEqual(['on_screen'])
    expect(body.error).toBe(`段階 b には点が要ります（足りない欄: 点）\n${NOT_SHOWN}`)
    expect(JSON.stringify(body)).not.toMatch(/内緒|secret|needs_hidden|when_hidden/)
  })
  it('出ていない欄の決まりがあることは、それが当たった時だけでなく、いつも言う（言うかどうかで、その決まりの when が分からないように）', async () => {
    const body = await call('records.act', { recordId: 'deal-000001', action: 'rule_on_screen', expectedVersion: 1 })
    expect(body).toMatchObject({ unmet: [{ rule: 'on_screen' }], error: `段階 b には点が要ります（足りない欄: 点）\n${NOT_SHOWN}` })
  })
  it('作る時と承認のお願いも同じ。作る記録の型が分からない承認のお願いは、どの決まりも言わない', async () => {
    const made = await call('records.create', { type: 'deal', title: 'rule', requestId: 'req-00009', fields: { stage: 'a' } })
    expect(made.unmet.map(u => u.rule)).toEqual(['on_screen'])
    const asked = await call('approvals.request', { recordId: 'deal-000001', operation: 'svc_update', input: { rule: true } })
    expect(asked.unmet.map(u => u.rule)).toEqual(['on_screen'])
    const fresh = await call('approvals.request', { recordId: null, operation: 'svc_update', input: { rule: true } })
    expect(fresh).toMatchObject({ unmet: [], error: NOT_SHOWN })
  })
  it('渡していない欄を変える承認のお願いは、何もせず断る（外で先に変わった時の答えに、その欄の今の値が出るため）', async () => {
    const w = world()
    const r = await w.door.bridge(w.me, { pluginId: 'p', version: '1.0.0', op: 'approvals.request', args: { recordId: 'deal-000001', operation: 'svc_update', input: { fields: { secret: 'x' } } } })
    expect(r).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
    expect(w.log).toEqual([])
    const handed = await w.door.bridge(w.me, { pluginId: 'p', version: '1.0.0', op: 'approvals.request', args: { recordId: 'deal-000001', operation: 'svc_update', input: { fields: { stage: 'b' } } } })
    expect(handed.ok).toBe(true)
  })
  it('hands のない版の画面（どの欄も渡す）には、エンジンの断りをそのまま渡す', async () => {
    expect(await call('records.act', { recordId: 'deal-000001', action: 'rule', expectedVersion: 1 }, '0.9.0')).toEqual(RULES_BROKEN)
  })
})

describe('画面が読むのは、本人のメールの見せる欄だけ（v3 段15 records.mails）', () => {
  const mails = async (args: Record<string, unknown>, version = '2.0.0', before?: (s: ReturnType<typeof world>['state']) => void) => {
    const w = world()
    before?.(w.state)
    return { answer: await w.door.bridge(w.me, { pluginId: 'p', version, op: 'records.mails', args }), log: w.log }
  }
  it('メールの下書きを作る手順のあるプラグインの画面には、見せる欄だけを渡す（宛先は名前だけ・送る時の印なし）', async () => {
    const { answer } = await mails({ recordId: 'deal-000001' })
    expect(answer).toEqual({ ok: true, value: { status: 200, value: { mails: [{
      id: 'outbound_message-000001', state: 'draft', channel: 'email', subject: 'お礼', body: '本日はありがとうございました',
      to: [{ name: '田中 太郎' }], ccCount: 1, attachments: [{ name: 'a.pdf', size: 10, bytesDeleted: false }],
      sentAt: null, updatedAt: '2026-12-22T00:00:00.000Z', lastChangedBy: 'ai',
    }] } } })
    for (const leak of ['@', 'sha256', 'gm-1', 'meeting-000001', 'hubspot', 'sources']) expect(JSON.stringify(answer)).not.toContain(leak)
  })
  it('lastChangedBy は件名・本文・宛先を書いた人：本人が直した文に AI がファイルだけ付けても、本人のまま', async () => {
    const { answer } = await mails({ recordId: 'deal-000001' }, '2.0.0', s => { s.wordsByHuman = true })
    expect((answer as never as { value: { value: { mails: Array<{ lastChangedBy: string }> } } }).value.value.mails[0].lastChangedBy).toBe('human')
  })
  it('メールを作る手順のないプラグイン・読めない記録・渡していない型・本人でなくなった時は、同じ断りで何も読まない', async () => {
    for (const [args, version, before] of [
      [{ recordId: 'deal-000001' }, '2.1.0', undefined],
      [{ recordId: 'deal-000001' }, '1.0.0', undefined],
      [{ recordId: 'deal-000009' }, '2.0.0', undefined],
      [{ recordId: 'memo-000001' }, '2.0.0', undefined],
      [{ recordId: 'deal-000001' }, '2.0.0', (s: ReturnType<typeof world>['state']) => { s.member = false }],
      [{ recordId: 'deal-000001' }, '2.0.0', (s: ReturnType<typeof world>['state']) => { s.listed = false }],
    ] as const) {
      const { answer, log } = await mails(args, version, before)
      expect(answer, JSON.stringify(args) + version).toEqual({ ok: false, kind: 'forbidden', body: { error: 'この画面からはできない操作です', code: 'PLUGIN_BRIDGE_REFUSED' } })
      expect(log).toEqual([])
    }
  })
})

describe('外の道具の写しの一覧（plugin-list-read.ts）', () => {
  it('一覧・件数・合計を画面が読むと、裏の読みを始め、答えに「いつの内容か」を添える。渡していない型では何も始めない', async () => {
    const outside = { name: '外の道具', state: 'reading', readAt: '2026-01-02T03:04:05.000Z' }
    for (const [op, args] of [['records.query', { type: 'deal' }], ['records.count', { type: 'deal' }], ['records.sum', { type: 'deal', field: 'amount' }]] as const) {
      const w = world()
      w.state.outside = true
      const answer = await w.door.bridge(w.me, { pluginId: 'p', version: '1.0.0', op, args })
      expect(answer, op).toMatchObject({ ok: true, value: { value: { outside } } })
      expect(w.log, op).toEqual(['listOutside deal {"start":true,"reads":true}'])
    }
    const w = world()
    w.state.outside = true
    expect((await w.door.bridge(w.me, { pluginId: 'p', version: '1.0.0', op: 'records.query', args: { type: 'memo' } })).ok).toBe(false)
    expect(w.log).toEqual([])
  })
})

describe('画面が変える操作は、画面の中で人が押した時だけ（ui.app 3 の画面・押した印はアプリが付ける）', () => {
  const ask = async (op: string, args: Record<string, unknown>, opts: { pressed?: true; uiApp?: number } = {}) => {
    const w = world()
    w.state.uiApp = opts.uiApp ?? 3
    const answer = await w.door.bridge(w.me, { pluginId: 'p', version: '3.0.0', op, args, ...(opts.pressed ? { pressed: true as const } : {}) })
    return { answer, wrote: w.log }
  }
  const NOT_PRESSED_ANSWER = { ok: false, kind: 'forbidden', body: { error: 'ボタンを押したときだけできます。もう一度押してください。', code: 'NOT_PRESSED' } }
  const act = { recordId: 'deal-000001', action: 'go', expectedVersion: 1 }
  const create = { type: 'deal', title: '新しい案件', requestId: 'req-00009', fields: { stage: 'a' } }
  const correct = { recordId: 'deal-000001', operation: 'svc_update', expectedVersion: 7, fields: { stage: 'b' } }
  const askOk = { recordId: 'deal-000001', operation: 'svc_update', input: { a: 1 } }

  it('押していない画面が、決まった操作・記録を作る・外へ直す・OK を頼むを呼ぶと、何も書かずに断る', async () => {
    for (const [op, args] of [['records.act', act], ['records.create', create], ['records.correct', correct], ['approvals.request', askOk]] as const) {
      const { answer, wrote } = await ask(op, args)
      expect(answer, op).toEqual(NOT_PRESSED_ANSWER)
      expect(wrote, op).toEqual([])
    }
  })
  it('押した印があれば、そのまま通る', async () => {
    const { answer, wrote } = await ask('records.act', act, { pressed: true })
    expect(answer.ok).toBe(true)
    expect(wrote.some(l => l.startsWith('act '))).toBe(true)
  })
  it('読む・計算するは押さなくてよい（画面は開いた時や時間で読む）', async () => {
    const { answer } = await ask('records.get', { recordId: 'deal-000001' })
    expect(answer.ok).toBe(true)
    // A computation answers whatever it answers (here the stand-in's own), never the press refusal.
    const computed = await ask('compute.run', { name: 'f', input: { a: 1 } })
    expect((computed.answer as { body?: { code?: string } }).body?.code).not.toBe('NOT_PRESSED')
  })
  it('印を送らないアプリ向けの画面（ui.app 2 まで）は、これまでどおり押さなくても通る', async () => {
    const { answer, wrote } = await ask('records.act', act, { uiApp: 2 })
    expect(answer.ok).toBe(true)
    expect(wrote.some(l => l.startsWith('act '))).toBe(true)
  })
  it('許されていない操作は、押した印があっても今までと同じ一つの断り（押したかどうかで何も分からない）', async () => {
    const { answer } = await ask('records.act', { recordId: 'memo-000001', action: 'go', expectedVersion: 1 }, { pressed: true })
    expect((answer as { body: { code: string } }).body.code).not.toBe('NOT_PRESSED')
  })
})
