/**
 * 「自動の仕事」's list (services/job-automations.ts): what goes with each job for the viewer. A business plugin's label is never
 * attached to a job whose name is hidden from them (it would tell what the job is), and steps nobody runs are an owner /
 * admin's only.
 */
import { describe, expect, it } from 'vitest'
import { automationList } from '../../src/services/job-automations'
import type { JobView } from '../../../shared/types/jobs'

const HIDDEN = '定期の仕事'
const view = (over: Partial<JobView>): JobView & { mayResume: boolean; pausedBy: string | null; aiStopped: boolean } => ({
  id: 'job.1', name: '朝の確かめ', state: 'active', actingUserId: 'u-a', latestVersion: 1, approvedVersion: 1, accepted: true, pausedReason: null,
  waiting: null, createdBy: 'u-o', createdAt: '', updatedAt: '', nextSlot: null, lastOccurrence: null, approved: { responsibleUserId: 'u-a', name: '朝の確かめ' },
  mayResume: false, pausedBy: null, aiStopped: false, ...over,
})
const steps = [
  { pluginId: 'sales', pluginLabel: '法人営業', step: 'morning', label: '朝の確かめ', jobId: 'job.1', runs: true },
  { pluginId: 'sales', pluginLabel: '法人営業', step: 'evening', label: '夕方の確かめ', jobId: null, runs: true },
]
const list = (isAdmin: boolean, v: JobView & { mayResume: boolean; pausedBy: string | null; aiStopped: boolean }) => automationList({
  viewer: { userId: 'u-a', isAdmin }, views: [v], allJobsStopped: false, steps, nameOf: () => null, hiddenName: HIDDEN, checkedAt: 't',
}).automations

describe('automationList', () => {
  it('a step job whose name the viewer may read carries its plugin; a hidden one does not', () => {
    expect(list(false, view({}))[0].origin).toEqual({ pluginId: 'sales', pluginLabel: '法人営業', step: 'morning' })
    expect(list(false, view({ name: HIDDEN }))[0].origin).toBeNull()
  })

  it('a step nobody runs is listed for an owner / admin only', () => {
    expect(list(false, view({})).map(a => a.id)).toEqual(['job.1'])
    expect(list(true, view({})).map(a => a.id)).toEqual(['job.1', 'step:sales:evening'])
  })
})
