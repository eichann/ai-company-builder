/**
 * A record the member's AI writes with a 業務の関数's answer in it (`computed` beside an action's or a create's body): the AI
 * says which value of the answer goes into which field, and the **server** puts it there, computed again (the door's
 * `compute.into`) and held in the write's own transaction. The body never holds such a value itself, so a server older than
 * this writes none it did not compute. Everything else of the write — who may, 承認, a press for money — is the engine's.
 */
import type { Context } from 'hono'
import { services } from '../composition'
import type { HeldInWrite } from '../ports/transactions'
import type { Outcome, Refusal } from '../services/outcome'
import type { RecordTokenHolder } from '../services/record-ai-tokens'
import { aiAsker } from './record-ai-auth'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const no = (kind: Refusal['kind'], code: string, error: string): Refusal => ({ ok: false, kind, body: { error, code } })

/** The write's body with the answer's values in its `args` (an action) or `fields` (a create), and what it holds; one without `computed` as it came. */
export async function withComputed(c: Context, h: RecordTokenHolder, body: unknown, op: 'act' | 'create'): Promise<Outcome<{ body: unknown; held?: HeldInWrite<Refusal> }>> {
  if (!isObject(body) || body.computed === undefined) return { ok: true, value: { body } }
  const { computed, ...rest } = body
  const key = op === 'act' ? 'args' : 'fields'
  const given = rest[key] ?? {}
  if (!isObject(computed) || typeof computed.plugin !== 'string' || !isObject(computed.fields) || !isObject(given)) return no('bad-request', 'COMPUTE_FIELD', 'computed: { plugin, name, input, answer, fields }')
  const { plugin, ...asked } = computed
  if (Object.keys(computed.fields).some(f => Object.prototype.hasOwnProperty.call(given, f))) return no('bad-request', 'COMPUTE_FIELD', '計算の答えを入れる欄には、値を書かないでください')
  const r = await services.computedInto(h.member, { ...aiAsker(c, h), pluginId: plugin as string, args: { ...asked, op } })
  // One answer for a function that is not there, not the member's or not in the step: which of them is not told.
  if (!r.ok) return r.kind === 'forbidden' ? no('forbidden', 'COMPUTE_NOT_USABLE', 'この計算の答えは、いまは記録に入れられません') : r
  const { values, held } = r.value.value as { values: Record<string, unknown>; held: HeldInWrite<Refusal> }
  return { ok: true, value: { body: { ...rest, [key]: { ...given, ...values } }, held } }
}
