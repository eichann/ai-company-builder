/**
 * `me.roles`: the plugin's roles the caller holds (the company's assignment). For what a screen shows only: every
 * operation is still decided by the server (`who`, `role:<name>`), never by what a screen concluded from this.
 */
import { z } from 'zod'
import { operation } from './operation'

export default operation({
  name: 'me.roles',
  source: 'records',
  kind: 'read',
  surfaces: ['bridge'],
  input: z.object({}).strict(),
  output: { status: 200, shape: '{ roles: string[] }' },
  run: tools => tools.roles(),
})
