/**
 * What an approval card says of a create (`ApprovalView.create.fields`): a line for each value its press sends to the
 * outside system. The one place that decides it, from what is sent (`payload.create.properties`) and not from a list of
 * known fields: a value no line stands for is said to be missing (`NOT_ON_CARD`), so none is ever approved unseen.
 *
 * Something added to a record (a meeting's note) carries free text a person wrote. Who is shown it, among those who read
 * the record: the requester; whoever may approve it, while it waits; everyone once it was sent (or tried). To the others
 * the card says it is there, without its words — a request taken back or sent back was never anyone else's to read.
 */
import type { PluginApprovalPayload } from '../../shared/core/approvals'
import type { ApprovalState } from '../../shared/core/approval-machine'
import { companyNow, DEFAULT_COMPANY_TIME_ZONE } from '../../shared/core/calendar'
import { externalToAcb, type CreateContentSlot, type PluginManifest, type PluginMapping } from '../../shared/core/plugins'
import type { FieldDef, TypeDefinition } from '../../shared/core/record-types'
import type { PluginFieldValue } from '../../shared/types/plugins'

/** What is read of the plugin the request goes through (null: gone or off). */
type Plugin = { manifest: PluginManifest; types: Record<string, TypeDefinition>; mapping: PluginMapping }
type Line = { label: string; shown: string }

export const NOT_ON_CARD: Line = { label: 'ご注意', shown: 'カードに出せていない項目があります' }
const KEPT_BACK = 'あります（ここには出していません）'

/** Every slot has its words: one added to `CREATE_CONTENT_SLOTS` does not compile without them. Short ones come first. */
const SLOT_LABELS: Record<Exclude<CreateContentSlot, 'title'>, string> = { at: '日時', outcome: '結果', body: '本文' }

/** 「2026年12月1日 10:00」 in the company's time; null when it is no time. */
function timeText(epochMs: string): string | null {
  const ms = /^-?\d{1,15}$/.test(epochMs) ? Number(epochMs) : NaN
  if (!Number.isFinite(new Date(ms).getTime())) return null
  const m = /^(\d+)-(\d+)-(\d+)T(\d+:\d+)/.exec(companyNow(ms, DEFAULT_COMPANY_TIME_ZONE))
  return m ? `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日 ${m[4]}` : null
}

/** Whether the viewer (who reads the record) is shown the words of something added to it. */
export const createWordsShown = (at: { state: ApprovalState; isRequester: boolean; mayApprove: boolean }): boolean =>
  at.isRequester || at.state === 'approved' || at.state === 'failed' || (at.state === 'pending' && at.mayApprove)

export function createLines(
  payload: PluginApprovalPayload & { create: NonNullable<PluginApprovalPayload['create']> }, plugin: Plugin | null, def: TypeDefinition | null,
  shown: (v: PluginFieldValue, f: FieldDef | undefined) => string, wordsShown: boolean,
): Line[] {
  const { title, properties } = payload.create
  const lines: Line[] = []
  /** The outside properties the card has: what is sent and not here is said to be missing. */
  const onCard = new Set<string>()
  if (payload.record === null) {
    const values = plugin ? externalToAcb(plugin, plugin.mapping, payload.object, properties).values : {}
    for (const [field, value] of Object.entries(values)) {
      const property = plugin!.mapping.objects[payload.object].fields[field].from
      if (field === 'title') { if (properties[property] === title) onCard.add(property); continue }
      if (field === 'summary') continue
      lines.push({ label: def?.fields[field]?.label ?? field, shown: shown(value as PluginFieldValue, def?.fields[field]) })
      if (value !== null || properties[property] === '') onCard.add(property)
    }
  } else {
    const content = plugin?.manifest.operations[payload.operation]?.content ?? {}
    if (content.title !== undefined && properties[content.title] === title) onCard.add(content.title)
    for (const [slot, label] of Object.entries(SLOT_LABELS) as Array<[keyof typeof SLOT_LABELS, string]>) {
      const property = content[slot]
      const raw = property === undefined ? undefined : properties[property]
      if (property === undefined || raw === undefined) continue
      const text = slot === 'at' ? timeText(raw) : raw || '（空）'
      if (text === null) continue
      lines.push({ label, shown: text })
      onCard.add(property)
    }
    if (!wordsShown) {
      const body = content.body === undefined ? undefined : properties[content.body]
      return [{ label: body ? SLOT_LABELS.body : '中身', shown: KEPT_BACK }]
    }
  }
  return Object.keys(properties).every(p => onCard.has(p)) ? lines : [...lines, NOT_ON_CARD]
}
