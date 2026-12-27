/** The look by another AI (src/look/): what it is told, what it says, what it keeps, and that it never stops nor stays silent. No AI is asked here. */
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { lookCommand } from '../src/look/command'
import { notFit, takenAll } from '../src/look/exam/result'
import { SCREENS } from '../src/look/exam/screens'
import { SENT_BACK, TIMES, differs, score, type Seen } from '../src/look/exam/score'
import { lookAt, markOf, type AskAi, type Finding, type Judge } from '../src/look/judge'
import { JUDGES, WITHOUT, inOrder } from '../src/look/judges'
import { MOST_PICTURES, look as lookNow, type LookOptions, type Picture } from '../src/look/look'
import { readRecord, writeRecord, type LookRecord } from '../src/look/record'
import { runAi } from '../src/run-ai'
import { KINDS, numbered, readStandard, type Kind } from '../src/look/standard'

/** The look with all it told. */
const look = async (name: string, pictures: Picture[], judges: Judge[], record: LookRecord, opts: LookOptions & { tell?: (line: string) => void } = {}) => {
  const lines: string[] = []
  return { ...await lookNow(name, pictures, judges, record, l => { lines.push(l); opts.tell?.(l) }, opts), lines }
}
const NONE: LookRecord = { plugins: {}, said: {} }
const finding = (kind: Kind, where = '見本の値'): Finding => ({ kind, where, fix: '直す' })
/** Finds these on every picture; the second AI says yes to all but the ones it is told to refuse. */
const judge = (found: Finding[] | (() => Finding[]), no: string[] = []): Judge & { asked: Array<Parameters<AskAi>[0]> } => {
  const asked: Array<Parameters<AskAi>[0]> = []
  let last: Finding[] = []
  return { id: 'fake', name: '見本の AI', finder: 'finder', confirmer: 'confirmer', asked, ask: async q => {
    asked.push(q)
    if (q.model === 'finder') return { findings: last = typeof found === 'function' ? found() : found }
    return { real: last.map(f => !no.includes(f.where)) }
  } }
}
const picture = (what: string, notes: string[] = []): Picture => ({ title: '画面', png: Buffer.from(what), notes })

test('基準は、画面を作る AI が読む Skill の「見た目の基準」そのもの。番号の付いた決まりには、種類が1つずつある', () => {
  const standard = readStandard()
  assert.match(standard, /青いボタンは、次にすること1つだけ/)
  assert.match(standard, /隠さない/)
  // Not the headings around it.
  assert.doesNotMatch(standard, /前のデモ（v3）/)
  assert.equal(numbered(standard).length, 6)
  assert.deepEqual(Object.keys(KINDS).slice(0, 6), ['state', 'large', 'lines', 'press', 'words', 'behind'])
  assert.throws(() => readStandard('# 別の文書\n'), /読めません/)
})

test('AI に渡すのは絵と基準だけ。確かめ役にはその指摘だけが足され、本当に困ると言った物だけが残る', async () => {
  const j = judge([finding('words', '長い文'), finding('large', '好みの話')], ['好みの話'])
  assert.deepEqual((await lookAt(j, Buffer.from('絵'), undefined, '基準の文')).map(f => f.where), ['長い文'])
  assert.deepEqual(j.asked.map(q => [q.model, Object.keys(q).sort().join()]), [['finder', 'model,png,schema,text,until'], ['confirmer', 'model,png,schema,text,until']])
  assert.ok(j.asked.every(q => q.text.includes('基準の文')))
  // Nothing found: the second is not asked.
  const clean = judge([])
  assert.deepEqual(await lookAt(clean, Buffer.from('絵')), [])
  assert.equal(clean.asked.length, 1)
})

test('読めない答えは「直す所なし」にしない（知らない種類・数の合わない返事）', async () => {
  const says = (...answers: object[]): Judge => ({ ...judge([]), ask: async () => answers.shift() as Record<string, unknown> })
  await assert.rejects(lookAt(says({}), Buffer.from('')), /読めません/)
  await assert.rejects(lookAt(says({ findings: [{ kind: 'pretty', where: 'x', fix: 'y' }] }), Buffer.from('')), /読めません/)
  await assert.rejects(lookAt(says({ findings: [finding('words')] }, { real: [] }), Buffer.from('')), /読めません/)
})

test('直すのは2回まで。3回目に残った物は「残っている所」として渡して終わる', async () => {
  const j = judge([finding('words')])
  let record = NONE
  const said: string[] = []
  for (const what of ['1回目', '直した', 'また直した']) {
    const r = await look('p@0.1.0', [picture(what)], [j], record)
    said.push(r.lines.at(-1)!)
    record = r.record
  }
  assert.match(said[0], /あと 2 回/)
  assert.match(said[1], /あと 1 回/)
  assert.match(said[2], /残っている所/)
  assert.deepEqual(record.said, { words: 3 })
})

test('同じ絵は2回見ない。前に言った種類は、もう一度言う。頼み方・基準・モデルが変われば見直す', async () => {
  const j = judge([finding('large')])
  const first = await look('p@0.1.0', [picture('a'), picture('a')], [j], NONE)
  assert.equal(j.asked.length, 2)
  const same = await look('p@0.1.0', [picture('a')], [j], first.record)
  assert.equal(j.asked.length, 2)
  assert.match(same.lines[1], /一番大事な値.*前に見た時と同じ/)
  assert.equal(same.record.plugins['p@0.1.0'].fixes, 1)
  await look('p@0.1.0', [picture('a')], [{ ...j, finder: 'finder', confirmer: 'another' }], same.record)
  assert.equal(j.asked.length, 4)
  assert.notEqual(markOf(j), markOf(j, '別の基準'))
})

test('機械で分かる所があれば、AI に見せる前に言う。同じ画面のままなら（直さない理由がある）、次は AI が見る', async () => {
  const j = judge([])
  const told = await look('p@0.1.0', [picture('a', ['青いボタンが 2つあります'])], [j], NONE)
  assert.equal(j.asked.length, 0)
  assert.match(told.lines.join('\n'), /青いボタンが 2つ[\s\S]*確かめていません/)
  const kept = await look('p@0.1.0', [picture('a', ['青いボタンが 2つあります'])], [j], told.record)
  assert.equal(j.asked.length, 1)
  assert.match(kept.lines.join('\n'), /青いボタンが 2つ[\s\S]*ほかに直す所を見つけませんでした/)
})

test('AI が動かなければ「確かめていません」と言い、見たことにも直したことにもしない', async () => {
  const j: Judge = { ...judge([]), ask: async () => { throw new Error('時間切れ') } }
  const r = await look('p@0.1.0', [picture('a'), picture('b'), picture('c')], [j], NONE)
  assert.match(r.lines.join('\n'), /確かめていません（.*時間切れ）/)
  assert.doesNotMatch(r.lines.join('\n'), /見つかりませんでした/)
  assert.deepEqual(r.record.plugins['p@0.1.0'], { fixes: 0, seen: {} })
})

test('先の AI が使えない・読めない答えの時だけ、次の AI に渡し、渡す前に理由と行き先を言う。前に見た絵は、どちらが見た物でも聞き直さない', async () => {
  for (const bad of [async () => { throw new Error('ログインが\n必要です') }, async () => ({ findings: '分かりません' })] as AskAi[]) {
    let tries = 0
    const [first, next]: [Judge, ReturnType<typeof judge>] = [{ ...judge([]), id: 'first', name: '先の AI', ask: q => { tries += 1; return bad(q) } }, judge([finding('large')])]
    const told: Array<[string, number, number]> = []
    const r = await look('p@0.1.0', ['a', 'b', 'c', 'd', 'e'].map(w => picture(w)), [first, next], NONE, { tell: l => { if (l.includes('渡します')) told.push([l, tries, next.asked.length]) } })
    assert.equal(told.length, 2)
    assert.match(told[0][0], /^・ 画面の絵を 先の AI に渡します。見本に本物の人名・会社名があると、外の AI に渡ります$/)
    assert.match(told[1][0], /^・ 先の AI は使えませんでした（(ログインが 必要です|AI の答えが読めません)）。画面の絵を 見本の AI に渡します/)
    assert.deepEqual([told[0][1], told[1][2]], [0, 0], 'said before the first picture goes')
    assert.equal(r.lines.filter(l => l.includes('一番大事な値')).length, 5)
    assert.doesNotMatch(r.lines.join('\n'), /確かめていません/)
    assert.ok(tries <= 2, 'not asked again after it did not work')
    const asked = next.asked.length
    const works = judge([])
    const again = await look('p@0.1.0', [picture('a')], [{ ...works, id: 'first' }, next], r.record)
    assert.deepEqual([works.asked.length, next.asked.length], [0, asked])
    assert.match(again.lines.join('\n'), /前に見た時と同じ/)
  }
  const [first, next] = [{ ...judge([]), id: 'first' }, judge([])]
  await look('p@0.1.0', [picture('a')], [first, next], NONE)
  assert.equal(next.asked.length, 0)
})

test('先に渡すのは、いまこの命令を動かしている AI。使わないと決めた AI には渡さず、書き間違いなら誰にも渡さない', () => {
  const ids = (env: NodeJS.ProcessEnv) => inOrder(env).map(j => j.id)
  assert.deepEqual(ids({}), ['claude', 'codex'])
  assert.deepEqual(ids({ CLAUDECODE: '1' }), ['claude', 'codex'])
  assert.deepEqual(ids({ CODEX_THREAD_ID: 'x' }), ['codex', 'claude'])
  assert.deepEqual(ids({ CODEX_THREAD_ID: 'x', [WITHOUT]: 'claude' }), ['codex'])
  assert.deepEqual(ids({ [WITHOUT]: ' Codex, claude' }), [])
  assert.throws(() => ids({ [WITHOUT]: 'codx' }), /「codx」が分かりません/)
})

test('機械が見つけた所は、AI が何も言わなくても、直るまで「残っている所」として出る', async () => {
  const j = judge([])
  const noted = [picture('a', ['青いボタンが 2つあります'])]
  let { record } = await look('p@0.1.0', noted, [j], NONE)
  for (let n = 0; n < 2; n++) {
    const r = await look('p@0.1.0', noted, [j], record)
    assert.match(r.lines.join('\n'), /青いボタンが 2つ[\s\S]*残っている所/)
    assert.doesNotMatch(r.lines.join('\n'), /○/)
    record = r.record
  }
  assert.equal(j.asked.length, 1)
})

test('全体の時間が過ぎたら、残りの枚数を「確かめていません」と言って終わる。そこまでに見た絵は1枚ごとに残す', async () => {
  const j = judge([finding('large')])
  const until = Date.now() + 1500
  const saved: LookRecord[] = []
  // Quick on the first picture; then it answers only when it is told that the time is over.
  const slow: Judge = { ...j, ask: q => (q.png!.toString() === 'a' ? j.ask(q) : new Promise((_, no) => setTimeout(() => no(new Error('時間内に答えませんでした')), q.until! - Date.now() + 5))) }
  const r = await look('p@0.1.0', ['a', 'b', 'c', 'd'].map(w => picture(w)), [slow, slow], NONE, { until, save: x => saved.push(x) })
  assert.match(r.lines.join('\n'), /確かめていません（4枚のうち、残り 3枚。時間切れです）/)
  assert.match(r.lines.join('\n'), /一番大事な値/)
  assert.deepEqual(Object.values(saved[0].plugins['p@0.1.0'].seen), [['large']])
})

test('指摘は、1枚見るごとにその場で出す。機械が見つけた所は、AI に渡す前に出す', async () => {
  const j = judge([finding('large')])
  const lines: string[] = []
  let then: string[] = []
  // What is out when the second picture is asked about is what a look stopped there leaves.
  const slow: Judge = { ...j, ask: async q => {
    if (q.png!.toString() !== 'a') for (let n = 0; n < 100 && !lines.some(l => l.includes('一番大事な値')); n++) await new Promise(ok => setTimeout(ok, 10))
    if (q.png!.toString() !== 'a' && then.length === 0) then = [...lines]
    return j.ask(q)
  } }
  const before: LookRecord = { ...NONE, plugins: { 'p@0.1.0': { fixes: 2, seen: {} } } }
  await lookNow('p@0.1.0', [picture('a', ['青いボタンが 2つあります']), picture('b')], [slow], before, l => lines.push(l))
  assert.deepEqual(then.map(l => /青いボタン|渡します|指示ではありません|一番大事な値.*見本の値 → 直す/.exec(l)?.[0]), ['青いボタン', '渡します', '指示ではありません', '一番大事な値が、大きく出ていない。見本の値 → 直す'])
})

test('写真を撮るだけで時間を使い切ったら、「時間切れ」と言う', { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-look-'))
  const { env } = process
  const log = console.log
  const said: string[] = []
  try {
    writeFileSync(join(root, process.platform === 'win32' ? 'claude.exe' : 'claude'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    process.env = { ...env, PATH: root, CI: '', CODEX_SANDBOX: '', [WITHOUT]: '' }
    console.log = (l: string) => { said.push(l) }
    const kit = join(import.meta.dirname, '..', 'sample-acb-only')
    await lookCommand(join(kit, 'sample-time-sheet@0.1.0'), join(kit, 'sample-time-sheet.sample.json'), { longestMs: 1 })
  } finally { console.log = log; process.env = env; rmSync(root, { recursive: true, force: true }) }
  assert.match(said.join('\n'), /^・ 見た目は確かめていません（時間切れです。画面の写真を/)
})

test('片付けに失敗しても、AI の答えはそのまま返す', { skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'no folder can be kept from being removed here' : false }, async () => {
  const at: string[] = []
  // A folder nothing may be removed from.
  const code = "const fs = require('fs'); fs.mkdirSync('x'); fs.writeFileSync('x/y', ''); fs.chmodSync('x', 0o500); console.log('答え')"
  const ran = await runAi({ command: process.execPath, name: '見本の AI', args: dir => { at.push(dir); return ['-e', code] }, input: '', timeoutMs: 20_000 })
  assert.deepEqual([ran.lines[0], ran.failed], ['答え', null])
  chmodSync(join(at[0], 'empty', 'x'), 0o700)
  rmSync(at[0], { recursive: true, force: true })
})

test('時間が来た AI は、自分で始めた物ごと止めて、終わりの知らせを待たずに返す', { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-look-'))
  try {
    for (const away of [false, true]) {
      const pid = join(root, `pid-${away}`)
      // Its own program keeps the pipes open; `away`: in another group, where the stop does not reach.
      const code = `const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { stdio: 'inherit', detached: ${away} }); require('fs').writeFileSync(${JSON.stringify(pid)}, String(c.pid)); setInterval(() => {}, 1000)`
      const from = Date.now()
      const ran = await runAi({ command: process.execPath, name: '見本の AI', args: () => ['-e', code], input: '', timeoutMs: 3000 })
      assert.equal(ran.late, true)
      assert.ok(Date.now() - from < 8000, 'returned at its time')
      const alive = () => { try { process.kill(Number(readFileSync(pid, 'utf8')), 0); return true } catch { return false } }
      if (away) { process.kill(Number(readFileSync(pid, 'utf8')), 'SIGKILL'); continue }
      for (let n = 0; n < 50 && alive(); n++) await new Promise(ok => setTimeout(ok, 100))
      assert.equal(alive(), false)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('画面が多すぎて見なかった物は、見ていないと言う。1枚も無い時に「見つかりませんでした」と言わない', async () => {
  assert.match((await look('p@0.1.0', [], [judge([])], NONE)).lines.join(), /確かめていません（見る画面がありません）/)
  const r = await look('p@0.1.0', Array.from({ length: MOST_PICTURES + 2 }, (_, i) => picture(String(i))), [judge([])], NONE)
  assert.match(r.lines.join('\n'), /2枚は見ていません/)
})

test('残すのは絵の印と種類と数だけ。画面の文も AI の言葉も残らない。壊れた記録は無かったことにする', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-look-'))
  try {
    const file = join(root, 'sub', 'look.json')
    const r = await look('p@0.1.0', [{ title: '見本商事の画面', png: Buffer.from('見本 花子'), notes: [] }], [judge([finding('words', '見本 花子の欄')])], readRecord(file))
    writeRecord(file, r.record)
    assert.doesNotMatch(readFileSync(file, 'utf8'), /見本|直す/)
    assert.deepEqual(readRecord(file), r.record)
    for (const broken of ['{', '[]', '{"plugins":{"p":{"fixes":"x","seen":{"a":["花子"]}}},"said":{"花子":1}}']) {
      writeFileSync(file, broken)
      assert.doesNotMatch(JSON.stringify(readRecord(file)), /花子|"x"/)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

const all = (say: (id: string, kinds: readonly Kind[] | null) => Kind[]): Seen => Object.fromEntries(SCREENS.map(s => [s.id, Array.from({ length: TIMES }, () => say(s.id, s.fault?.kinds ?? null))]))
const perfect = all((_, kinds) => (kinds ? [kinds[0]] : []))

test('見る目の試験の線: 全部当てれば使える。言いっぱなし・黙りっぱなし・返されたカードの見逃し・回数の不足は使えない', () => {
  assert.equal(score(perfect).fit, true)
  assert.equal(score(all((_, kinds) => (kinds ? [kinds[0]] : ['words']))).fit, false)
  assert.equal(score(all(() => [])).fit, false)
  assert.equal(score({ ...perfect, [SENT_BACK]: [[], ['words'], []] }).fit, false)
  assert.equal(score({ ...perfect, [SCREENS[0].id]: [[]] }).fit, false)
  assert.equal(score(all((id, kinds) => (kinds && id.startsWith('farm') ? [] : kinds ? [kinds[0]] : []))).fit, false)
})

test('前の試験との差は、偶然だけで動く幅と一緒に出す', () => {
  assert.deepEqual(differs(perfect, perfect), { by: 0, chance: 0 })
  const oneLess = { ...perfect, 'farm-ask-red': [[], ['press'], ['press']] as Kind[][] }
  const d = differs(oneLess, perfect)
  assert.equal(d.by, -1)
  assert.ok(d.chance >= 1)
})

test('試験を受けていない・線に届かない AI は使わない。頼み方や基準やモデルを変えたら、受け直すまで使えない', () => {
  const claude = JUDGES.find(j => j.id === 'claude')!
  assert.match(notFit(claude, {}) ?? '', /まだ受けていません/)
  assert.match(notFit({ ...claude, finder: '別のモデル' }) ?? '', /まだ受けていません/)
  const taken = takenAll()[claude.id]
  assert.match(notFit(claude, { claude: { ...taken, seen: all(() => []) } }) ?? '', /線に届いていません/)
  // The result on file is of the judge as it is now. After changing its words, the standard, a model or a picture: pnpm look-exam <judge>
  for (const j of JUDGES) assert.equal(notFit(j), null)
})
