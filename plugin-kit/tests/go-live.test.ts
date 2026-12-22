/**
 * `acb-kit go-live`: the list of what is done, and by whom, before a business plugin is used for real. Guards: a sample
 * site's host is never offered to be allowed (the item is "record on the real site" instead); a real site gets its allow
 * and its Skill approval with every write target; a plugin that uses a connector gets its key through ACB's broker only.
 */
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { goLiveList } from '../src/go-live'

const MANIFEST = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'sample', 'sample-corporate-sales@0.1.0', 'plugin.yaml'), 'utf8')
const skill = (domain: string) => `domain: ${domain}\nwrites:\n  - method: POST\n    path: /requests/submit\n    max: 1\n    fields: { kind: ringi }\n`

test('a real site: allowed by an admin, its Skill approved with each write target; the connector\'s key through the broker', () => {
  const r = goLiveList(MANIFEST, [{ name: 'ringi', text: skill('ringi.example.com') }])
  assert.ok(r.ok)
  const lines = r.items.map(i => `${i.who}|${i.what}`)
  assert.ok(lines.some(l => /^管理者\|サイト「ringi\.example\.com」/.test(l)), lines.join('\n'))
  const approve = r.items.find(i => /Skill の承認/.test(i.what))
  assert.equal(approve?.who, 'オーナーか管理者')
  assert.equal(approve?.details.length, 1)
  assert.match(r.items.find(i => /つなぎ先/.test(i.what))?.details.join() ?? '', /中継/)
})

test('a sample site is never offered to be allowed: record on the real site first', () => {
  const r = goLiveList(MANIFEST, [{ name: 'ringi', text: skill('ringi.acb-twin.test') }])
  assert.ok(r.ok)
  assert.equal(r.items.some(i => /acb-twin/.test(i.what) && /登録/.test(i.what)), false)
  assert.ok(r.items.some(i => i.who === 'FDE と業務を知っている人' && /本物のサイトで1回記録/.test(i.what)))
  assert.equal(r.items.some(i => /Skill の承認/.test(i.what)), false)
})

test('a broken browser.yaml or a connector\'s folder gives problems, no list', () => {
  assert.equal(goLiveList(MANIFEST, [{ name: 'x', text: 'domain: [' }]).ok, false)
  assert.equal(goLiveList('id: a\nlabel: A\nversion: 0.1.0\nkind: x\nservice: s\n', []).ok, false)
})
