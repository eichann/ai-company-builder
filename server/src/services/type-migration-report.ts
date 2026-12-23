/**
 * A viewer's report of a trial (records.md "Moving records to new types"): one line per old record **that member
 * reads**, in id order, never a total. A group's size is shown only when the member reads every old record of it;
 * the last line is always there.
 */
import type { CompanyDataSource } from '../ports/company-data'
import type { MembershipRepository } from '../ports/memberships'
import type { RecordRow } from '../ports/records'
import { recordReaders } from './record-access'
import type { Place } from './record-engine/migration-writer'
import { handleOf, type Live, type MigrationNote, type MigrationPlan } from './type-migration-package'

/** A viewer's report: the words for a row whose question also involves a record the viewer does not read. */
const VAGUE_WORDS = 'ほかの記録とあわせて確かめることがあります（詳しくは管理する人が確かめます）'

export function migrationViewerReport(
  deps: { companyData: CompanyDataSource; memberships: Pick<MembershipRepository, 'listByCompany'> },
  companyId: string, userId: string, live: Live, plan: MigrationPlan, secret: string,
): string[] {
  const scopes = deps.companyData.forCompany(companyId).scopes.listWithRules()
  const members = deps.memberships.listByCompany(companyId).map(m => ({ userId: m.user_id, role: m.role }))
  const readersOf = (row: Place) => new Set(recordReaders(companyId, row, members, scopes))
  const reads = (row: RecordRow) => readersOf(row).has(userId)
  const header = ['旧記録', '結果', ...plan.roles, '未確認のこと', '確認したこと', '移さなかった情報', '見える人の変化']
  const lines = [`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`]
  const cell = (s: string) => s.replace(/[|\r\n]/g, ' ')
  // A question about several old records draws its words (a reason to wait, a note) from all of them (Codex review
  // 2026-12-13): on a row that shares one with a record this member does not read, those words are one fixed line
  // — nothing about the other record, not even how many there are.
  const hidden = new Set([...live.rows].filter(([, r]) => !reads(r)).map(([id]) => id))
  const touched = new Set((plan.questions ?? []).filter(q => q.oldIds.some(o => hidden.has(o))).flatMap(q => q.oldIds))
  for (const id of [...live.rows.keys()].sort()) {
    const old = live.rows.get(id) as RecordRow
    if (!reads(old)) continue
    const vague = touched.has(id)
    const mine = plan.records.filter(p => p.oldIds.includes(id))
    const left = plan.left.filter(l => l.oldId === id)
    const result = mine.length === 0 && left.length > 0 ? (left.some(l => l.result === 'needs_review') ? '要確認' : '対象外')
      : left.length > 0 ? `一部 要確認（${left.map(l => l.role).join('・')}）` : '移す'
    const groups = plan.roles.map(r => {
      const p = mine.find(x => x.role === r)
      if (!p) { const l = left.find(x => x.role === r); return l ? (vague ? VAGUE_WORDS : l.reason) : '—' }
      const all = p.oldIds.every(o => live.rows.has(o) && reads(live.rows.get(o) as RecordRow))
      return `${handleOf(secret, p.role, p.groupKey)}${all && p.oldIds.length > 1 ? `（旧記録${p.oldIds.length}件から）` : ''}`
    })
    const change = mine.length === 0 ? '—' : (() => {
      const before = readersOf(old)
      let narrower = false
      for (const p of mine) {
        const from = live.rows.get(p.placeFrom ?? p.oldIds[0])
        if (!from) return '—'
        const after = readersOf(from)
        if ([...after].some(u => !before.has(u))) return '広くなる（このままでは移せません）'
        if (after.size < before.size) narrower = true
      }
      return narrower ? '狭くなる' : '変わらない'
    })()
    const notes = (kind: MigrationNote['kind']) => (vague && kind !== 'not_carried' ? VAGUE_WORDS
      : plan.notes.filter(n => n.oldId === id && n.kind === kind).map(n => n.text).join('／') || '—')
    lines.push(`| ${[id, result, ...groups, notes('unconfirmed'), notes('confirmed'), notes('not_carried'), change].map(cell).join(' | ')} |`)
  }
  lines.push('', 'あなたが見られない記録があれば、見られる人に別の表を渡します。')
  return lines
}
