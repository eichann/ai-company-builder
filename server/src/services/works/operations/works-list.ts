/** 「任せた仕事」の一覧: the member's works, or those they check. Reads only. */
import { objectOf, operation } from './operation'

export default operation<{ view: 'mine' | 'check' }>({
  name: 'works.list',
  kind: 'read',
  surfaces: ['phone'],
  input: raw => {
    const o = objectOf(raw, ['view'])
    if (!o || (o.view !== undefined && o.view !== 'mine' && o.view !== 'check')) return null
    return { view: (o.view as 'mine' | 'check' | undefined) ?? 'mine' }
  },
  run: (tools, input) => tools.works.list(tools.member, input.view),
})
