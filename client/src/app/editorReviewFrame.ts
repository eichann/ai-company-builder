// The review around a document in the editor, composed by the screen (files-and-editor.md "The review
// frame"): its state and its banners, history, side panel and snapshot diff are doc-review's own, as
// they are, so the editor imports no other feature's parts. After a completed review, とまり's choice (③) is composed here too.
import { createElement, lazy, Suspense } from 'react'
import { useMarkdownReview } from '../features/doc-review/hooks/useMarkdownReview'
import { ReviewBanner } from '../features/doc-review/components/ReviewBanner'
import { ReviewSaveError } from '../features/doc-review/components/ReviewSaveError'
import { CompletedReviewBanner } from '../features/doc-review/components/CompletedReviewBanner'
import { ReviewHistoryDropdown } from '../features/doc-review/components/ReviewHistoryDropdown'
import { ReviewSidePanel } from '../features/doc-review/components/ReviewSidePanel'
import { MarkdownDiffView } from '../features/doc-review/components/MarkdownDiffView'
import type { ReviewFrameSlot } from '../features/editor/reviewFrameSlot'
import { reviewEnded } from '../features/tomari/reviewEnd'

// The box after ［レビュー完了］ (とまり T13, U5) loads with its first use: it is not needed at start (scripts/check-bundle-size.mjs).
const TomariReviewChoice = lazy(() => import('../features/tomari/components/TomariReviewChoice').then(m => ({ default: m.TomariReviewChoice })))

export const EDITOR_REVIEW_FRAME: ReviewFrameSlot = {
  useReview: useMarkdownReview,
  saveError: props => createElement(ReviewSaveError, props),
  banner: props => createElement(ReviewBanner, props),
  completedBanner: props => createElement(CompletedReviewBanner, props),
  history: props => createElement(ReviewHistoryDropdown, props),
  sidePanel: props => createElement(ReviewSidePanel, props),
  diff: props => createElement(MarkdownDiffView, props),
  // とまり's ③ (T13): after ［レビュー完了］, 「AI に直してもらう／このまま」 — only where main says とまり is shown.
  reviewCompleted: done => { void reviewEnded(done) },
  completedChoice: props => createElement(Suspense, { fallback: null }, createElement(TomariReviewChoice, props)),
}
