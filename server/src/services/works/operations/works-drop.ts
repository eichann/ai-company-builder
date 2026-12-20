/** ［やめる］ on a draft: never handed over. The requester only. */
import { isVersion, objectOf, operation } from './operation'

export default operation<{ workId: string; version: number }>({
  name: 'works.drop',
  kind: 'declared-action',
  surfaces: ['phone'],
  input: raw => {
    const o = objectOf(raw, ['workId', 'version'])
    return o && typeof o.workId === 'string' && o.workId.length <= 40 && isVersion(o.version) ? { workId: o.workId, version: o.version } : null
  },
  run: (tools, input) => tools.works.drop(tools.member, input.workId, { version: input.version }),
})
