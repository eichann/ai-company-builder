/**
 * A step's `prepared:` (「確かめて送る」): what the FDE writes as made by the AI, against what the plugin declares. The
 * script holds only what the AI put in each slot; the slots, their order, what each rests on and who gives the OK are the
 * plugin's own (`sends:` of the step, `approval_by` of the mapping), so a demo cannot show a press the plugin would not have.
 *
 *   prepared:
 *     step: after_meeting              # the plugin step whose `sends:` it is
 *     record: deal-000002              # the record whose page shows the card
 *     slots:
 *       deal:   { fields: { amount: 950000, confidence: a }, quote: 金額は95万円で進めます }   # a change to the outside service
 *       thanks: { to: 山田 様 <yamada@example.com>, subject: お礼, body: "…" }                  # a mail
 */
import { APPROVER_LABELS, type ApproverSpec } from '../../../shared/core/approvals'
import { parsePluginMapping } from '../../../shared/core/plugin-mapping'
import { approverFor, closingFieldsOf, notAuto, type PolicyPlugin } from '../../../shared/core/plugin-policies'
import { acbToExternal, type AcbValue } from '../../../shared/core/plugin-values'
import { checkValue, type LedgerValue } from '../contract'
import type { Loaded } from '../load'
import { mappingWithPeople } from '../real/fixture'
import { mailPerson, type PreparedContent, type PreparedScript, type PluginStepSend } from './prepared'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = <T>(o: Record<string, T> | undefined, k: string): T | undefined => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null)
const unknown = (o: Record<string, unknown>, keys: string[]) => Object.keys(o).filter(k => !keys.includes(k))

/** The plugin with its mapping as a company would save it (the sample's people in its tables), or why it cannot be read. */
function withMapping(loaded: Loaded): PolicyPlugin | string {
  const written = loaded.check.pkg.mapping
  if (written === null) return '読み替え表（mapping.yaml）がありません'
  const pkg = { manifest: loaded.world.manifest, types: Object.fromEntries(loaded.world.types) }
  const real = (loaded.data as { real?: { outsidePeople?: Record<string, Record<string, string>> } }).real
  const parsed = parsePluginMapping(/^people:/m.test(written) ? written : mappingWithPeople(written, real?.outsidePeople ?? {}, p => p), pkg)
  return parsed.ok ? { ...pkg, mapping: parsed.value } : `読み替え表（mapping.yaml）が読めません：${parsed.errors[0]}`
}

function mailOf(v: Record<string, unknown>, where: string, out: string[]): PreparedContent | null {
  const extra = unknown(v, ['to', 'cc', 'subject', 'body'])
  if (extra.length) { out.push(`${where}: 「${extra.join('」「')}」は、デモのメールには書けません（to・cc・subject・body）`); return null }
  const people = (x: unknown): string[] | null => { const list = x === undefined ? [] : Array.isArray(x) ? x : [x]; return list.every(p => typeof p === 'string' && mailPerson(p)) ? list as string[] : null }
  const [to, cc, subject, body] = [people(v.to), people(v.cc), text(v.subject), text(v.body)]
  if (!to || to.length === 0 || !cc || !subject || !body) { out.push(`${where}: メールは { to: 名前 <住所>, subject: 件名, body: 本文 } で書いてください（to と cc は並べても書けます）`); return null }
  return { kind: 'mail', to, cc, subject, body }
}

function changeOf(send: PluginStepSend & { kind: 'operation' }, v: Record<string, unknown>, record: Loaded['data']['records'][number], loaded: Loaded, where: string, out: string[]): PreparedContent | null {
  const { manifest, types } = loaded.world
  const op = own(manifest.operations, send.operation)
  if (op?.kind !== 'update') { out.push(`${where}: 操作「${send.operation}」は、まだデモで出せません（出せるのは、今ある記録の欄を書き換える操作とメールです）`); return null }
  const extra = unknown(v, ['fields', 'quote'])
  if (extra.length || !isObj(v.fields) || Object.keys(v.fields).length === 0 || (v.quote !== undefined && !text(v.quote))) {
    out.push(`${where}: 外のサービスへの直しは { fields: { 欄: 新しい値 }, quote: 会議の言葉（なくてもよい） } で書いてください`)
    return null
  }
  if (own(manifest.objects, op.object)?.recordType !== record.type) { out.push(`${where}: 操作「${send.operation}」は、記録「${record.id}」の種類の物ではありません`); return null }
  const def = types.get(record.type)
  const fields: Record<string, LedgerValue> = {}
  const before = out.length
  for (const [f, raw] of Object.entries(v.fields)) {
    const field = own(def?.fields, f)
    if (!field) { out.push(`${where}: 欄「${f}」は型「${record.type}」にありません`); continue }
    const value = raw === null ? null : checkValue(field, raw, id => loaded.data.people.some(p => p.id === id))
    if (value !== null && typeof value === 'object') { out.push(`${where}: 欄「${f}」の値が入りません（${value.error}）`); continue }
    if (value === (own(record.fields, f) ?? null)) { out.push(`${where}: 欄「${f}」は、見本の今の値と同じです（変わる欄だけを書きます）`); continue }
    fields[f] = value
  }
  if (out.length > before) return null
  const plugin = withMapping(loaded)
  if (typeof plugin === 'string') { out.push(`${where}: ${plugin}`); return null }
  // As the server asks for it (plugin-operation-approvals.ts): what a run only prepares is its person's own to check; a
  // field that asks whoever writes it keeps its approver.
  const names = Object.keys(fields)
  const values = { asked: fields as Record<string, AcbValue>, current: record.fields ?? {} }
  const policy = notAuto(plugin, send.operation, names, values, { ai: true, unattended: true })
  if (policy.off.length) { out.push(`${where}: 欄「${policy.off.join('」「')}」は、読み替え表が外に書かない欄です`); return null }
  // What the mapping cannot say outside (a person or a value with no row) is refused by the server before any OK.
  const outside = acbToExternal(plugin, plugin.mapping, op.object, values.asked)
  if (!outside.ok) { out.push(...outside.errors.map(e => `${where}: ${e}`)); return null }
  if (policy.prior.length === 0) { out.push(`${where}: この直しは、AI が押されるのを待たずに書く物です（読み替え表の unattended）。確かめて送るカードには出ません`); return null }
  const askedBefore = notAuto(plugin, send.operation, names, values).prior
  const held = policy.prior.some(f => !askedBefore.includes(f)) || plugin.mapping.unattended !== 'auto-fields'
  const approver: ApproverSpec = approverFor(plugin.manifest, plugin.mapping, send.operation, values.asked, closingFieldsOf(plugin, send.operation, names, values), held ? names.filter(f => !askedBefore.includes(f)) : [])
  const role = approver.startsWith('role:') ? approver.slice('role:'.length) : null
  return {
    kind: 'operation', fields, label: op.label, service: loaded.outsideLabel ?? manifest.label, approver, quote: text(v.quote),
    approverLabel: role === null ? APPROVER_LABELS[approver as keyof typeof APPROVER_LABELS] : own(manifest.roles, role)?.label ?? role,
  }
}

/** A step's `prepared:` read; undefined (with the problems said) when it does not fit the plugin or its sample. */
export function readPrepared(raw: unknown, stepWhere: string, loaded: Loaded, out: string[]): PreparedScript | undefined {
  const where = `${stepWhere}の prepared`
  if (!isObj(raw) || unknown(raw, ['step', 'record', 'slots']).length || !isObj(raw.slots)) { out.push(`${where} は { step: 手順の名前, record: 見本の記録, slots: { 送る物の名前: 中身 } } で書いてください`); return undefined }
  const steps = loaded.world.manifest.steps ?? {}
  const step = typeof raw.step === 'string' ? own(steps, raw.step) : undefined
  if (!step?.sends) {
    const having = Object.entries(steps).filter(([, s]) => s.sends).map(([n]) => n)
    out.push(`${where}: 手順「${String(raw.step)}」に、まとめて送る物（sends）がありません（sends のある手順：${having.join('・') || 'ありません'}）`)
    return undefined
  }
  const record = loaded.data.records.find(r => r.id === raw.record)
  if (!record) { out.push(`${where}: 記録「${String(raw.record)}」は見本データにありません`); return undefined }
  if (step.for && step.for.type !== record.type) { out.push(`${where}: 手順「${String(raw.step)}」は「${step.for.type}」の記録の手順です（「${record.id}」は「${record.type}」）`); return undefined }
  const before = out.length
  const strange = unknown(raw.slots, step.sends.map(s => s.slot))
  if (strange.length) out.push(`${where}: 「${strange.join('」「')}」は、手順「${String(raw.step)}」の sends にありません（${step.sends.map(s => s.slot).join('・')}）`)
  const slots = step.sends.map((send): PreparedScript['slots'][number] => {
    const at = `${where}の「${send.slot}」`
    const v = own(raw.slots as Record<string, unknown>, send.slot)
    if (v === undefined) {
      if (!send.optional) out.push(`${at}: 必ず要る物です（plugin.yaml で optional ではありません）。中身を書いてください`)
      return { send, content: null }
    }
    if (!isObj(v)) { out.push(`${at}: 中身を { … } の形で書いてください`); return { send, content: null } }
    return { send, content: send.kind === 'mail' ? mailOf(v, at, out) : changeOf(send, v, record, loaded, at, out) }
  })
  if (out.length === before && slots.every(s => s.content === null)) out.push(`${where}: 送る物が1つもありません`)
  return out.length > before ? undefined : { step: raw.step as string, record: record.id, slots }
}
