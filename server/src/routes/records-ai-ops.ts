/**
 * The member's AI at the server's one door (services/operations/door.ts, `ai`): POST /api/records-ai/plugins/:pluginId/ops/:op,
 * body = the operation's arguments. Who acts and whether they still may come from the record token, read again by the door;
 * the plugin's version is the one the company runs now. The door opens only a plugin's 業務の関数 here (`compute.run`).
 */
import { Hono } from 'hono'
import { services } from '../composition'
import { aiReads, serviceBody } from './guards'
import { holderAgain } from './record-ai-auth'
import { refusal } from './respond'

export const recordsAiOpsRoute = new Hono()
const { operationsDoor } = services

recordsAiOpsRoute.post('/:pluginId/ops/:op', aiReads, serviceBody, async (c) => {
  const holder = c.var.holder
  const now = () => { const h = holderAgain(c, holder, 'read'); return h instanceof Response ? null : h.member }
  const result = await operationsDoor.ai(holder.member, {
    who: { kind: 'ai', agent: holder.agent, conversationId: holder.conversationId, runId: holder.run?.id ?? null }, now,
    pluginId: c.req.param('pluginId'), op: c.req.param('op'), args: c.var.body,
  })
  if (!result.ok) return refusal(c, result)
  c.header('Cache-Control', 'no-store')
  return c.json({ success: true, data: result.value.value }, result.value.status)
})
