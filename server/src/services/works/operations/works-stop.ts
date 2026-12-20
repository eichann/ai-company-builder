/** ［止める］: the requester stops a work for good, wherever it runs (never resumed). */
import { objectOf, operation } from './operation'

export default operation<{ workId: string }>({
  name: 'works.stop',
  kind: 'declared-action',
  surfaces: ['phone'],
  input: raw => {
    const o = objectOf(raw, ['workId'])
    return o && typeof o.workId === 'string' && o.workId.length <= 40 ? { workId: o.workId } : null
  },
  run: (tools, input) => tools.works.stop(tools.member, input.workId),
})
