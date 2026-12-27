/**
 * Unlike works with 「確かめて送る」 in their demo, made from copies of the kit's samples by their declarations alone
 * (the samples as shipped declare no `sends:`): a sales deal — a change to the outside service, then a mail — and a
 * recording — one mail, no outside service. And with an approver's own card (`approval:`): that deal's amount, and a class
 * whose seats are asked for from the plugin's screen.
 */
import { cpSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
export interface PreparedDemo { dir: string; data: string; script: string; change: (file: string, edit: (text: string) => string) => void }

function copy(into: string, sample: string, id: string): PreparedDemo {
  cpSync(join(KIT, sample), into, { recursive: true, filter: from => !from.includes('.acb-kit') })
  const change = (file: string, edit: (text: string) => string) => {
    const at = join(into, file)
    const before = readFileSync(at, 'utf8')
    const after = edit(before)
    if (after === before) throw new Error(`${file} が変わっていません`)
    writeFileSync(at, after)
  }
  mkdirSync(join(into, 'demo'), { recursive: true })
  return { dir: join(into, `${id}@0.1.0`), data: join(into, `${id}.sample.json`), script: join(into, 'demo', 'prepared.yaml'), change }
}

/** 案件: `amount` too waits for the sales manager's OK (the mapping's `approval_by`), and the mail for it. */
export function salesDemo(into: string, opts: { amount?: boolean } = {}): PreparedDemo {
  const d = copy(into, 'sample', 'sample-corporate-sales')
  d.change('sample-corporate-sales@0.1.0/plugin.yaml', t => t.replace('steps:\n', `steps:
  after_meeting:
    label: 打ち合わせのあとを用意する
    for: { type: deal, state: after_meeting }
    start: person
    procedure: { default: steps/reflect-meeting.md, overridable: false }
    tools: [records, plugin_operations, approvals, outbound_draft]
    sends:
      - { slot: deal, kind: operation, operation: update_deal }
      - { slot: thanks, kind: mail, optional: true }
`))
  writeFileSync(d.script, `title: 打ち合わせのあと
plugin: sample-corporate-sales
outside:
  deal: { layout: side, fields: [confidence, next_step, amount] }
steps:
  - title: 確かめて1回押す
    say: AI が用意した物を確かめて、1回押します。
    as: u-tamura
    screen: タブ「案件」
    prepared:
      step: after_meeting
      record: deal-000002
      slots:
        deal: { fields: { confidence: a, next_step: 見積もりを送る${opts.amount ? ', amount: 350000' : ''} }, quote: 営業部の全員で使いたいとのことです }
        thanks: { to: 見本 花子 様 <hanako@sample-kogyo.example>, subject: 本日のお礼, body: "見本 様\\n\\n本日はありがとうございました。" }
    shows: [本日のお礼${opts.amount ? ', ほかの人の OK を待っています' : ''}]
${opts.amount ? '' : `    press: { app: 確かめて送る }
    then: [2件を送りました]
`}  - title: 一覧に戻る
    say: 案件の一覧です。
    screen: タブ「案件」
    shows: [さんぷる工業 追加の席]
`)
  return d
}

/** 収録: one mail to the guest, no outside service and no mapping. */
export function showDemo(into: string): PreparedDemo {
  const d = copy(into, 'sample-show', 'sample-show-making')
  d.change('sample-show-making@0.1.0/plugin.yaml', t => t.replace('    tools: [records, files_read, outbound_draft]\n', '    tools: [records, files_read, outbound_draft]\n    sends:\n      - { slot: script, kind: mail }\n'))
  writeFileSync(d.script, `title: 台本を送る
plugin: sample-show-making
steps:
  - title: 台本を送る
    say: 台本を確かめて送ります。
    as: u-hoshino
    screen: タブ「番組づくり」
    prepared:
      step: script_write
      record: episode-000002
      slots:
        script: { to: guest@example.com, subject: 第11回の台本, body: 台本をお送りします。 }
    shows: [第11回の台本]
    press: { app: 確かめて送る }
    then: [1件を送りました]
  - { title: おわりに, say: 収録の一覧です。 }
`)
  return d
}

/** 収録, its mail moving the record once it went (`on_sent`). */
export function showMovesDemo(into: string): PreparedDemo {
  const d = showDemo(into)
  d.change('sample-show-making@0.1.0/plugin.yaml', t => t.replace('for: { type: episode, state: script }\n    start: person', 'for: { type: episode, state: script }\n    start: ai_turn')
    .replace('      - { slot: script, kind: mail }\n', '      - { slot: script, kind: mail }\n    actions: []\n    on_sent: send_script\n'))
  // The sample's one with a guest is already at its last state: here its script is still to go.
  d.change('sample-show-making.sample.json', t => t.replace('"title": "第11回（12月第3週）", "state": "ready"', '"title": "第11回（12月第3週）", "state": "script"'))
  return d
}

/** 案件: the amount of `salesDemo` waits, the manager gives the OK on their own card, and the mail that rested on it can go. */
export function salesApprovalDemo(into: string): PreparedDemo {
  const d = salesDemo(into, { amount: true })
  d.change('demo/prepared.yaml', t => t.replace('  - title: 一覧に戻る', `  - title: 責任者が承認する
    say: 小川さんに、金額の承認のお願いが届いています。中身を見て、［承認する］を押します。
    after: 金額が決まりました。担当のお礼のメールも、これで送れます。
    as: u-ogawa
    screen: さんぷる工業 追加の席
    outside: deal-000002
    approval: { record: deal-000002, reason: 席の数と合っています }
    shows: ["350,000円"]
    press: { app: 承認する }
    then: ["350,000円"]
  - title: 一覧に戻る`))
  return d
}

/** 教室: an unlike work, asked for from its own screen — the seats of a class (no money), the department manager's OK by the core's rule. */
export function classDemo(into: string): PreparedDemo {
  const d = copy(into, 'sample', 'sample-corporate-sales')
  const pkg = 'sample-corporate-sales@0.1.0'
  renameSync(join(into, pkg, 'types', 'deal.md'), join(into, pkg, 'types', 'class_run.md'))
  d.change(`${pkg}/types/class_run.md`, t => t.replace('label: 案件', 'label: 教室').replace(/ {2}amount: .*\n/, '  seats:      { label: 定員, kind: number, source: server }\n').replace(/案件/g, '教室'))
  d.change(`${pkg}/plugin.yaml`, t => t.replace('types: [deal,', 'types: [class_run,').replace('record_type: deal', 'record_type: class_run').replace(/type: deal\b/g, 'type: class_run').replace(/案件/g, '教室'))
  d.change(`${pkg}/mapping.yaml`, t => t.replace('    amount:     {', '    seats:      {').replace('amount: role:sales_manager', 'seats: dept_manager'))
  for (const f of ['deal.js', 'index.js']) d.change(`${pkg}/ui/${f}`, t => t.replace(/'deal'/g, "'class_run'").replace(/\bamount\b/g, 'seats').replace(/yen\((record\.fields\.seats)\)/, "($1 ?? '') + '人'").replace(/案件/g, '教室').replace(/金額/g, '定員'))
  d.change('sample-corporate-sales.sample.json', t => t.replace(/"type": "deal"/g, '"type": "class_run"').replace(/deal-0/g, 'class_run-0').replace(/"amount": (\d+)0000/g, '"seats": $1').replace('みほん商事 新規導入', 'はじめての陶芸'))
  writeFileSync(d.script, `title: 定員を増やす
plugin: sample-corporate-sales
outside:
  deal: { layout: side, fields: [seats, next_step] }
steps:
  - title: 定員を増やしたい
    say: 田村さんが、新しい定員を書いて承認を頼みます。
    as: u-tamura
    screen: はじめての陶芸
    outside: class_run-000001
    press: { fill: { 定員を変える（承認のお願いになります）: 140 }, button: 承認を頼む }
    then: [定員の変更を承認に出しました]
  - title: 管理する人が承認する
    say: 小川さんが、中身を見て承認します。
    after: 定員が 140 になりました。
    as: u-ogawa
    outside: class_run-000001
    approval: { record: class_run-000001, reason: 部屋に入る人数です }
    shows: ["140"]
    press: { app: 承認する }
    then: [140人]
  - title: 教室の画面にも出ている
    say: 田村さんの画面です。
    as: u-tamura
    screen: はじめての陶芸
    shows: [140人]
`)
  return d
}
