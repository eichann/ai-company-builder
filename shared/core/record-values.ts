/**
 * A value a person, an AI or a plugin's screen gives for a field, by its kind, and the longest note: one copy for the
 * record engine (server/src/services/record-engine) and the plugin kit's practice company (plugin-kit/src/world.ts).
 */
import { parseYen } from './money'
import type { LedgerValue } from './record-ledger'
import { isDateValue, normalizeTagsValue, type FieldDef } from './record-types'
import { RECORD_ID_RE } from './records'

export const NOTE_MAX = 2000
export const TEXT_MAX = 500
export const LONG_TEXT_MAX = 5000

/** The refusal of a create that gives a field marked `on_create: refuse` (the server's engine and the kit's practice company answer the same). */
export const notOnCreate = (f: Pick<FieldDef, 'label'>): { error: string; code: string } =>
  ({ error: `「${f.label}」は、作る時には入れられません。この欄を入れずに、もう一度作ってください`, code: 'FIELD_NOT_ON_CREATE' })

/**
 * A value for the field `f` (its kind, its choices, its money mark), or an error text. A money field (`money: true`) takes
 * whole yen as a number only (`parseYen`): 「"100000"」 or 1000.5 is refused, never stored as money (#1268 H10).
 */
export function checkValue(f: Pick<FieldDef, 'kind' | 'options' | 'money'>, value: unknown, isMember: (id: string) => boolean): LedgerValue | { error: string } {
  if (value === null) return null
  const { kind, options } = f
  if (f.money) return parseYen(value) ?? { error: '円の金額（整数の数）で入れてください' }
  switch (kind) {
    case 'text':
    case 'long_text': {
      const max = kind === 'text' ? TEXT_MAX : LONG_TEXT_MAX
      return typeof value === 'string' && value.length <= max ? value.normalize('NFC') : { error: `${max} 文字までの文字で入れてください` }
    }
    case 'number': return typeof value === 'number' && Number.isFinite(value) ? value : { error: '数で入れてください' }
    case 'boolean': return typeof value === 'boolean' ? value : { error: 'true か false で入れてください' }
    case 'date': return isDateValue(value) ? value : { error: 'YYYY-MM-DD の日付か、YYYY-MM-DDTHH:MM の日時で入れてください' }
    case 'datetime': return typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : { error: '日時で入れてください' }
    case 'choice': return typeof value === 'string' && (options ?? []).includes(value) ? value : { error: `${(options ?? []).join(' / ')} のどれかです` }
    case 'person': return typeof value === 'string' && value.length <= 200 && isMember(value) ? value : { error: 'この会社のメンバーの id で入れてください' }
    case 'record': return typeof value === 'string' && RECORD_ID_RE.test(value) ? value : { error: '記録の id で入れてください' }
    case 'tags': return normalizeTagsValue(value)
  }
}
