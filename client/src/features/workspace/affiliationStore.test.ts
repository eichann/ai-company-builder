import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createAffiliationStore } from './affiliationStore'

const tick = () => new Promise(r => setTimeout(r, 0))
const known = (ids: string[]) => ({ state: 'known' as const, departmentIds: ids, departments: [], home: null, bundleKind: null })

// Codex review P1: 所属 was kept per company only and outlived a sign-out, so a second person signing in on the same PC
// to the same company put requests and 案件 where the first person belongs.
test('所属 is read per account × company, and a sign-out or another account keeps none of it', async () => {
  const answers: Record<string, string[]> = { u1: ['sales'], u2: ['dev'] }
  let who = 'u1'
  let reads = 0
  const store = createAffiliationStore({
    myAffiliation: async () => { reads++; return known(answers[who]) },
    myDepartments: async () => ({ success: false }),
  })
  store.ensure('u1', 'c1')
  await tick()
  assert.deepEqual(store.read('u1', 'c1').affiliation, { state: 'known', departmentIds: ['sales'] })
  who = 'u2'
  assert.equal(store.read('u2', 'c1').affiliation.state, 'loading', 'another account on the same company starts from nothing')
  store.ensure('u2', 'c1')
  await tick()
  assert.deepEqual(store.read('u2', 'c1').affiliation, { state: 'known', departmentIds: ['dev'] })
  store.forget()
  assert.equal(store.read('u2', 'c1').affiliation.state, 'loading', 'after a sign-out nothing is kept')
  store.ensure('u2', 'c1')
  await tick()
  assert.equal(reads, 3)
})

test('an answer to a read begun before a sign-out is dropped', async () => {
  let release: (() => void) | undefined
  const store = createAffiliationStore({
    myAffiliation: () => new Promise(r => { release = () => r(known(['sales'])) }),
    myDepartments: async () => ({ success: false }),
  })
  store.ensure('u1', 'c1')
  await tick()
  store.forget()
  release?.()
  await tick()
  assert.equal(store.read('u1', 'c1').affiliation.state, 'loading')
})

// Review of #1185–#1194: reading while drawing started reads (a side effect in getSnapshot), and a 所属 once known was
// never read again, so a member moved by the admin kept their old department until the app restarted.
test('looking never reads; the first read is asked for, and what is held is read again when asked (the window back)', async () => {
  let ids = ['sales']
  let fail = false
  let reads = 0
  const store = createAffiliationStore({
    myAffiliation: async () => { reads++; if (fail) throw new Error('offline'); return known(ids) },
    myDepartments: async () => { throw new Error('offline') },
  })
  store.read('u1', 'c1')
  await tick()
  assert.equal(reads, 0, 'drawing only looks')
  store.ensure('u1', 'c1')
  store.ensure('u1', 'c1')
  await tick(); await tick()
  assert.equal(reads, 1, 'asked twice, one read')
  ids = ['dev']
  store.reload()
  assert.deepEqual(store.read('u1', 'c1').affiliation, { state: 'known', departmentIds: ['sales'] }, 'kept until the new answer comes')
  await tick(); await tick()
  assert.deepEqual(store.read('u1', 'c1').affiliation, { state: 'known', departmentIds: ['dev'] })
  fail = true
  store.reload()
  await tick(); await tick()
  assert.equal(store.read('u1', 'c1').affiliation.state, 'unreadable', 'main decides what still holds; its answer is taken')
  fail = false
  store.reload()
  await tick(); await tick()
  assert.deepEqual(store.read('u1', 'c1').affiliation, { state: 'known', departmentIds: ['dev'] })
})

test('asked again while a read is on its way: its answer lands, then one more read, whose answer is the last', async () => {
  const pending: Array<(ids: string[]) => void> = []
  const store = createAffiliationStore({
    myAffiliation: () => new Promise(r => { pending.push(ids => r(known(ids))) }),
    myDepartments: async () => ({ success: false }),
  })
  store.ensure('u1', 'c1')
  await tick()
  pending.shift()!(['first'])
  await tick(); await tick()
  store.reload()
  store.reload()
  store.reload()
  await tick()
  assert.equal(pending.length, 1, 'one read under way')
  pending.shift()!(['older'])
  await tick(); await tick()
  assert.deepEqual(store.read('u1', 'c1').affiliation, { state: 'known', departmentIds: ['older'] })
  assert.equal(pending.length, 1, 'the asks meanwhile: one more read')
  pending.shift()!(['newer'])
  await tick(); await tick()
  assert.deepEqual(store.read('u1', 'c1').affiliation, { state: 'known', departmentIds: ['newer'] })
  assert.equal(pending.length, 0)
})
