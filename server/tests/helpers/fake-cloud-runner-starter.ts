/**
 * A fake of the cloud's starter (ports/cloud-runner.ts) for tests: no cloud. It keeps every start it was asked for and answers
 * what the test scripted — accepted by the member's runner, a refusal code, or no answer at all (a throw).
 */
import type { CloudRunnerStartAnswer, CloudRunnerStartRequest, CloudRunnerStarter } from '../../src/ports/cloud-runner'

export type FakeStartScript = (request: CloudRunnerStartRequest) => CloudRunnerStartAnswer | 'no-answer'

export function fakeCloudRunnerStarter(script: FakeStartScript = r => ({ accepted: true, runnerId: `runner-${r.userId}`, externalStartId: `start-${r.deliveryId}` })) {
  const asked: CloudRunnerStartRequest[] = []
  const starter: CloudRunnerStarter & { asked: CloudRunnerStartRequest[]; script: FakeStartScript } = {
    asked,
    script,
    async start(request) {
      asked.push({ ...request })
      const answer = starter.script(request)
      if (answer === 'no-answer') throw new Error('no answer')
      return answer
    },
  }
  return starter
}
