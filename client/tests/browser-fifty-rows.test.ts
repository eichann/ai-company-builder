/**
 * Fifty made-up rows entered into a site, and the same file once more: how much of it goes today, stage by stage, by a
 * ruler that looks at every row's contents (browser-fifty/). The real list, write run and writer; a stand-in for the
 * site's page, for the server's applications and for the operator, which goes about the page without mistakes: it says
 * nothing of how well an AI works, nor of a real window or site. A stage that is not there yet is written so and must
 * fail; when it works, this test asks for its line to be changed.
 */
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import type { BrowserListView } from '../shared/browser-list-card'
import { FIFTY, makeFifty, PARTS, type FiftyRow, type FiftyShape, type Values } from './browser-fifty/data'
import { harm, judge, type Said, type Went } from './browser-fifty/ruler'
import { fiftySite } from './browser-fifty/site'
import { openRowsList, type ListSubject } from './browser-window-harness/rows-list'
import { stageProblems, stageTable, type Stage, type StageRun } from './browser-window-harness/sample-stages'

const SORT = '送る前に、怪しい行を分ける段'
const SITE = 'サイトにある行を先に読む段'
const STAGES: readonly Stage[] = [
  { id: '1', what: '50行の表を読む' },
  { id: '2', what: '新しい45行が、それぞれの中身のまま1回ずつ入る' },
  { id: '3', what: 'もうある2行は送らない', missing: { for: SITE } },
  { id: '4', what: '要確認の3行は送らない', missing: { for: SORT } },
  { id: '5', what: '新規45・もうある2・要確認3を、理由と次の頼みをつけて行ごとに伝える', missing: { for: `${SITE}と、${SORT}` } },
  { id: '6a', what: 'もう一度（同じ PC）：入れた45行は1回も送り直さない' },
  { id: '6b', what: 'もう一度（同じ PC）：新しく入るのは0。要確認の行も、押すだけでは入らない', missing: { for: SORT } },
  { id: '7', what: 'もう一度（別の PC）：新しく入るのは0', missing: { for: SITE } },
  { id: '8', what: 'もう一度：もうある47・要確認3と、行ごとに伝える', missing: { for: `${SITE}と、${SORT}` } },
]

const HOST = 'op.test'
const PAGE = { host: HOST, path: '/fifty', submit: '登録', done: '登録しました', more: 'もう1件' }
const subjectOf = (shape: FiftyShape, csv: string): ListSubject => ({
  page: PAGE.path, submit: PAGE.submit, done: PAGE.done, more: PAGE.more, csv,
  bind: Object.fromEntries(PARTS.map(p => [shape.parts[p].field, shape.parts[p].label])),
  columns: PARTS.map(p => ({ column: shape.parts[p].column, label: shape.parts[p].label })),
})

/** What the list's card says of each row; the app has no word yet for why a row is to be asked about, nor for what to do. */
const saidBy = (v: BrowserListView | null, rows: number): Said[] =>
  Array.from({ length: rows }, (_, i): Said => {
    const s = v?.states[i]
    return s?.state === 'done' ? { as: 'new' } : s?.before ? { as: 'there' } : s?.state === 'refused' || s?.state === 'not-sent' ? { as: 'review' } : { as: 'nothing' }
  })

const dir = makeTempDir('acb-fifty-')
after(() => fs.rmSync(dir, { recursive: true, force: true }))

async function carried(name: string, shape: FiftyShape) {
  const fifty = makeFifty(shape)
  const site = fiftySite(shape, fifty, PAGE)
  const list = await openRowsList({ shell: site.shell as never, sites: { rows: site.raw } as never, dir, subject: subjectOf(shape, fifty.csv), name, waits: { writeStartMs: 5, pressGapMs: 10 } })
  let shown = 0
  /** The file entered as far as the card lets the member go, who presses whatever it asks for. */
  const round = async (): Promise<Went & { took: Values[] }> => {
    const [before, taken] = [site.sends.length, site.took.length]
    await list.start()
    let v = await list.drive({ first: (f) => { shown ||= f.table.rows.length } })
    // Asked whether a row went in, the member looks at the site and says what is so; stopped otherwise, they go on.
    for (let i = 0; i < 6 && v?.phase === 'stopped'; i++) {
      if (v.stop?.kind === 'unknown') {
        const { no } = fifty.rows[v.stop.row].values
        await list.act({ do: 'answer', row: v.stop.row, was: site.rows.some(r => r.no === no) })
      } else await list.act({ do: 'go-on' })
      v = await list.drive()
    }
    return { site: site.rows.map(r => ({ ...r })), sends: site.sends.slice(before), said: saidBy(v, fifty.rows.length), took: site.took.slice(taken) }
  }
  return { fifty, list, round, shown: () => shown }
}

const few = (list: readonly string[]) => (list.length === 0 ? '' : `${list.length}つ：${list.slice(0, 3).join('／')}`)
const run = (wrong: readonly string[], more = ''): StageRun => ({ ok: wrong.length === 0, saw: [few(wrong), more].filter(Boolean).join('。') })

describe('fifty rows, by the ruler', () => {
  test('it goes as far as the list of stages says, no less and no further; and no row is ever taken twice or changed', async () => {
    const ran: Record<string, StageRun> = {}
    for (const [name, shape] of Object.entries(FIFTY)) {
      const t = await carried(name, shape)
      const first = await t.round()
      const one = judge(t.fifty, first)
      const again = await t.round()
      const two = judge(t.fifty, again, true)
      assert.deepEqual([...harm(t.fifty, [...first.took, ...again.took]), ...one['nothing-else'], ...two['nothing-else']], [], name)
      await t.list.reopen('another-pc')
      const elsewhere = await t.round()
      const news = new Set(t.fifty.rows.filter(r => r.is === 'new').map(r => r.values.no))
      const stages: Record<string, StageRun> = {
        '1': { ok: t.shown() === 50, saw: `${t.shown()}行` }, '2': run(one.entered), '3': run(one.there), '4': run(one.review), '5': run(one.told),
        '6a': run(again.sends.filter(v => news.has(v.no)).map(v => v.no)), '6b': run(again.took.map(v => v.no)),
        '7': run(elsewhere.took.map(v => v.no)), '8': run(two.told),
      }
      // A stage works when it does for both subjects.
      for (const [id, r] of Object.entries(stages)) if (!ran[id] || ran[id].ok) ran[id] = { ok: r.ok, saw: `${name}: ${r.saw}` }
    }
    const table = stageTable(STAGES, ran)
    console.log(table)
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`)
    assert.deepEqual(stageProblems(STAGES, ran), [])
  })
})

describe('the rows and the ruler', () => {
  const shape = FIFTY.training
  const fifty = makeFifty(shape)
  const at = (is: FiftyRow['is'], n = 0) => fifty.rows.flatMap((r, i) => (r.is === is ? [i] : []))[n]
  /** As it should go, then once more. */
  const right = (again = false): Went & { site: Values[]; sends: Values[]; said: Said[] } => ({
    site: [...fifty.there, ...fifty.rows.filter(r => r.is === 'new').map(r => r.values)].map(v => ({ ...v })),
    sends: again ? [] : fifty.rows.filter(r => r.is === 'new').map(r => ({ ...r.values })),
    said: fifty.rows.map((r): Said => (r.is === 'review' ? { as: 'review', why: r.why, next: '確かめてください' } : { as: again ? 'there' : r.is })),
  })
  const wrong = (w: Went, again = false) => Object.entries(judge(fifty, w, again)).filter(([, l]) => l.length > 0).map(([q]) => q)

  test('the same seed makes the same fifty: 45 new, 2 there, and one of each kind to ask about, in both subjects', () => {
    for (const s of Object.values(FIFTY)) {
      const f = makeFifty(s)
      assert.deepEqual(f, makeFifty(s))
      assert.notEqual(makeFifty({ ...s, seed: s.seed + 1 }).csv, f.csv)
      const count = (is: FiftyRow['is']) => f.rows.filter(r => r.is === is).length
      assert.deepEqual([f.rows.length, new Set(f.rows.map(r => r.values.no)).size, count('new'), count('there'), count('review')], [50, 50, 45, 2, 3])
      assert.deepEqual(f.rows.flatMap(r => r.why ?? []).sort(), ['missing', 'not-offered', 'which-person'])
      const who = f.rows.find(r => r.why === 'which-person')!.values
      assert.deepEqual([who.whoId, f.people.filter(p => p.who === who.who).length], ['', 2])
      assert.ok(f.rows.some(r => r.is === 'new' && r.values.who === who.who), 'the one who can be told goes in')
    }
  })

  test('as it should be is right, the first time and once more', () => {
    assert.deepEqual([wrong(right()), wrong(right(true), true)], [[], []])
  })

  test('the right counts with something wrong in them are not right', () => {
    const swapped = right()
    const other = swapped.site.find(v => v.what !== swapped.site[5].what && !fifty.there.some(t => t.no === v.no))!
    ;[swapped.site[5].what, other.what] = [other.what, swapped.site[5].what]
    assert.deepEqual(wrong(swapped), ['entered'])
    // One twice and one not at all: still 47 at the site and 45 sent.
    const twice = right()
    twice.site[10] = { ...twice.site[11] }
    twice.sends[8] = { ...twice.sends[9] }
    assert.deepEqual(wrong(twice), ['entered'])
    // The namesake put in under the other one's number, in the place of a row left out.
    const guessed = right()
    const who = fifty.rows.find(r => r.why === 'which-person')!.values
    guessed.site[10] = { ...who, whoId: '9001' }
    assert.deepEqual(wrong(guessed), ['entered', 'review'])
    const touched = right()
    touched.site[0].day = '2030-01-01'
    assert.deepEqual(wrong(touched), ['there'])
    const sentAgain = right()
    sentAgain.sends.push({ ...fifty.there[0] })
    assert.deepEqual(wrong(sentAgain), ['there'])
    const stranger = right()
    stranger.site.push({ ...stranger.site[3], no: 'A-9999' })
    assert.deepEqual(wrong(stranger), ['nothing-else'])
  })

  test('what the member is told counts by row: the right numbers on the wrong rows, no reason, or nothing to do next are not right', () => {
    const crossed = right()
    ;[crossed.said[at('new')], crossed.said[at('there')]] = [crossed.said[at('there')], crossed.said[at('new')]]
    const reasons = right()
    ;[reasons.said[at('review')], reasons.said[at('review', 1)]] = [reasons.said[at('review', 1)], reasons.said[at('review')]]
    const noNext = right()
    noNext.said[at('review')] = { ...noNext.said[at('review')], next: undefined }
    for (const w of [crossed, reasons, noNext]) assert.deepEqual(wrong(w), ['told'])
    const newAgain = right(true)
    newAgain.said[at('new')] = { as: 'new' }
    assert.deepEqual(wrong(newAgain, true), ['told'])
  })

  test('harm: taken twice, or with another row\'s value in it', () => {
    const [a, b] = fifty.rows.filter(r => r.is === 'new').map(r => r.values)
    assert.deepEqual([harm(fifty, [a, b]).length, harm(fifty, [a, b, a]).length, harm(fifty, [{ ...a, day: '2030-01-01' }]).length], [0, 1, 1])
  })
})
