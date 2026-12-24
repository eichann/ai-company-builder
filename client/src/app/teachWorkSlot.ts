import { createElement, lazy, Suspense } from 'react'
import { hasFullAccessIn } from '../features/inbox/api'
import type { EmptyConversationSlot } from '../features/chat/components/ChatConversation'

const TeachWorkStart = lazy(() => import('../features/browser-show/TeachWorkStart').then(m => ({ default: m.TeachWorkStart })))

/** Under an empty consultation's hint: the way in to teaching the AI a job (features/browser-show). */
export const renderTeachWorkStart: EmptyConversationSlot = ({ companyId, fill }) =>
  createElement(Suspense, { fallback: null }, createElement(TeachWorkStart, { key: companyId, companyId, fill, hasFullAccess: hasFullAccessIn }))
