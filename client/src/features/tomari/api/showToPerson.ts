// 「人に見てもらう…」's one read (とまり design N19, piece U5), apart from api.ts so it loads only with the review box (lazy).
import type { ElectronPort } from '../../../shared/ipc/electron-api'

/** Who could be asked to look at a reviewed document (U5): the company's members, then the server's answer. */
export type ShowToPersonPort = ElectronPort<'getAbsences' | 'canMembersOpen'>

export type DocumentOpeners =
  | { kind: 'people'; people: Array<{ userId: string; name: string }>; linkable: boolean }
  | { kind: 'failed' }

/**
 * 「人に見てもらう…」 (とまり design N19, piece U5): the members other than `me` who could open the document, by the server's
 * answer for the member's session (`viewers:canOpen`: ids only, nobody for a file the member does not read), with their
 * names from the member list. Someone who cannot open it is never offered.
 */
export async function readDocumentOpeners(companyId: string, document: string, me: string, port: ShowToPersonPort = window.electronAPI): Promise<DocumentOpeners> {
  let members
  try { members = await port.getAbsences(companyId) } catch { members = null }
  if (!members || !members.success) return { kind: 'failed' }
  const others = members.members.filter(m => m.userId !== me).slice(0, 200)
  if (others.length === 0) return { kind: 'people', people: [], linkable: true }
  let open
  try { open = await port.canMembersOpen(companyId, document, others.map(m => m.userId)) } catch { open = null }
  if (!open || !open.success) return { kind: 'failed' }
  const can = new Set(open.canOpen)
  return { kind: 'people', people: others.filter(m => can.has(m.userId)), linkable: open.linkable }
}
