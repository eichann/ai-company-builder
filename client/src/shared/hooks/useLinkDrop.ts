// ACB foundation: dropping something on a record links it (owner decision 2026-11-03), used by the
// tasks feature (the task card, the list's rows) and the records feature (record card, 案件).
import { useState, type DragEvent } from 'react'
import { useInterval } from './useInterval'
import { isPathWithin, normalizePathSeparators } from '../lib/path'
import type { DropLinkChoice, DroppedThing } from '../../../shared/link-drop'
import { draggedConsultation, draggedFilePaths, draggedRecord, isLinkableDrag } from '../lib/dragTypes'
import { consultationLinkState, dropLinkOnRecord, patchConsultation, undoDropLink, type ConsultationTopics, type LinkDrops } from '../ipc/link-drop'
import { topicOnDrop } from '../../../shared/consultation-topics'
import { isRecordLink, linkMadeAt, linksOf } from '../../../shared/consultation-links'
import type { ChatSession } from '../../../shared/chat-history'

/** What the last drop left: what happened with ［取り消す］, a question with its choices, or why not. */
export type LinkDropNotice =
  | { kind: 'done'; text: string; undo: (() => Promise<void>) | null }
  | { kind: 'choose'; question: string; choices: DropLinkChoice[]; pick: (link: string) => Promise<void>; cancel: () => void }
  | { kind: 'error'; text: string }

export interface LinkDropOptions {
  companyId: string
  /** The member's company folder (a dragged file's path is named inside it). */
  rootPath: string
  /** The record's kind name (やること, 案件): 「…をこのやることについての相談にしました」, 「…にもつなぎました」. */
  targetWord: string
  /** Something was linked or put back (the card / the list reads again). */
  onChanged?: () => void
  /**
   * A company without the shared folder (records.md "Drive and PC file links"): a
   * dropped file of the working folder is linked as the member's own (`local`, seen by them alone).
   */
  localFiles?: boolean
  ports?: { links?: LinkDrops; topics?: ConsultationTopics }
}

/**
 * How long a refusal (「同じものどうしはつなげません。」) stays at the place it was dropped on (owner
 * 2026-11-03, 使い心地のメモ #4); what was done (with ［取り消す］) and a question stay until the next drop.
 */
export const DROP_REFUSAL_MS = 5000

/** 取り消す of a link added by a drop, refused because the consultation's topic changed meanwhile. */
export const UNDO_TOPIC_CHANGED = '取り消せませんでした。この相談の主な話題が変わったためです。'

/** 取り消す of a link added by a drop, refused because another window linked the same record again since. */
export const UNDO_LINKED_AGAIN = '取り消せませんでした。ほかの画面でもう一度つながれたためです。'

/** Whether the stored consultation still links `recordId` (by any link). */
const linksTo = (session: ChatSession, recordId: string): boolean => !!linksOf(session)?.some(link => isRecordLink(link) && link.id === recordId)

const companyPath = (path: string, rootPath: string): string | null => {
  const p = normalizePathSeparators(path)
  const root = normalizePathSeparators(rootPath).replace(/\/+$/, '')
  return root && isPathWithin(p, root) && p !== root ? p.slice(root.length + 1) : null
}

/**
 * What a drop on a record does: a file or folder from the tree, a record (list row, 探す, a tab)
 * or a consultation. Links go through `tasks:dropLink` (the link the two types allow, or a
 * choice); a consultation without a topic becomes one about the record, one about another record is linked to it as well
 * (this PC's history; its topic never changes). One notice
 * per target, so a drop on a list row speaks where the list shows its messages.
 */
export function useLinkDrop({ companyId, rootPath, targetWord, onChanged, localFiles = false, ports = {} }: LinkDropOptions) {
  // The notice belongs to the record dropped on (a list row speaks under that row), named by each
  // caller: an answer arriving after another drop still speaks where its own drop was.
  const [state, setState] = useState<{ notice: LinkDropNotice; target: string; at: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const setNotice = (target: string, notice: LinkDropNotice | null) => setState(notice ? { notice, target, at: Date.now() } : null)
  // A refusal fades after DROP_REFUSAL_MS (checked while one shows; stopped on unmount with the interval).
  useInterval(() => setState(s => (s?.notice.kind === 'error' && Date.now() - s.at >= DROP_REFUSAL_MS ? null : s)), state?.notice.kind === 'error' ? 250 : null)

  const link = async (targetId: string, dropped: DroppedThing, choice?: string): Promise<void> => {
    setBusy(true)
    try {
      const r = await dropLinkOnRecord(companyId, targetId, dropped, choice, ports.links)
      if (!r.success) { setNotice(targetId, { kind: 'error', text: r.error }); return }
      if ('choose' in r) {
        setNotice(targetId, { kind: 'choose', question: r.question, choices: r.choose, pick: l => link(targetId, dropped, l), cancel: () => setNotice(targetId, null) })
        return
      }
      const undo = r.done.undo
      setNotice(targetId, {
        kind: 'done', text: r.done.text,
        undo: undo ? async () => {
          const u = await undoDropLink(companyId, undo.recordId, undo.version, ports.links)
          setNotice(targetId, u.success ? { kind: 'done', text: '取り消しました', undo: null } : { kind: 'error', text: u.error })
          onChanged?.()
        } : null,
      })
      onChanged?.()
    } finally {
      setBusy(false)
    }
  }

  // A consultation dropped on a record (UX stage 5 S7, decision 4): one without a main topic takes this record as it; one
  // about another record keeps its topic and is linked here as well. Its topic and links are read from the history at the
  // drop (the drag's copy may be stale), and each change is a compare-and-change on the topic (`ifTopicRecordId`), so a
  // topic another screen set meanwhile is never replaced: the record is linked instead.
  const topic = async (targetId: string, sessionId: string, title: string, dragged: string | undefined): Promise<void> => {
    const name = `「${title || '相談'}」`
    const patch = (changes: Parameters<typeof patchConsultation>[2]) => patchConsultation(companyId, sessionId, changes, ports.topics).catch(() => null)
    const gone = () => setNotice(targetId, { kind: 'error', text: '相談が見つかりませんでした。消されたかもしれません。' })
    const now = await consultationLinkState(companyId, sessionId, targetId, ports.topics)
    let before = now ? now.topic ?? undefined : dragged
    if (topicOnDrop(before, targetId) === 'same') { setNotice(targetId, { kind: 'done', text: `${name}はもうこの${targetWord}についての相談です`, undo: null }); return }
    if (!before) {
      const after = await patch({ topicRecordId: targetId, ifTopicRecordId: null })
      if (!after) { gone(); return }
      if (after.topicRecordId === targetId) {
        // Linked already (not as the topic): 取り消す puts that link back as it was, never takes it off.
        const keepLink = !!now?.linked
        setNotice(targetId, {
          kind: 'done', text: `${name}をこの${targetWord}についての相談にしました`,
          undo: async () => {
            const back = await patch({ topicRecordId: null, ifTopicRecordId: targetId, ...(keepLink ? { addLink: { kind: 'record' as const, id: targetId } } : {}) })
            setNotice(targetId, back && !back.topicRecordId ? { kind: 'done', text: '取り消しました', undo: null } : { kind: 'error', text: UNDO_TOPIC_CHANGED })
            onChanged?.()
          },
        })
        onChanged?.()
        return
      }
      // A topic was set meanwhile: linked here instead, below.
      before = after.topicRecordId
    }
    // Linked here already: said so, and nothing to undo (取り消す must never take off a link the member made before).
    if (now?.linked) {
      setNotice(targetId, { kind: 'done', text: `${name}はもうこの${targetWord}につながっています`, undo: null })
      return
    }
    const after = await patch({ addLink: { kind: 'record', id: targetId } })
    if (!after) { gone(); return }
    // The topic as the link was added; it became this record meanwhile (another screen) → no 取り消す: that would take the topic off.
    const topicThen = after.topicRecordId ?? null
    // The link this drop made (its time): 取り消す takes off that one only, never one another window linked again since.
    const madeAt = linkMadeAt(linksOf(after), { kind: 'record', id: targetId })
    setNotice(targetId, {
      kind: 'done', text: `${name}をこの${targetWord}にもつなぎました（主な話題はそのままです）`,
      undo: topicThen === targetId || !madeAt ? null : async () => {
        // Taken off only while the topic is still what it was; done only when the link is really gone.
        const back = await patch({ removeLink: { kind: 'record', id: targetId, at: madeAt }, ifTopicRecordId: topicThen })
        const failed = !back ? '相談が見つかりませんでした。消されたかもしれません。' : (back.topicRecordId ?? null) !== topicThen ? UNDO_TOPIC_CHANGED : linksTo(back, targetId) ? UNDO_LINKED_AGAIN : null
        setNotice(targetId, failed ? { kind: 'error', text: failed } : { kind: 'done', text: '取り消しました', undo: null })
        onChanged?.()
      },
    })
    onChanged?.()
  }

  /** Drop handler for `targetId`: true when it took the drop. */
  const drop = (targetId: string, e: Pick<DragEvent, 'dataTransfer'>): boolean => {
    const data = e.dataTransfer
    const record = draggedRecord(data)
    if (record) { void link(targetId, { kind: 'record', id: record.id }); return true }
    const consultation = draggedConsultation(data)
    if (consultation) { void topic(targetId, consultation.sessionId, consultation.title, consultation.topicRecordId); return true }
    // The first dragged path inside the company folder (one link per drop).
    const path = draggedFilePaths(data).map(p => companyPath(p, rootPath)).find((p): p is string => p !== null)
    if (path) { void link(targetId, localFiles ? { kind: 'path', path, local: true } : { kind: 'path', path }); return true }
    return false
  }

  return {
    notice: state?.notice ?? null,
    /** The record the notice is about (the one dropped on). */
    target: state?.target ?? null,
    busy, clear: () => setState(null),
    accepts: (e: Pick<DragEvent, 'dataTransfer'>) => isLinkableDrag(e.dataTransfer),
    drop,
  }
}
