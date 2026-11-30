// ［完了］ of a review in the editor: complete it, and once it is saved — also by 「もう一度試す」 after a failed save — tell
// the screen (`reviewCompleted`, the review's one notice; files-and-editor.md "Document review").
import type { OpenDocumentReview, ReviewFrameSlot } from './reviewFrameSlot'

export function completeAndTell(frame: Pick<ReviewFrameSlot, 'reviewCompleted'>, filePath: string, review: Pick<OpenDocumentReview, 'activeReview' | 'reviews' | 'completeReview'>): Promise<boolean> {
  const reviews = review.reviews
  if (review.activeReview?.status !== 'in_progress') return Promise.resolve(false)
  return review.completeReview(saved => frame.reviewCompleted?.({ filePath, review: saved, reviews }))
}
