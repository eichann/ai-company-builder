/**
 * Two unlike works with 「確かめて送る」 in their demo, made from copies of the kit's samples by their declarations alone
 * (the samples as shipped declare no `sends:`): a sales deal — a change to the outside service, then a mail — and a
 * recording — one mail, no outside service.
 */
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
