/**
 * The values and the people a declaration settles, one line each: how long before someone is told and who, when a step
 * starts, the lines drawn in amounts, who reads a record, who judges, who may change who judges or the lists the work
 * follows. A build leaves some of them unsaid every time (6 trial builds: 5 on average); this finds them all, so that
 * only where each came from is left to an AI (find.ts).
 *
 * Read from the declaration alone, in a fixed form of words: nothing here is written by an AI, so none can leave one out.
 * Ordinary presses (who does the work of a record) are not listed: with them one plugin gave 41 lines, and nobody reads those.
 */
import { waitDateField } from '../../../shared/core/type-waits'
import { aiTurnStates, isTriggeredStep, roleOfWho, type ActionDef, type PluginManifest, type TypeDefinition } from '../contract'

/** In the order a person reads them. */
export const DECISION_KINDS = ['money', 'see', 'press', 'time'] as const
export type DecisionKind = (typeof DECISION_KINDS)[number]
export interface Decision {
  kind: DecisionKind
  text: string
  /** Where it stands, for 「くわしく」. */
  detail: string
  /** Lines alike in this are shown as one: `join` turns their `part`s into it. */
  group: string
  part: string
  /** What the words it comes from must hold: the number with its unit, and one of the people told. */
  number?: { value: number; unit: '日' | '時' | '円' }
  people: string[]
  /** Someone told after a while: where it stands still, how long, who. */
  wait?: { state: string; long: string; told: string }
  /** Told only when the AI has stopped. */
  aiStopped: boolean
}

const own = <T>(o: Readonly<Record<string, T>> | undefined, k: string): T | undefined => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)
const uniq = <T>(l: T[]) => [...new Set(l)]
const WEEKDAYS: Record<string, string> = { mon: '月', tue: '火', wed: '水', thu: '木', fri: '金', sat: '土', sun: '日' }

export function decisionsOf(manifest: PluginManifest, types: Readonly<Record<string, TypeDefinition>>): Decision[] {
  const out: Decision[] = []
  const amounts = new Map<string, Decision>()
  /** 0 and 1 are 「ある・ない」, not a line somebody drew. */
  const amount = (label: string, value: unknown, detail: string) => {
    if (Array.isArray(value)) { for (const v of value) amount(label, v, detail); return }
    if (typeof value !== 'number' || value === 0 || value === 1) return
    const key = `${label}|${value}`
    if (!amounts.has(key)) amounts.set(key, { kind: 'money', text: `「${label}」は ${value.toLocaleString('en')} が境目です`, detail, group: key, part: '', number: { value, unit: '円' }, people: [], aiStopped: false })
  }
  const linked = new Set(Object.values(types).flatMap(t => Object.values(t.links).map(l => l.target)))

  for (const t of Object.values(types)) {
    const word = (w: string): string => {
      const role = roleOfWho(w)
      return role !== null ? own(manifest.roles, role)?.label ?? '役割の人' : w === 'dept_manager' ? '部署の管理役' : own(t.fields, w)?.label ?? 'この仕事の人'
    }
    const state = (s: string) => own(t.stateLabels, s) ?? s

    for (const w of Object.values(t.waits ?? {})) {
      const hours = 'workingHours' in w.after ? w.after.workingHours : null
      const days = 'businessDays' in w.after ? w.after.businessDays : null
      // Counted from the day a field holds, not from when the state began: `past: 返す日` said as 「1営業日たつと」 read as a day after the lending.
      const past = waitDateField(w)
      const day = past === null ? null : own(t.fields, past)?.label ?? past
      const count = hours !== null ? `${hours}時間` : `${days}営業日`
      const long = day === null ? count : `「${day}」を過ぎて${count}`
      const told = uniq(w.notify.map(word)).join('・')
      out.push({
        kind: 'time', text: `「${state(w.state)}」${day === null ? `で${count}たつと` : `のまま「${day}」を${count}過ぎると`}、${told}に知らせます`, detail: `「${t.label}」の知らせ「${w.say}」${hours !== null ? '。時間は、働く時間だけを数えます' : ''}`,
        group: `wait|${t.name}|${w.state}|${long}|${told}`, part: '', wait: { state: state(w.state), long, told },
        number: hours !== null ? { value: hours, unit: '時' } : { value: days as number, unit: '日' },
        // The one whose work it is, is never named by the person: 「私に」.
        people: w.notify.filter(n => n !== 'assignee').map(word), aiStopped: aiTurnStates(t).has(w.state),
      })
    }

    for (const r of Object.values(t.rules ?? {})) for (const side of [...r.when, ...r.need]) amount(own(t.fields, side.field)?.label ?? '値', side.value, `「${t.label}」の決まり「${r.say}」`)

    if (t.audience) {
      const readers = uniq(t.audience.map(s => (s.type === 'role' ? word(`role:${s.id}`) : word(s.id)))).join('・')
      out.push({ kind: 'see', text: `「${t.label}」を見られるのは、${readers}だけです`, detail: '会社の持ち主と管理者は、このほかに見られます', group: `see|${readers}`, part: `「${t.label}」`, people: [], aiStopped: false })
    } else if (!t.placeFollows) {
      out.push({ kind: 'see', text: `「${t.label}」は、見る人を絞っていません`, detail: '型に audience がありません', group: 'see|', part: `「${t.label}」`, people: [], aiStopped: false })
    }

    const actions = Object.values(t.actions)
    const judges = (a: ActionDef) => a.decision || a.approval === 'prior'
    const people = (who: readonly string[]) => uniq(who.filter(w => !['admin', 'ai', 'system'].includes(w)).map(w => (w === 'anyone' ? 'だれでも' : word(w)))).join('・')
    // A list the work follows (「手配の決まり」): nothing works on it or waits in it, and only some may make one.
    const isList = !linked.has(t.name) && !Object.values(manifest.steps).some(s => s.for?.type === t.name) && !t.waits && t.createWho !== undefined && !t.createWho.includes('ai')
    if (isList) {
      const byWho = new Map<string, string[]>()
      const put = (who: readonly string[], what: string) => { const p = people(who); if (p) byWho.set(p, uniq([...(byWho.get(p) ?? []), what])) }
      put(t.createWho as string[], '作れる')
      for (const a of actions) put(a.who, '直せる')
      for (const [who, what] of byWho) {
        const can = what.length > 1 ? '作れる・直せる' : what[0]
        out.push({ kind: 'press', text: `「${t.label}」を${can}のは、${who}です`, detail: '会社の管理者もできます', group: `list|${can}|${who}`, part: `「${t.label}」`, people: [], aiStopped: false })
      }
      continue
    }
    const anyJudge = actions.some(judges)
    const byWho = new Map<string, string[]>()
    for (const a of actions) {
      const changesPeople = anyJudge && Object.keys(a.args).some(k => k !== 'assignee' && own(t.fields, k)?.kind === 'person')
      const who = people(a.who)
      if (who && (judges(a) || changesPeople)) byWho.set(who, [...(byWho.get(who) ?? []), a.label])
    }
    for (const [who, labels] of byWho) {
      const presses = labels.map(l => `［${l}］`).join('')
      out.push({ kind: 'press', text: `${presses}を押せるのは、${who}です`, detail: `「${t.label}」の操作`, group: `press|${t.name}|${who}`, part: '', people: [], aiStopped: false })
    }
  }

  for (const c of Object.values(manifest.compute ?? {})) if (c.rule.kind === 'table') for (const row of c.rule.rows) for (const w of row.when) amount(own(c.input, w.input)?.label ?? w.input, w.value, `計算「${c.label}」の表`)
  for (const s of Object.values(manifest.steps)) {
    if (!isTriggeredStep(s) || s.when.kind !== 'time') continue
    const { time } = s.when
    const day = time.every === 'day' ? (time.businessDaysOnly ? '毎営業日' : '毎日') : time.every === 'week' ? `毎週${WEEKDAYS[time.weekday]}曜` : `毎月${time.day === 'last' ? '末日' : `${time.day}日`}`
    out.push({ kind: 'time', text: `${day} ${time.at} に、AI が「${s.label}」を始めます`, detail: '時刻で始まる仕事', group: `start|${s.label}`, part: '', number: { value: Number(time.at.slice(0, 2)), unit: '時' }, people: [], aiStopped: false })
  }
  out.push(...amounts.values())
  return DECISION_KINDS.flatMap(k => out.filter(d => d.kind === k))
}

/** Lines alike as one. */
export function joined(list: readonly Decision[]): Array<{ text: string; details: string[] }> {
  const groups = new Map<string, Decision[]>()
  for (const d of list) groups.set(d.group, [...(groups.get(d.group) ?? []), d])
  return [...groups.values()].map(g => {
    const [first] = g
    const parts = uniq(g.map(d => d.part)).join('')
    const text = first.part === '' ? first.text : first.text.replace(first.part, () => parts)
    return { text, details: uniq(g.map(d => d.detail)) }
  })
}
