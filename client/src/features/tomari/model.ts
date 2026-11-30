// とまり's conversation screen (piece T10), pure: the words of 「ここで覚え直しました」 and of 「とまりが覚えていること」.
import type { ConsultationTopic } from '../../../shared/consultation-topics'
import type { TomariScreenView } from '../../../shared/tomari-screen'

export const TOMARI_EMPTY_HINT = 'ちょっと聞きたいこと、頼みたいことを書いてください。とまりは前の話を覚えています。'
export const TOMARI_PLACEHOLDER = 'とまりに話しかける（⌘Enter で送る）'
export const TOMARI_ROW_LINE = 'いつもここにいます・閉じたり消したりできません'
export const TOMARI_STRIP_LINE = 'あなたの とまり（このパソコンの中だけ）'
export const TOMARI_MEMORY_TITLE = 'とまりが覚えていること'

const at = (ms: number) => {
  const d = new Date(ms)
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 「ここで覚え直しました」 after the member's message of each re-summary ('' = before the first message); one per place. */
export function compactionLines(view: Pick<TomariScreenView, 'compactions'> | null): ReadonlyMap<string, string> {
  const lines = new Map<string, string>()
  for (const c of view?.compactions ?? []) lines.set(c.afterMessageId ?? '', `ここで覚え直しました（${at(c.at)}）`)
  return lines
}

export interface MemoRow {
  id: string
  text: string
  /** Its records as the member reads them now (titles read again, never kept by とまり). */
  records: Array<{ id: string; title: string }>
}

/**
 * The memo as shown: each line with the titles of its records the member can read now; records no longer readable are
 * only counted (「見られなくなった記録が N 件」, never a title). `titles` undefined = not read yet (nothing counted).
 */
export function memoRows(view: Pick<TomariScreenView, 'memo'> | null, titles: Record<string, ConsultationTopic | null> | undefined): { rows: MemoRow[]; unreadable: number } {
  let unreadable = 0
  const seen = new Set<string>()
  const rows = (view?.memo ?? []).map(line => ({
    id: line.id,
    text: line.text,
    records: line.recordIds.flatMap(id => {
      const topic = titles?.[id]
      const look = topic?.own ?? topic?.bundle ?? null
      if (titles && id in titles && !look && !seen.has(id)) { seen.add(id); unreadable++ }
      return look ? [{ id, title: look.title }] : []
    }),
  }))
  return { rows, unreadable }
}

/** Every record id the memo names (to read their titles once). */
export const memoRecordIds = (view: Pick<TomariScreenView, 'memo'> | null): string[] => [...new Set((view?.memo ?? []).flatMap(l => l.recordIds))]
