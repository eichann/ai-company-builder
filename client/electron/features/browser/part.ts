// What a company's browser Skill reads for one of its records (`browser_browse` with `part`; `operation.yaml`,
// shared/core/browser-skill-operation.ts): the AI names the Skill and the record, never a number, an address or a value.
// The app takes the number that says which one from the record itself, with the member's own right to read it, and the way
// through the site and the headings from the shared Skill. What is read is kept for that record as it was then
// (`CarriedValue.own`): changed meanwhile, or another record or field = refused where it is written (browser-carried.ts).
import { randomUUID } from 'node:crypto'
import { localMinute, type OwnPlace } from '../../../shared/browser-carried'
import type { PointItem, PointPage, Pointed } from '../../../shared/browser-point'
import { partItem, readPart } from '../../../shared/browser-part-read'
import type { BrowserSkillOperation } from '../../../../shared/core/browser-skill-operation'
import type { RecordDetail } from '../../../../shared/types/records'
import { missingReasonOf, type RecordsApi } from '../../records/api'
import type { SkillPart } from './skill-steps'

/** `with`: the record's field of each item that has another name there (what is handed over and what comes back alike). */
export interface PartAsk { skill: string; record: string; with?: Readonly<Record<string, string>> }
export interface OpenedPart {
  site: string
  task: string
  steps: string | null
  gives: ReadonlyArray<{ label: string; own: OwnPlace; asked: { field: string; value: string }; shown: (choice: string) => string }>
  /** How the page is read for the items at these places of `gives`. */
  reader(asked: readonly number[]): { item: (i: number) => PointItem; read: (answer: string, at: readonly number[], page: PointPage) => Pointed[] | null }
}
export type OpenPart = (companyId: string, ask: PartAsk) => Promise<{ part: OpenedPart } | { refused: string }>

const NOTHING = 'サイトは見ていません。'
export const PART_WORDS = {
  off: `部品（part）は、ここでは使えません。${NOTHING}`,
  noSkill: `その部品（part）が見つからないか、何を渡すと何が返るかの説明書（operation.yaml）がありません。Skill の名前を確かめてください。${NOTHING}`,
  broken: `その部品（part）の説明書（operation.yaml）が読めない書き方か、手順書（SKILL.md）などが長すぎるか、読めない形で保存されています。もう一度呼んでも同じです。Skill を直せる人に見てもらうよう、ユーザーに伝えてください。${NOTHING}`,
  unread: `部品（part）を会社のフォルダから読めませんでした。少し待ってから、もう一度呼んでください。${NOTHING}`,
  notRead: `その部品（part）は、サイトを変える物です。読むだけの browser_browse では使えません。${NOTHING}`,
  recordUnread: `サーバーに届かないか混み合っていて、記録を読めませんでした。少し待ってから、もう一度呼んでください。${NOTHING}`,
  noRecord: `その記録を読めませんでした。id を確かめてください。${NOTHING}`,
  oldRecord: `その記録は前のつなぎ先の物で、今は直せません。${NOTHING}`,
  badWith: `with は { 部品の項目の名前: 記録の欄の名前 } です。部品に無い項目か、同じ欄が2度書かれています。${NOTHING}`,
  empty: (label: string, field: string) => `記録の欄 ${field}（「${label}」）が空か、部品に渡せない形です（番号は文字の欄の1行）。欄の名前が違うなら with に書いてください。番号を推測して入れず、空ならユーザーに確かめてください。${NOTHING}`,
} as const

/** Where the app reads: the thing's own row or page, so that is where the operator stops. */
const END_ON = '調べる物そのものの画面か、その行が見えている一覧で終える。番号は一字も変えずに探す。見つからなければ not-found。似た番号の物で代わりにしない。一覧に続きのページがある時は、番号で絞るか、続きも最後まで見てから終える。同じ番号の物が2つ以上あれば、どちらかを選ばず {"do":"stop","why":"need-person","twice":true,"unread":[]} で止める（done にしない）。'
const VALUE_MAX = 200

/** A field's value as it is handed over: as it stands, a leading 0 included. */
function handed(kind: string, v: unknown): string | null {
  if (kind === 'number') return typeof v === 'number' && Number.isFinite(v) ? String(v) : null
  return typeof v === 'string' && v.trim() !== '' && v.length <= VALUE_MAX && !/[\p{Cc}\u2028\u2029]/u.test(v) ? v.trim() : null
}

function partOf(op: BrowserSkillOperation, steps: string | null, record: RecordDetail['record'], ask: PartAsk): { part: OpenedPart } | { refused: string } {
  const named = new Map(Object.entries(ask.with ?? {}))
  const fieldOf = (name: string) => named.get(name) ?? name
  const gives = Object.keys(op.gives)
  const into = gives.map(fieldOf)
  const items = new Set([...Object.keys(op.takes), ...gives])
  const fields = new Map(Object.entries(record.fields))
  if ([...named.keys()].some(n => !items.has(n)) || new Set(into).size !== into.length) return { refused: PART_WORDS.badWith }
  const given: Array<{ label: string; value: string }> = []
  let key = '', keyField = ''
  for (const [name, t] of Object.entries(op.takes)) {
    const raw = fields.get(fieldOf(name)) ?? null
    const value = handed(t.kind, raw)
    if (value === null) {
      if (t.required || (raw !== null && raw !== '')) return { refused: PART_WORDS.empty(t.label, fieldOf(name)) }
      continue
    }
    given.push({ label: t.label, value })
    if (t.key) [key, keyField] = [value, fieldOf(name)]
  }
  return {
    part: {
      site: op.site!, steps,
      task: [op.about, ...given.map(g => `${g.label}：${g.value}`), END_ON].join('\n'),
      gives: gives.map(name => ({
        label: op.gives[name].label, own: { record: record.id, version: record.version, field: fieldOf(name) }, asked: { field: keyField, value: key },
        shown: choice => op.gives[name].options?.[choice]?.[0] ?? choice,
      })),
      reader: asked => ({
        item: i => partItem(op.gives[gives[asked[i]]], key, localMinute(new Date().toISOString()).slice(0, 10)),
        read: (answer, at, page) => readPart(answer, op, at.map(i => gives[asked[i]]), page, key),
      }),
    },
  }
}

/** Why the record was not read, where asking again may help. */
const MAY_PASS: ReadonlySet<string> = new Set(['offline', 'server-error', 'try-again', 'too-many'])

export function createOpenPart(deps: {
  records: Pick<RecordsApi, 'openTurnFor'>
  agent: () => string
  skill: (companyId: string, skill: string) => Promise<SkillPart | 'absent' | 'unread' | 'broken'>
}): OpenPart {
  return async (companyId, ask) => {
    const found = await deps.skill(companyId, ask.skill)
    if (typeof found === 'string') return { refused: found === 'absent' ? PART_WORDS.noSkill : PART_WORDS[found] }
    if (found.operation.effect !== 'read') return { refused: PART_WORDS.notRead }
    // A credential of its own, to read alone: the consultation's goes on beside it.
    const opened = await deps.records.openTurnFor(companyId, { conversationId: `browser-part-${randomUUID()}`, agent: deps.agent(), scope: 'read' }).catch((e): { missing: ReturnType<typeof missingReasonOf> } => ({ missing: missingReasonOf(e) }))
    if ('missing' in opened) return { refused: MAY_PASS.has(opened.missing) ? PART_WORDS.recordUnread : PART_WORDS.noRecord }
    const { access } = opened
    try {
      const { record } = await access.call('GET', `/item/${encodeURIComponent(ask.record)}`) as RecordDetail
      return record.fromOldConnection ? { refused: PART_WORDS.oldRecord } : partOf(found.operation, found.steps, record, ask)
    } catch (e) {
      return { refused: MAY_PASS.has(missingReasonOf(e)) ? PART_WORDS.recordUnread : PART_WORDS.noRecord }
    } finally {
      await access.close().catch(() => {})
    }
  }
}
