import { useState } from 'react'
import { MagnifyingGlass, X } from '@phosphor-icons/react'
import { meetingBundleWords, type BundleChoice } from '../../../../shared/tasks'
import { bundleSections, foundByNameHint } from '../bundleChoices'
import { useBundleChoices, useBundleSearch, useLikelyBundles } from '../hooks/useBundleChoices'
import { Dialog } from '../../../shared/ui/Dialog'

interface Props {
  companyId: string
  meetingId: string
  meetingTitle: string
  /** The department's kind's name (「案件」「プロジェクト」): the screen never says 「まとまり」. */
  word: string
  /** null = linked; else the reason in words. */
  onChoose: (bundle: BundleChoice) => Promise<string | null>
  /** 「〇〇はない（社内の会議など）」: null = done; else the reason in words. Absent: not offered. */
  onNoBundle?: () => Promise<string | null>
  onClose: () => void
}

/** 「どの〇〇の会議ですか？」 from 「あなたの番」: the unfinished bundles the member reads, the likely ones first. Nothing goes outside. */
export function BundleChooser({ companyId, meetingId, meetingTitle, word, onChoose, onNoBundle, onClose }: Props) {
  const read = useBundleChoices(companyId)
  const likely = useLikelyBundles(companyId, meetingId)
  // Both lists at once: one coming in above the other would move a row under a press.
  const choices = likely ? read : null
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const words = meetingBundleWords(word)
  const search = useBundleSearch(companyId, [q])
  const sections = choices?.success ? bundleSections(choices.bundles, likely ?? [], q, search.bundles, word) : []
  const none = sections.every(s => s.bundles.length === 0)
  const hint = foundByNameHint(choices, q, sections[0]?.heading != null)
  const choose = async (b: BundleChoice | null) => {
    setBusy(true)
    setError(null)
    const failure = b ? await onChoose(b) : await onNoBundle?.() ?? null
    setBusy(false)
    if (failure) setError(failure)
    else onClose()
  }
  return (
    <Dialog onClose={onClose} label={words.question} size="sm" padded={false} className="overflow-hidden">
        <div className="flex items-center gap-2 px-3 pb-1 pt-2.5 text-small">
          <span className="min-w-0 flex-1 truncate font-semibold">「{meetingTitle}」は{words.question}</span>
          <button type="button" onClick={onClose} aria-label="閉じる" className="rounded-small p-0.5 hover:bg-gray-100 dark:hover:bg-zinc-700"><X size={12} /></button>
        </div>
        <div className="flex items-center gap-1.5 border-b border-gray-100 px-3 py-1.5 dark:border-zinc-700">
          <MagnifyingGlass size={12} className="text-gray-400" />
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} aria-label={`${word}を探す`} placeholder="名前で探す" className="flex-1 bg-transparent text-small outline-none" />
        </div>
        <ul className="max-h-[280px] overflow-y-auto p-1">
          {choices === null && <li className="px-2 py-2 text-small text-gray-400">読み込んでいます</li>}
          {choices && !choices.success && <li role="alert" className="px-2 py-2 text-small text-gray-500">{choices.error}</li>}
          {choices?.success && none && !hint && <li role={search.failed ? 'alert' : undefined} className="px-2 py-2 text-small text-text-muted">{search.searching ? '探しています' : search.failed ?? '見つかりません。'}</li>}
          {sections.flatMap(s => [
            ...(s.heading ? [<li key={s.heading} className="px-2 pb-0.5 pt-1.5 text-caption text-text-muted">{s.heading}</li>] : []),
            ...s.bundles.map(b => (
            <li key={b.id}>
              <button type="button" disabled={busy} onClick={() => void choose(b)} className="w-full rounded-md px-2 py-1 text-left hover:bg-gray-100 disabled:opacity-50 dark:hover:bg-zinc-700">
                <span className="block truncate text-small">{b.title}</span>
                <span className="block text-caption font-normal text-gray-500">{b.typeLabel}</span>
              </button>
            </li>
            )),
          ])}
          {hint && <li className="px-2 py-2 text-small text-text-muted">{hint}</li>}
        </ul>
        {onNoBundle && (
          <button type="button" disabled={busy} onClick={() => void choose(null)}
            className="w-full border-t border-gray-100 px-3 py-1.5 text-left text-small text-gray-600 hover:bg-gray-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-700">
            {words.noneLong}
          </button>
        )}
        {error && <p role="alert" className="border-t border-gray-100 px-3 py-1.5 text-small text-red-600 dark:border-zinc-700 dark:text-red-400">{error}</p>}
        <p className="border-t border-gray-100 px-3 py-1.5 text-caption font-normal text-gray-500 dark:border-zinc-700">選ぶと、この会議がその{word}につながります。外のサービス（HubSpot など）には書きません。</p>
    </Dialog>
  )
}
