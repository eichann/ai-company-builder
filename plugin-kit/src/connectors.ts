/**
 * What a connector can do, read from its own `plugin.yaml` each time it is asked (`acb-kit connectors`): the AI that builds a
 * business plugin picks from this list, and says what is missing instead of writing how the outside service is spoken to.
 *
 * Nothing here is written by hand about a connector. What the declaration does not say is not made up: an object or an event
 * has no label of its own, so it is shown by its raw name. Which writes a person always presses is the core's own rule
 * (`asksFirst`); for the rest the business plugin decides, and this says only that. No key and no `base_url` is shown.
 */
import { existsSync, readdirSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ACB_TOOL_DISPLAYS, PLUGIN_PACKAGE_DIR_RE, asksFirst, comparePluginVersions, parsePluginManifest, parsePluginMapping, type PluginCallRequest, type PluginManifest, type PluginReturn, type TypeDefinition } from './contract'
import { readPackageFolder } from './package-files'
import { CONSULTATION_TOOLS, STEP_TOOL_MEANINGS } from './reference-meanings'

/** The practice connector of the kit's own sample. */
export const SAMPLE_CONNECTOR_DIR = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'sample', 'connectors', 'sample-hub@0.1.0')

export interface FoundConnector { id: string; version: string; dir: string; manifest: PluginManifest }
export interface ConnectorSearch {
  /** The newest version of each, by id. */
  found: FoundConnector[]
  older: Array<{ id: string; version: string }>
  /** Every folder looked in, so "there is none" is never said without where. */
  looked: Array<{ dir: string; there: boolean }>
  unreadable: Array<{ dir: string; why: string }>
}

/** `given`: `--connectors <dir>`. Otherwise `connectors/` and the version folders of the place the command runs in. */
export function findConnectors(cwd: string, given: string | null): ConnectorSearch {
  const places = given ? [resolve(cwd, given)] : [join(cwd, 'connectors'), cwd]
  const all: FoundConnector[] = []
  const unreadable: ConnectorSearch['unreadable'] = []
  for (const place of places) {
    if (!existsSync(place)) continue
    const folders = PLUGIN_PACKAGE_DIR_RE.test(basename(place)) ? [place] : readdirSync(place).filter(n => PLUGIN_PACKAGE_DIR_RE.test(n)).sort().map(n => join(place, n))
    for (const dir of folders) {
      const read = readConnector(dir)
      if (typeof read === 'string') unreadable.push({ dir, why: read })
      else if (read) all.push({ id: read.id, version: read.version, dir, manifest: read })
    }
  }
  all.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : comparePluginVersions(b.version, a.version)))
  const found = all.filter((c, i) => all.findIndex(x => x.id === c.id) === i)
  return {
    found, unreadable,
    older: all.filter(c => !found.some(f => f.id === c.id && f.version === c.version)).map(({ id, version }) => ({ id, version })),
    looked: places.map(dir => ({ dir, there: existsSync(dir) })),
  }
}

/** A connector's manifest; null: a business plugin (not one); a string: why it cannot be read. */
export function readConnector(dir: string): PluginManifest | null | string {
  const text = readPackageFolder(dir).manifest
  if (text === null) return 'plugin.yaml がありません'
  const parsed = parsePluginManifest(text)
  // Where, never what is written there: the parser quotes the line, and a line may hold an address or a key.
  if (!parsed.ok) return parsed.errors.map(e => (/^\d+ 行目/.exec(e) ? `plugin.yaml の ${/^\d+/.exec(e)![0]} 行目の書き方` : e)).join(' / ')
  return parsed.value.role === 'connector' ? parsed.value : null
}

/** What can be done to a thing outside. The list a missing one is computed from, so a gap is said without being declared. */
const VERBS = { read: '読む', search: '探す', update: '直す', create: '作る', delete: '消す' } as const
type Verb = keyof typeof VERBS

export interface OperationLine { name: string; label: string; verb: string; object: string | null; notes: string[]; inputs: string[]; answers: string[] }
export interface ConnectorSpec {
  id: string; label: string; version: string; description: string | null; contract: number
  operations: OperationLine[]
  events: Array<{ name: string; fields: string[] }>
  /** Each object with what no operation does to it. */
  cannot: Array<{ object: string; can: string[]; cannot: string[]; imported: 'list' | 'linked' | null; setsItself: string[] }>
  /** The site the AI operates in the app's browser, when the connector is one. */
  browser: boolean
  /** The test company has a practice copy of its service (only the one the kit's own sample speaks to). */
  practice: boolean
  /** The lines of a business plugin's plugin.yaml, with every name as declared here. */
  write: string[]
}

const REACH = { internal: '社内の記録だけに届く', external: '社外の人に届く' }
const UNDO = { restore_previous: '前の値に戻せる', archive: '作った物を片付けて戻せる', none: '取り消せない' }
const NATURE = { internal: '社内の記録だけに届く', people: '社外の人に届く', money: 'お金が動く', irreversible: '元に戻せない' }
const INPUT_KIND = { id: '番号（id）', text: '文字', number: '数', boolean: 'はい・いいえ', date: '日付' }
const PRESS_ALWAYS = '必ず人が押す（本体の決まり）'
const PRESS_PLUGIN = '人が押すかどうかは、業務プラグインと会社の設定で決める'

export function connectorSpec(m: PluginManifest): ConnectorSpec {
  const operations: OperationLine[] = [
    ...Object.entries(m.operations).map(([name, o]): OperationLine => ({
      name, label: o.label, verb: VERBS[o.kind], object: o.object, inputs: [], answers: [],
      notes: o.kind === 'read' ? [] : [
        REACH[o.reaches], UNDO[o.undo], asksFirst(o) ? PRESS_ALWAYS : PRESS_PLUGIN,
        ...(o.fields === 'mapped' ? ['書ける項目は、会社の読み替え表（mapping.yaml）に書いた物だけ'] : []),
        // The core's own rule (`writeAsksFirst`): the type's field says it, whatever the plugin or the company chooses.
        ...(o.attachTo ? [] : ['お金の欄（型の money: true）を書く時は、必ず人が押す（本体の決まり）']),
        ...(o.attachTo ? [`${o.attachTo} に付けて作る（中身: ${Object.keys(o.content).join('・')}）`] : []),
        ...(o.createsRecord ? ['作った物は、外の道具のほかの記録とはつながらない（つなぐのは人が外の道具でする）'] : []),
        ...(o.correlationProperty ? [`外の道具に、控えの番号を入れる項目「${o.correlationProperty}」が要る（その道具の管理者が先に作る）`] : []),
      ],
    })),
    ...Object.entries(m.searches ?? {}).map(([name, s]): OperationLine => ({
      name, label: s.label, verb: VERBS.search, object: s.object, inputs: [], answers: [],
      notes: ['新しく作る前に、似ている物を見せるためだけ（create の similar に書く）。手順や画面からは呼べない'],
    })),
    ...Object.entries(m.calls ?? {}).map(([name, c]): OperationLine => {
      const base = { name, label: c.label, object: null }
      if (c.kind === 'document') return { ...base, verb: '資料を読む', inputs: [], answers: answersOf(c.page.returns), notes: [`できるのは: ${['ページを開く', ...(c.list ? ['一覧'] : []), ...(c.search ? ['言葉で探す'] : [])].join('・')}`] }
      return {
        ...base, verb: c.kind === 'act' ? '外を変える' : VERBS[c.kind], inputs: inputsOf(c), answers: answersOf(c.returns),
        notes: c.kind === 'act' ? [NATURE[c.nature], UNDO[c.undo], '相談の AI は実行しない'] : [],
      }
    }),
  ]
  return {
    id: m.id, label: m.label, version: m.version, description: m.description, contract: m.contract, operations,
    events: Object.entries(m.events ?? {}).map(([name, e]) => ({ name, fields: Object.keys(e.fields) })),
    cannot: Object.keys(m.objects).map(object => {
      const can = new Set<Verb>([
        ...Object.values(m.operations).filter(o => o.object === object).map(o => o.kind as Verb),
        ...Object.values(m.searches ?? {}).filter(s => s.object === object).map((): Verb => 'search'),
      ])
      const verbs = Object.keys(VERBS) as Verb[]
      return { object, can: verbs.filter(v => can.has(v)).map(v => VERBS[v]), cannot: verbs.filter(v => !can.has(v)).map(v => VERBS[v]), imported: importOf(m, object), setsItself: m.objects[object].autoProperties }
    }),
    browser: m.browser !== undefined,
    practice: hasPractice(m),
    write: m.browser ? [] : useLines(m),
  }
}

/** The core's own name for the people a mail may go to (server plugin-service-common.ts `CONTACT_OBJECT`; compared in tests/connectors.test.ts). */
export const MAIL_CONTACT = 'contact'
/** How the import reaches an object (plugin-import.ts): by its own list, only through a link of one it lists, or never. */
function importOf(m: PluginManifest, object: string): 'list' | 'linked' | null {
  const at = m.objects[object].endpoints
  return at.get === undefined ? null : at.search ? 'list' : 'linked'
}

/** The kit has one practice service: the one its sample connector is written for. */
export function hasPractice(m: PluginManifest): boolean {
  const sample = readConnector(SAMPLE_CONNECTOR_DIR)
  return sample !== null && typeof sample !== 'string' && m.service !== '' && sample.service === m.service
}

const inputsOf = (r: PluginCallRequest): string[] => Object.entries(r.inputs).map(([name, i]) =>
  `${name}${i.label ? `「${i.label}」` : ''}: ${INPUT_KIND[i.kind]}${i.required ? '' : '・なくてもよい'}${i.choices ? `・${i.choices.join(' / ')} のどれか` : ''}`)
const answersOf = (returns: Record<string, PluginReturn>): string[] => Object.entries(returns).map(([name, r]) => ('each' in r ? `${name}（一覧: ${Object.keys(r.each).join('・')}）` : name))

/** What a business plugin writes to use it, as it may be pasted: an AI that only knew the names guessed the shape around them. */
export function useLines(m: PluginManifest): string[] {
  const calls = Object.entries(m.calls ?? {})
  // Only what can be read becomes a record; the rest is only written.
  // A search is written on the create it is for, nowhere else.
  const similar = (o: PluginManifest['operations'][string]) => {
    const search = o.createsRecord && Object.entries(m.searches ?? {}).find(([, s]) => s.object === o.object)?.[0]
    return search ? `, similar: { by: [name], search: ${search} }` : ''
  }
  const kept = Object.keys(m.objects).filter(o => m.objects[o].endpoints.get)
  return [
    ...(calls.length ? ['  contract: 3   # いまの contract の行を書き換える'] : []),
    `  connector: ${m.id} >= ${m.version}`,
    ...(kept.length ? ['  objects:', ...kept.map(o => `    ${o}: ${o === MAIL_CONTACT ? '{}' : '{ record_type: <この業務の型> }'}`)] : []),
    ...(Object.keys(m.operations).length ? ['  operations:', ...Object.entries(m.operations).map(([n, o]) => `    ${n}: { who: [viewer]${similar(o)} }   # ${o.label}`)] : []),
    ...(calls.length ? ['  calls:', ...calls.map(([n, c]) => `    ${n}: { who: [admin] }   # ${c.label}`)] : []),
  ]
}

/** How long a record, and a whole list, read from the outside tool counts as new, and after how long an import asks for no further page (minutes; compared with the server's in tests/reference-answers.test.ts). */
export const IMPORT_MINUTES = { fresh: 5, list: 5, most: 5 } as const

/** How many of an object an import looks at when the mapping says no `max`: the parser's own answer. */
function importMaxByDefault(): number {
  const manifest = { objects: { deal: { recordType: 'shop_deal' } }, operations: {}, roles: {} } as unknown as PluginManifest
  const r = parsePluginMapping('deal: {}', { manifest, types: { shop_deal: { fields: {}, links: {} } as unknown as TypeDefinition } })
  if (!r.ok) throw new Error(r.errors.join(' / '))
  return r.value.objects.deal.import.max
}

/** When the outside tool is read into ACB, and what that does to a record. One copy, for `reference mapping` and `connectors <id>`. */
export const importLines = (): string[] => [
  '一覧ごと: 管理者が管理画面の［取り込む］を押した時。時刻では動かない。始めて ' + IMPORT_MINUTES.most + ' 分たつと、続きを読まずに終わる。',
  '一覧を開いた時: 人が画面で開くか、相談の AI が読むと（件数や合計だけでも。人がいない自動の仕事では動かない）、外で変わった分と新しい物を裏で読む（前に読んでから ' + IMPORT_MINUTES.list + ' 分たっていれば）。画面には今ある写しで先に答え、新しい内容は次に読んだ時に出る。相談の AI は最大3秒だけ待つ。1回目の取り込みが済んだ後だけで、変わった順に探せない連携では動かない。',
  '1件だけ: 取り込んだ記録を人が開いた時と、AI が読む時（前に読んでから ' + IMPORT_MINUTES.fresh + ' 分たっていれば）。外へ書く前にも読む。',
  '期間（import.updated_within_days）: 外で最後に変わった日時で、取り込む時から数える。作った日や予定日ではない。省くと期間なし。',
  '上限（import.max。省くと ' + importMaxByDefault() + '）: 外で変わったのが新しい順に見て、超えた古い物は入らない。前に入った記録は、範囲から外れても消えない。',
  '記録の状態（states）: 取り込みでは変わらない。新しい記録は型の initial から始まり、外で受注・失注になっても状態はそのまま。',
  '受注・失注の見分け方: 段階を kind: choice の欄 stage に読み替え、その値を closing_stages に書く。画面では、状態でなくこの欄の値で分ける。ACB の状態も動かすなら、型の操作で人か AI が動かす。',
]

/** One connector, whole. */
export function specLines(s: ConnectorSpec): string[] {
  return [
    `${s.label}（connector: ${s.id} >= ${s.version}）`, ...(s.description ? [s.description] : []), '',
    'できる事（ここに無い名前は、使えません）:',
    ...s.operations.flatMap(o => [
      `- ${o.name}「${o.label}」 ${o.object ? `${o.object} を` : ''}${o.verb}`,
      ...o.notes.map(n => `    ${n}`),
      ...(o.inputs.length ? [`    渡す物: ${o.inputs.join('、')}`] : []), ...(o.answers.length ? [`    返る物: ${o.answers.join('・')}`] : []),
    ]),
    ...(s.operations.length === 0 ? ['- 操作の宣言がありません'] : []),
    ...(s.browser ? ['- 画面をブラウザで操作する連携です。操作は plugin.yaml の browser にあります'] : []),
    ...(s.events.length ? ['', '外から届く知らせ:', ...s.events.map(e => `- ${e.name}（${e.fields.join('・')}）`)] : []),
    ...(s.cannot.length ? ['', 'できない事:', ...s.cannot.map(c => `- ${c.object}: ${c.cannot.join('・')} は、ありません${c.setsItself.length ? `（外の道具が自分で計算する項目: ${c.setsItself.join('・')}。書くと、その計算が止まります）` : ''}`)] : []),
    ...(s.cannot.some(c => c.imported) ? ['', 'ACB への取り込み（読み替え表に書いた項目だけを、ACB の記録にします）:', ...s.cannot.flatMap(c => (
      c.imported === 'list' ? [`- ${c.object}: 一覧ごと取り込めます（どこまでかは、読み替え表の import）`]
        : c.imported === 'linked' ? [`- ${c.object}: ${c.object === MAIL_CONTACT ? 'メールの宛先の候補になります（取り込んだ記録につながっている人）。人を記録にはしないので、objects には {} と書きます' : '取り込む記録につながっている物だけ、一緒に入ります。これだけの一覧は取り込めません'}`] : []))] : []),
    ...(s.cannot.some(c => c.imported === 'list') ? ['', '取り込みが動く時と、記録の状態（項目の書き方は reference mapping）:', ...importLines().map(l => `- ${l}`)] : []),
    ...(s.write.length ? ['', '業務プラグインの plugin.yaml には、使う物だけを、一番上の段にこの形で書きます（who は、だれが使えるか。ACB の記録にしない物は、{} とします）:', ...s.write.map(l => l.slice(2)).map(l => `    ${l}`)] : []),
    '', s.practice ? 'テスト会社（preview --real・test）には、このサービスの練習用の相手があります。' : 'テスト会社（preview --real・test）には、このサービスの練習用の相手がありません。下見とデモまでで確かめます。',
    '業務に要る操作がここに無い時は、「この連携では足りない: 〜」と人に言います。業務プラグインに、外の道具の住所や話し方を書いて補いません（連携プラグインを直す、別の仕事です）。',
  ]
}

/** Every connector in one line each, always with where it was looked for. */
export function listLines(s: ConnectorSearch): string[] {
  return [
    ...(s.found.length ? s.found.map(c => `- ${c.id}@${c.version}「${c.manifest.label}」 ${connectorSpec(c.manifest).operations.map(o => o.label).join('・')}`) : ['連携は見つかりませんでした。']),
    ...(s.older.length ? [`古い版もあります: ${s.older.map(o => `${o.id}@${o.version}`).join('、')}`] : []),
    `見た場所: ${s.looked.map(l => `${l.dir}${l.there ? '' : '（ありません）'}`).join('、')}`,
    ...s.unreadable.map(u => `読めませんでした: ${u.dir}（${u.why}）`),
    s.found.length ? 'くわしくは: acb-kit connectors <連携の id>' : '別の場所にあるなら: acb-kit connectors --connectors <フォルダ>',
  ]
}

/** What ACB gives a step whatever it declares, and says when to use (reference-meanings.ts `CONSULTATION_TOOLS`): in every step, in one something from outside started, and in one that reads a site (`site_reads`). */
const GIVEN_BY_ACB = 'ask_person'
const GIVEN_BY_ACB_OUTSIDE = 'arrival_read'
const GIVEN_BY_ACB_SITES = 'site_read'

/** The app's own tools a step's AI has. Which ones turns on how the step starts, so both are said. */
export function acbTools(): { asked: string[]; declared: Array<{ name: string; means: string; tools: string[] }> } {
  const said = new Map(Object.entries(ACB_TOOL_DISPLAYS).map(([id, d]) => [id.split('__').slice(2).join('__'), d.label]))
  const line = (name: string) => (said.get(name) ? `${name}（${said.get(name)}）` : name)
  return {
    declared: Object.entries(STEP_TOOL_MEANINGS).map(([name, m]) => ({ name, means: m.means, tools: [...m.tools] })),
    asked: CONSULTATION_TOOLS.filter(t => t !== GIVEN_BY_ACB && t !== GIVEN_BY_ACB_OUTSIDE && t !== GIVEN_BY_ACB_SITES).map(line),
  }
}
export function acbToolLines(): string[] {
  const t = acbTools()
  return [
    '手順の AI が使える、ACB の道具（連携は要りません）:',
    '- 手順の tools に書けば、どの始め方でも使える:',
    ...t.declared.map(d => `    ${d.name}: ${d.means}`),
    `- 書かなくても、どの手順でも本体が渡す: ${GIVEN_BY_ACB}（分かる人に聞く。手順書には書かない）`,
    `- 書かなくても、外の合図やメールへの返信で始まる手順に本体が渡す: ${GIVEN_BY_ACB_OUTSIDE}（届いた知らせ・返信を読む。手順書には書かない）`,
    `- site_reads を書いた、時刻で始まる手順に本体が渡す: ${GIVEN_BY_ACB_SITES}（サイトを読むだけ。手順書には書かない）`,
    '- 人が始める手順（start: person）だけで使える。その人の相談として動くので、tools には書かない。',
    '  自動で進む手順（start: ai_turn）では使えず、tools にも書けない。かっこの中は、使った時に画面に出る文:',
    ...t.asked.map(a => `    ${a}`),
  ]
}
