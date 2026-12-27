/**
 * The outside-request sample (sample-outside-request/) turned into an unlike work — 施設の利用申込み — the way an FDE
 * copies it: only the words and the contents its README says to change. Where the sample drifts so that more has to
 * change (a word of the first work left in the flow or in the screen's common files), the swap no longer applies or
 * `left` finds it.
 */
import { cpSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SAMPLE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'sample-outside-request')
export const GOODS = { dir: join(SAMPLE, 'sample-goods-apply@0.1.0'), data: join(SAMPLE, 'sample-goods-apply.sample.json'), type: 'supply_request' }

/** The first work's name, type and contents: the type's flow and the screen's common files may hold none of them. */
export const FIRST_WORK = /備品|買う物|supply_request|goods|\bamount\b|金額|\bplace\b|受け取る/

export function facilityApply(into: string): { dir: string; data: string; type: string } {
  cpSync(SAMPLE, into, { recursive: true, filter: from => !from.includes('.acb-kit') })
  const dir = join(into, 'sample-room-apply@0.1.0')
  renameSync(join(into, 'sample-goods-apply@0.1.0'), dir)
  renameSync(join(dir, 'types', 'supply_request.md'), join(dir, 'types', 'facility_use.md'))
  const data = join(into, 'sample-room-apply.sample.json')
  renameSync(join(into, 'sample-goods-apply.sample.json'), data)
  const swap = (path: string, ...changes: Array<[string | RegExp, string]>) => {
    let text = readFileSync(path, 'utf8')
    for (const [from, to] of changes) {
      const next = text.replace(from, to)
      if (next === text) throw new Error(`${path}: ${String(from)} がありません`)
      text = next
    }
    writeFileSync(path, text)
  }
  const names: Array<[RegExp, string]> = [[/sample-goods-apply/g, 'sample-room-apply'], [/supply_request/g, 'facility_use']]
  swap(join(dir, 'plugin.yaml'), ...names, [/備品の購入申請/g, '施設の利用申込み'], [/備品の申請/g, '施設の利用申込み'], ['購入の承認者', '施設の責任者'], ['高い買い物', '人数の多い利用'], ['goods-apply-form', 'room-apply-form'], ['amount, place, reason]', 'use_on, headcount, purpose]'])
  swap(join(dir, 'types', 'facility_use.md'),
    [/備品の購入申請/g, '施設の利用申込み'], ['label: 買う物', 'label: 使う施設'],
    ['{ amount: { gte: 100000 } }', '{ headcount: { gte: 50 } }'], ['10万円以上は、購入の承認者', '50人以上は、施設の責任者'], ['sent_with_amount', 'sent_with_headcount'], ['{ amount: { filled: true } }', '{ headcount: { filled: true } }'], ['金額を入れて', '人数を入れて'],
    [/  amount: .*\n  place: .*\n  reason: .*\n/, '  use_on:         { label: 使う日, kind: date, source: server }\n  headcount:      { label: 人数, kind: number, source: server }\n  purpose:        { label: 使う目的, kind: long_text, source: server }\n'],
    [/words: \{ waiting: .*\n      state_heading: .*\n      key_heading: .*\n      lists: .*\n/, `words: { waiting: [審査しています], approved: [利用できます], returned: [直してください], withdrawn: [とりやめ] }
      state_heading: [受付の様子]
      key_heading: [申込番号]
      lists: ["https://rooms.acb-twin.test/entries"]
`], [/turn: .*\n      route: .*\n/, 'turn: { step: [いまの係] }\n      route: { step: [係], who: [確かめる人] }\n'],
    ['args: { amount: number, place: text, reason: long_text }, optional: [amount, place, reason]', 'args: { use_on: date, headcount: number, purpose: long_text }, optional: [use_on, headcount, purpose]'])
  swap(join(dir, 'steps', 'apply.md'), names[1], [/備品の購入申請|備品の申請/g, '施設の利用申込み'], ['goods-apply-form', 'room-apply-form'],
    ['買う物（件名）、金額 `amount`、受け取る場所 `place`、使う理由 `reason`', '使う施設（件名）、使う日 `use_on`、人数 `headcount`、使う目的 `purpose`'])
  writeFileSync(join(dir, 'ui', 'words.js'), `window.request = {
  type: 'facility_use', step: 'apply', heading: '施設の利用申込み', title: '使う施設', sentTo: '施設の予約サイト',
  contents: [{ key: 'use_on', label: '使う日', kind: 'date' }, { key: 'headcount', label: '人数', kind: 'number' }, { key: 'purpose', label: '使う目的', kind: 'long_text' }],
}
`)
  swap(join(into, 'acb-kit.waivers.json'), ...names)
  const company = JSON.parse(readFileSync(data, 'utf8').replaceAll('supply_request', 'facility_use').replaceAll('備品の申請サイト', '施設の予約サイト'))
  company.records.forEach((r: { title: string; fields: Record<string, unknown> }, i: number) => {
    for (const k of ['amount', 'place', 'reason']) delete r.fields[k]
    r.title = ['市民ホール 小会議室', '体育館', '調理室', '展示室'][i]
    Object.assign(r.fields, { use_on: '2027-02-10', headcount: 12 + i, purpose: '社内の勉強会' })
  })
  writeFileSync(data, JSON.stringify(company))
  // The demo is the first work's story: another work writes its own. Its run is kept (the screen starts it).
  for (const f of readdirSync(join(into, 'acceptance'))) swap(join(into, 'acceptance', f), names[1])
  writeFileSync(join(into, 'demo', 'script.yaml'), 'title: 施設の利用申込み\nplugin: sample-room-apply\nruns: { apply: runs/apply.yaml }\nsteps:\n  - { title: 申込みを見る, say: 申込みを見ます。, as: u-sakai, screen: タブ「施設の利用申込み」 }\n')
  return { dir, data, type: 'facility_use' }
}
