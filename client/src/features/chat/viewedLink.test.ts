// 「あとからつなぐ」 (UX stage 5 S7): what a row's 「…」 offers about the record viewed now. Guards: nothing viewed, the main
// topic, or a record linked already is never offered to link again (each with its plain reason); only a link besides the
// main topic is offered to take off (taking the main one off would change the topic); a full list says so before pressing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LINK_VIEWED_REASONS, viewedLinkMenu } from './viewedLink'
import { MAX_CONSULTATION_LINKS } from '../../../shared/consultation-links'

const links = (main: string | undefined, others: string[]) => ({
  ...(main ? { topicRecordId: main } : {}),
  links: [...(main ? [{ kind: 'record' as const, id: main, main: true as const }] : []), ...others.map(id => ({ kind: 'record' as const, id }))],
})

test('「いま見ているものにもつなぐ」 is offered only for a record viewed now that is not linked yet', () => {
  assert.deepEqual(viewedLinkMenu(links('task-0000aa', []), null), { add: { reason: LINK_VIEWED_REASONS.nothingViewed }, remove: false })
  assert.deepEqual(viewedLinkMenu(links('task-0000aa', []), 'task-0000aa'), { add: { reason: LINK_VIEWED_REASONS.isMain }, remove: false })
  assert.deepEqual(viewedLinkMenu(links('task-0000aa', ['deal-0000bb']), 'deal-0000bb'), { add: { reason: LINK_VIEWED_REASONS.linked }, remove: true })
  assert.deepEqual(viewedLinkMenu(links('task-0000aa', []), 'deal-0000bb'), { add: { reason: null }, remove: false })
  // No topic at all (taken off): linking still never makes one; offered as a plain link.
  assert.deepEqual(viewedLinkMenu(links(undefined, []), 'deal-0000bb'), { add: { reason: null }, remove: false })
})

test('a consultation with the most links says so before pressing', () => {
  const others = Array.from({ length: MAX_CONSULTATION_LINKS - 1 }, (_, i) => `task-${String(i).padStart(6, '0')}`)
  assert.deepEqual(viewedLinkMenu(links('deal-0000zz', others), 'deal-0000bb'), { add: { reason: LINK_VIEWED_REASONS.full }, remove: false })
  assert.equal(viewedLinkMenu(links('deal-0000zz', others.slice(1)), 'deal-0000bb').add.reason, null)
})
