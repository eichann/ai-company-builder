/**
 * `acb-kit go-live`: the list of what is done, and by whom, before a business plugin is used for real. Guards: a sample
 * host or a sample connector is never offered for production (the item is "record / replace first"); a real site gets
 * the setting, its level (deleting when a target deletes), the people, the PC and its Skill's approval with every target;
 * a connector's key goes through 「API キー」 first; every company step is an owner's or an admin's.
 */
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { goLiveList, isSampleHost, skillNameOf } from '../src/go-live'

const SAMPLE = join(dirname(fileURLToPath(import.meta.url)), '..', 'sample')
const MANIFEST = readFileSync(join(SAMPLE, 'sample-corporate-sales@0.1.0', 'plugin.yaml'), 'utf8')
const REAL = MANIFEST.replace(/sample-hub/g, 'crm-hub')
const skill = (domain: string, method = 'POST', fields = '{ kind: ringi }') => `domain: ${domain}\nwrites:\n  - method: ${method}\n    path: /requests/submit\n    max: 1\n    fields: ${fields}\n`
const whats = (r: ReturnType<typeof goLiveList>) => (r.ok ? r.items.map(i => `${i.who}|${i.what}|${i.details.join('/')}`) : [])

test('a real site: setting, level, people, PC and the Skill\'s approval, all an owner\'s or an admin\'s but the PC\'s request', () => {
  const r = goLiveList(REAL, [{ name: 'ringi', text: skill('ringi.acme-corp.co.jp') }, { name: 'credit', text: skill('ringi.acme-corp.co.jp', 'DELETE') }])
  assert.ok(r.ok)
  const lines = whats(r)
  assert.equal(lines.filter(l => /ringi\.acme-corp\.co\.jp/.test(l)).length, 1, lines.join('\n'))
  assert.ok(lines.some(l => /^オーナーか管理者\|「ブラウザ操作」を「使う」に.*ringi\.acme-corp\.co\.jp：「消してよい」/.test(l)))
  assert.ok(lines.some(l => /^オーナーか管理者\|「ブラウザ操作を使える人」/.test(l)))
  assert.ok(lines.some(l => /^使う人\|.*PC/.test(l)))
  const approvals = r.items.filter(i => /Skill の承認/.test(i.what))
  assert.deepEqual(approvals.map(a => [a.who, a.details.length]), [['オーナーか管理者', 1], ['オーナーか管理者', 1]])
  assert.match(approvals[0].what, /Skill「ringi」/)
  assert.ok(lines.some(l => /^オーナーか管理者\|つなぎ先「crm-hub」.*「API キー」/.test(l)))
})

test('a sample site or connector is never offered for production: record or replace first', () => {
  for (const host of ['ringi.acb-twin.test', 'shop.example', 'shop.invalid', 'ringi.example.com', 'a.example.org', 'x.local']) assert.equal(isSampleHost(host), true, host)
  const r = goLiveList(MANIFEST, [{ name: 'ringi', text: skill('ringi.acb-twin.test') }])
  assert.ok(r.ok)
  const lines = whats(r)
  assert.equal(lines.some(l => /acb-twin/.test(l)), false)
  assert.equal(lines.some(l => /Skill の承認/.test(l)), false)
  assert.ok(lines.some(l => /^FDE と業務を知っている人\|見本のサイト.*本物のサイトで1回記録/.test(l)))
  assert.ok(lines.some(l => /^FDE と業務を知っている人\|つなぎ先「sample-hub」はキットの見本/.test(l)))
  assert.equal(lines.some(l => /API キー/.test(l)), false)
})

test('a broken browser.yaml or a connector\'s own folder gives problems, no list; a Skill is named by its folder', () => {
  assert.equal(goLiveList(MANIFEST, [{ name: 'x', text: 'domain: [' }]).ok, false)
  const connector = goLiveList(readFileSync(join(SAMPLE, 'connectors', 'sample-hub@0.1.0', 'plugin.yaml'), 'utf8'), [])
  assert.ok(!connector.ok && /つなぎ先のプラグインではなく/.test(connector.problems.join()))
  assert.equal(skillNameOf('.claude/skills/ringi/browser.yaml'), 'ringi')
})

test('a deletion by a fixed method override needs 「消してよい」 too', () => {
  const r = goLiveList(REAL, [{ name: 'ringi', text: skill('ringi.acme-corp.co.jp', 'POST', '{ _method: DELETE }') }])
  assert.ok(r.ok, r.ok ? '' : r.problems.join())
  assert.ok(whats(r).some(l => /ringi\.acme-corp\.co\.jp：「消してよい」/.test(l)))
})
