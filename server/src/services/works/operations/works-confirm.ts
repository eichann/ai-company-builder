/** ［任せる］ on a draft, at the version shown (the place may be chosen again). The requester only. */
import { isVersion, objectOf, operation } from './operation'

export default operation<{ workId: string; version: number; place: unknown }>({
  name: 'works.confirm',
  kind: 'declared-action',
  surfaces: ['phone'],
  input: raw => {
    const o = objectOf(raw, ['workId', 'version', 'place'])
    if (!o || typeof o.workId !== 'string' || o.workId.length > 40 || !isVersion(o.version)) return null
    return { workId: o.workId, version: o.version, place: o.place }
  },
  run: (tools, input) => tools.works.confirm(tools.member, input.workId, { version: input.version, ...(input.place !== undefined ? { place: input.place } : {}) }),
})
