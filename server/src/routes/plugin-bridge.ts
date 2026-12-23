/**
 * A plugin screen's bridge, the server end (plan 4b B6 「橋の関所」,
 * `.claude/rules/plugin-frame.md`). Mounted at /api/companies/:companyId.
 * Contract: shared/types/plugin-bridge.ts; rules: the operations' one door (services/operations/door.ts).
 * An entrance only calls the door (tests/unit/door-paths.test.ts).
 *
 *   POST /plugin-bridge   { pluginId, version, op, args, pressed? }   any member, with their session
 *
 * The app's main process calls it for the frame (which has no network). Every
 * call runs as the member; the bridge refuses with one answer (403
 * PLUGIN_BRIDGE_REFUSED), save what the call alone tells (an op the bridge
 * does not have, arguments of another shape or too large). Non-members get 404 like every company route.
 */
import { Hono } from 'hono'
import { z } from 'zod'
import { bodyLimit } from 'hono/body-limit'
import { MAX_BRIDGE_REQUEST_BYTES, bridgeArgsRefusal } from '../../shared/types/plugin-bridge-args'
import { services } from '../composition'
import { body, companyMember } from './guards'
import { refusal } from './respond'

export const pluginBridgeRoute = new Hono()
const { operationsDoor } = services

const BridgeCall = z.object({
  pluginId: z.string().min(1).max(40),
  version: z.string().min(1).max(20),
  // Their shape is the door's to tell (UNKNOWN_OP, BAD_REQUEST).
  op: z.string(),
  args: z.unknown().optional(),
  // The app saw a person press inside the screen (shared/types/plugin-bridge.ts `PluginBridgeRequest.pressed`).
  pressed: z.literal(true).optional(),
}).strict()

const callLimit = bodyLimit({ maxSize: MAX_BRIDGE_REQUEST_BYTES, onError: c => c.json(bridgeArgsRefusal({ kind: 'size' }).body, 413) })

pluginBridgeRoute.post('/plugin-bridge', companyMember, callLimit, body(BridgeCall), async (c) => {
  const result = await operationsDoor.bridge(c.var.member, c.var.body)
  if (!result.ok) return refusal(c, result)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: result.value.value }, result.value.status)
})
