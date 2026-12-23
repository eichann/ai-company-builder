/**
 * `works.continue`: ［続けて頼む］ (クラウド実行 付録F 「計算は使い捨て、会話は続く」) — the requester adds a request to a work waiting for
 * its check, at the version shown; it waits again as its next turn and the member's cloud runner carries the same conversation
 * on. The requester only; offered only where the runner knows follow-ups.
 */
import { z } from 'zod'
import { WORK_FOLLOW_UP_MAX } from '../../../shared/core/works'
import { operation } from './operation'

export default operation({
  name: 'works.continue',
  source: 'works',
  kind: 'declared-action',
  press: 'person',
  surfaces: ['phone'],
  input: z.object({ workId: z.string().max(40), version: z.number().int().min(1), note: z.string().min(1).max(WORK_FOLLOW_UP_MAX) }).strict(),
  output: { status: 200, shape: 'WorkView' },
  run: (tools, { workId, version, note }) => tools.followUp(workId, { version, note }),
})
