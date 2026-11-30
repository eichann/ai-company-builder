// ③ The choice after ［レビュー完了］ (piece T13, client/shared/tomari-review.ts): the one review just completed and what
// main answered for it. A small store fed by the editor's notice (`reviewEnded`, an event, so no effect loads it) and
// read by the choice (`useReviewEnd`). Only one at a time: a newer completion replaces it; a closed choice clears it.
// Main answers nothing while とまり is hidden (T10's gate): then nothing is kept and the review ends as it always did.
import { useSyncExternalStore } from 'react'
import { useAppStore } from '../../stores/appStore'
import { tomariReviewParts, type TomariReviewLike, type TomariReviewParts, type TomariReviewTarget } from '../../../shared/tomari-review'
import { getTomariReviewTarget, type TomariReviewPort } from './api'

export interface ReviewEnd {
  seq: number
  filePath: string
  companyId: string
  /** The document's company path (what main and the AI are told). */
  document: string
  parts: TomariReviewParts
  target: TomariReviewTarget
}

let current: ReviewEnd | null = null
let seq = 0
const listeners = new Set<() => void>()
const set = (next: ReviewEnd | null) => { current = next; for (const l of listeners) l() }

/** The company path of a file in the company folder, or null (outside it: nothing is offered). */
export function companyPathOf(filePath: string, rootPath: string | null | undefined): string | null {
  if (!rootPath) return null
  const root = rootPath.replace(/\/+$/, '')
  return filePath.startsWith(`${root}/`) && filePath.length > root.length + 1 ? filePath.slice(root.length + 1) : null
}

/** The editor's notice: the member's review of `filePath` was just completed. Asks main (the gate) and keeps the answer. */
export async function reviewEnded(done: { filePath: string; review: TomariReviewLike; reviews: readonly TomariReviewLike[] }, port?: Pick<TomariReviewPort, 'getTomariReviewTarget'>): Promise<void> {
  const mine = ++seq
  set(null)
  const company = useAppStore.getState().currentCompany
  const document = company ? companyPathOf(done.filePath, company.rootPath) : null
  if (!company || !document) return
  const parts = tomariReviewParts(done.review, done.reviews)
  if (parts.own.length === 0 && parts.others.length === 0) return
  const target = await getTomariReviewTarget(company.id, document, port as TomariReviewPort | undefined)
  // A newer completion, or another company meanwhile: this answer is nobody's now.
  if (mine !== seq || !target || useAppStore.getState().currentCompany?.id !== company.id) return
  set({ seq: mine, filePath: done.filePath, companyId: company.id, document, parts, target })
}

/** The choice is closed (or done with): nothing is shown for it again. */
export function closeReviewEnd(which: number): void {
  if (current?.seq === which) set(null)
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

/** The review just completed for this file, while its choice is open (null otherwise). */
export function useReviewEnd(filePath: string): ReviewEnd | null {
  return useSyncExternalStore(subscribe, () => (current?.filePath === filePath ? current : null))
}
