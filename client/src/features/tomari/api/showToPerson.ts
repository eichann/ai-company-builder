// 「人に見てもらう…」's one read (とまり design N19, piece U5), apart from api.ts so it loads only with the review box (lazy).
import type { ElectronPort } from '../../../shared/ipc/electron-api'
import { VIEWERS_LIMITS } from '../../../../../shared/core/viewers'

/** Who could be asked to look at a reviewed document (U5): the company's members, then the server's answer. */
export type ShowToPersonPort = ElectronPort<'getAbsences' | 'canMembersOpen'>

export type DocumentOpeners =
  | { kind: 'people'; people: Array<{ userId: string; name: string }>; linkable: boolean }
  | { kind: 'failed' }

/**
 * 「人に見てもらう…」 (とまり design N19, piece U5): the members other than `me` who could open the document, by the server's
 * answer for the member's session (`viewers:canOpen`: ids only, nobody for a file the member does not read), with their
 * names from the member list. Someone who cannot open it is never offered. The server takes at most
 * `VIEWERS_LIMITS.people` ids a call, so a larger company is asked in batches and the answers combined (Codex stage review:
 * a cut at 200 left everyone after it unoffered); any batch failing fails the whole read.
 */
export async function readDocumentOpeners(companyId: string, document: string, me: string, port: ShowToPersonPort = window.electronAPI): Promise<DocumentOpeners> {
  let members
  try { members = await port.getAbsences(companyId) } catch { members = null }
  if (!members || !members.success) return { kind: 'failed' }
  const others = members.members.filter(m => m.userId !== me)
  if (others.length === 0) return { kind: 'people', people: [], linkable: true }
  const can = new Set<string>()
  let linkable = true
  for (let i = 0; i < others.length; i += VIEWERS_LIMITS.people) {
    const ids = others.slice(i, i + VIEWERS_LIMITS.people).map(m => m.userId)
    let open
    try { open = await port.canMembersOpen(companyId, document, ids) } catch { open = null }
    if (!open || !open.success) return { kind: 'failed' }
    for (const id of open.canOpen) can.add(id)
    linkable = linkable && open.linkable
  }
  return { kind: 'people', people: others.filter(m => can.has(m.userId)), linkable }
}
