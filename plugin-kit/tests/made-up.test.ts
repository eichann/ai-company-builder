/** What the AI settled by itself (src/made-up/): found from the declaration alone, and called said only with words that are really there. */
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { after, test } from 'node:test'
import { SAMPLE_DIR } from '../src/create'
import { madeUpCommand } from '../src/made-up/command'
import { decisionsOf, joined, type Decision } from '../src/made-up/decisions'
import { placeDecisions, saysNumber, writtenRules, type Ask } from '../src/made-up/find'
import { madeUpPage, sectionsOf } from '../src/made-up/page'
import { parseTypeFile } from '../../shared/core/record-types'
import { checkFolder } from '../src/checker'

const root = mkdtempSync(join(tmpdir(), 'acb-made-up-'))
after(() => rmSync(root, { recursive: true, force: true }))

const manifest = { ...checkFolder(SAMPLE_DIR).manifest!, roles: { boss: { label: '課長', description: null }, desk: { label: '営業事務', description: null } }, compute: {}, steps: {} } as unknown as Parameters<typeof decisionsOf>[0]
const typeOf = (name: string, yaml: string) => {
  const r = parseTypeFile(name, `---\nversion: 1\nstorage: server\n${yaml}---\n`, { rules: true })
  if (!r.ok) throw new Error(r.errors.join('\n'))
  return r.definition
}
const ORDER = typeOf('buy', `label: 発注
audience: [{ role: desk }, { role: boss }]
fields:
  assignee: { label: 担当, kind: person, source: server }
  approver: { label: 承認する課長, kind: person, source: server }
  amount: { label: 金額, kind: number, source: server }
  checked: { label: 承認, kind: choice, source: server, options: [needed, no] }
states: [reading, asked, coming, done]
state_labels: { reading: 読み取り, asked: 承認待ち, coming: 届くのを待つ, done: 終わり }
initial: asked
final: [done]
create_states: [reading]
rules:
  big: { when: { amount: { gte: 100000 } }, need: { checked: needed }, say: 10万円以上は承認が要ります }
  given: { when: { checked: no }, need: { amount: { gte: 1 } }, say: 金額を入れてください }
waits:
  ai_stuck: { state: reading, after: { working_hours: 4 }, notify: [assignee], say: 読み取りが止まっています }
  no_answer: { state: asked, after: { business_days: 1 }, notify: [approver], say: 返事を待っています }
  no_goods: { state: coming, after: { business_days: 5 }, notify: [assignee], say: 荷物を待っています }
  no_ok: { state: asked, after: { business_days: 15 }, notify: [assignee], say: 返事を待っています }
actions:
  read: { label: 読んだ, from: [reading], to: asked, who: [ai] }
  read_myself: { label: 自分で読んだ, from: [reading], to: asked, who: [assignee] }
  approve: { label: 承認する, from: [asked], to: coming, who: ["role:boss"], decision: true }
  change: { label: 承認する人を替える, who: [assignee], args: { approver: person } }
  arrive: { label: 届いた, from: [coming], to: done, who: [assignee] }
`)
const RULE = typeOf('buy_rule', `label: 手配の決まり
create_who: ["role:desk"]
fields:
  title: { label: 名前, kind: text, source: file }
states: [active, retired]
initial: active
final: [retired]
actions:
  retire: { label: やめる, from: [active], to: retired, who: ["role:boss"] }
`)
const all = decisionsOf(manifest, { buy: ORDER, buy_rule: RULE })
const said = (list: readonly Decision[]) => list.map(d => d.text)
const none = (list: readonly Decision[]) => list.map(decision => ({ decision, from: 'none' as const, quote: null }))

test('日数・金額・見る人・押す人を宣言から全部出し、ふだんの操作は出さない（お金と人が先）', () => {
  assert.deepEqual(said(all), [
    '「金額」は 100,000 が境目です',
    '「発注」を見られるのは、営業事務・課長だけです',
    '「手配の決まり」は、見る人を絞っていません',
    '［承認する］を押せるのは、課長です',
    '［承認する人を替える］を押せるのは、担当です',
    '「手配の決まり」を作れるのは、営業事務です',
    '「手配の決まり」を直せるのは、課長です',
    '「読み取り」で4時間たつと、担当に知らせます',
    '「承認待ち」で1営業日たつと、承認する課長に知らせます',
    '「届くのを待つ」で5営業日たつと、担当に知らせます',
    '「承認待ち」で15営業日たつと、担当に知らせます',
  ])
  assert.deepEqual(all.filter(d => d.aiStopped).map(d => d.text), ['「読み取り」で4時間たつと、担当に知らせます'])
})

test('日付の欄を過ぎてからの知らせは、その日を過ぎてと言い、止まってからの日数とは書き分ける', () => {
  const after = (label: string, field: string, state: string, days: number) => decisionsOf(manifest, { it: typeOf('it', `label: ${label}
fields:
  assignee: { label: 担当, kind: person, source: server }
  day: { label: ${field}, kind: date, source: server }
states: [open, done]
state_labels: { open: ${state}, done: 終わり }
initial: open
final: [done]
waits:
  late: { state: open, after: { past: day, business_days: ${days} }, notify: [assignee], say: 声をかける番です }
  long: { state: open, after: { business_days: ${days} }, notify: [assignee], say: 声をかける番です }
actions:
  end: { label: 終える, from: [open], to: done, who: [assignee] }
`) }).filter(d => d.wait)
  assert.deepEqual(said(after('貸し出し', '返す日', '貸し出し中', 1)), ['「貸し出し中」のまま「返す日」を1営業日過ぎると、担当に知らせます', '「貸し出し中」で1営業日たつと、担当に知らせます'])
  const asked = after('納期の確認', '希望日', '返事待ち', 3)
  assert.deepEqual(said(asked), ['「返事待ち」のまま「希望日」を3営業日過ぎると、担当に知らせます', '「返事待ち」で3営業日たつと、担当に知らせます'])
  assert.deepEqual(sectionsOf({ title: '納期', placed: none(asked), written: [] }).at(-1)!.waits.map(d => d.wait!.long), ['「希望日」を過ぎて3営業日', '3営業日'])
  assert.equal(joined(asked).length, 2)
})

test('見出しごとに分け、無い見出しは出さない。知らせは「どこで・どのくらいで・だれに」が1件ずつ残る', () => {
  const written = [{ say: '早い順に当てる', where: '希望日が早い順', near: null }]
  const sections = sectionsOf({ title: '手配', placed: none(all), written })
  assert.deepEqual(sections.map(s => [s.head, s.lines.length]), [['お金', 1], ['見る人', 2], ['押す人', 4], ['手順の決まり', 1], ['知らせる時・始める時', 0]])
  // The one for an AI that stopped is only a number to open.
  assert.deepEqual(sections.at(-1)!.waits.map(d => Object.values(d.wait!)), [['承認待ち', '1営業日', '承認する課長'], ['届くのを待つ', '5営業日', '担当'], ['承認待ち', '15営業日', '担当']])
  assert.deepEqual(sectionsOf({ title: '手配', placed: [], written }).map(s => s.head), ['手順の決まり'])
  const alike = joined(decisionsOf(manifest, { a: RULE, b: { ...RULE, name: 'b', label: '仕入れ先' } }).filter(d => d.kind === 'see'))
  assert.deepEqual(alike.map(l => l.text), ['「手配の決まり」「仕入れ先」は、見る人を絞っていません'])
})

const SOURCE = '10万円以上は課長の承認。返事が1日無ければ課長に言う。\n荷物は5日で届くはず。'
const REPORT = '承認待ちが15営業日続いたら知らせます（仮に決めました）。'
const n = (text: string) => all.findIndex(d => d.text.startsWith(text))
const place = async (answers: unknown[]) => {
  const placed = await placeDecisions(all, { source: SOURCE, report: REPORT, written: '' }, async () => ({ answers }))
  assert.deepEqual(placed.map(p => p.decision), all, 'the AI can leave nothing out')
  return (text: string) => { const p = placed[n(text)]; return [p.from, p.quote] }
}

test('元の言葉があると言えるのは、その文が本当にあり、数と相手も同じ時だけ', async () => {
  const of = await place([
    { n: n('「金額」'), source: '10万円以上は課長の承認。', told: null },
    { n: n('「承認待ち」で1営業日'), source: '返事が1日無ければ課長に言う', told: null },
    { n: n('「届くのを待つ」'), source: '荷物が5営業日届かなければ私に知らせる', told: null },
    { n: n('「読み取り」'), source: '返事が1日無ければ課長に言う', told: null },
    { n: n('「承認待ち」で15営業日'), source: null, told: '承認待ちが15営業日続いたら知らせます（仮に決めました）' },
    { n: n('「手配の決まり」を作れる'), source: '承認', told: null },
  ])
  assert.deepEqual(of('「金額」'), ['source', '10万円以上は課長の承認。'])
  assert.equal(of('「承認待ち」で1営業日')[0], 'source')
  assert.deepEqual(of('「届くのを待つ」'), ['none', null], 'words nobody wrote')
  assert.equal(of('「読み取り」')[0], 'reworded', 'another number')
  assert.equal(of('「承認待ち」で15営業日')[0], 'told')
  assert.equal(of('「手配の決まり」を作れる')[0], 'none', 'a piece any text has')
  assert.equal(of('「発注」を見られる')[0], 'none', 'not answered')
})

test('報告で伝えた事にするのは、報告に同じ数がある時だけ。2回答えた物・形の違う答えは、元なし', async () => {
  const twice = { n: n('「金額」'), source: '10万円以上は課長の承認。', told: null }
  const of = await place([twice, twice, null, { n: n('「届くのを待つ」'), source: null, told: '承認待ちが15営業日続いたら知らせます' }])
  assert.equal(of('「金額」')[0], 'none')
  assert.equal(of('「届くのを待つ」')[0], 'none')
  assert.equal((await placeDecisions(all, { source: SOURCE, report: '', written: '' }, async () => ({ answers: 'x' }))).every(p => p.from === 'none'), true)
  const other = await placeDecisions(all, { source: '返事が1日無ければ部長に言う', report: '', written: '' }, async () => ({ answers: [{ n: n('「承認待ち」で1営業日'), source: '返事が1日無ければ部長に言う', told: null }] }))
  assert.equal(other[n('「承認待ち」で1営業日')].from, 'reworded', 'another person')
  const mine = await place([{ n: n('「届くのを待つ」'), source: '荷物は5日で届くはず。', told: null }])
  assert.equal(mine('「届くのを待つ」')[0], 'source', 'nobody names the one whose work it is: 「私に」')
})

test('数は単位ごと見る: 15日は5日でなく、3時間は3日でない', () => {
  for (const [value, unit, quote, right] of [[5, '日', '15日', false], [5, '日', '５営業日', true], [3, '時', '3日', false], [9, '時', '朝9時', true], [9, '時', '09:00', false], [300000, '円', '30万円', true], [300000, '円', '130万円', false], [1000, '円', '1,000円', true], [1000, '円', '11,000円', false], [2, '日', '2店', false]] as const) {
    assert.equal(saysNumber({ value, unit }, quote), right, `${value}${unit} ${quote}`)
  }
})

test('手順の文の決まりは、その文が本当にあり、報告で伝えていない物だけ', async () => {
  const t = { source: '', report: '同じ値は前の発注から入れます（仮）', written: '希望日が早い順に当てる。\n空なら急ぎでないとする。' }
  const got = await writtenRules(t, async () => ({ rules: [
    { say: '早い順に当てる', where: '希望日が早い順に当てる。', told: null },
    { say: '無い文', where: '届いた順に当てる。', told: null },
    { say: '伝えた物', where: '空なら急ぎでないとする。', told: '同じ値は前の発注から入れます' },
    { say: 'あ'.repeat(81), where: '空なら急ぎでないとする。', told: null },
    null,
  ] }))
  assert.deepEqual(got, [{ say: '早い順に当てる', where: '希望日が早い順に当てる。', near: null }])
})

test('手順の決まりに近い元の言葉は、本当にある時だけ、その決まりのすぐ下に並ぶ。決まりは一覧から消えない', async () => {
  const works = [
    { source: 'いつも最後の荷物が届く日だけを書く。', near: 'いつも最後の荷物が届く日だけを書く。', where: '最後の分が届く日はいつですか' },
    { source: '部屋は人数より大きい所を選ぶ。', near: '部屋は人数より大きい所を選ぶ。', where: '定員が人数以上の部屋だけを挙げる' },
  ]
  for (const { source, near, where } of works) {
    const ask = (words: unknown): Ask => async () => ({ rules: [{ say: '決まりの1行', where, near: words, told: null }] })
    const [there] = await writtenRules({ source, report: '', written: where }, ask(near))
    const [madeUp] = await writtenRules({ source, report: '', written: where }, ask('元の文章に無い言葉'))
    assert.deepEqual([there.near, madeUp.near], [near, null])
    const [beside, alone] = [there, madeUp].map(w => madeUpPage({ title: '手配', placed: [], written: [w] }).replace(/<style>[\s\S]*?<\/style>/, ''))
    for (const html of [beside, alone]) assert.match(html, /<h2>手順の決まり<\/h2>.*決まりの1行/)
    assert.ok(beside.includes(`近い元の言葉：<q>${near}</q>`))
    assert.doesNotMatch(alone, /近い/)
  }
})

test('ページ: すぐ見えるのは元の言葉が無い物だけ。元の言葉は件数で、開くと並ぶ。文章は印として働かない', () => {
  const html = madeUpPage({ title: '手配', written: [], placed: all.map((decision, i) => (i === 0 ? { decision, from: 'source', quote: '<b>10万円</b>以上' } : { decision, from: 'none', quote: null })) })
  assert.match(html, /<summary>元の言葉があった物 1件<\/summary>/)
  assert.match(html, /&lt;b&gt;10万円/)
  const atOnce = html.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<div class="in">[\s\S]*?<\/div>|<details class="(?:more|all)">[\s\S]*?<\/details>/g, '')
  assert.doesNotMatch(atOnce, /10万円|100,000|[a-z]+_[a-z]+|undefined|null/)
  assert.match(atOnce, /<h2>知らせる時・始める時<\/h2>.*<td>届くのを待つ<\/td><td>5営業日<\/td><td>担当<\/td>/)
  assert.doesNotMatch(atOnce, /お金|手順の決まり<|読み取り/)
  assert.doesNotMatch(html, /<script|<details[^>]* open/)
})

test('命令: AI が答えない時や元の文章が空の時は、確かめたと言わずに止まり、ページを残さない', async () => {
  const dir = join(root, basename(SAMPLE_DIR))
  cpSync(SAMPLE_DIR, dir, { recursive: true })
  const [words, empty, page] = [join(root, 'story.json'), join(root, 'empty.md'), join(root, 'page.html')]
  writeFileSync(words, JSON.stringify({ title: '営業', notes: [{ at: 's1', text: '値引きは\n15%まで' }] }))
  writeFileSync(empty, ' \n')
  const asked: string[] = []
  const quiet = async (from: string, ask: Ask) => { const [log, error] = [console.log, console.error]; console.log = console.error = () => {}; try { return await madeUpCommand(dir, [from], undefined, page, ask) } finally { console.log = log; console.error = error } }
  assert.equal(await quiet(words, async () => { throw new Error('時間内に答えませんでした') }), 1)
  assert.equal(await quiet(empty, async () => ({ answers: [], rules: [] })), 1)
  assert.equal(existsSync(page), false)
  assert.equal(await quiet(words, async text => { asked.push(text); return { answers: [], rules: [] } }), 0)
  assert.equal(asked.length, 2)
  assert.match(asked[0], /値引きは\n15%まで/, 'the words of a 仕事の説明, not its JSON')
  assert.match(readFileSync(page, 'utf8'), /AI が決めた事/)
})
