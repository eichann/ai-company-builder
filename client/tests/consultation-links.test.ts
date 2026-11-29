import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DETACH_SESSION_GONE, DETACH_TOPIC_CHANGED, MAX_CONSULTATION_LINKS, detachOutcome, linksOf, reconcileLinks, summaryLinks, withLinkAdded, withLinkRemoved,
} from '../shared/consultation-links'
import type { StoredConsultationLink } from '../shared/chat-history'

const AT = '2026-11-29T00:00:00.000Z'
const main = (id: string) => ({ kind: 'record' as const, id, at: AT, main: true as const })
const link = (id: string) => ({ kind: 'record' as const, id, at: AT })

test('a topic without links (an older app, or a first save) becomes the one main link', () => {
  assert.deepEqual(reconcileLinks(undefined, 'task-0000aa', AT), [main('task-0000aa')])
  assert.deepEqual(reconcileLinks([link('task-0000bb')], 'task-0000aa', AT), [main('task-0000aa'), link('task-0000bb')])
  assert.equal(reconcileLinks(undefined, undefined, AT), undefined)
})

test('an older app changed the topic: the stale main link goes, the other links stay', () => {
  const stored = [main('task-0000aa'), link('task-0000bb')]
  assert.deepEqual(reconcileLinks(stored, 'task-0000cc', AT), [main('task-0000cc'), link('task-0000bb')])
})

test('an older app took the topic off (topicDetached, no topicRecordId): no main link, nothing promoted', () => {
  const stored = [main('task-0000aa'), link('task-0000bb')]
  assert.deepEqual(linksOf({ links: stored, topicRecordId: undefined, updatedAt: AT }), [link('task-0000bb')])
})

test('a topic already linked is promoted in place, never duplicated', () => {
  const stored = [main('task-0000aa'), link('task-0000bb')]
  assert.deepEqual(reconcileLinks(stored, 'task-0000bb', AT), [main('task-0000bb')])
})

test('unknown kinds, unread ids and a newer app\'s fields are kept; repeated record ids are dropped', () => {
  const foreign = { kind: 'file', path: '営業/メモ.md', at: AT, main: true }
  const newerId = { kind: 'record', id: 'Task:0000bb/longer', at: AT, main: true }
  const stored: unknown = [foreign, { ...link('task-0000bb'), by: 'ai' }, link('task-0000bb'), newerId, 'junk', null]
  assert.deepEqual(reconcileLinks(stored, undefined, AT), [foreign, { ...link('task-0000bb'), by: 'ai' }, newerId])
  assert.deepEqual(withLinkRemoved(reconcileLinks(stored, undefined, AT), { kind: 'record', id: 'task-0000bb' }).links, [foreign, newerId])
  assert.deepEqual(summaryLinks(reconcileLinks(stored, 'task-0000aa', AT)), [
    { kind: 'record', id: 'task-0000aa', main: true }, { kind: 'record', id: 'task-0000bb' },
  ])
})

test('adding: known kinds and valid ids only, once each, never as the main topic, refused past the limit', () => {
  assert.throws(() => withLinkAdded(undefined, { kind: 'file', id: 'task-0000aa' }, AT), /不正な記録/)
  assert.throws(() => withLinkAdded(undefined, { kind: 'record', id: 'Task 1' }, AT), /不正な記録/)
  assert.deepEqual(withLinkAdded(undefined, { kind: 'record', id: 'task-0000aa' }, AT), [link('task-0000aa')])
  assert.deepEqual(withLinkAdded([main('task-0000aa')], { kind: 'record', id: 'task-0000aa' }, AT), [main('task-0000aa')])
  const full: StoredConsultationLink[] = Array.from({ length: MAX_CONSULTATION_LINKS }, (_, i) => link(`task-${String(i).padStart(6, '0')}`))
  assert.throws(() => withLinkAdded(full, { kind: 'record', id: 'task-zzzzzz' }, AT), /20 件まで/)
  assert.equal(withLinkAdded(full.slice(1), { kind: 'record', id: 'task-zzzzzz' }, AT).length, MAX_CONSULTATION_LINKS)
})

test('removing says whether it was the main topic and promotes nothing', () => {
  const stored = [main('task-0000aa'), link('task-0000bb')]
  assert.deepEqual(withLinkRemoved(stored, { kind: 'record', id: 'task-0000aa' }), { links: [link('task-0000bb')], removedMain: true })
  assert.deepEqual(withLinkRemoved(stored, { kind: 'record', id: 'task-0000bb' }), { links: [main('task-0000aa')], removedMain: false })
  assert.throws(() => withLinkRemoved(stored, { kind: 'record', id: '' }), /不正な記録/)
})

// A card's 「外す」 (UX stage 5 S7): the store answers the conversation as it stands; a topic another screen set meanwhile
// is said plainly (never reported as taken off), and a deleted consultation is not either.
test('「外す」 on a card says why when the topic changed meanwhile or the consultation is gone', () => {
  assert.equal(detachOutcome({ topicRecordId: undefined }), null)
  assert.equal(detachOutcome({ topicRecordId: 'task-0000bb' }), DETACH_TOPIC_CHANGED)
  assert.equal(detachOutcome(null), DETACH_SESSION_GONE)
})
