/**
 * `acb-kit reference`: every key an FDE may write in `plugin.yaml`, a type file, a mapping and an acceptance case, with one line
 * on what it means — read from the very checks that refuse the others, never copied by hand.
 *
 * How the list is read: the core's parsers hold their allowed keys inside themselves and ask them, key by key, whether
 * a key is allowed (`[...].includes(key)` / `set.has(key)`). A complete example declaration is parsed with one made-up
 * key added at a place, and the list that is asked about it is the list of keys of that place. So a key added to the
 * core shows up here at once; `REFERENCE_MEANINGS` then has no line for it and tests/reference.test.ts fails until
 * someone writes what it means. What a value may be is said in the check's own words: the refusal of a wrong value.
 *
 * Not read this way: a value the check does not refuse, contract 3's keys (`calls`, `events`, `works`), a connector's
 * own declaration, and the demo's script (its sample is `sample/demo/sample-corporate-sales/script.yaml`).
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  RUN_OPS, ACTION_ACTORS, ACTION_VIA, BRIDGE_LOCAL_OPS, FIELD_KINDS, PLUGIN_BRIDGE_OPS, PLUGIN_STEP_TOOLS, bridgeArgKeys, bridgeVersionOf, interfaceDef, interfaceNames, parsePluginManifest, validateTypeDefinition,
  APPROVER_LABELS, DEFAULT_APPROVERS, approverFor, combineUse, parsePluginMapping, type ApproverSpec, type PluginManifest, type PluginMapping, type TypeDefinition,
} from './contract'
import { SAMPLE_CONNECTOR_DIR, importLines, readConnector } from './connectors'
import { EXPECT_KEYS, STEP_ACTIONS, STEP_KEYS, parseCase } from './real/cases'
import { APPROVER_NOTES, BRIDGE_OP_NOTES, FIELD_KIND_MEANINGS, REFERENCE_MEANINGS, SAMPLE_MEANINGS, SENDS_USE, STEP_TOOL_MEANINGS, VIA_MEANINGS, WHO_MEANINGS, type PlaceId } from './reference-meanings'

type Value = string | number | boolean | null | Value[] | { [k: string]: Value }
type Doc = { [k: string]: Value }
type Path = ReadonlyArray<string | number>

const PROBE = 'acb_probe'

/** The sample of `sends`, shown as it is: a write to the outside tool, then the mail that waits for it. */
const SENDS_EXAMPLE: Doc[] = [
  { slot: 'deal', kind: 'operation', operation: 'create_deal', optional: true },
  { slot: 'thanks', kind: 'mail', rests_on: ['deal'] },
]

/** A declaration that uses every key once (contract 2): the ground the probes stand on. It parses with no error. */
export const EXAMPLE_PLUGIN: Doc = {
  id: 'example-shop', label: '見本', version: '0.2.0', kind: 'company', contract: 2, description: '見本', available_to: ['a1b2c3d4-0000-4000-8000-000000000000'],
  types: ['order'],
  connector: 'sample-hub >= 0.1.0',
  objects: { deal: { record_type: 'order' } },
  operations: { create_deal: { who: ['admin'], decision: true, note: 'optional', policy: 'prior', moves_money: true, via: ['screen'], similar: { by: ['name'], search: 'find_deal', status: 'stage' } } },
  field_policy_defaults: { amount: 'prior' },
  roles: { approver: { label: '承認する人', description: '見本' } },
  settings: {
    limit: { label: '上限', kind: 'number', default: 1, min: 0, max: 9 },
    tone: { label: '文面', kind: 'choice', options: ['formal', 'casual'], option_labels: { formal: '丁寧' }, default: 'formal' },
    mail: { label: 'メール', kind: 'connector', connector_role: 'mail.send' },
  },
  steps: { draft: { label: '下書き', for: { type: 'order', state: 'drafting' }, start: 'ai_turn', procedure: { default: 'steps/draft.md', overridable: true }, tools: ['records', 'outbound_draft', 'approvals'], connector_roles: ['mail.send'], actions: ['task.set_due'], creates: ['task'], computes: ['by_table'], programs: ['join'], sends: SENDS_EXAMPLE, opens_on: { minutes_read: { field: 'meeting' } } }, morning: { label: '朝の見直し', when: { every: 'day', at: '08:00', business_days_only: true }, missed: 'skip', start: 'ai_turn', procedure: { default: 'steps/draft.md' }, tools: ['records'], actions: [], creates: ['task'], site_reads: [{ skill: 'delivery-check', site: 'supplier.example.com', record: 'order', takes: { code: 'note' }, gives: { arrives_on: 'due' } }], runs_as: [{ type: 'role', id: 'approver' }] }, thank: { label: 'お礼', for: { type: 'order', state: 'drafting' }, start: 'ai_turn', procedure: { default: 'steps/draft.md' }, tools: ['records', 'outbound_draft'], actions: [], sends: [{ slot: 'thanks', kind: 'mail' }], on_sent: 'finish' }, apply: { label: '申請', for: { type: 'order', state: 'drafting' }, start: 'person', procedure: { default: 'steps/draft.md', overridable: false }, tools: ['records'], browser_skills: ['ringi-apply'], on_result: { done: 'finish' }, many_sends: true } },
  hands: { bridge: { order: { fields: ['note'], create: { fields: ['note'], links: ['customer'], state: 'open', place: 'company' } } } },
  compute: {
    by_table: { label: '表', description: '見本', input: { rate: { kind: 'number', label: '率' } }, output: { ok: { kind: 'boolean', label: '可否' } }, table: { rows: [{ when: { rate: { gt: 1 } }, then: { ok: true }, note: '見本' }], otherwise: { ok: false } } },
    by_function: { label: '関数', output: { list: { kind: 'list', of: { score: 'number' } } }, reads: ['order'], function: 'functions/list.js' },
  },
  programs: {
    join: { label: '結合', description: '見本', input: { files: { kind: 'files', label: 'ファイル' } }, function: 'programs/join.js' },
  },
  ui: {
    bridge: 1, app: 1, tab: { label: '見本', icon: 'ClipboardList', entry: 'ui/index.html' }, peek: { implements: 'work', state_group: 'mine' },
    record_sections: [{ type: 'order', label: '中身', entry: 'ui/order.html' }], file_actions: [{ label: '資料にする', entry: 'ui/file.html', kinds: ['pdf'] }],
  },
  upgrade: { from: '0.1.0', at: [{ type: 'order', state: 'drafting' }] },
  sheets: { ledger: { label: '台帳', type: 'order', fields: ['amount', 'domain'] } },
  documents: { quote: { label: '見積書', type: 'order', template: 'ui/quote.html', compute: 'by_table', input: { rate: 'amount' } } },
}

/** A type file's frontmatter that uses every key once. */
export const EXAMPLE_TYPE: Doc = {
  label: '注文', version: 1, implements: ['work', 'actor'], storage: 'server', description: '見本',
  fields: {
    assignee: { label: '担当', kind: 'person', source: 'server' },
    requested_by: { label: '始めた人', kind: 'person', source: 'server' },
    next_actor: { label: '次の人', kind: 'person', source: 'server' },
    waiting_on: { label: '待っている相手', kind: 'text', source: 'server' },
    due: { label: '期限', kind: 'date', source: 'server' },
    counterpart_kind: { label: '種類', kind: 'choice', source: 'server', options: ['company', 'person'], option_labels: { company: '会社' } },
    domain: { label: 'ドメイン', kind: 'text', source: 'server' },
    email: { label: 'メール', kind: 'text', source: 'server' },
    ok_by: { label: 'OK した人', kind: 'person', source: 'server' },
    ok_note: { label: 'OK のメモ', kind: 'text', source: 'server', on_create: 'refuse' },
    amount: { label: '金額', kind: 'number', source: 'server', money: true },
    customer_id: { label: '相手', kind: 'record', source: 'server', target: 'customer' },
    request_no: { label: '申請の番号', kind: 'text', source: 'server' },
    request_url: { label: '申請のページ', kind: 'text', source: 'server' },
    seen_at: { label: '見た日時', kind: 'datetime', source: 'server', on_create: 'refuse' },
    site_state: {
      label: '申請の状態', kind: 'choice', source: 'server', on_create: 'refuse', options: ['waiting', 'approved'],
      seen_on_site: { key: 'request_no', page: 'request_url', at: 'seen_at', action: 'seen', words: { waiting: ['承認待ち'], approved: ['承認済み'] }, state_heading: ['状態'], key_heading: ['申請番号'], lists: ['https://site.example/list/open', 'https://site.example/list/closed'],
        means: { waiting: 'waiting', approved: 'done' }, turn: { step: ['いまの段階'], who: ['いまの承認者'] }, route: { step: ['段階'], who: ['承認者'], same_name: 'one_step', number: ['順番'], none: ['未選択'], how: ['決まり方'], all: ['全員'], any: ['1人'], look: ['確認'] } },
    },
    handed_at: { label: '見た日時', kind: 'datetime', source: 'server', on_create: 'refuse' },
    handed: {
      label: '回覧の状態', kind: 'choice', source: 'server', on_create: 'refuse', options: ['waiting'],
      seen_on_site: { key: 'request_no', page: 'request_url', at: 'handed_at', action: 'see_handed', words: { waiting: ['回覧中'] }, state_heading: ['状態'], key_heading: ['申請番号'], means: { waiting: 'waiting' }, turn: { who: ['いまの担当'], none: ['なし'], after: ['申請日'] } },
    },
    settled_at: { label: '見た日時', kind: 'datetime', source: 'server', on_create: 'refuse' },
    settled: {
      label: '受付の状態', kind: 'choice', source: 'server', on_create: 'refuse', options: ['waiting'],
      seen_on_site: { key: 'request_no', page: 'request_url', at: 'settled_at', action: 'see_settled', words: { waiting: ['受付中'] }, state_heading: ['状態'], key_heading: ['申請番号'], means: { waiting: 'waiting' }, turn: { only_one: true } },
    },
    passed_at: { label: '見た日時', kind: 'datetime', source: 'server', on_create: 'refuse' },
    passed: {
      label: '稟議の状態', kind: 'choice', source: 'server', on_create: 'refuse', options: ['waiting'],
      seen_on_site: { key: 'request_no', page: 'request_url', at: 'passed_at', action: 'see_passed', words: { waiting: ['稟議中'] }, state_heading: ['状態'], key_heading: ['申請番号'], means: { waiting: 'waiting' }, turn: { step: ['段階'], who: ['承認者'], number: ['順番'], state: ['結果'], waiting: ['承認待ち'], done: ['承認済み'], later: ['未到達'], skipped: ['省略'], returned: ['差し戻し'], empty: 'later', latest: 'bottom', same_name: 'one_step', none: ['未選択'], how: ['決まり方'], all: ['全員'], any: ['1人'], look: ['確認'] } },
    },
  },
  links: {
    customer: { label: '相手', target: 'customer', cardinality: 'one', inverse: 'orders', origin: false },
    bundle: { label: 'まとまり', interface: 'bundle', cardinality: 'one' },
    files: { label: '資料', target: 'file', cardinality: 'many' },
  },
  rules: { checked: { when: { counterpart_kind: 'company' }, need: { domain: { filled: true } }, say: '見本', ok_by: 'admin', skippable: { up_to: { counterpart_kind: { in: ['company'] } }, per_day: 5 } } },
  waits: { no_answer: { state: 'open', after: { working_hours: 4 }, notify: ['requested_by'], say: '見本', every: 'business_day' } },
  create_who: ['admin', 'ai'],
  audience: [{ field: 'assignee' }],
  unique: { one_domain: { fields: ['counterpart_kind', 'domain'], say: '見本' } },
  states: ['open', 'drafting', 'done'], state_labels: { open: '受けた' }, initial: 'open', final: ['done'],
  create_states: ['drafting'], proposal_states: ['drafting'], place_follows: 'customer', auto_match: false,
  actions: {
    seen: { label: 'サイトで見た状態を残す', who: ['ai'], args: { site_state: 'choice', seen_at: 'datetime' } },
    see_handed: { label: '回覧を見た', who: ['ai'], args: { handed: 'choice', handed_at: 'datetime' } },
    see_settled: { label: '受付を見た', who: ['ai'], args: { settled: 'choice', settled_at: 'datetime' } },
    see_passed: { label: '稟議を見た', who: ['ai'], args: { passed: 'choice', passed_at: 'datetime' } },
    finish: {
      label: '終える', from: ['open'], to: 'done', who: ['assignee', 'admin'], who_fallback: ['anyone'], notify: ['requested_by'], attach: ['files'], note: 'optional',
      history_line: true, decision: true, approval: 'none', args: { email: 'text' }, optional: ['email'], hand_to: 'assignee', ok_from: ['requested_by'],
      who_unless: { admin: { counterpart_kind: 'person' } }, links: ['customer'], via: ['screen'], ai_on_request: ['assignee'],
    },
  },
}

/** A company's mapping that uses every key once, over the two objects of `mappedUse`. */
const EXAMPLE_MAPPING: Doc = {
  deal: {
    visible_to_folder: '営業部', import: { pipelines: ['default'], updated_within_days: 90, max: 1000 },
    fields: {
      stage: { from: 'dealstage', write: true, values: { closedwon: 'won', closedlost: 'lost', talk: 'talking' } },
      note: { from: 'next_step', write: true }, amount: { from: 'amount', write: true }, keeper: { from: 'owner_id', people: 'owners' },
    },
    links: { customer: { from_association: 'companies' } },
  },
  company: { visible_to_folder: null, fields: { title: { from: 'name' } } },
  people: { owners: { 1001: 'u-a' } }, policy: { note: 'auto' }, approval_by: { amount: 'role:approver' }, closing_stages: ['won', 'lost'], unattended: 'prepare',
}

/** A small business plugin on the kit's practice connector: what the example mapping is read against. */
function mappedUse(): { manifest: PluginManifest; types: Record<string, TypeDefinition> } {
  const type = (name: string, d: Doc): TypeDefinition => { const r = validateTypeDefinition(name, d); if (!r.ok) throw new Error(r.errors.join(' / ')); return r.definition }
  const field = (label: string, kind: string, more: Doc = {}): Doc => ({ label, kind, source: 'server', ...more })
  const types = {
    shop_deal: type('shop_deal', {
      label: '案件', version: 1, storage: 'server', states: ['open'], links: { customer: { label: '相手', target: 'shop_customer', cardinality: 'one' } },
      fields: { stage: field('段階', 'choice', { options: ['talking', 'won', 'lost'] }), note: field('メモ', 'text'), amount: field('金額', 'number', { money: true }), keeper: field('担当', 'person') },
    }),
    shop_customer: type('shop_customer', { label: '相手', version: 1, storage: 'server', states: ['open'] }),
  }
  const business = parsePluginManifest(document({
    id: 'example-mapped', label: '見本', version: '0.1.0', kind: 'official', contract: 2, description: '見本', types: Object.keys(types), connector: 'sample-hub >= 0.1.0',
    objects: { deal: { record_type: 'shop_deal' }, company: { record_type: 'shop_customer' } },
    operations: { update_deal: { who: ['viewer'] }, create_deal: { who: ['viewer'] }, add_note: { who: ['viewer'] } },
    roles: { approver: { label: '承認する人', description: '見本' } },
  }))
  const connector = readConnector(SAMPLE_CONNECTOR_DIR)
  if (!business.ok || connector === null || typeof connector === 'string') throw new Error('読み替え表の見本が作れません')
  const used = combineUse({ manifest: business.value, types } as Parameters<typeof combineUse>[0], connector)
  if (!used.ok) throw new Error(used.errors.join(' / '))
  return used.value
}
const parseMapping = (d: Doc) => parsePluginMapping(document(d), mappedUse())

const EXAMPLE_CASE: Doc = { name: '見本', kind: 'example', why: '見本', steps: [{ as: 'u-a', act: 'finish', record: 'order-000001' }], example: { says: '見本', story: { id: '見本', version: 1 }, start: 'order.sample.json' }, approved: [] }

const asYaml = (v: Value): string => (Array.isArray(v) ? `[${v.map(asYaml).join(', ')}]`
  : v !== null && typeof v === 'object' ? `{ ${Object.entries(v).map(([k, x]) => `${k}: ${asYaml(x)}`).join(', ')} }`
    : typeof v === 'string' ? `"${v}"` : String(v))
const document = (d: Doc) => Object.entries(d).map(([k, v]) => `${k}: ${asYaml(v)}`).join('\n')

/** What the real check says of each file: its refusals ([] = fine). */
export const CHECKS = {
  plugin: { example: EXAMPLE_PLUGIN, run: (d: Doc): string[] => { const r = parsePluginManifest(document(d)); return r.ok ? [] : r.errors } },
  type: { example: EXAMPLE_TYPE, run: (d: Doc): string[] => { const r = validateTypeDefinition('order', d, { rules: true }); return r.ok ? [] : r.errors } },
  mapping: { example: EXAMPLE_MAPPING, run: (d: Doc): string[] => { const r = parseMapping(d); return r.ok ? [] : r.errors } },
  case: { example: EXAMPLE_CASE, run: (d: Doc): string[] => { const r = parseCase('example.yaml', document(d)); return r.ok ? [] : r.problems } },
} as const
export type FileKind = keyof typeof CHECKS

export interface Place {
  id: PlaceId
  file: FileKind
  /** How the place is written, for the reader. */
  title: string
  /** Where it is in the example; several when the keys differ by kind (a setting's, a compute's two forms). */
  at: readonly Path[]
}

export const PLACES: readonly Place[] = [
  { id: 'plugin', file: 'plugin', title: 'plugin.yaml（一番上）', at: [[]] },
  { id: 'role', file: 'plugin', title: 'roles.<役割>', at: [['roles', 'approver']] },
  { id: 'hands', file: 'plugin', title: 'hands', at: [['hands']] },
  { id: 'hands_type', file: 'plugin', title: 'hands.bridge.<型>', at: [['hands', 'bridge', 'order']] },
  { id: 'hands_create', file: 'plugin', title: 'hands.bridge.<型>.create', at: [['hands', 'bridge', 'order', 'create']] },
  { id: 'ui', file: 'plugin', title: 'ui', at: [['ui']] },
  { id: 'ui_tab', file: 'plugin', title: 'ui.tab', at: [['ui', 'tab']] },
  { id: 'ui_section', file: 'plugin', title: 'ui.record_sections[]', at: [['ui', 'record_sections', 0]] },
  { id: 'ui_file_action', file: 'plugin', title: 'ui.file_actions[]', at: [['ui', 'file_actions', 0]] },
  { id: 'ui_peek', file: 'plugin', title: 'ui.peek', at: [['ui', 'peek']] },
  { id: 'step', file: 'plugin', title: 'steps.<手順>', at: [['steps', 'draft'], ['steps', 'morning'], ['steps', 'apply'], ['steps', 'thank']] },
  { id: 'step_procedure', file: 'plugin', title: 'steps.<手順>.procedure', at: [['steps', 'draft', 'procedure']] },
  { id: 'step_send', file: 'plugin', title: 'steps.<手順>.sends[]', at: [['steps', 'draft', 'sends', 0], ['steps', 'draft', 'sends', 1]] },
  { id: 'state_point', file: 'plugin', title: 'steps.<手順>.for と upgrade.at[]', at: [['steps', 'draft', 'for'], ['upgrade', 'at', 0]] },
  { id: 'program', file: 'plugin', title: 'programs.<プログラム>', at: [['programs', 'join']] },
  { id: 'program_input', file: 'plugin', title: 'programs.<プログラム>.input.<名前>', at: [['programs', 'join', 'input', 'files']] },
  { id: 'compute', file: 'plugin', title: 'compute.<関数>', at: [['compute', 'by_table'], ['compute', 'by_function']] },
  { id: 'compute_input', file: 'plugin', title: 'compute.<関数>.input.<名前>', at: [['compute', 'by_table', 'input', 'rate']] },
  { id: 'compute_output', file: 'plugin', title: 'compute.<関数>.output.<名前>', at: [['compute', 'by_table', 'output', 'ok'], ['compute', 'by_function', 'output', 'list']] },
  { id: 'compute_table', file: 'plugin', title: 'compute.<関数>.table', at: [['compute', 'by_table', 'table']] },
  { id: 'compute_row', file: 'plugin', title: 'compute.<関数>.table.rows[]', at: [['compute', 'by_table', 'table', 'rows', 0]] },
  { id: 'compute_when', file: 'plugin', title: 'compute.<関数>.table.rows[].when.<名前>', at: [['compute', 'by_table', 'table', 'rows', 0, 'when', 'rate']] },
  { id: 'sheet', file: 'plugin', title: 'sheets.<表>', at: [['sheets', 'ledger']] },
  { id: 'document', file: 'plugin', title: 'documents.<資料>', at: [['documents', 'quote']] },
  { id: 'object', file: 'plugin', title: 'objects.<つなぎ先の対象>（つなぎ先があるとき）', at: [['objects', 'deal']] },
  { id: 'operation', file: 'plugin', title: 'operations.<つなぎ先の操作>（つなぎ先があるとき）', at: [['operations', 'create_deal']] },
  { id: 'operation_similar', file: 'plugin', title: 'operations.<つなぎ先の操作>.similar', at: [['operations', 'create_deal', 'similar']] },
  { id: 'setting', file: 'plugin', title: 'settings.<設定>（いまの本体は値を読みません）', at: [['settings', 'limit'], ['settings', 'tone'], ['settings', 'mail']] },
  { id: 'upgrade', file: 'plugin', title: 'upgrade', at: [['upgrade']] },
  { id: 'type', file: 'type', title: 'types/<型>.md の先頭（--- の間）', at: [[]] },
  { id: 'field', file: 'type', title: 'fields.<欄>', at: [['fields', 'counterpart_kind'], ['fields', 'customer_id'], ['fields', 'amount'], ['fields', 'ok_note'], ['fields', 'site_state']] },
  { id: 'field_seen_on_site', file: 'type', title: 'fields.<欄>.seen_on_site', at: [['fields', 'site_state', 'seen_on_site']] },
  { id: 'field_seen_turn', file: 'type', title: 'fields.<欄>.seen_on_site.turn', at: [['fields', 'site_state', 'seen_on_site', 'turn'], ['fields', 'handed', 'seen_on_site', 'turn'], ['fields', 'settled', 'seen_on_site', 'turn'], ['fields', 'passed', 'seen_on_site', 'turn']] },
  { id: 'field_seen_route', file: 'type', title: 'fields.<欄>.seen_on_site.route', at: [['fields', 'site_state', 'seen_on_site', 'route']] },
  { id: 'link', file: 'type', title: 'links.<つながり>', at: [['links', 'customer'], ['links', 'bundle']] },
  { id: 'type_rule', file: 'type', title: 'rules.<決まり>', at: [['rules', 'checked']] },
  { id: 'type_wait', file: 'type', title: 'waits.<名前>', at: [['waits', 'no_answer']] },
  { id: 'type_unique', file: 'type', title: 'unique.<名前>', at: [['unique', 'one_domain']] },
  { id: 'action', file: 'type', title: 'actions.<操作>', at: [['actions', 'finish']] },
  { id: 'mapping', file: 'mapping', title: 'mapping.yaml（読み替え表。一番上。ほかに、下の「つなぎ先の対象」を並べる）', at: [[]] },
  { id: 'mapping_object', file: 'mapping', title: '<つなぎ先の対象>（plugin.yaml の objects の名前。deal など）', at: [['deal']] },
  { id: 'mapping_import', file: 'mapping', title: '<つなぎ先の対象>.import', at: [['deal', 'import']] },
  { id: 'mapping_field', file: 'mapping', title: '<つなぎ先の対象>.fields.<欄>', at: [['deal', 'fields', 'stage'], ['deal', 'fields', 'keeper']] },
  { id: 'case', file: 'case', title: 'acceptance/<ケース>.yaml', at: [[]] },
]

const isMap = (v: Value | undefined): v is Doc => v !== null && typeof v === 'object' && !Array.isArray(v)

function edited(doc: Doc, at: Path, key: string, value: Value): Doc {
  const copy = structuredClone(doc)
  let here: Value = copy
  for (const p of at) here = (here as Record<string | number, Value>)[p]
  ;(here as Doc)[key] = value
  return copy
}

function mapAt(doc: Doc, at: Path): Doc {
  let here: Value | undefined = doc
  for (const p of at) here = (here as Record<string | number, Value> | undefined)?.[p]
  if (!isMap(here)) throw new Error(`見本に ${at.join('.')} がありません`)
  return here
}

/** The lists asked about `probe` while `run` runs. Synchronous, and the two methods are put back whatever happens. */
function listsAskedAbout(probe: string, run: () => void): string[][] {
  const asked: string[][] = []
  const words = (l: readonly unknown[]) => { if (l.length > 0 && l.every(x => typeof x === 'string')) asked.push([...l] as string[]) }
  const { includes } = Array.prototype
  const { has } = Set.prototype
  /* eslint-disable no-extend-native -- the core's lists live inside its parsers; see the file's head */
  Array.prototype.includes = function (this: unknown[], x: unknown, from?: number) { if (x === probe) words(this); return includes.call(this, x, from) }
  Set.prototype.has = function (this: Set<unknown>, x: unknown) { if (x === probe) words([...this]); return has.call(this, x) }
  try { run() } finally { Array.prototype.includes = includes; Set.prototype.has = has }
  /* eslint-enable no-extend-native */
  return asked
}

/** The keys the check allows at a place, in its own order. */
export function keysAt(place: Place): string[] {
  const { example, run } = CHECKS[place.file]
  const keys = new Set<string>()
  for (const at of place.at) for (const l of listsAskedAbout(PROBE, () => { run(edited(example, at, PROBE, 'x')) })) if (!l.includes('__proto__')) for (const k of l) keys.add(k) // (the YAML reader's own forbidden names)
  return [...keys]
}

const placeWith = (place: Place, key: string): Path =>
  place.at.find(p => Object.prototype.hasOwnProperty.call(mapAt(CHECKS[place.file].example, p), key)) ?? place.at[0]

/** The part of a refusal that speaks of `key` itself: from the key on, without the example's names before it. */
function aboutKey(refusals: string[], at: Path, key: string): string | null {
  for (const e of refusals) {
    const i = e.search(new RegExp(at.length === 0 ? `(?<=^|には )${key}(?![a-z_])` : `(?<=^|[の」:に.] ?)${key}(?![a-z_])`))
    if (i >= 0) return e.slice(i)
  }
  return null
}

/** The check's own words for what `key` takes (its refusal of a wrong value), or null when it says nothing the meaning does not. */
export function ruleOf(place: Place, key: string): string | null {
  const at = placeWith(place, key)
  // A key with a place of its own is described there.
  if (PLACES.some(p => p.file === place.file && p.at.some(x => x.length > at.length && [...at, key].every((s, i) => x[i] === s)))) return null
  const { example, run } = CHECKS[place.file]
  const said = aboutKey(run(edited(example, at, key, { [PROBE]: 1 })), at, key)
  if (!said || /^[a-z_]+(?:（[^：）]*）)? ?を書いてください$|にありません|つながりではありません$|の右側は /.test(said)) return null
  return said.replace(/ が \[object Object\] です。/, ': ').replace('「[object Object]」', '').replaceAll(`「${PROBE}」`, '中身')
}

/** Whether the check refuses the example without the key. */
export function requiredAt(place: Place, key: string): boolean {
  const at = placeWith(place, key)
  const { example, run } = CHECKS[place.file]
  const without = structuredClone(example)
  let here: Value = without
  for (const p of at) here = (here as Record<string | number, Value>)[p]
  delete (here as Doc)[key]
  return aboutKey(run(without), at, key) !== null
}

export interface ReferenceKey { key: string; means: string; required: boolean; rule: string | null }
export interface ReferencePlace { id: PlaceId; file: FileKind; title: string; keys: ReferenceKey[] }

export function reference(): ReferencePlace[] {
  return PLACES.map(p => {
    const says: Record<string, string> = REFERENCE_MEANINGS[p.id]
    return { id: p.id, file: p.file, title: p.title, keys: keysAt(p).map(key => ({ key, means: says[key] ?? '（説明がまだありません）', required: requiredAt(p, key), rule: ruleOf(p, key) })) }
  })
}

/** The acceptance case's steps: what each does and the keys it takes besides `expect` and `save`. */
export function caseSteps(): Array<{ action: string; keys: string[]; means: string }> {
  const says: Record<string, string> = REFERENCE_MEANINGS.case_step
  return STEP_ACTIONS.map(action => ({ action, keys: [...(STEP_KEYS[action].as ? ['as'] : []), ...STEP_KEYS[action].keys], means: says[action] ?? '（説明がまだありません）' }))
}
export const caseExpects = (): Array<{ key: string; means: string }> => {
  const says: Record<string, string> = REFERENCE_MEANINGS.case_expect
  return EXPECT_KEYS.map(key => ({ key, means: says[key] ?? '（説明がまだありません）' }))
}

/** Whose OK a write that asks first needs when the mapping's `approval_by` does not say: asked of the core, case by case. */
export function approversByDefault(): Array<{ of: string; who: string }> {
  const { manifest } = mappedUse()
  const parsed = parseMapping({ ...EXAMPLE_MAPPING, approval_by: {} })
  if (!parsed.ok) throw new Error(parsed.errors.join(' / '))
  const mapping: PluginMapping = parsed.value
  const say = (who: ApproverSpec) => `${who}（${(APPROVER_LABELS as Record<string, string>)[who] ?? who}）`
  const update = (field: string, value: string | null = null, prepared: string[] = []) => say(approverFor(manifest, mapping, 'update_deal', { [field]: value }, [], prepared))
  return [
    ...Object.keys(DEFAULT_APPROVERS).map(f => ({ of: `欄の名前が ${f}`, who: update(f) })),
    { of: 'ほかの名前の欄（お金の欄も）', who: update('note') },
    { of: `受注・失注にする時（stage を closing_stages の値へ動かす・そこから戻す）`, who: update('stage', 'won') },
    { of: '記録になる物を作る操作', who: say(approverFor(manifest, mapping, 'create_deal', {})) },
    { of: '記録に付けて作る操作（メモなど）', who: say(approverFor(manifest, mapping, 'add_note', {})) },
    { of: 'ふだんは auto で、自動で進んだ回が準備だけした欄', who: update('note', null, ['note']) },
  ]
}

const flow = (v: Value): string => (Array.isArray(v) ? `[${v.map(flow).join(', ')}]` : v !== null && typeof v === 'object' ? `{ ${Object.entries(v).map(([k, x]) => `${k}: ${flow(x)}`).join(', ')} }` : String(v))

const row = (name: string, text: string, rule: string | null = null) => `  ${name}: ${text}${rule ? `\n      書き方: ${rule}` : ''}`

/** A run op's one line (the contract's own `about`). */
const RUN_OPS_ABOUT = (op: string): string => (Object.prototype.hasOwnProperty.call(RUN_OPS, op) ? RUN_OPS[op as keyof typeof RUN_OPS].about : '')

/** The parts of the list, by the word given to `acb-kit reference <part>`. */
export const PARTS = { plugin: 'plugin.yaml', mapping: '読み替え表（mapping.yaml。会社ごと。版のフォルダに置くのはおすすめの形）', type: '型（types/<型>.md）', case: '受け入れのケース', screen: '画面から呼べる操作（橋）', step: '手順の AI の道具', sample: '見本の会社（<id>.sample.json）', blocks: '画面の部品と意味の塊（build-ui で組み立てる画面）' } as const
export type Part = keyof typeof PARTS

function placesText(file: FileKind): string[] {
  return reference().filter(p => p.file === file).map(p => [`■ ${p.title}`, ...p.keys.map(k => row(k.required ? `${k.key}（要る）` : k.key, k.means, k.rule))].join('\n'))
}

export function renderReference(part: Part): string {
  const head = `# ${PARTS[part]}`
  switch (part) {
    case 'plugin': return [
      head, ...placesText('plugin'),
      ['■ sends の使い方', ...SENDS_USE.map(l => `  ${l}`), '  見本:', '    sends:', ...SENDS_EXAMPLE.map(s => `      - ${flow(s)}`)].join('\n'),
    ].join('\n\n')
    case 'mapping': return [
      head, ...placesText('mapping'),
      ['■ だれの OK になるか（prior の時。approval_by に書かない場合）', ...approversByDefault().map(a => row(a.of, a.who)), ...APPROVER_NOTES.map(n => `  ${n}`)].join('\n'),
      ['■ 取り込みと、記録の状態', ...importLines().map(l => `  ${l}`)].join('\n'),
    ].join('\n\n')
    case 'type': return [
      head, ...placesText('type'),
      ['■ 欄の種類（kind）', ...FIELD_KINDS.map(k => row(k, FIELD_KIND_MEANINGS[k]))].join('\n'),
      ['■ who に書ける言葉', ...['<人の欄>', 'role:<役割>', 'link:<つながり>', ...ACTION_ACTORS].map(w => row(w, (WHO_MEANINGS as Record<string, string>)[w]))].join('\n'),
      ['■ via に書ける言葉', ...ACTION_VIA.map(v => row(v, VIA_MEANINGS[v]))].join('\n'),
      ['■ 共通の型（implements）と、書くと要る欄', ...interfaceNames().map(n => { const d = interfaceDef(n)!; return row(n, `${d.label}: ${Object.entries(d.fields).map(([f, k]) => `${f}（${k}）`).join('、')}`) })].join('\n'),
    ].join('\n\n')
    case 'case': return [
      head, ...placesText('case'),
      ['■ steps[]（1つの手順に、することを1つ。どれにも expect、承認の操作と、記録を作る・動かす手順には save が書ける。save の名前は、あとの手順で record・read と {record:名前} に使える）', ...caseSteps().map(s => row(`${s.action}${s.keys.length ? `（一緒に書く: ${s.keys.join('・')}）` : ''}`, s.means))].join('\n'),
      ['■ steps[].expect', ...caseExpects().map(e => row(e.key, e.means))].join('\n'),
    ].join('\n\n')
    case 'screen': return [
      head, '使い方と答えの形は plugin-kit/README.md。ここに無い操作は、check でも、下見とデモでも断られます（無い操作が要る時は、本体への提案を書きます）',
      ['■ サーバーの操作（口の約束で、画面から呼べる物）', ...PLUGIN_BRIDGE_OPS.map(op => { const { keys, required } = bridgeArgKeys(op); return row(`${op}（ui.bridge: ${bridgeVersionOf(op)} から）`, `${keys.map(k => (required.includes(k) ? k : `${k}?`)).join('、') || 'なし'}${BRIDGE_OP_NOTES[op] ? `\n      ${BRIDGE_OP_NOTES[op]}` : ''}`) })].join('\n'),
      ['■ アプリの操作（サーバーには行かない）', ...BRIDGE_LOCAL_OPS.map(op => row(op, op === 'ui.open' ? 'アプリの画面で開く' : op === 'documents.make' ? '資料（documents）を記録から作り、本人の今日のフォルダに置いて開く。押した時だけ' : RUN_OPS_ABOUT(op)))].join('\n'),
      ['■ 回の操作（AI の実行。アプリが答えます）', ...Object.keys(RUN_OPS).filter(op => !(BRIDGE_LOCAL_OPS as readonly string[]).includes(op)).map(op => row(op, RUN_OPS_ABOUT(op)))].join('\n'),
    ].join('\n\n')
    case 'step': return [
      head, 'plugin.yaml の steps.<手順>.tools に書く名前と、手順の AI が本当に持つ道具',
      ...PLUGIN_STEP_TOOLS.map(t => row(t, `${STEP_TOOL_MEANINGS[t].means}${STEP_TOOL_MEANINGS[t].tools.length ? `\n      道具: ${STEP_TOOL_MEANINGS[t].tools.join('、')}` : ''}`)),
    ].join('\n\n')
    case 'blocks': return [
      head, '画面のソース ui-src/<版のフォルダ>/<画面>/page.tsx から import する（直さない・写さない）。組み立ては acb-kit build-ui。見本は雛形の examples/',
      ['■ @acb/blocks（意味の塊。試し：2つの画面で同じ形と分かるまで、名前と受け取る値は変わることがある）', ...uiKitExports('blocks/index.tsx').map(([n, m]) => row(n, m))].join('\n'),
      ['■ @acb/ui（shadcn の形をトークンで）', ...uiKitExports('ui/index.ts').map(([n]) => row(n, ''))].join('\n'),
    ].join('\n\n')
    case 'sample': return [head, ...Object.entries(SAMPLE_MEANINGS).map(([at, keys]) => [`■ ${at}`, ...Object.entries(keys).map(([k, m]) => row(k, m))].join('\n'))].join('\n\n')
  }
}

/** What a kit file of ui-kit/ exports, with the comment above each (a block's promise to the screen that uses it). */
export function uiKitExports(file: string): Array<[string, string]> {
  const text = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'ui-kit', file), 'utf8')
  const out: Array<[string, string]> = []
  for (const m of text.matchAll(/(?:\/\*\* ((?:(?!\*\/)[\s\S])*?) \*\/\n)?export (?:function|const) ([A-Z]\w*)/g)) out.push([m[2], (m[1] ?? '').replace(/\s+/g, ' ')])
  for (const m of text.matchAll(/export \{([^}]+)\} from/g)) for (const n of m[1].split(',').map(x => x.trim())) if (/^[A-Z]/.test(n)) out.push([n, ''])
  return out
}
