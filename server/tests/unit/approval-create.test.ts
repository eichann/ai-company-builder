/**
 * Unit Test: an approval card has a line for every value its press sends, or says one is missing (services/approval-create.ts).
 */
import { describe, expect, it } from 'vitest'
import { createLines, createWordsShown, NOT_ON_CARD } from '../../src/services/approval-create'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const type = { fields: { stage: { label: '段階', kind: 'text' }, assignee: { label: '担当', kind: 'person' } } } as Any
const plugin = {
  types: { deal: type },
  manifest: {
    objects: { deal: { recordType: 'deal' }, note: {} },
    operations: { add: { content: { title: 'x_title', body: 'x_body', at: 'x_time', outcome: 'x_result' } } },
  },
  mapping: { people: { owners: { 7: 'u-1', 8: null } }, objects: { deal: { fields: { title: { from: 'x_name' }, stage: { from: 'x_stage', values: { s1: '提案' } }, assignee: { from: 'x_owner', people: 'owners' } } } } },
} as Any
const lines = (record: Any, title: string, properties: Record<string, string>, words = true, p: Any = plugin) =>
  createLines({ record, object: record ? 'note' : 'deal', operation: 'add', create: { title, properties } } as Any, p, record ? null : type, v => String(v), words)
const REC = { id: 'deal-1' }

describe('what is added to a record', () => {
  const sent = { x_title: '打ち合わせ', x_time: String(Date.parse('2026-12-01T10:00:00+09:00')), x_result: '済み', x_body: '一行目\n二行目' }
  it('has each value under its words, the time in the company\'s time, the text whole', () => {
    expect(lines(REC, '打ち合わせ', sent)).toEqual([{ label: '日時', shown: '2026年12月1日 10:00' }, { label: '結果', shown: '済み' }, { label: '本文', shown: '一行目\n二行目' }])
  })
  it.each([
    ['a value no slot names', { ...sent, x_new: 'v' }, plugin],
    ['a time that reads as none', { ...sent, x_time: 'soon' }, plugin],
    ['a title sent that is not the card\'s', { ...sent, x_title: 'ほか' }, plugin],
    ['the plugin is gone', sent, null],
  ])('says a value is missing: %s', (_what, properties, p) => {
    expect(lines(REC, '打ち合わせ', properties, true, p).at(-1)).toEqual(NOT_ON_CARD)
  })
  it('to one it is not shown to: that there is a text, nothing of it', () => {
    expect(lines(REC, '打ち合わせ', sent, false)).toEqual([{ label: '本文', shown: expect.stringContaining('あります') }])
  })
})

describe('a new record', () => {
  it('has the lines it had; a value the mapping cannot read is said to be missing', () => {
    expect(lines(null, '新しい取引', { x_name: '新しい取引', x_stage: 's1', x_owner: '7' })).toEqual([{ label: '段階', shown: '提案' }, { label: '担当', shown: 'u-1' }])
    expect(lines(null, '新しい取引', { x_name: '新しい取引', x_stage: 's9' })).toEqual([NOT_ON_CARD])
    expect(lines(null, '新しい取引', { x_name: '新しい取引', x_extra: '1' })).toEqual([NOT_ON_CARD])
    // A person who left: the number is sent, the card can only show nobody.
    expect(lines(null, '新しい取引', { x_name: '新しい取引', x_owner: '8' }).at(-1)).toEqual(NOT_ON_CARD)
  })
})

it('the words are for who asked, who may approve while it waits, and everyone once sent', () => {
  const other = { isRequester: false, mayApprove: false }
  const by = (at: Any) => ['pending', 'approved', 'failed', 'sent_back', 'stale', 'withdrawn'].filter(state => createWordsShown({ state, ...at } as Any))
  expect(by(other)).toEqual(['approved', 'failed'])
  expect(by({ ...other, mayApprove: true })).toEqual(['pending', 'approved', 'failed'])
  expect(by({ ...other, isRequester: true })).toHaveLength(6)
})
