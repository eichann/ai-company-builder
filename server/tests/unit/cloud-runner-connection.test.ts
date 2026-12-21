/**
 * 「自分の契約をつなぐ」 (services/jobs/cloud-runner-connection.ts): when the member's settings read that their subscription is
 * connected now, their works the cloud refused for not being connected are asked again at once (never someone else's, and
 * nothing when it is not connected).
 */
import { describe, expect, it } from 'vitest'
import { createCloudRunnerConnection } from '../../src/services/jobs/cloud-runner-connection'
import type { CloudRunnerConnectionView } from '../../src/ports/cloud-runner'

const alice = { companyId: 'co', userId: 'u-alice', role: 'member' as const }
const log = { info: () => {}, warn: () => {} }
const view = (connected: boolean): CloudRunnerConnectionView => ({ connected, cli: connected ? 'claude' : null, expiresAt: null, quotaWaitUntil: null, lastRunAt: null })

function make(connected: boolean) {
  const told: string[] = []
  const service = createCloudRunnerConnection({
    connections: { connectLink: async () => 'https://runner.example/connect/x', status: async (_c, u) => (u === alice.userId ? view(connected) : null) },
    aiStops: () => ({ all: false, tools: [] }) as never,
    connectedNow: (companyId, userId) => { told.push(`${companyId}/${userId}`) },
    removals: { remover: null } as never,
    log: log as never,
  })
  return { service, told }
}

describe('設定でつながっていると分かったら、その人の仕事をすぐクラウドに聞き直す', () => {
  it('つながっているときだけ、本人の分だけ知らせる', async () => {
    const yes = make(true)
    const r = await yes.service.status(alice)
    expect(r.ok && r.value).toMatchObject({ setUp: true, connected: true })
    expect(yes.told).toEqual(['co/u-alice'])
    const no = make(false)
    await no.service.status(alice)
    expect(no.told).toEqual([])
  })
})
