/**
 * A fake of the cloud's starter (ports/cloud-runner.ts) for tests: no cloud. It keeps every start it was asked for and answers
 * what the test scripted — accepted by the member's runner, a refusal code, or no answer at all (a throw).
 */
import type { CloudRunnerStartAnswer, CloudRunnerStartRequest, CloudRunnerStarter } from '../../src/ports/cloud-runner'

export type FakeStartScript = (request: CloudRunnerStartRequest) => CloudRunnerStartAnswer | 'no-answer'

export function fakeCloudRunnerStarter(script: FakeStartScript = r => ({ accepted: true, runnerId: `runner-${r.userId}`, externalStartId: `start-${r.deliveryId}` })) {
  const asked: CloudRunnerStartRequest[] = []
  const starter: CloudRunnerStarter & { asked: CloudRunnerStartRequest[]; script: FakeStartScript; kept: boolean | null; keptAsked: string[] } = {
    asked,
    script,
    /** What the runner answers when asked whether it can carry a conversation on, and the ones it was asked for. */
    kept: true,
    keptAsked: [],
    async conversationKept(_companyId, _userId, _workId, id) {
      starter.keptAsked.push(id)
      return starter.kept
    },
    async start(request) {
      asked.push({ ...request })
      const answer = starter.script(request)
      if (answer === 'no-answer') throw new Error('no answer')
      return answer
    },
  }
  return starter
}
