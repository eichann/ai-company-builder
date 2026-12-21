/**
 * 承認のお願いの始まり (PR #1333 "Decisions for the owner": a company's own `approval` type file could change
 * `initial`, and the service made requests in that state — `initial: approved` made an approved request nobody
 * approved).
 *
 * Guards:
 * - a request the approvals service records starts 承認待ち (`pending`), whatever the company's definition says:
 *   the core decides where the approval machine starts;
 * - a definition of `approval` that starts anywhere else, may be created in another state, or adds a move into one
 *   of the machine's states (承認済み among them: only the approval screen moves those) is refused on every way a
 *   definition comes in, with a plain Japanese reason.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { applyRecordChanges, ensureCoreTypes, currentTypes } from '../../src/services/record-index'
import { createMigrationRecordWriter, createServiceRecordWriter, type ServiceRecordWriter } from '../../src/services/record-engine'
import { APPROVAL_INITIAL, approvalNext } from '../../../shared/core/approval-machine'
import { CORE_TYPE_FILES, coreTypeDefinitions, serviceMachineInitial } from '../../../shared/core/core-types'
import { validatePluginPackage } from '../../../shared/core/plugin-package'
import { parseTypeFile } from '../../../shared/core/record-types'

const TS = '2026-12-20T00:00:00.000Z'
let conn: Database.Database
let source: CompanyDataSource
let writer: ServiceRecordWriter
const PEOPLE = ['u-owner', 'u-alice', 'u-bob']

/** The core's approval file as a company would copy and extend it: version up, one line changed. */
function companyApproval(change: (text: string) => string): string {
  return change(CORE_TYPE_FILES.approval.replace(/^version: \d+$/m, 'version: 99'))
}

function sync(co: string, changes: Record<string, string>) {
  const handle = source.forCompany(co)
  sqliteTransactions(conn).run(() => applyRecordChanges(handle.records, {
    repoKey: 'company', scopeId: null, prefix: '', full: false, tip: 'a'.repeat(40), at: TS,
    changes: Object.entries(changes).map(([path, text]) => ({ path, text })),
    scopes: handle.scopes.listWithRules(),
  }))
}

function askApproval(co: string) {
  return writer.create(co, {
    type: 'approval', title: '金額の変更', folder: null,
    fields: { requested_by: 'u-alice', assignee: 'u-bob', operation: 'deals.update', payload_hash: 'sha256:aa', payload_version: 1 },
    actor: { id: 'u-alice', kind: 'human', source: null },
  })
}

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-root', 'a', '', 'company', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-root-r', 'a-root', 'everyone', NULL, 1, 1, ?)").run(TS)
  const records = source.forCompany('a').records
  records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records, TS)
  writer = createServiceRecordWriter({
    companyData: source, transactions: sqliteTransactions(conn),
    clock: { now: () => TS, nowMs: () => 0 },
    ids: { newId: () => 'x', newToken: () => Math.random().toString(16).slice(2).padEnd(16, '0') },
    isMember: (_c: string, userId: string) => PEOPLE.includes(userId),
    roleOf: (_c: string, userId: string) => (userId === 'u-owner' ? 'owner' : PEOPLE.includes(userId) ? 'member' : null),
    notify: () => {},
  })
})

describe('承認のお願いの始まり', () => {
  it('承認のお願いは、承認されていない状態からしか始まらない（会社の型ファイルが最初の状態を「承認済み」にしても）', () => {
    sync('a', { '.acb/types/approval.md': companyApproval(t => t.replace('initial: pending', 'initial: approved')) })
    const made = askApproval('a')
    // Recorded 承認待ち, or not recorded at all — never 承認済み without anyone approving.
    if (made.ok) expect(source.forCompany('a').records.states([made.record.id])[0]?.state).toBe('pending')
    expect(currentTypes(source.forCompany('a').records).get('approval')?.definition.initial).toBe('pending')
  })
})

/**
 * The ways a company's or a plugin's `approval` could decide the machine, each a definition that reads as a type file
 * (so only the machine rule refuses it), and one that only adds (accepted everywhere).
 */
const BAD: Record<string, string> = {
  '最初の状態が承認済み': companyApproval(t => t.replace('initial: pending', 'initial: approved')),
  '最初の状態が差し戻し': companyApproval(t => t.replace('initial: pending', 'initial: sent_back')),
  '差し戻しから作れる': companyApproval(t => t.replace('initial: pending', 'initial: pending\ncreate_states: [sent_back]')),
  '案として作れる': companyApproval(t => t.replace('initial: pending', 'initial: pending\nproposal_states: [sent_back]')),
  '承認待ちを終わりにする（だれの番でもなくなる）': companyApproval(t => t.replace('final: [approved', 'final: [pending, approved')),
  '承認済みを終わりでなくする': companyApproval(t => t.replace('final: [approved, stale', 'final: [stale')),
  'AI が承認待ちから動かす': companyApproval(t => t.replace('states: [pending, approved, sent_back, stale, withdrawn, failed]', 'states: [pending, approved, sent_back, stale, withdrawn, failed, on_hold]')
    .replace('---\n# 承認のお願い', 'actions:\n  park: { label: 置いておく, from: [pending], to: on_hold, who: [ai] }\n---\n# 承認のお願い')),
  'どの状態からでも動かせる欄の操作': companyApproval(t => t.replace('---\n# 承認のお願い', 'actions:\n  set_reason: { label: 理由を直す, who: [requested_by], args: { reason: long_text } }\n---\n# 承認のお願い')),
  '自分で承認済みにする操作': companyApproval(t => t.replace('---\n# 承認のお願い', 'actions:\n  self_approve: { label: 承認する, from: [pending], to: approved, who: [requested_by] }\n---\n# 承認のお願い')),
  '会社の状態から承認済みへ': companyApproval(t => t.replace('states: [pending, approved, sent_back, stale, withdrawn, failed]', 'states: [pending, approved, sent_back, stale, withdrawn, failed, on_hold]')
    .replace('---\n# 承認のお願い', 'actions:\n  resume: { label: 再開, from: [on_hold], to: approved, who: [assignee] }\n---\n# 承認のお願い')),
}
const GOOD = companyApproval(t => t.replace('  skill_destination:', '  memo:                { label: メモ, kind: long_text, source: server }\n  skill_destination:')
  .replace('states: [pending, approved, sent_back, stale, withdrawn, failed]', 'states: [pending, approved, sent_back, stale, withdrawn, failed, on_hold]')
  .replace('---\n# 承認のお願い', 'actions:\n  hold: { label: 保留にする, from: [on_hold], to: on_hold, who: [assignee] }\n---\n# 承認のお願い'))

describe('承認のお願いの型は、会社やプラグインが広げても、始まりと承認済みへの動きは本体のまま', () => {
  it('始まりは承認の遷移の表と同じ一つ（本体の型・作る係・表が同じ「承認待ち」を指し、そこからは承認も差し戻しもできる）', () => {
    expect(coreTypeDefinitions().find(d => d.name === 'approval')?.initial).toBe(APPROVAL_INITIAL)
    expect(serviceMachineInitial('approval', 'approved')).toBe(APPROVAL_INITIAL)
    expect(approvalNext(APPROVAL_INITIAL, 'approve')).toEqual({ ok: true, to: 'approved' })
    expect(approvalNext(APPROVAL_INITIAL, 'send_back')).toEqual({ ok: true, to: 'sent_back' })
  })

  it('どの書き方も型のファイルとしては読める（断るのは承認の決まりだけ）', () => {
    for (const [what, text] of Object.entries({ ...BAD, GOOD })) expect(parseTypeFile('approval', text).ok, what).toBe(true)
  })

  it('会社の型ファイル（.acb/types/approval.md）: 同期しても定義は変わらず、理由がやさしい言葉で残る', () => {
    for (const [what, text] of Object.entries(BAD)) {
      sync('a', { '.acb/types/approval.md': text })
      const records = source.forCompany('a').records
      expect(currentTypes(records).get('approval')?.source, what).toBe('core')
      const problem = records.problems(50).find(p => p.path === '.acb/types/approval.md')
      expect(problem?.kind, what).toBe('invalid_type')
      expect(problem?.detail, what).toMatch(/承認のお願い/)
    }
    sync('a', { '.acb/types/approval.md': GOOD })
    expect(currentTypes(source.forCompany('a').records).get('approval')?.definition.version).toBe(99)
    // A request is still made 承認待ち under the company's extension.
    const made = askApproval('a')
    expect(made.ok && source.forCompany('a').records.states([made.record.id])[0]?.state).toBe('pending')
  })

  it('プラグインの包み（棚に置くとき・acb-kit が確かめるとき: validatePluginPackage）: 承認のお願いの型を持つことも、名乗ることもできない', () => {
    const dir = join(__dirname, '../fixtures/plugins/sample-sales')
    const types: Record<string, string> = {}
    for (const f of readdirSync(join(dir, 'types'))) types[f.replace(/\.md$/, '')] = readFileSync(join(dir, 'types', f), 'utf8')
    const plain = readFileSync(join(dir, 'plugin.yaml'), 'utf8')
    expect(validatePluginPackage({ manifest: plain, types, mapping: null }).ok).toBe(true)
    // Its own `approval` — even one that only adds — is a core type's name: refused. Plugin types reach a company only
    // from the shelf, which keeps only packages this accepts (businessTypePlan stores no other).
    const manifest = plain.replace('types: [deal, customer]', 'types: [deal, customer, approval]')
    for (const [what, text] of Object.entries({ ...BAD, GOOD })) {
      const r = validatePluginPackage({ manifest, types: { ...types, approval: text }, mapping: null })
      expect(r.ok ? 'accepted' : r.errors.join(), what).toContain('型「approval」は本体の型です')
    }
    // A type of its own claiming to be one (`implements: [approval]`): approval is no shared type to claim.
    const claims = validatePluginPackage({ manifest: plain, types: { ...types, deal: types.deal.replace(/implements: \[([^\]]*)\]/, 'implements: [$1, approval]') }, mapping: null })
    expect(claims.ok).toBe(false)
  })

  it('型の移行: 承認のお願い（と送るもの）を移った先の型にはできない', () => {
    const migration = createMigrationRecordWriter({
      companyData: source, transactions: sqliteTransactions(conn),
      clock: { now: () => TS, nowMs: () => 0 },
      ids: { newId: () => 'x', newToken: () => Math.random().toString(16).slice(2).padEnd(64, '0') },
      roleOf: () => 'owner', isMember: () => true, retirement: (_co, type) => (type === 'task' ? 'retired' : type === 'approval' ? 'moving' : null),
    })
    for (const type of ['approval', 'outbound_message']) {
      const r = migration.start('a', { oldType: 'task', newTypes: [type], packageFingerprint: 'sha256:test', oldIds: [], approvedBy: 'u-owner', approvedAt: TS })
      expect(r.ok ? 'ok' : r.reason, type).toBe('service-machine-type')
    }
    // A run started before this rule (resumed by the command without `start`) makes none either.
    source.forCompany('a').recordMigrations.startRun({
      id: 'mig.before', oldType: 'task', newTypes: ['approval'], state: 'switching', packageFingerprint: 'sha256:test',
      oldIds: [], approvedBy: 'u-owner', approvedAt: TS, startedAt: TS, updatedAt: TS,
    })
    const made = migration.make('a', 'mig.before', { oldIds: [], role: 'request', groupKey: 'g', type: 'approval', title: '承認', state: 'approved', fields: {}, links: {} })
    expect(made.ok ? 'ok' : made.reason).toBe('service-machine-type')
  })

  it('承認のお願いは、作るときに状態を指定しても承認待ちからしか作れない（送るものも下書きから）', () => {
    for (const state of ['approved', 'sent_back', 'stale', 'withdrawn', 'failed']) {
      const r = writer.create('a', {
        type: 'approval', title: '金額の変更', folder: null, state,
        fields: { requested_by: 'u-alice', assignee: 'u-bob', operation: 'deals.update', payload_hash: 'sha256:aa', payload_version: 1 },
        actor: { id: 'u-alice', kind: 'human', source: null },
      })
      expect(r.ok ? 'ok' : r.reason, state).toBe('transition-not-allowed')
    }
    for (const state of ['sent', 'unknown']) {
      const r = writer.create('a', {
        type: 'outbound_message', title: '返事', folder: null, state,
        fields: { requested_by: 'u-alice', assignee: 'u-alice', subject: '', payload_hash: 'sha256:aa', payload_version: 1 },
        actor: { id: 'u-alice', kind: 'human', source: null },
      })
      expect(r.ok ? 'ok' : r.reason, state).toBe('transition-not-allowed')
    }
    expect(askApproval('a').ok).toBe(true)
  })

  it('前から残っている定義（この決まりより前に入ったもの）でも、承認待ちから始まる', () => {
    const def = parseTypeFile('approval', BAD['最初の状態が承認済み'])
    if (!def.ok) throw new Error('unreadable')
    source.forCompany('a').records.insertTypeVersion({ name: 'approval', version: 99, definition: JSON.stringify(def.definition), source: 'file', commitSha: null, createdAt: TS })
    expect(currentTypes(source.forCompany('a').records).get('approval')?.definition.initial).toBe('approved')
    const made = askApproval('a')
    expect(made.ok && source.forCompany('a').records.states([made.record.id])[0]?.state).toBe('pending')
  })

  it('型の定義が入ってくる道は、ここで確かめた道だけ（新しい道は、この一覧に足して承認の決まりを通す）', () => {
    // Every place that reads a type file or stores a type version, and what holds the core's machines there.
    const KNOWN: Record<string, string> = {
      'shared/core/record-types.ts': 'parseTypeFile / validateTypeDefinition themselves',
      'shared/core/core-types.ts': 'the core definitions, and checkTypeFile (parse + serviceMachineProblems)',
      'server/src/services/record-index.ts': 'company type files through checkTypeFile; the core types as shipped',
      'server/src/services/plugins/plugin-service-common.ts': 'plugin types, only from shelf packages validatePluginPackage accepted (no core type name; acb-kit runs the same check)',
      'shared/core/plugin-package.ts': 'a plugin package\'s types; a core type\'s name is refused first (plugin-business-declaration.ts)',
      'server/src/lib/push-check/check.ts': 'compares before / after for breaking changes only; the index decides what is stored',
      'server/src/adapters/sqlite/records.ts': 'the repository write itself, and the startup move to a core version (the core definition)',
      'server/src/ports/records.ts': 'the port',
      'plugin-kit/src/reference.ts': 'checks a made-up example to list what may be written (acb-kit reference); nothing is stored',
    }
    const PATTERN = /\b(parseTypeFile|validateTypeDefinition|insertTypeVersion)\s*\(|INSERT INTO record_types\b/
    const root = join(__dirname, '../../..')
    const found = new Set<string>()
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        if (f === 'node_modules' || f === 'dist' || f === 'tests' || f === '.next') continue
        const p = join(dir, f)
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.(ts|tsx|mjs)$/.test(f) && !/\.test\./.test(f) && PATTERN.test(readFileSync(p, 'utf8'))) found.add(relative(root, p))
      }
    }
    for (const d of ['server/src', 'shared', 'plugin-kit/src', 'admin/src', 'admin/app', 'client/electron', 'client/shared']) {
      try { statSync(join(root, d)) } catch { continue }
      walk(join(root, d))
    }
    expect([...found].sort()).toEqual(Object.keys(KNOWN).sort())
  })
})
