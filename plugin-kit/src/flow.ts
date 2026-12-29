/**
 * The flow of a business as one page a client reads (`acb-kit flow`), before any screen is made: every state, who moves it
 * and where to, what the AI does, and what is not decided yet. A trial build started on the screens with the flow never
 * shown, and the preview tells one record at a time.
 *
 * What always holds:
 * - it is read from the declaration alone (plugin.yaml, types/*.md): nothing is written for the picture, so the two cannot
 *   differ. What is open in it is `stateProblems` / `waitsForRole`, the check's own judgement, in other words;
 * - only what the declaration says is said: 「前に戻る」 is the order of the states, never a guess at the usual way; who may
 *   press and to whom it is handed are two things; a condition stands where the press does;
 * - what could not be read is said on the page itself, never as 「まだ決まっていません」;
 * - at first only the picture and what is open are seen (owner: a screen with too many words is not used); the rest is folded;
 * - no name of the machine's (a state's or role's code) is on the page.
 * To throw it away: this file, its test and its case in cli.ts.
 */
import { resolve } from 'node:path'
import { byAPerson, fromStates, stateProblems } from './checker'
import { aiTurnStates, isArrivalStep, isReplyStep, isSettledStep, isTriggeredStep, parsePluginManifest, parseTypeFile, readOkBy, roleOfWho, validatePluginPackage, type ActionDef, type PluginManifest, type TypeDefinition } from './contract'
import { readPackageFolder } from './package-files'
import { kitText } from './parts'
import { esc } from './press-page'
import { waitDateField, type TypeWait } from '../../shared/core/type-waits'
import { waitsForRole } from './waiting-states'

type Manifest = PluginManifest
type Step = Manifest['steps'][string]

/** 「働く時間で 4 時間」「「返事の期限」を過ぎて 1 営業日」: how long a wait is. */
const waitLength = (w: TypeWait, field: (name: string) => string): string => {
  if ('workingHours' in w.after) return `働く時間で ${w.after.workingHours} 時間`
  const from = waitDateField(w)
  return `${from === null ? '' : `「${field(from)}」を過ぎて `}${w.after.businessDays} 営業日`
}

export interface FlowAction {
  label: string
  /** Who may press it, in words. */
  who: string
  /** The number of the state it goes to. */
  to: number
  /** By the order the states are written in. */
  way: 'on' | 'back' | 'end'
  /** `asked`: the AI may too, when its person asks (`ai_on_request`); `never`: people alone; null: the AI presses it by itself. */
  ai: 'asked' | 'never' | null
  /** What must be so for it to be pressed, one line each. */
  conditions: string[]
  notes: string[]
}
export interface FlowState {
  n: number
  name: string
  turn: 'person' | 'ai' | 'end'
  /** Who moves it on, in words (`turn: person`). */
  movers: string
  start: boolean
  actions: FlowAction[]
  /** What may be done with the state kept: names only (what every open state has is the type's `always`). */
  stays: string[]
  aiSteps: string[]
  personSteps: string[]
  /** With the AI's turn: what a person may press when it has stopped. */
  takeBack: string[]
  waits: string[]
}
export interface FlowType {
  label: string
  states: FlowState[]
  arrows: Array<{ from: number; to: number; conditional: boolean }>
  /** Ends reached from three states or more: a sentence in their box, not a bundle of lines. */
  gathered: Array<{ to: number; from: number[]; every: boolean }>
  /** The longest way on to the end written first, as names; empty without one. */
  through: string[]
  /** Done with the state kept, in every state that is not an end: name and who. */
  always: string[]
  /** Rules that need somebody's OK (`ok_by`): the forks of the work, said under the picture. */
  oks: string[]
  rules: string[]
  open: string[]
  unread: string[]
}
export interface Flow {
  title: string
  types: FlowType[]
  /** What starts by itself: a time, a meeting's minutes. */
  starts: string[]
  /** Kinds of record nothing moves (a list). */
  still: string[]
  /** Not the whole declaration yet: said on the page. */
  draft: string | null
  /** Why the whole did not check, for the one who makes it (never on the page). */
  why: string[]
}
export class FlowRefused extends Error {}

const own = <T>(o: Readonly<Record<string, T>> | undefined, k: string): T | undefined => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)
const uniq = (l: string[]) => [...new Set(l)]
const WEEKDAYS: Record<string, string> = { mon: '月', tue: '火', wed: '水', thu: '木', fri: '金', sat: '土', sun: '日' }

/** Reads a version folder, whole or only as far as it is written (its types alone are enough). */
export function readFlow(dir: string): Flow {
  const pkg = readPackageFolder(resolve(dir))
  const read = pkg.manifest === null ? null : parsePluginManifest(pkg.manifest)
  const manifest = read?.ok ? read.value : null
  const types: Record<string, TypeDefinition> = {}
  const wrong: string[] = []
  for (const [name, text] of Object.entries(pkg.types)) {
    const t = parseTypeFile(name, text, { rules: true })
    if (t.ok) types[name] = t.definition
    else wrong.push(...t.errors.map(e => `types/${name}.md: ${e}`))
  }
  // A type that cannot be read would leave a hole in the flow nobody sees.
  if (wrong.length > 0) throw new FlowRefused(['読めない型があるので、流れの図は作りません:', ...wrong.map(w => `- ${w}`)].join('\n'))
  if (Object.keys(types).length === 0) throw new FlowRefused('流れを書いた型（types/<名前>.md）がまだありません')
  const whole = pkg.manifest === null ? null : validatePluginPackage({ manifest: pkg.manifest, types: pkg.types, mapping: pkg.mapping, steps: pkg.steps, ui: pkg.ui, functions: pkg.functions, programs: pkg.programs, pages: pkg.pages, typeRules: true })
  return flowOf(manifest, types, {
    draft: manifest === null ? '作っている途中の下書きです。AI がする仕事と、役割の名前は、まだ読めていません。' : whole?.ok ? null : '作っている途中の下書きです。まだ書き終わっていない所があります。',
    why: whole?.ok ? [] : whole ? whole.errors : ['plugin.yaml がまだありません'],
  })
}

export function flowOf(manifest: Manifest | null, types: Record<string, TypeDefinition>, said: { draft: string | null; why: string[] }): Flow {
  // As the plugin lists them: its main record first.
  const all = uniq([...(manifest?.types ?? []), ...Object.keys(types)]).flatMap(n => own(types, n) ?? [])
  const moving = all.filter(t => Object.keys(t.actions).length > 0)
  const missing = manifest ? manifest.types.filter(n => !own(types, n)).length : 0
  const out: Flow = {
    title: manifest?.label ?? all.map(t => t.label).join('・'),
    types: moving.map(t => typeOf(t, manifest)), starts: Object.values(manifest?.steps ?? {}).filter(x => x.opensOn || isTriggeredStep(x) || isArrivalStep(x)).map(x => startWords(x, types)), still: all.filter(t => !moving.includes(t)).map(t => t.label), draft: said.draft, why: said.why,
  }
  if (missing > 0) out.draft = `作っている途中の下書きです。まだ書いていない記録の種類が ${missing} つあります。`
  return out
}

function typeOf(t: TypeDefinition, manifest: Manifest | null): FlowType {
  const number = (s: string) => t.states.indexOf(s) + 1
  const nameOf = (s: string) => own(t.stateLabels, s) ?? `${number(s)}番（呼び名はまだ）`
  const field = (f: string) => own(t.fields, f)?.label ?? 'この仕事の人'
  const role = (r: string) => own(manifest?.roles, r)?.label ?? '役割の人（名前はまだ）'
  const word = (w: string): string => {
    const r = roleOfWho(w)
    if (r !== null) return role(r)
    if (w === 'ai') return 'AI'
    if (w === 'anyone') return '見られる人ならだれでも'
    if (w === 'dept_manager') return '部署の管理役'
    if (w === 'admin') return '管理者'
    if (w === 'system') return 'ACB が自動で'
    return w.startsWith('link:') ? 'つながっている物の人' : field(w)
  }
  const words = (who: readonly string[]) => uniq(who.map(word)).join('・')
  const value = (f: string, v: unknown): string => (typeof v === 'boolean' ? (v ? 'はい' : 'いいえ') : own(own(t.fields, f)?.optionLabels, String(v)) ?? String(v))

  const actions = Object.values(t.actions)
  const aiStates = aiTurnStates(t)
  const steps = Object.values(manifest?.steps ?? {})
  const leaving = (a: ActionDef, s: string) => a.to !== null && a.to !== s && fromStates(t, a.from).includes(s)

  const told = (a: ActionDef) => a.notify.filter(n => n !== a.handTo || (a.who.length === 1 && a.who[0] === a.handTo))

  const actionOf = (a: ActionDef, s: string): FlowAction => {
    const to = a.to as string
    return {
      label: a.label, who: words(a.who), to: number(to), ai: a.who.includes('ai') || a.who.includes('system') ? null : a.aiOnRequest?.length ? 'asked' : 'never',
      way: t.final.includes(to) ? 'end' : number(to) < number(s) ? 'back' : 'on',
      conditions: conditionsOf(a),
      notes: [
        ...(a.note === 'required' ? ['ひとこと書いてから押す'] : []),
        // The one who pressed keeps it: nothing to say.
        ...(a.handTo && !(a.who.length === 1 && a.who[0] === a.handTo) ? [`次に渡す人：${field(a.handTo)}${a.notify.includes(a.handTo) ? '（知らせる）' : ''}`] : []),
        ...(told(a).length > 0 ? [`知らせる人：${uniq(told(a).map(field)).join('・')}`] : []),
        ...(a.okFrom?.length ? [`OK をもらったことを書けば押せる人：${uniq(a.okFrom.map(field)).join('・')}`] : []),
        ...(a.whoFallback?.length ? [`その人がいない時だけ押せる人：${words(a.whoFallback)}`] : []),
      ],
    }
  }
  const conditionsOf = (a: ActionDef): string[] => Object.entries(a.whoUnless ?? {})
    .map(([w, when]) => `${Object.entries(when).map(([f, v]) => `${field(f)}が「${value(f, v)}」`).join('、')}の間、${word(w)}は押せません`)

  const keeps = (a: ActionDef, s: string) => (a.to === null || a.to === s) && fromStates(t, a.from).includes(s)
  const going = t.states.filter(s => !t.final.includes(s))
  const always = going.length > 1 ? actions.filter(a => going.every(s => keeps(a, s))) : []

  const states = t.states.map((s): FlowState => {
    const out = actions.filter(a => leaving(a, s))
    const end = t.final.includes(s)
    const turn = end ? 'end' : aiStates.has(s) ? 'ai' : 'person'
    const who = uniq(out.flatMap(a => a.who))
    const here = steps.filter(x => x.for?.type === t.name && x.for.state === s)
    return {
      n: number(s), name: nameOf(s), turn, start: s === t.initial || (t.createStates ?? []).includes(s),
      movers: words(who.some(w => w !== 'admin') ? who.filter(w => w !== 'admin') : who),
      actions: out.map(a => actionOf(a, s)),
      stays: actions.filter(a => keeps(a, s) && !always.includes(a)).map(a => a.label),
      aiSteps: here.filter(x => x.start === 'ai_turn').map(x => x.label),
      personSteps: here.filter(x => x.start === 'person').map(x => x.label),
      takeBack: turn === 'ai' ? out.filter(byAPerson).map(a => `［${a.label}］（${words(a.who.filter(w => w !== 'ai'))}）`) : [],
      waits: Object.values(t.waits ?? {}).filter(w => w.state === s).map(w => `${waitLength(w, field)}たっても動かなければ、${w.every ? '営業日ごとに1回、' : ''}${w.notify.map(field).join('・')}に知らせる`),
    }
  })

  // One line for each pair of states, however many actions go that way.
  const arrows = new Map<string, FlowType['arrows'][number]>()
  for (const a of actions) for (const s of t.states) {
    if (!leaving(a, s)) continue
    const key = `${s}>${a.to}`
    const conditional = conditionsOf(a).length > 0
    arrows.set(key, { from: number(s), to: number(a.to as string), conditional: conditional && (arrows.get(key)?.conditional ?? true) })
  }

  const lines = [...arrows.values()]
  const gathered = t.final.map(number).flatMap(to => {
    const from = lines.filter(a => a.to === to && !a.conditional).map(a => a.from).sort((x, y) => x - y)
    return from.length >= 3 ? [{ to, from, every: going.every(s => from.includes(number(s))) }] : []
  })

  const open = stateProblems(t).map(p => {
    const name = `「${nameOf(p.state)}」`
    return p.kind === 'no-way-out' ? `${name}の次に、だれが何をするか` : p.kind === 'not-reached' ? `どうなったら${name}になるか` : `${name}で AI が止まった時に、だれが引き取るか`
  })
  const unnamed = t.states.filter(s => own(t.stateLabels, s) === undefined)
  if (unnamed.length > 0) open.push(`段階の呼び名（${unnamed.map(s => `${number(s)}番`).join('・')}）`)
  // The core lets a delegate stand in for an absent member; who takes the work over for good is the company's to say.
  if (own(t.fields, 'assignee')?.kind === 'person' && !actions.some(a => 'assignee' in a.args)) open.push(`${field('assignee')}が替わる時に、だれがどう引き継ぐか`)
  for (const a of actions) {
    if (!a.handTo && waitsForRole(t, a) !== null) open.push(`［${a.label}］のあと、次に動く${role(waitsForRole(t, a) as string)}に、どう気づいてもらうか`)
  }
  const unread: string[] = []
  const without = states.filter(s => s.turn === 'ai' && s.aiSteps.length === 0)
  for (const s of without) (manifest ? open : unread).push(`「${s.name}」で AI が何をするか`)
  if (steps.some(x => x.for?.type === t.name && (x.browserSkills ?? []).length > 0)) unread.push('外のサイトに送れたか分からなくなった時に、だれが確かめるか')

  return {
    label: t.label, states, arrows: lines, gathered, through: through(t, lines).map(n => states[n - 1].name), always: always.map(a => `${a.label}（${words(a.who)}）`), open: uniq(open), unread,
    oks: Object.values(t.rules ?? {}).flatMap(r => {
      if (!r.okBy) return []
      const { who, notAsker } = readOkBy(r.okBy)
      const notes = [r.say.includes(word(who)) ? '' : `OK を出す人：${word(who)}`, notAsker ? '頼んだ本人は出せない' : ''].filter(Boolean)
      return [`${r.say}${notes.length > 0 ? `（${notes.join('。')}）` : ''}`]
    }),
    rules: Object.values(t.rules ?? {}).flatMap(r => (r.okBy ? [] : [r.say])),
  }
}

/** The numbers of the longest way that only goes on, from where records start to the end written first. */
function through(t: TypeDefinition, arrows: FlowType['arrows']): number[] {
  const end = t.states.findIndex(s => t.final.includes(s)) + 1
  const best = new Map<number, number[]>([[end, [end]]])
  for (let n = end - 1; n >= 1; n--) {
    if (t.final.includes(t.states[n - 1])) continue
    const ways = arrows.filter(a => a.from === n && a.to > n).flatMap(a => { const w = best.get(a.to); return w ? [w] : [] })
    if (ways.length > 0) best.set(n, [n, ...ways.reduce((x, y) => (y.length > x.length ? y : x))])
  }
  return end > 0 && t.initial ? best.get(t.states.indexOf(t.initial) + 1) ?? [] : []
}

/** Said for each event there is: a new one does not compile until it has its words here. */
const EVENT_WORDS: Record<Extract<NonNullable<Step['when']>, { kind: 'event' }>['event'], string> = { minutes_read: '会議の議事録が読まれた時' }

function startWords(s: Step, types: Record<string, TypeDefinition>): string {
  if (s.opensOn) return `${EVENT_WORDS[s.opensOn.event]}：AI が「${s.label}」を始める`
  if (isSettledStep(s)) return `「${own(types, s.when.about)?.label ?? s.when.about}」に属する「${own(types, s.when.of)?.label ?? s.when.of}」が、登録した分は全部済んだ時：AI が「${s.label}」を始める`
  if (isReplyStep(s)) return `担当者が「${own(types, s.when.about)?.label ?? s.when.about}」について ACB から送ったメールに、返信が届いた時：AI が「${s.label}」を始める`
  if (isArrivalStep(s)) return `外のサービスから合図が届いた時：AI が「${s.label}」を始める`
  if (!isTriggeredStep(s)) return s.label
  if (s.when.kind === 'event') return `${EVENT_WORDS[s.when.event]}：AI が「${s.label}」を始める`
  const { time } = s.when
  const day = time.every === 'day' ? (time.businessDaysOnly ? '毎営業日' : '毎日') : time.every === 'week' ? `毎週${WEEKDAYS[time.weekday]}曜` : `毎月${time.day === 'last' ? '末日' : `${time.day}日`}`
  return `${day} ${time.at}：AI が「${s.label}」を始める`
}

// ── the page ────────────────────────────────────────────────────────────────────────────────────

const BOX = { x: 72, w: 216, h: 50, gap: 24 }
const cut = (s: string, n: number) => ([...s].length > n ? `${[...s].slice(0, n - 1).join('')}…` : s)

/** Arrows beside the boxes, each in the nearest lane free over its whole length. */
function lanes(arrows: FlowType['arrows']): Map<FlowType['arrows'][number], number> {
  const taken: Array<Array<[number, number]>> = []
  const out = new Map<FlowType['arrows'][number], number>()
  for (const a of [...arrows].sort((x, y) => Math.abs(x.to - x.from) - Math.abs(y.to - y.from))) {
    const [top, bottom] = [Math.min(a.from, a.to), Math.max(a.from, a.to)]
    let lane = taken.findIndex(l => l.every(([t, b]) => bottom <= t || top >= b))
    if (lane < 0) lane = taken.push([]) - 1
    taken[lane].push([top, bottom])
    out.set(a, lane)
  }
  return out
}

/** Out of an end (a press taken back): said under the picture, since a line there reads as if the work went on. */
const reopens = (t: FlowType, a: FlowType['arrows'][number]) => t.states[a.from - 1].turn === 'end'

function picture(t: FlowType, id: string): string {
  const y = (n: number) => 8 + (n - 1) * (BOX.h + BOX.gap)
  const height = y(t.states.length) + BOX.h + 8
  const right = BOX.x + BOX.w
  const drawn = t.arrows.filter(a => !reopens(t, a) && (a.conditional || !t.gathered.some(g => g.to === a.to)))
  const next = drawn.filter(a => a.to === a.from + 1)
  const line = (d: string, a: FlowType['arrows'][number]) => `<path class="line${a.to < a.from ? ' back' : ''}${a.conditional ? ' if' : ''}" data-arrow="${a.from}-${a.to}" d="${d}" marker-end="url(#${id}${a.to < a.from ? 'b' : 'a'})"/>`
  const side = (list: FlowType['arrows'], edge: number, out: 1 | -1) => {
    const at = lanes(list)
    const step = Math.min(11, 54 / Math.max(1, ...[...at.values()].map(l => l + 1)))
    return list.map(a => {
      const x = edge + out * (12 + (at.get(a) as number) * step)
      return line(`M${edge} ${y(a.from) + 34} H${x} V${y(a.to) + 16} H${edge + out * 2}`, a)
    }).join('')
  }
  const below = (s: FlowState) => {
    const g = t.gathered.find(x => x.to === s.n)
    return g ? `${g.every ? '途中のどこ' : `${g.from.join('・')} `}からでも終われる` : turnWords(s)
  }
  const boxes = t.states.map(s => `<a href="#${id}s${s.n}"><g class="box ${s.turn}"><rect x="${BOX.x}" y="${y(s.n)}" width="${BOX.w}" height="${BOX.h}" rx="8"/><text class="name" x="${BOX.x + 12}" y="${y(s.n) + 21}">${s.n}. ${esc(cut(s.name, 13))}</text><text class="who" x="${BOX.x + 12}" y="${y(s.n) + 39}">${esc(cut(below(s), 17))}</text></g></a>`).join('')
  return `<svg viewBox="0 0 360 ${height}" role="img" aria-label="${esc(t.label)}の段階と進み方。くわしくは下の一覧にあります"><defs>${(['a', 'b'] as const).map(k => `<marker id="${id}${k}" class="${k === 'b' ? 'back' : ''}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L8 4 L0 8 Z"/></marker>`).join('')}</defs>`
    + next.map(a => line(`M${BOX.x + BOX.w / 2} ${y(a.from) + BOX.h} V${y(a.to) - 2}`, a)).join('')
    + side(drawn.filter(a => a.to > a.from + 1), right, 1) + side(drawn.filter(a => a.to < a.from), BOX.x, -1) + boxes + '</svg>'
}

const turnWords = (s: FlowState) => (s.turn === 'end' ? '終わり' : s.turn === 'ai' ? 'AI が進める' : s.movers ? `${s.movers}${s.movers.endsWith('AI') ? ' ' : ''}が動かす` : 'まだ決まっていません')
const WAY: Record<FlowAction['way'], string> = { on: '', back: '前に戻る', end: '終わる' }

const list = (items: string[]) => (items.length === 0 ? '' : `<ul class="plain">${items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>`)
const fold = (head: string, body: string, id = '', cls = '') => (body === '' ? '' : `<details class="${cls}"><summary>${head}</summary><div class="in"${id ? ` id="${id}"` : ''}>${body}</div></details>`)

/** Said once for the whole page; only the exceptions are marked where they stand. */
function askWords(types: FlowType[]): { say: string; mark: FlowAction['ai'] } {
  const all = types.flatMap(t => t.states.flatMap(s => s.actions)).map(a => a.ai)
  if (!all.includes('asked')) return { say: all.includes('never') ? '人が押す所は、AI は押しません。' : '', mark: null }
  return all.includes('never') ? { say: '人が押す所は、その人が頼めば AI も押せます。「人だけ」の印は、頼んでも押せません。', mark: 'never' } : { say: '人が押す所は、その人が頼めば AI も押せます。', mark: null }
}

function stateFold(s: FlowState, t: FlowType, id: string, mark: FlowAction['ai']): string {
  const tag = (words: string, cls = '') => `<i class="tag ${cls}">${words}</i>`
  const rows = s.actions.map(a => `<li><p class="act"><b>［${esc(a.label)}］</b><span>${esc(a.who)}${mark !== null && a.ai === mark ? tag('人だけ', 'only') : ''}</span></p><p class="to">→ ${a.to}. ${esc(t.states[a.to - 1].name)}${s.turn === 'end' ? tag('終わった物を戻す', 'back') : WAY[a.way] ? tag(WAY[a.way], a.way) : ''}</p>${a.conditions.map(c => `<p class="cond">${esc(c)}</p>`).join('')}${a.notes.map(n => `<p class="note">${esc(n)}</p>`).join('')}</li>`).join('')
  const facts = [
    ...s.aiSteps.map(x => `AI がすること：${x}`),
    ...(s.turn === 'ai' && s.takeBack.length > 0 ? [`AI が止まった時：${s.takeBack.join('、')}`] : []),
    ...s.personSteps.map(x => `人が始めて、AI が手伝う：${x}`),
    ...s.waits,
    ...(s.stays.length > 0 ? [`この段階でできる事：${s.stays.join('・')}`] : []),
  ]
  return fold(`${s.n}. ${esc(s.name)}`, `${s.start ? '<p class="note">ここから始まります</p>' : ''}${facts.map(f => `<p>${esc(f)}</p>`).join('')}${rows ? `<ul class="acts">${rows}</ul>` : ''}` || '<p class="note">ここで終わりです</p>', id, `state ${s.turn}`)
}

const CSS = `*{box-sizing:border-box}body{margin:0;background:var(--color-bg);color:var(--color-text);font:14px/1.6 -apple-system,"Hiragino Sans","Yu Gothic UI","Noto Sans JP",sans-serif}
main{max-width:960px;margin:0 auto;padding:20px 16px 40px}h1{font-size:20px;margin:0}h2{font-size:17px;margin:32px 0 0}h3{font-size:15px;margin:0}p{margin:0}ul{margin:0;padding:0;list-style:none}
.through{font-size:15px;margin:4px 0 12px}.draft{color:var(--color-text-muted);margin-top:4px}.open{border:1px solid var(--amber-300);border-radius:12px;background:var(--amber-50);color:var(--amber-800);padding:12px 14px;margin-bottom:16px}
.plain li{padding-left:1em;text-indent:-1em}.plain li:before{content:"・"}
.oks{font-weight:600;margin-top:8px}.flow{display:grid;gap:16px;align-items:start;margin-top:12px}@media(min-width:780px){.flow{grid-template-columns:400px 1fr}}
svg{width:100%;max-width:400px;background:var(--color-surface);border:1px solid var(--color-border);border-radius:12px;display:block}
.box rect{fill:var(--color-surface);stroke:var(--color-border-strong)}.box.ai rect{fill:var(--color-selected-bg);stroke:var(--color-selected-icon)}.box.end rect{fill:var(--color-surface-sunken);stroke:var(--color-border)}
.box text{fill:var(--color-text)}.box .name{font-size:14px;font-weight:600}.box .who{font-size:12px;fill:var(--color-text-muted)}.line{fill:none;stroke:var(--color-text-muted);stroke-width:1.5}.line.back{stroke:var(--amber-700)}.line.if{stroke-dasharray:4 3}marker path{fill:var(--color-text-muted)}marker.back path{fill:var(--amber-700)}
.key{display:flex;flex-wrap:wrap;gap:2px 14px;font-size:12px;color:var(--color-text-muted);margin-top:8px}.key .k-back{color:var(--amber-700)}.key .k-ai{color:var(--color-selected-text)}
details{border:1px solid var(--color-border);border-radius:8px;background:var(--color-surface);margin-top:8px}details.end{background:var(--color-surface-sunken)}details.ai{border-color:var(--color-selected-border)}summary{padding:8px 14px;cursor:pointer;font-weight:600}.in{padding:0 14px 12px;font-size:13px;scroll-margin-top:48px}
.acts>li{border-top:1px solid var(--color-border);padding:8px 0}.acts{margin-top:8px}.acts>li:last-child{padding-bottom:0}.act{display:flex;justify-content:space-between;gap:12px}.act span{color:var(--color-text-muted);text-align:right}.always{margin-top:8px}.cond{font-weight:600}.note{font-size:12px;color:var(--color-text-muted)}
.tag{font-style:normal;font-size:12px;border:1px solid var(--color-border);border-radius:999px;padding:0 8px;margin-left:8px;color:var(--color-text-muted);white-space:nowrap}.tag.back{color:var(--amber-700);border-color:var(--amber-300)}.tag.only{color:var(--color-text);border-color:var(--color-border-strong)}
@media print{details::details-content{content-visibility:visible;block-size:auto;display:block}.flow{display:block}details,svg{break-inside:avoid}.hint{display:none}}`

/** At first: the picture and what is not decided. The rest is folded, and open on paper. */
export function flowPage(flow: Flow): string {
  const ask = askWords(flow.types)
  const single = flow.types.length === 1
  const types = flow.types.map((t, i) => {
    const more = [...t.rules.map(r => `守る決まり：${r}`), ...t.unread.map(u => `まだこの図に無いこと：${u}`)]
    const dotted = uniq(t.states.flatMap(s => s.actions.filter(a => t.arrows.some(x => x.conditional && x.from === s.n && x.to === a.to)).flatMap(a => a.conditions)))
    const back = uniq(t.arrows.filter(a => reopens(t, a)).map(a => String(a.to))).map(to => `${t.arrows.filter(a => reopens(t, a) && String(a.to) === to).map(a => a.from).join('・')} → ${to}`)
    return `<section>${single ? '' : `<h2>${esc(t.label)}</h2>`}${t.through.length > 1 ? `<p class="through">${t.through.map(esc).join(' → ')}</p>` : ''}
<div class="flow"><div>${picture(t, `t${i}`)}${t.oks.length > 0 ? `<ul class="plain oks">${t.oks.map(o => `<li>${esc(o)}</li>`).join('')}</ul>` : ''}<p class="key">${t.states.some(s => s.turn === 'ai') ? '<span class="k-ai">青い箱：AI が進める</span>' : ''}${t.arrows.some(a => a.to < a.from && !reopens(t, a)) ? '<span class="k-back">左の線：前に戻る</span>' : ''}${dotted.length > 0 ? `<span>点線：${dotted.map(esc).join('。')}</span>` : ''}${back.map(b => `<span>終わったあとでも戻せる：${b}</span>`).join('')}</p></div>
<div>${t.open.length > 0 ? `<div class="open"><h3>まだ決まっていません</h3>${list(t.open)}</div>` : ''}${i === 0 ? `<p class="note hint">段階を押すと、くわしく見られます。</p>${ask.say ? `<p class="note">${ask.say}</p>` : ''}` : ''}${t.states.map(s => stateFold(s, t, `t${i}s${s.n}`, ask.mark)).join('')}${t.always.length > 0 ? `<p class="note always">終わるまで、どの段階でもできる事：${esc(t.always.join('・'))}</p>` : ''}${fold('ほかに知っておくこと', list(more))}</div></div></section>`
  }).join('')
  const rest = [...flow.starts.map(s => `自動で始まる仕事：${s}`), ...(flow.still.length > 0 ? [`一緒に使う一覧：${flow.still.join('・')}`] : [])]
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${esc(flow.title)}の流れ</title><style>${kitText('acb-tokens.css')}\n${CSS}</style></head><body><main><h1>${esc(flow.title)}</h1>${flow.draft ? `<p class="draft">${esc(flow.draft)}</p>` : ''}${types}${fold('この業務のほかの物', list(rest))}</main></body></html>`
}

/** What is said to the one who makes it: how much is open, and why the page calls itself a draft. */
export function flowLines(flow: Flow): string[] {
  const open = flow.types.reduce((n, t) => n + t.open.length, 0)
  return [
    open > 0 ? `まだ決まっていない所が ${open} つあります（図の黄色い所）。頼んだ人と、これを見ながら決めてください` : 'まだ決まっていない所はありません',
    ...(flow.draft && flow.why.length > 0 ? ['まだ書き終わっていないので、図に「下書き」と出しています:', ...flow.why.slice(0, 5).map(w => `- ${w}`), ...(flow.why.length > 5 ? [`- ほか ${flow.why.length - 5} 件`] : [])] : []),
  ]
}
