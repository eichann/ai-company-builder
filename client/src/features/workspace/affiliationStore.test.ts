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
  store.read('u1', 'c1')
  await tick()
  assert.deepEqual(store.read('u1', 'c1').affiliation, { state: 'known', departmentIds: ['sales'] })
  who = 'u2'
  assert.equal(store.read('u2', 'c1').affiliation.state, 'loading', 'another account on the same company starts from nothing')
  await tick()
  assert.deepEqual(store.read('u2', 'c1').affiliation, { state: 'known', departmentIds: ['dev'] })
  store.forget()
  assert.equal(store.read('u2', 'c1').affiliation.state, 'loading', 'after a sign-out nothing is kept')
  await tick()
  assert.equal(reads, 3)
})

test('an answer to a read begun before a sign-out is dropped', async () => {
  let release: (() => void) | undefined
  const store = createAffiliationStore({
    myAffiliation: () => new Promise(r => { release = () => r(known(['sales'])) }),
    myDepartments: async () => ({ success: false }),
  })
  store.read('u1', 'c1')
  await tick()
  store.forget()
  release?.()
  await tick()
  assert.equal(store.read('u1', 'c1').affiliation.state, 'loading')
})

test('a read that failed is read again when asked again; a known one is kept', async () => {
  let fail = true
  let reads = 0
  const store = createAffiliationStore({
    myAffiliation: async () => { reads++; if (fail) throw new Error('offline'); return known(['sales']) },
    myDepartments: async () => { throw new Error('offline') },
  })
  store.read('u1', 'c1')
  await tick(); await tick()
  assert.equal(store.read('u1', 'c1').affiliation.state, 'unreadable')
  fail = false
  store.retryUnreadable()
  await tick(); await tick()
  assert.deepEqual(store.read('u1', 'c1').affiliation, { state: 'known', departmentIds: ['sales'] })
  store.retryUnreadable()
  await tick()
  assert.equal(reads, 2)
})
