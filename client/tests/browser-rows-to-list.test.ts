/**
 * From the rows a site's file gave to a list into another site (shared/browser-rows-to-list.ts, features/browser/rows-to-list.ts).
 * Two fictional subjects that have nothing in common; the AIs' answers are stood in for. Each guard named here fails when removed.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserWorkTool } from '../electron/browser-request/inspect-tool'
import { createHeldRows } from '../electron/features/browser/held-rows'
import { LIST_ROWS_MAX, type BrowserListStart } from '../electron/features/browser/list-work'
import { askClosedBy, startListFromRows } from '../electron/features/browser/rows-to-list'
import { siteAtWork, BROWSER_WORK_TOOL_ID } from '../shared/browser-browse'
import { listTableView, rowOpen } from '../shared/browser-list'
import { again, leftAside, leftOutBefore, nextRow, pressRest, reopened, rowEnded, sending, startList, takeBefore, type ListRun } from '../shared/browser-list-run'
import { browserOperatorArgs } from '../shared/browser-operator'
import { CARRIED_WORDS, readCarriedFrom, withCarriedValues } from '../shared/browser-carried'
import { checkedAside, narrowedTo, readRowChoice, readRowColumns, rowChoiceMaterial, rowColumnsMaterial, ROWS_TO_LIST_LIMITS, ROWS_TO_LIST_WORDS as W, type ReceivedRows } from '../shared/browser-rows-to-list'

const MARK = 'しるしの語'
const PEOPLE: ReceivedRows = {
  columns: ['受付番号', '氏名', '氏名', '受講日', '状態', `備考${MARK}`],
  rows: Array.from({ length: 24 }, (_, i) => [`U-${i + 1}`, `見本${i + 1}`, `ミホン${i + 1}`, i === 5 ? '未定' : `2027/01/${String(i + 5).padStart(2, '0')}`, i === 3 ? '取消' : '確定', MARK]),
  above: [[`一覧${MARK}`]], leftOut: [['合計', '24']], from: { site: 'kensyu.example.test', at: '2026-12-27T09:40:00.000Z', asked: '1月の受講者', period: { column: 3, from: '2027-01-01', to: '2027-01-27' } },
}
const GOODS: ReceivedRows = {
  columns: ['品番', '数', ''], rows: Array.from({ length: 60 }, (_, i) => [`P${i}`, `${i + 1}`, i % 2 ? '東' : '西']), above: [], leftOut: [],
  from: { site: 'soko.example.test', at: '2026-12-27T09:40:00.000Z', asked: '出荷の一覧', period: null },
}
const choice = (n: number, out: Record<number, string> = {}, checks: unknown[] = []) => JSON.stringify({ rows: Array.from({ length: n }, (_, i) => (i + 1 in out ? { row: i + 1, go: false, why: out[i + 1] } : { row: i + 1, go: true })), checks })

function world(rows: ReceivedRows, answers: { columns?: string | null; choice?: string | null } = {}) {
  const at = { user: 'u1' as string | null, signIn: 1 }
  const held = createHeldRows({ serverUrl: () => 's', cookies: () => [], userId: () => at.user, generation: () => at.signIn })
  const { rows: name } = held.begin('c1', 'talk')!.hold(rows)!
  const started: BrowserListStart[] = []
  const asked: Array<{ prompt: string; material: unknown }> = []
  const during: { choice?: () => void } = {}
  const start = startListFromRows({
    held, today: () => '2026-12-27', lists: { asker: () => () => true, start: input => { started.push(input); return { words: 'カードを出しました。' } } },
    ask: () => async (prompt, material) => {
      asked.push({ prompt, material })
      if (prompt === 'row-choice') during.choice?.()
      return (prompt === 'row-columns' ? answers.columns : answers.choice) ?? null
    },
  })
  const go = (over: object = {}) => start({ companyId: 'c1', conversationId: 'talk', companyRoot: null, site: 'toroku.example.test', skill: '.claude/skills/x', task: '確定の人だけ登録する', said: ['4番は入れない'], signal: new AbortController().signal, onCard: () => {}, rows: name, labels: ['番号', 'お名前'], ...over })
  return { at, name, started, asked, during, go }
}

describe('what the AIs may answer', () => {
  it('columns are numbers alone: a value, a heading or a column that is not there is no answer; one column for two headings is open', () => {
    assert.deepEqual(readRowColumns('{"columns":[1,3]}', 2, 6), [0, 2])
    assert.deepEqual(readRowColumns('{"columns":[1,null]}', 2, 6), [0, null])
    assert.deepEqual(readRowColumns('{"columns":[2,2]}', 2, 6), [null, null])
    for (const bad of ['{"columns":[1]}', '{"columns":[1,7]}', '{"columns":[1,"氏名"]}', '{"columns":[1,0]}', 'x']) assert.equal(readRowColumns(bad, 2, 6), null, bad)
  })

  it('every row once: one missing, twice, not there, or without a yes or no is no answer at all', () => {
    assert.deepEqual(readRowChoice(choice(3, { 2: '取消' }), 3, 2), { aside: { 1: '取消' }, checks: [] })
    const row = (rows: unknown[], checks: unknown = []) => readRowChoice(JSON.stringify({ rows, checks }), 2, 2)
    assert.equal(row([{ row: 1, go: true }]), null)
    assert.equal(row([{ row: 1, go: true }, { row: 1, go: true }]), null)
    assert.equal(row([{ row: 1, go: true }, { row: 3, go: true }]), null)
    assert.equal(row([{ row: 1, go: true }, { row: 2, go: 'yes' }]), null)
    assert.equal(row([{ row: 1, go: true }, { row: 2, go: true }], [{ column: 9, words: ['a'] }]), null)
    assert.equal(row([{ row: 1, go: true }, { row: 2, go: true }], [{ column: 1, from: '2027-02-30', to: '2027-03-01' }]), null)
    assert.ok(row([{ row: 1, go: true }, { row: 2, go: false }])!.aside[1], 'a reason, also where the AI gave none')
  })

  it('a cell with a separator in it is not two cells', () => {
    const of = (row: string[]) => JSON.stringify(rowChoiceMaterial({ ...PEOPLE, columns: ['a', 'b', 'c'], rows: [row] }, '頼み', '2026-12-27'))
    assert.notEqual(of(['x | y', 'z', '']), of(['x', 'y | z', '']))
  })

  it('both are given to an AI without any tool, the table as text from outside', () => {
    for (const prompt of ['row-columns', 'row-choice'] as const) {
      const args = browserOperatorArgs('m', prompt)
      assert.equal(args[args.indexOf('--tools') + 1], '')
      assert.ok(args.includes('--strict-mcp-config'))
      assert.match(args.at(-1)!, /JSON を1つ受け取り/)
    }
    for (const material of [rowColumnsMaterial(PEOPLE, ['番号'], '頼み'), rowChoiceMaterial(PEOPLE, '頼み', '2026-12-27')]) {
      const bare = JSON.stringify(material, (_, v) => (v && typeof v === 'object' && 'outside' in v ? undefined : v))
      assert.ok(!bare.includes(MARK) && !bare.includes('見本'))
    }
  })

  it('of a column it is shown the last rows too', () => {
    assert.deepEqual(rowColumnsMaterial(GOODS, ['品番'], '').columns[0].values.map(v => v.outside), ['P0', 'P15', 'P30', 'P44', 'P59'])
  })
})

describe('the app goes over the dates and the words', () => {
  it('a row outside the dates and another word stay out; one the AI left out stays so whatever its dates say', () => {
    const { aside: got, unread } = checkedAside(PEOPLE, { aside: { 0: '別の人' }, checks: [{ column: 4, words: ['確定'] }] }, PEOPLE.from.period)
    assert.equal(got[0], '別の人')
    assert.match(got[3], /「確定」ではありません/)
    assert.equal(unread, 1, 'a day the app cannot read is the AI\'s to judge, and said')
    assert.match(got[23], /期間（2027-01-01〜2027-01-27）の外/)
    assert.deepEqual(Object.keys(got).map(Number), [0, 3, 23])
  })
})

describe('columns by their number', () => {
  it('of two columns with one heading the second is taken, and the card says which; one with no heading has a name', () => {
    const got = narrowedTo(PEOPLE, [2, 0], ['お名前', '番号'])
    assert.deepEqual(got.table.columns, ['受付番号', '氏名（3列目）'])
    assert.deepEqual(got.table.rows[0], ['U-1', 'ミホン1'])
    assert.deepEqual(got.columns, [{ column: '受付番号', label: '番号' }, { column: '氏名（3列目）', label: 'お名前' }])
    assert.deepEqual(got.unused, ['氏名（2列目）', '受講日', '状態', `備考${MARK}`])
    assert.deepEqual(narrowedTo(GOODS, [2], ['場所']).table.columns, ['3列目'])
  })
})

describe('from held rows to a list', () => {
  it('two subjects: every row is told of, and the consultation AI hears no word of the table', async () => {
    for (const [rows, labels, columns, out, checks] of [
      [PEOPLE, ['番号', 'お名前'], [1, 2], { 4: `取消${MARK}` }, [{ column: 5, words: ['確定'] }]],
      [GOODS, ['コード', '個数'], [1, 2], Object.fromEntries(Array.from({ length: 30 }, (_, i) => [i * 2 + 1, MARK])), []],
    ] as const) {
      const w = world(rows, { columns: JSON.stringify({ columns }), choice: choice(rows.rows.length, out, [...checks]) })
      const { words, notStarted } = await w.go({ labels })
      assert.equal(notStarted, undefined)
      assert.ok(!words.includes(MARK), words)
      const [list] = w.started
      const run = leftAside(startList(list.table, () => 'x'), list.received!.aside)
      const view = listTableView(run.table, run.edits, run.states)
      assert.equal(view.rows.length, rows.rows.length)
      assert.equal(view.going + view.rows.filter(r => r.aside !== null).length, rows.rows.length)
      assert.equal(list.given, undefined, 'never the member\'s own rows')
      assert.deepEqual([list.received!.from.site, list.received!.from.rows], [rows.from.site, rows.rows.length])
      assert.ok(JSON.stringify(w.asked[1].material).includes('4番は入れない'), 'the member\'s own limits are looked at too')
    }
  })

  it('no answer, one not in its form, or a row without one: no list begins', async () => {
    const columns = '{"columns":[1,2]}'
    for (const answers of [{ columns: null }, { columns: 'x' }, { columns, choice: null }, { columns, choice: choice(23) }, { columns, choice: 'x' }]) {
      const w = world(PEOPLE, answers)
      assert.deepEqual(await w.go(), { words: W.notRead, notStarted: true })
      assert.equal(w.started.length, 0)
    }
  })

  it('a heading with no column of its own: the Skill\'s heading alone is said, and no row is looked at', async () => {
    const w = world(PEOPLE, { columns: '{"columns":[1,null]}', choice: choice(24) })
    assert.deepEqual(await w.go(), { words: W.columnsOpen(['お名前']), notStarted: true })
    assert.deepEqual(w.asked.map(a => a.prompt), ['row-columns'])
  })

  it('another consultation, a sign-out meanwhile, or no such rows: nothing begins', async () => {
    const answers = { columns: '{"columns":[1,2]}', choice: choice(24) }
    assert.equal((await world(PEOPLE, answers).go({ conversationId: 'other' })).words, W.gone)
    assert.equal((await world(PEOPLE, answers).go({ rows: 'rows_0000000000000000_24' })).words, W.gone)
    const w = world(PEOPLE, answers)
    w.during.choice = () => { w.at.signIn++ }
    assert.equal((await w.go()).words, W.gone)
    assert.equal(w.started.length, 0)
  })

  it('the rows that go are what is counted, and more than can be gone over are not asked about', async () => {
    const all = { columns: '{"columns":[1,2]}', choice: choice(60) }
    const w = world(GOODS, all)
    assert.equal((await w.go()).words, W.tooManyGo(60, LIST_ROWS_MAX))
    const less = world(GOODS, { ...all, choice: choice(60, Object.fromEntries(Array.from({ length: 60 - LIST_ROWS_MAX }, (_, i) => [i + 1, 'x']))) })
    await less.go()
    assert.equal(less.started.length, 1)
    const n = ROWS_TO_LIST_LIMITS.rows + 1
    const many = world({ ...GOODS, rows: Array.from({ length: n }, () => ['a', 'b', 'c']) }, all)
    assert.equal((await many.go()).words, W.tooMany(n))
    assert.equal(many.asked.length, 0)
  })

  it('not one row to go is said so, never as a list under way', async () => {
    const w = world(PEOPLE, { columns: '{"columns":[1,2]}', choice: choice(24, Object.fromEntries(Array.from({ length: 24 }, (_, i) => [i + 1, 'x']))) })
    assert.equal((await w.go()).words, W.noneGo(24))
  })

  it('stopped while it is asked, or the company\'s AI is stopped: no answer is taken', async () => {
    let stopped = false
    const ask = askClosedBy({ aiSwitch: () => true, stopped: () => stopped, cliPath: () => '', parentEnv: () => ({}), operator: () => ({ model: 'm', resolve: async () => ({ ok: true, cli: { path: '', pathDirs: [] } }), step: async () => { stopped = true; return { ok: true, text: '{}' } } }) })('c1')!
    assert.equal(await ask('row-columns', {}, new AbortController().signal, 1), null)
  })
})

describe('a row left aside', () => {
  const table = { columns: ['番号', '名前'], rows: Array.from({ length: 6 }, (_, i) => [`A${i}`, `見本${'あいうえおか'[i]}`]) }
  const all = (run: ListRun): ListRun => { for (let r = nextRow(run); r !== null; r = nextRow(run)) run = rowEnded(sending(run, r), r, { state: 'done' }); return run }

  it('goes neither among the first rows nor by the press, also with a value put right', () => {
    let run = all(leftAside(startList(table, () => 'x'), { 0: 'わけ', 4: 'わけ' }))
    assert.equal(run.phase, 'rest')
    // As the card writes it: putting a value right takes 「入れない」 off.
    run = { ...run, edits: { cells: { 4: { 1: '見本ん' } }, go: { 0: false } } }
    run = all(pressRest(run))
    assert.deepEqual(Object.keys(run.states).filter(r => run.states[Number(r)].state === 'done'), ['1', '2', '3', '5'])
  })

  it('chosen by the member, it goes on a card of its own, never by the press', () => {
    let run = all(leftAside(startList(table, () => 'x'), { 0: 'わけ' }))
    run = pressRest({ ...run, edits: { ...run.edits, go: { 0: true } } })
    assert.deepEqual([run.pressed.includes(0), run.each], [false, [0]])
    // Not in, and asked for again: still so.
    run = again({ ...run, phase: 'stopped', states: { ...run.states, 0: { ...run.states[0], state: 'not-sent' } } })
    assert.deepEqual(pressRest({ ...run, edits: { ...run.edits, go: { 0: true } } }).each, [0])
    const back = reopened({ ...run, phase: 'running', states: { ...run.states, 0: { ...run.states[0], state: 'sending' } } })
    assert.equal(back.states[0].aside, 'わけ')
  })

  it('one an earlier list sent too stays out when the member takes those once more', () => {
    const run = takeBefore({ ...leftAside(leftOutBefore(startList(table, () => 'x'), [0, 1]), { 0: 'わけ' }), phase: 'rest' })
    assert.deepEqual([rowOpen(run.states, run.edits, 0), rowOpen(run.states, run.edits, 1)], [false, true])
  })

  it('an app before this reads it as a row the member left out', () => {
    const { edits } = leftAside(startList(table, () => 'x'), { 0: 'わけ' })
    assert.equal(edits.go[0], false)
  })
})

describe('the tool', () => {
  const tool = (seen: unknown[]) => createBrowserWorkTool(async () => ({ words: 'no' }), [], async input => { seen.push(input); return { words: 'ok' } })
  const ask = { site: 'toroku.example.test', task: '登録する', skill: 'x' }
  const rows = 'rows_0123456789abcdef_48'

  it('takes the name of the rows and the Skill\'s headings, and nothing beside them', async () => {
    const seen: Array<{ rows?: string }> = []
    assert.equal(await tool(seen).execute({ ...ask, list: { rows, labels: ['番号'] } }), 'ok')
    assert.equal(seen[0].rows, rows)
    for (const list of [{ rows, labels: [] }, { rows, labels: ['a', 'a'] }, { rows, labels: ['a'], file: 'x.csv' }, { rows, labels: ['a'], columns: [] }, { rows: 'rows_1', labels: ['a'] }, { rows, labels: [{ label: 'a', value: 'b' }] }]) {
      await tool(seen).execute({ ...ask, list })
      assert.equal(seen.length, 1, JSON.stringify(list))
    }
  })

  it('while the rows are gone over, the chat says so with how many', () => {
    assert.deepEqual(siteAtWork(BROWSER_WORK_TOOL_ID, { ...ask, list: { rows, labels: ['a'] } }), { host: ask.site, task: '表を確かめています（48行）' })
    assert.equal(siteAtWork(BROWSER_WORK_TOOL_ID, { ...ask, list: { file: 'a.csv' } })!.task, '登録する')
  })
})

describe('a value the AI read, on the card before it is sent', () => {
  const value = (more: object) => ({ number: 1, label: '人数', kind: 'text' as const, text: '24名', from: { site: 'a.test', at: '2026-12-27T00:00:00.000Z', line: '人数 | 24名' }, ...more })
  const sent = (more: object, by: 'name' | 'text' = 'name') => {
    const got = withCarriedValues({ task: 't', items: [], values: [{ label: '人数', value: by === 'name' ? '<<読んだ値1>>' : '24名' }] }, () => value(more), () => value(more))
    assert.ok('values' in got)
    return CARRIED_WORDS.cardFrom(readCarriedFrom(structuredClone(got.values[0].from))!, '12/27 9:00')
  }

  it('is said to be the AI\'s, named or written out; one the app made sure of is not', () => {
    assert.match(sent({ byAi: 'whole' }), /AI の読みなので、合っているか見てください$/)
    assert.match(sent({ byAi: 'part' }, 'text'), /前後に別の字もあります/)
    assert.doesNotMatch(sent({}), /AI の読み/)
  })

  it('no line of the page: nothing is quoted', () => {
    assert.doesNotMatch(sent({ from: { site: 'a.test', at: '2026-12-27T00:00:00.000Z', line: '' } }), /元の文/)
  })
})
