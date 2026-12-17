import type { EffectiveSummary } from './api'

export const SUMMARY_LABELS: Record<EffectiveSummary, string> = {
  'everyone-rw': '全員が閲覧・編集できます',
  'everyone-r': '全員が閲覧できます（編集は一部の人だけ）',
  restricted: '一部の人だけがアクセスできます',
}
