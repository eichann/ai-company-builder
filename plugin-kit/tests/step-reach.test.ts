/**
 * What `check` says each step's AI reads, writes and sends (src/step-reach.ts): the whole text for three samples that are not
 * alike, a line that says ACB refuses only with a test that shows it, and what is not narrowed said as that.
 */
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { AGENTS } from '../../client/shared/agents/registry'
import { checkFolder } from '../src/checker'
import { parsePluginManifest, type PluginManifest } from '../src/contract'
import { PROOFS, reachLines, stepReach, type StepReach } from '../src/step-reach'

const KIT = resolve(import.meta.dirname, '..')
const SAMPLES = {
  buying: ['sample-approval/sample-buying@0.1.0', 'sample-approval/sample-buying.sample.json'],
  sales: ['sample/sample-corporate-sales@0.1.0', 'sample/sample-corporate-sales.sample.json'],
  goods: ['sample-outside-request/sample-goods-apply@0.1.0', 'sample-outside-request/sample-goods-apply.sample.json'],
} as const
const checked = (name: keyof typeof SAMPLES) => checkFolder(join(KIT, SAMPLES[name][0]), join(KIT, SAMPLES[name][1]))
const reachOf = (name: keyof typeof SAMPLES, data: string | null = join(KIT, SAMPLES[name][1])) => stepReach(checked(name), data)
const HEAD = `
AI が読む物・書く物・送り先（読んだ中身は、会社で使っている AI のサービスにも渡ります）
  ◎ ACB が断る  △ つなぎ先のサービスしだい  ・ 断る仕組みは無い（手順書で頼むだけ）  ？ 未確認
`
/** The buying sample with other steps written in its place. */
const withSteps = (steps: string): StepReach[] => {
  const base = readFileSync(join(KIT, SAMPLES.buying[0], 'plugin.yaml'), 'utf8')
  const parsed = parsePluginManifest(base.replace(/^steps:\n[\s\S]*?(?=^\S)/m, `steps:\n${steps}\n`))
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.errors.join())
  return stepReach({ manifest: parsed.value as PluginManifest, types: checked('buying').types }, null)
}
const row = (r: StepReach, id: string) => r.rows.find(x => x.id === id)

test('備品購入: 自動で始まる手順', () => {
  assert.equal(reachLines(reachOf('buying')).join('\n'), `${HEAD}
手順「注文の文を下書きする」 自動で始まる。人はいない
  ◎ 読む 担当の人が見られない記録は、読めません
  ・ 読む 担当の人が見られる記録は、ほかの仕事の物も読めます（この1件だけには絞られません）
  ◎ 書く 記録を動かす操作は「下書きを残す」「書けずに担当へ戻す」だけ
  ・ 作る 新しい記録の種類は絞られません（creates で絞れます）
  ・ 作る 記録に付けるファイルは絞られません
  ◎ 人に聞く 同僚への質問を書けます（担当の人が押すまで届きません）
  ◎ 使えない メールの下書きと送信、つなぎ先への書き込み、Web の検索、サイトの操作、会社のファイル、PC のコマンドは使えません`)
})

test('法人営業: 連携を使う、人の手順と自動の手順', () => {
  assert.equal(reachLines(reachOf('sales')).join('\n'), `${HEAD}
手順「打ち合わせの中身を案件に反映する」 自動で始まる。人はいない
  ◎ 読む 担当の人が見られない記録は、読めません
  ・ 読む 担当の人が見られる記録は、ほかの仕事の物も読めます（この1件だけには絞られません）
  ◎ 書く 記録を動かす操作は「打ち合わせの反映を終える」「反映できずに担当へ渡す」「次のアクションを決める」だけ
  ・ 作る 新しい記録の種類は絞られません（creates で絞れます）
  ・ 作る 記録に付けるファイルは絞られません
  ◎ 人に聞く 同僚への質問を書けます（担当の人が押すまで届きません）
  ◎ 使えない メールの下書きと送信、つなぎ先への書き込み、Web の検索、サイトの操作、会社のファイル、PC のコマンドは使えません

手順「提案書を用意する」 人が始めて、その人と進める
  ◎ 読む 始めた人が見られない記録は、読めません
  ・ 読む・書く 記録も、PC にある会社のファイルも、この仕事の分だけには絞られません
  ・ 保存 置き場所は本人だけのフォルダ（初めの設定では「提案書を用意する」）と頼みますが、必ず断る仕組みはありません
  ・ 使える PC のコマンドと、会社の鍵を使うスクリプトは使えます。この仕事の分だけには絞られません
  ◎ つなぎ先 このプラグインの操作は「HubSpot から最新を取る」「取引の項目を HubSpot に書き戻す」だけ。「金額」は、人が承認するまで書きません
  △ つなぎ先 書いた後にだれが見られるかは、つなぎ先の設定しだいです
  ・ 送る Web の検索と、サイトを開くことはできます
  ◎ 送る ACB のメールの道具は下書きまでで、送るのは人です
  会社が「自動で始める」にした時の違い
  ◎ 書く 記録を動かす操作は「打ち合わせの反映を終える」「反映できずに担当へ渡す」「次のアクションを決める」だけ
  ・ 作る 新しい記録の種類は絞られません（creates で絞れます）
  ・ 作る 記録に付けるファイルは絞られません
  ◎ 保存 ファイルを作る・直す道具で書けるのは、本人だけのフォルダ（初めの設定では「提案書を用意する」）の中だけ
  ・ つなぎ先 会社が「人がいなくても書いてよい」と選んだ時だけ、選んだ欄を人の押しなしで書きます
  ◎ 人に聞く 同僚への質問を書けます（担当の人が押すまで届きません）
  ◎ 使えない メールの下書きと送信、Web の検索、サイトの操作、PC のコマンドは使えません`)
})

test('外のサイトへの申請: サイトは会社の Skill しだいと言う', () => {
  assert.equal(reachLines(reachOf('goods')).join('\n'), `${HEAD}
手順「備品の申請をサイトに入れる」 人が始めて、その人と進める
  ◎ 読む 始めた人が見られない記録は、読めません
  ・ 読む・書く 記録も、PC にある会社のファイルも、この仕事の分だけには絞られません
  ・ 保存 置き場所は本人だけのフォルダ（初めの設定では「備品の申請をサイトに入れる」）と頼みますが、必ず断る仕組みはありません
  ・ 使える PC のコマンドと、会社の鍵を使うスクリプトは使えます。この仕事の分だけには絞られません
  △ サイト 開くサイトは会社の Skill（goods-apply-form）で決まります。ここでは中身を見ていません
  ・ 送る Web の検索と、サイトを開くことはできます
  ◎ 送る ACB のメールの道具は下書きまでで、送るのは人です
  会社が「自動で始める」にした時の違い
  ◎ 書く 記録を動かす操作は「サイトに入れ始める」「届いていた」だけ
  ・ 作る 新しい記録の種類は絞られません（creates で絞れます）
  ・ 作る 記録に付けるファイルは絞られません
  ◎ 人に聞く 同僚への質問を書けます（担当の人が押すまで届きません）
  ◎ 使えない メールの下書きと送信、つなぎ先への書き込み、Web の検索、サイトの操作、会社のファイル、PC のコマンドは使えません`)
})

test('ACB が断ると書く行は、断ることを確かめる試験がある物だけ', () => {
  for (const { file, title } of Object.values(PROOFS)) {
    const text = readFileSync(join(KIT, '..', file), 'utf8').replace(/\\(['"`])/g, '$1')
    // As a test's own title, or as a row of the permission table.
    assert.ok(['it(', 'test(', '['].some(at => ['\'', '"', '`'].some(q => text.includes(`${at}${q}${title}${q},`))), `${file} に「${title}」がありません`)
  }
})

test('actions と creates を書くと、書く・作るの範囲が狭くなる', () => {
  const step = (more: string) => withSteps(`  draft_order:
    label: 注文の文を下書きする
    for: { type: purchase, state: writing }
    start: ai_turn
    procedure: { default: steps/draft-order.md }
    tools: [records]
${more}`)[0]
  assert.equal(row(step(''), 'records.creates')?.mark, 'asked')
  const said = step('    actions: [purchase.save_text]\n    creates: [task]')
  assert.deepEqual(row(said, 'records.actions')?.items, ['purchase.save_text'])
  assert.deepEqual([row(said, 'records.creates')?.mark, row(said, 'records.creates')?.text], ['refused', '新しく作れる記録は「タスク」だけ'])
  const none = step('    actions: []\n    creates: []')
  assert.deepEqual([row(none, 'records.actions')?.text, row(none, 'records.creates')?.text], ['記録を動かす操作はできません', '新しい記録は作れません'])
  // Not narrowed is said whatever the step declares: the records of other work, and the files linked.
  for (const r of [said, none]) assert.deepEqual([row(r, 'records.other')?.mark, row(r, 'records.files')?.mark], ['asked', 'asked'])
})

test('時刻と議事録で始まる手順: 何で始まるかと、その会議の議事録だけを言う', () => {
  const step = (when: string) => withSteps(`  look:
    label: 毎朝見る
    when: ${when}
    start: ai_turn
    procedure: { default: steps/draft-order.md }
    tools: [records, outbound_draft]
    actions: [purchase.save_text]
    creates: []`)[0]
  const time = step('{ every: day, at: "08:00" }')
  assert.deepEqual([time.start, row(time, 'minutes'), row(time, 'records.other')?.mark], ['time', undefined, 'asked'])
  assert.deepEqual(row(time, 'none')?.items, ['connector', 'web', 'sites', 'files', 'shell'])
  const event = step('{ minutes_read: { about: purchase } }')
  assert.deepEqual([event.start, row(event, 'minutes')?.mark], ['event', 'refused'])
})

test('外の合図で始まる手順: 読めるのは合図とその記録1件だけ。下書きは、道具に書いても使えない', () => {
  const [outside] = withSteps(`  look:
    label: 届いたら見る
    when: { outside: { event: order_placed, about: purchase, match: title } }
    start: ai_turn
    procedure: { default: steps/draft-order.md }
    tools: [records, outbound_draft]
    actions: [purchase.save_text]
    creates: [task]`)
  assert.deepEqual([outside.start, row(outside, 'records.other')?.mark, row(outside, 'records.unreadable')], ['outside', 'refused', undefined])
  assert.deepEqual([row(outside, 'mail'), row(outside, 'records.creates')?.items], [undefined, ['task']])
  assert.deepEqual(row(outside, 'none')?.items, ['mail', 'connector', 'web', 'sites', 'files', 'shell'])
})

test('人の手順: 道具が増えれば、絞られない物として言う', () => {
  const [, auto] = withSteps(`  look:
    label: 調べる
    for: { type: purchase, state: writing }
    start: person
    procedure: { default: steps/draft-order.md }
    tools: [files_read, web_research]
    connector_roles: [mail.read, mail.send]`)
  // By itself: the web and the sending role are gone (the server's own ceiling), the files are not.
  assert.deepEqual([row(auto, 'web'), row(auto, 'connector.roles')?.items, row(auto, 'files.other')?.mark], [undefined, ['mail.read'], 'asked'])
  assert.deepEqual([row(auto, 'records.none')?.mark, row(auto, 'records.actions')?.items], ['refused', []])
})

test('人の手順の保存は、選べる AI の全部が守れる時だけ「ACB が断る」と言える', () => {
  const every = Object.values(AGENTS).every(a => a.capabilities.writeGuard)
  for (const name of ['sales', 'goods'] as const) {
    const person = reachOf(name).find(r => r.start === 'person')!
    assert.ok(every || row(person, 'files.write')?.mark === 'asked')
  }
})

test('同じ役目の読む・送るを両方書いても、1つの言葉で言う', () => {
  const [person, auto] = withSteps(`  look:
    label: 調べる
    for: { type: purchase, state: writing }
    start: person
    procedure: { default: steps/draft-order.md }
    tools: [records]
    connector_roles: [mail.read, mail.send]`)
  assert.equal(row(person, 'connector.roles')?.text, 'ACB のメールや予定などの道具は「メールを読む・送る」だけ')
  assert.equal(row(auto, 'connector.roles')?.text, 'ACB のメールや予定などの道具は「メールを読む・送る（読むだけ）」だけ')
})

test('連携が手元に無い時は、断るとも断らないとも言わない', () => {
  const [, person] = reachOf('sales', null)
  assert.equal(row(person, 'connector.operations')?.mark, 'unchecked')
})

test('check は一覧を足すだけで、直すところの数も終わり方も変えない', () => {
  const run = (...more: string[]) => spawnSync(process.execPath, [join(KIT, 'bin/acb-kit.mjs'), 'check', join(KIT, SAMPLES.buying[0]), ...more], { encoding: 'utf8' })
  const text = run()
  assert.equal(text.status, 0, text.stderr)
  assert.ok(text.stdout.endsWith(`${reachLines(reachOf('buying')).join('\n')}\n`))
  const json = JSON.parse(run('--json').stdout) as { findings: unknown[]; reach: StepReach[] }
  assert.deepEqual(json.reach, JSON.parse(JSON.stringify(reachOf('buying'))))
  assert.deepEqual(reachLines([]), [])
})
