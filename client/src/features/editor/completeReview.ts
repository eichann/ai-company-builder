// ［完了］ of a review in the editor: complete it, and once it is saved tell the screen (`reviewCompleted`, the review's
// one notice; files-and-editor.md "Document review"). Nothing is told when completing failed or nothing was in progress.
import type { OpenDocumentReview, ReviewFrameSlot } from './reviewFrameSlot'

export async function completeAndTell(frame: Pick<ReviewFrameSlot, 'reviewCompleted'>, filePath: string, review: Pick<OpenDocumentReview, 'activeReview' | 'reviews' | 'completeReview'>): Promise<void> {
  const mine = review.activeReview
  const reviews = review.reviews
  if (!mine || mine.status !== 'in_progress' || !(await review.completeReview())) return
  frame.reviewCompleted?.({ filePath, review: { ...mine, status: 'completed' }, reviews })
}
