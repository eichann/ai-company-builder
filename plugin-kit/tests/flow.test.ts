/** The flow picture (src/flow.ts): read from the declaration alone, true to it, and in a client's words. */
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkFolder, stateProblems } from '../src/checker'
import { FlowRefused, flowPage, readFlow } from '../src/flow'

const KIT = fileURLToPath(new URL('..', import.meta.url))
const BUYING = join(KIT, 'sample-approval/sample-buying@0.1.0')
const APPLY = join(KIT, 'sample-outside-request/sample-goods-apply@0.1.0')
const samples = readdirSync(KIT).filter(d => /^sample/.test(d)).flatMap(d => readdirSync(join(KIT, d)).filter(v => /@\d/.test(v) && !v.includes('.sample')).map(v => join(KIT, d, v)))

/** A copy of a sample with its files changed, thrown away after. */
function changed<T>(from: string, change: (dir: string) => void, use: (dir: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'acb-flow-'))
  const dir = join(root, from.split('/').pop()!)
  try { cpSync(from, dir, { recursive: true }); change(dir); return use(dir) } finally { rmSync(root, { recursive: true, force: true }) }
}
const edit = (path: string, ...pairs: Array<[string, string]>) => {
  let text = readFileSync(path, 'utf8')
  for (const [a, b] of pairs) { assert.equal(text.includes(a), true, `${path} に「${a}」がありません`); text = text.replace(a, () => b) }
  writeFileSync(path, text)
}
const visible = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, '\n')

test('どの見本も、段階の箱と矢印が宣言と同じ数で出て、機械の名前は出ない', () => {
  assert.equal(samples.length > 5, true)
  for (const dir of samples) {
    const { types } = checkFolder(dir)
    const html = flowPage(readFlow(dir))
    const moving = Object.values(types).filter(t => Object.keys(t.actions).length > 0)
    const pairs = moving.flatMap(t => [...new Set(Object.values(t.actions).flatMap(a => (a.from ?? t.states.filter(s => !t.final.includes(s))).filter(s => a.to !== null && a.to !== s).map(s => `${s}>${a.to}`)))])
    assert.equal(html.match(/<g class="box/g)?.length ?? 0, moving.flatMap(t => t.states).length, dir)
    // An end most states lead to is a sentence in its box, and what is taken back out of an end one below; every other pair is one line.
    const flow = readFlow(dir)
    const said = flow.types.flatMap(t => [...t.gathered.flatMap(g => g.from), ...t.arrows.filter(a => t.states[a.from - 1].turn === 'end')])
    assert.equal((html.match(/data-arrow=/g)?.length ?? 0) + said.length, pairs.length, dir)
    // At first only the picture and what is open: all the rest stands in a fold, and none is open.
    assert.doesNotMatch(html, /<details[^>]* open/, dir)
    assert.doesNotMatch(html.replace(/<details[\s\S]*?<\/details>/g, ''), /class="acts"|次に渡す人/, dir)
    assert.doesNotMatch(visible(html), /[a-z]+_[a-z]+|role:|link:|undefined|null/, dir)
    assert.doesNotMatch(html, /<script|https?:\/\/(?!www\.w3\.org)/, dir)
  }
})

test('OK が要る時に押せない操作は、条件が押す所にも図の線にも出る', () => {
  const flow = readFlow(BUYING)
  const t = flow.types[0]
  assert.equal(t.label, '備品の購入')
  assert.deepEqual(t.states[0].actions.find(a => a.label === '進める')?.conditions, ['OK の要否が「要る」の間、担当は押せません'])
  assert.match(visible(flowPage(flow)), /点線：OK の要否が「要る」の間、担当は押せません/)
  assert.deepEqual(t.arrows.filter(a => a.conditional).map(a => [a.from, a.to]), [[1, 3]])
  // Who may press it, and to whom it is handed, are two things.
  const ask = t.states[0].actions.find(a => a.label === 'OK をお願いする')
  assert.equal(ask?.who, '担当')
  assert.deepEqual(ask?.notes, ['次に渡す人：OK を出す人（知らせる）'])
})

test('条件のない道が1つでもあれば、線は点線にしない', () => {
  changed(BUYING, d => edit(join(d, 'types/purchase.md'), ['actions:\n', 'actions:\n  hurry: { label: 急ぐ, from: [checking], to: writing, who: ["role:manager"], hand_to: assignee, via: [screen] }\n']), d => {
    assert.deepEqual(readFlow(d).types[0].arrows.filter(a => a.conditional), [])
  })
})

test('差し戻し・取り下げ・終わった物を戻す道と、AI が止まった時に人が押せる物が出る', () => {
  const buying = readFlow(BUYING).types[0]
  assert.equal(buying.states[1].actions.find(a => a.label === '戻す')?.way, 'back')
  assert.deepEqual(buying.states[2].aiSteps, ['注文の文を下書きする'])
  assert.equal(buying.states[2].takeBack.includes('［自分で書く］（担当）'), true)
  const apply = readFlow(APPLY)
  assert.equal(apply.types[0].states[3].actions.find(a => a.label === '取り下げた')?.way, 'end')
  assert.deepEqual(apply.types[0].states[0].personSteps, ['備品の申請をサイトに入れる'])
  assert.match(visible(flowPage(apply)), /終わったあとでも戻せる：5・6 → 3/)
  // What keeps the state is a name; what every open state has is said once, with who.
  assert.deepEqual(apply.types[0].states[2].stays, ['サイトで状況を見る', 'まだ待っている', '番号と出した日を直す'])
  // What a look keeps is no turn of the AI's: the request still waits for its owner.
  assert.equal(apply.types[0].states[2].turn, 'person')
  assert.deepEqual(apply.types[0].always, ['引き継ぐ（申請を引き継げる人）'])
  assert.deepEqual(apply.types[0].unread, ['外のサイトに送れたか分からなくなった時に、だれが確かめるか'])
})

test('どこからでも行ける終わりは1文にし、行けない段階があれば「途中のどこからでも」と言わない', () => {
  const [buying, apply] = [readFlow(BUYING), readFlow(APPLY)]
  assert.deepEqual(buying.types[0].gathered, [{ to: 6, from: [1, 2, 3, 4], every: true }])
  assert.match(visible(flowPage(buying)), /途中のどこからでも終われる/)
  // It cannot be taken back while it is not known whether it arrived.
  assert.deepEqual(apply.types[0].gathered, [{ to: 6, from: [1, 3, 4], every: false }])
  assert.match(visible(flowPage(apply)), /1・3・4 からでも終われる/)
  assert.doesNotMatch(visible(flowPage(apply)), /途中のどこからでも/)
})

test('最後まで進む道が1文で出る。差し戻しは通らない', () => {
  assert.deepEqual(readFlow(APPLY).types[0].through, ['準備中', '届いたか確かめ中', '申請中', '承認'])
  assert.deepEqual(readFlow(BUYING).types[0].through, ['金額を確かめる', 'OK を待つ', '注文の文を用意する', '確かめて注文する', '注文した'])
})

test('AI に頼めることは最初に1回だけ言い、頼めない物にだけ印を付ける', () => {
  const only = (html: string) => html.match(/>人だけ</g)?.length ?? 0
  const [asked, never] = [flowPage(readFlow(APPLY)), flowPage(readFlow(BUYING))]
  assert.equal(asked.match(/頼めば AI も/g)?.length, 1)
  assert.equal(only(asked), 0)
  assert.match(never, /人が押す所は、AI は押しません/)
  assert.equal(only(never), 0)
  changed(APPLY, d => edit(join(d, 'types/supply_request.md'), ['to: approved, who: [assignee], ai_on_request: [assignee],', 'to: approved, who: [assignee],']), d => {
    const html = flowPage(readFlow(d))
    assert.equal(only(html), 1)
    assert.match(html, /「人だけ」の印は/)
  })
})

test('check が止める行き止まりは、同じ段階が「まだ決まっていません」に出る', () => {
  changed(BUYING, d => edit(join(d, 'types/purchase.md'),
    ['states: [checking,', 'states: [parked, checking,'], ['state_labels: {', 'state_labels: { parked: 置いておく,'],
    [/ {2}mark_ordered:.*\n/.exec(readFileSync(join(d, 'types/purchase.md'), 'utf8'))![0], ''],
    ['from: [checking, waiting_ok, writing, ready], to: stopped', 'from: [checking, waiting_ok], to: stopped'],
    [/ {2}write_myself:.*\n/.exec(readFileSync(join(d, 'types/purchase.md'), 'utf8'))![0], '']), d => {
    const { findings, types } = checkFolder(d)
    const said = findings.filter(f => (f.rule === 'dead-end' || f.rule === 'ai-turn-no-human') && f.where.startsWith('types/purchase.md: ')).map(f => f.where.split(': ')[1])
    assert.deepEqual(said, stateProblems(types.purchase).map(p => p.state))
    assert.deepEqual(readFlow(d).types[0].open.slice(0, said.length), [
      '「置いておく」の次に、だれが何をするか', 'どうなったら「置いておく」になるか', '「確かめて注文する」の次に、だれが何をするか', 'どうなったら「注文した」になるか', '「注文の文を用意する」で AI が止まった時に、だれが引き取るか',
    ])
    assert.match(visible(flowPage(readFlow(d))), /まだ決まっていません/)
  })
})

test('型だけでも描け、読めていない事は「決まっていない」と言わない', () => {
  changed(BUYING, d => rmSync(join(d, 'plugin.yaml')), d => {
    const flow = readFlow(d)
    const t = flow.types.find(x => x.label === '備品の購入')!
    assert.match(flow.draft ?? '', /下書き/)
    assert.deepEqual(t.unread, ['「注文の文を用意する」で AI が何をするか'])
    assert.equal(t.open.some(o => o.includes('AI が何をするか')), false)
    assert.match(visible(flowPage(flow)), /下書き/)
    assert.doesNotMatch(visible(flowPage(flow)), /manager|sample-/)
  })
  // The declaration is there and names no step: now it is open.
  changed(BUYING, d => edit(join(d, 'plugin.yaml'), [/\nsteps:[\s\S]*?\n\nui:/.exec(readFileSync(join(d, 'plugin.yaml'), 'utf8'))![0], '\nui:']), d => {
    assert.equal(readFlow(d).types[0].open.includes('「注文の文を用意する」で AI が何をするか'), true)
  })
})

test('画面と手順書がまだ無くても描け、下書きと出る', () => {
  changed(BUYING, d => { rmSync(join(d, 'ui'), { recursive: true }); rmSync(join(d, 'steps'), { recursive: true }) }, d => {
    const flow = readFlow(d)
    assert.match(flow.draft ?? '', /下書き/)
    assert.equal(flow.why.length > 0, true)
    assert.deepEqual(flow.types[0].states[2].aiSteps, ['注文の文を下書きする'])
  })
  assert.equal(readFlow(BUYING).draft, null)
})

test('読めない型があれば、穴のある図を出さずに理由を言う', () => {
  changed(BUYING, d => edit(join(d, 'types/purchase.md'), ['initial: checking', 'initial: nowhere']), d => {
    assert.throws(() => readFlow(d), (e: unknown) => e instanceof FlowRefused && /types\/purchase\.md/.test(e.message))
  })
})

test('宣言の文字は、図の中で印として働かない', () => {
  changed(BUYING, d => edit(join(d, 'types/purchase.md'), ['ready: 確かめて注文する', 'ready: "<img src=x>確かめる"']), d => {
    const html = flowPage(readFlow(d))
    assert.doesNotMatch(html, /<img/)
    assert.match(html, /&lt;img/)
  })
})

test('だれかの OK が要る決まりは、折りたたみの外（図のすぐ下）に出る', () => {
  const html = flowPage(readFlow(APPLY))
  assert.match(html.replace(/<details[\s\S]*?<\/details>/g, ''), /10万円以上は、購入の承認者の OK が要ります（頼んだ本人は出せない）/)
  assert.equal(html.split('10万円以上は、購入の承認者の OK が要ります').length, 2)
})
