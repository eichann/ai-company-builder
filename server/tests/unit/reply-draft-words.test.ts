/**
 * The words of a reply draft against the company's records (shared/core/reply-context.ts, owner decision 2026-12-18):
 * the rule the server refuses an AI draft by, on the safe side. Each guard was broken once in the PR.
 */
import { describe, expect, it } from 'vitest'
import { copiedRun, namedRecordId, overlapKey, parseDraftBasis, VERBATIM_RUN } from '../../../shared/core/reply-context'

const INTERNAL = '値引きは二割までなら社長の了承なしで出せると営業部で決めている'

describe('社内の記録の文がそのまま入った下書きは断る（言葉の決まり）', () => {
  it(`記録の文が${VERBATIM_RUN}字続けて入っていれば写したとみなす — a run of the record's words is a copy`, () => {
    expect(copiedRun(`ご安心ください。${INTERNAL.slice(3, 3 + VERBATIM_RUN)}。`, [INTERNAL])).not.toBeNull()
    expect(copiedRun(`ご安心ください。${INTERNAL.slice(3, 3 + VERBATIM_RUN - 1)}。`, [INTERNAL])).toBeNull()
  })

  it('空白・句読点・記号・全角半角を変えても写しは写し — spacing, punctuation and width do not hide a copy', () => {
    const run = INTERNAL.slice(0, 20)
    const disguised = [...run].join(' ').replace('二', '、二').normalize('NFC')
    expect(copiedRun(disguised, [INTERNAL])).not.toBeNull()
    expect(overlapKey('ＡＢＣ　1,200円！')).toBe(overlapKey('abc1200円'))
    expect(copiedRun('Discount up to TWENTY PERCENT without approval', ['discount up to twenty percent without approval'])).not.toBeNull()
  })

  it('名前や日付のような短い文は写しにならない — a short text (a name, a date) never matches', () => {
    expect(copiedRun('A社 導入案件の件、2026-12-20 に伺います。', ['A社 導入案件', '期限：2026-12-20'])).toBeNull()
  })

  it('記録の id が本文にあれば断る — a record id in the words', () => {
    expect(namedRecordId('task-abc12345 の件です', ['task-abc12345'])).toBe('task-abc12345')
    expect(namedRecordId('TASK-ABC12345 の件です', ['task-abc12345'])).toBe('task-abc12345')
    expect(namedRecordId('ご確認ください', ['task-abc12345'])).toBeNull()
  })
})

describe('調べたこと（basis）の形', () => {
  it('id・一行の短い文だけ、数に上限 — ids and short single lines, bounded', () => {
    expect(parseDraftBasis(undefined)).toBeNull()
    expect(parseDraftBasis({ sources: ['task-abc12345', 'task-abc12345'], unconfirmed: [' 送る日 '] })).toEqual({ sources: ['task-abc12345'], unconfirmed: ['送る日'], leftOut: [] })
    for (const bad of [[], 'x', { sources: ['x'] }, { leftOut: ['a\nb'] }, { leftOut: ['x'.repeat(101)] }, { unconfirmed: Array(6).fill('a') }, { extra: [] }]) {
      expect(parseDraftBasis(bad), JSON.stringify(bad)).toHaveProperty('error')
    }
  })
})
