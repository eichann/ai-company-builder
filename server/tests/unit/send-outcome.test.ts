/**
 * What happened to something sent outside (shared/core/send-outcome.ts): 送れた / 送れていない / 分からない, and who
 * said so. #1279: one copy of this judgement read 「分からない」 as 「送れていない」 and Slack got the same reply twice.
 * The decisions, in the owner's words, are the test names; each guard was broken once in the PR.
 */
import { describe, expect, it } from 'vitest'
import type { OutboundSendRow } from '../../src/ports/outbound-mail'
import { mayHaveLeft, memberSaid, provenNotSent, sendOutcomeOf, storedWriteOutcome, WriteEffect, type SendFailureKind } from '../../shared/core/send-outcome'

const failed = (kind: SendFailureKind) => sendOutcomeOf({ ok: false, kind })

describe('送った結果は3つ（送れた／送れていない／分からない）と、誰が確かめたか', () => {
  it('相手が受け取ったと答えたら「送れた」、確かめたのは相手のサービス', () => {
    const o = sendOutcomeOf({ ok: true })
    expect(o).toMatchObject({ state: 'sent', confirmedBy: 'outside' })
    expect(mayHaveLeft(o)).toBe(true)
    expect(provenNotSent(o)).toBe(false)
  })

  it('ACB から何も出ていなければ「送れていない」、確かめたのは ACB 自身', () => {
    const o = failed('not-sent')
    expect(o).toMatchObject({ state: 'not-sent', confirmedBy: 'acb' })
    expect(provenNotSent(o)).toBe(true)
  })

  it('相手が断った（4xx）・混んでいると答えた（429）なら「送れていない」、確かめたのは相手のサービス', () => {
    for (const kind of ['refused', 'rate-limited'] as const) {
      const o = failed(kind)
      expect(o, kind).toMatchObject({ state: 'not-sent', confirmedBy: 'outside' })
      expect(provenNotSent(o), kind).toBe(true)
      expect(mayHaveLeft(o), kind).toBe(false)
    }
  })

  it('答えが届かなかった・相手の側で失敗した（5xx）なら「分からない」：出たかもしれないので、二度と送らない', () => {
    for (const kind of ['unknown', 'server-error'] as const) {
      const o = failed(kind)
      expect(o, kind).toMatchObject({ state: 'unknown' })
      expect(mayHaveLeft(o), kind).toBe(true)
      expect(provenNotSent(o), kind).toBe(false)
    }
  })

  it('分からなかった後に本人が「送られていた」と確かめたら「送れた」、確かめたのは本人（メールの本人確認はこのまま正しい）', () => {
    const o = memberSaid(true)
    expect(o).toMatchObject({ state: 'sent', confirmedBy: 'member' })
    expect(mayHaveLeft(o)).toBe(true)
  })

  it('本人が「送られていなかった」と確かめたら「送れていない」：そのときだけ、もう一度送ってよい', () => {
    const o = memberSaid(false)
    expect(o).toMatchObject({ state: 'not-sent', confirmedBy: 'member' })
    expect(provenNotSent(o)).toBe(true)
  })

  it('知らない失敗の言葉が来たら「分からない」に倒す（送っていないとは言わない）', () => {
    const o = sendOutcomeOf({ ok: false, kind: 'something-new' as SendFailureKind })
    expect(o.state).toBe('unknown')
    expect(mayHaveLeft(o)).toBe(true)
  })
})

describe('送った記録（outbound_sends）には、確かめた人に合った結果しか書けない', () => {
  const TS = '2026-12-19T00:00:00.000Z'
  async function outbound() {
    const Database = (await import('better-sqlite3')).default
    const { initDatabase } = await import('../../src/db')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const conn = new Database(':memory:')
    initDatabase(conn)
    conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('co', 'co', 'co', 'u', TS, TS)
    const h = sqliteCompanyData(conn).forCompany('co')
    let n = 0
    const start = () => {
      const messageId = `outbound_message-${++n}`
      h.outbound.insertMail({ messageId, authorId: 'u', fromEmail: 'u@div.example', meetingId: null, bundleId: null, createdAt: TS, finishedAt: null, bodyDeletedAt: null })
      const row: OutboundSendRow = { id: `send-${n}`, messageId, version: 1, hash: `sha256:${'0'.repeat(64)}`, by: 'u', startedAt: TS, outcome: 'sending', reason: null, providerMessageId: null, finishedAt: null }
      expect(h.outbound.startSend(row)).toBe(true)
      return row
    }
    return { h, start }
  }

  it('相手の答えで終える送信に、本人の「送られていなかった」は使えない。分からない送信を決めるのは本人だけ', async () => {
    const { h, start } = await outbound()
    const a = start()
    expect(() => h.outbound.finishSend(a.id, memberSaid(false), null, null, TS)).toThrow()
    expect(h.outbound.lastSend(a.messageId)?.outcome).toBe('sending')
    expect(h.outbound.finishSend(a.id, failed('server-error'), 'server-error', null, TS)).toBe(true)
    for (const notThePerson of [failed('refused'), failed('unknown'), sendOutcomeOf({ ok: true })]) {
      expect(() => h.outbound.resolveSend(a.id, notThePerson, TS)).toThrow()
    }
    expect(h.outbound.lastSend(a.messageId)?.outcome).toBe('unknown')
    h.outbound.resolveSend(a.id, memberSaid(false), TS)
    expect(h.outbound.lastSend(a.messageId)?.outcome).toBe('not-sent')
  })

  it('作った結果を後から書き換えられない', () => {
    const o = failed('unknown')
    expect(() => Object.assign(o, { state: 'not-sent' })).toThrow()
    expect(o.state).toBe('unknown')
  })
})

describe('外への書き込みの控え（plugin_operations・google_drive_puts）の読み方は1つ（概念の棚卸し 12-21 §2-2）', () => {
  const ref = { kind: 'plugin-operation', id: 'op-1' }

  it('送ったが答えがまだ（pending・sending）・外に値はあるが誰が書いたか分からない（observed）は「分からない」：済んだとは読まず、もう一度送らない', () => {
    for (const [table, word] of [['plugin-operation', 'pending'], ['plugin-operation', 'sent-unknown'], ['plugin-operation', 'observed'], ['drive-put', 'sending'], ['drive-put', 'unknown']] as const) {
      const o = storedWriteOutcome(table, word)
      expect(o.state, word).toBe('unknown')
      expect(mayHaveLeft(o), word).toBe(true)
      expect(WriteEffect.ofSend(o, ref)?.state, word).toBe('unknown')
    }
  })

  it('外が受け取った言葉だけが「済んだ」、失敗（failed）だけが「送れていない」（何も残らない）', () => {
    for (const word of ['external-ok', 'applied'] as const) {
      expect(storedWriteOutcome('plugin-operation', word).state, word).toBe('sent')
    }
    expect(storedWriteOutcome('drive-put', 'done').state).toBe('sent')
    expect(WriteEffect.ofSend(storedWriteOutcome('plugin-operation', 'applied'), ref)?.state).toBe('done')
    expect(provenNotSent(storedWriteOutcome('plugin-operation', 'failed'))).toBe(true)
    expect(WriteEffect.ofSend(storedWriteOutcome('plugin-operation', 'failed'), ref)).toBeNull()
  })

  it('知らない言葉・言葉が無いときは「分からない」に倒す（済んだとも、送っていないとも言わない）', () => {
    for (const word of ['done-ish', undefined, null, 'toString', 'failed ']) {
      expect(storedWriteOutcome('plugin-operation', word).state, String(word)).toBe('unknown')
    }
    expect(storedWriteOutcome('drive-put', 'applied').state).toBe('unknown')
  })
})
