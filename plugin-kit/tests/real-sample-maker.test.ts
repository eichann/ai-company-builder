/**
 * The test company makes the sample's records as someone the type lets make them (`create_who`): a type that only a
 * role may make still starts, its records made by a holder of that role, not refused for the kit's owner.
 */
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { startRealWorld, type RealWorld } from '../src/real/world'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
let w: RealWorld | undefined
let work: string | undefined
after(async () => { await w?.close(); if (work) rmSync(work, { recursive: true, force: true }) })

test('a type only a role may make (create_who) still gets its sample records, made by a holder of the role', { timeout: 180_000 }, async () => {
  work = mkdtempSync(join(tmpdir(), 'acb-maker-'))
  cpSync(join(KIT, 'sample-approval'), work, { recursive: true })
  const type = join(work, 'sample-buying@0.1.0', 'types', 'order_rule.md')
  writeFileSync(type, readFileSync(type, 'utf8').replace('initial: draft\n', 'initial: draft\ncreate_who: [role:manager]\n'))
  w = await startRealWorld({ pluginDir: join(work, 'sample-buying@0.1.0'), fixturePath: join(work, 'sample-buying.sample.json') })
  const rule = (await w.as('kit-owner')('GET', `/api/companies/${w.companyId}/records/item/${w.recordIds['order_rule-000001']}`)).data.record
  assert.equal(rule.state, 'active')
  assert.equal(rule.fields.limit, 30000)
})
