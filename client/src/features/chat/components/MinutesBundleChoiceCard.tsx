import { memo, useState } from 'react'
import { Briefcase, CheckCircle } from '@phosphor-icons/react'
import { bundleChoiceKind, meetingLinkSentence, openBundlesForCard, type MinutesBundleChoiceCard as Card } from '../../../../shared/minutes-app'
import { meetingBundleWords } from '../../../../shared/tasks'
import { bundleWords } from '../../../../shared/thing-words'
import { Button } from '../../../shared/ui/primitives'
import { declineMinutesBundle, linkMinutesBundle } from '../api'
import { useOpenBundles } from '../hooks/useOpenBundles'

type Choice = { id: string; title: string; typeLabel?: string }

/**
 * 「どの〇〇の会議ですか？」 (design §1-8): minutes read with no bundle (a 案件, a 企画…) linked and not
 * exactly one candidate. The person chooses among the server's candidates — or, when it found none, among
 * their own open 案件・プロジェクト (`bundleChoiceKind`, the rule the AI is told by too). The app links it with
 * their session; nothing is written to the outside system. 〇〇 is the kinds shown (never 「まとまり」).
 */
export const MinutesBundleChoiceCard = memo(function MinutesBundleChoiceCard({ card }: { card: Card }) {
  const kind = bundleChoiceKind(card)
  const [chosen, setChosen] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [declined, setDeclined] = useState(false)
  const open = useOpenBundles(card.companyId, kind === 'open-bundles' && done === null && !declined)
  const listed = open?.success ? openBundlesForCard(open.bundles) : null
  const choices: Choice[] = kind === 'candidates' ? card.candidates : (listed?.shown ?? [])
  const word = kind === 'candidates' ? bundleWords(card.candidates.map(c => c.typeLabel), '案件・プロジェクト') : '案件・プロジェクト'
  const words = meetingBundleWords(word)

  // 「まとまりはない（社内の会議など）」: never asked again for this meeting (no AI turn follows).
  const decline = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await declineMinutesBundle(card.companyId, card.minutesId)
      if (result.success) setDeclined(true)
      else setError(result.error)
    } finally {
      setBusy(false)
    }
  }

  const choose = async () => {
    if (!chosen || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await linkMinutesBundle(card.companyId, card.minutesId, chosen)
      if (result.success) setDone(choices.find(c => c.id === chosen)?.title ?? '')
      else setError(result.error)
    } finally {
      setBusy(false)
    }
  }

  const noCandidateLine = kind === 'candidates' ? null
    : open === null ? `候補が見つかりませんでした。あなたが見られる進行中の${word}を読み込んでいます…`
      : !open.success ? `候補が見つかりませんでした。どの${word}の会議か、名前を AI に伝えてください（${word}の一覧は読み込めませんでした）。`
        : choices.length === 0 ? `候補が見つかりませんでした。どの${word}の会議か、名前を AI に伝えてください。`
          : `候補が見つかりませんでした。下から選ぶか、${word}の名前を AI に伝えてください。`

  return (
    <div role="group" aria-label={words.question} className="my-2 rounded-card border border-sky-500/40 bg-sky-500/5 p-3">
      <div className="flex items-center gap-1.5 text-sm font-medium text-gray-900 dark:text-zinc-100">
        <Briefcase size={15} weight="bold" aria-hidden className="text-sky-600" />
        {words.question}
      </div>
      <p className="mt-1 text-small font-normal text-text-muted">「{card.meetingTitle}」の議事録です。選ぶまで、外のシステム（HubSpot など）には何も書きません。</p>
      {declined ? (
        <p role="status" className="mt-2 flex items-center gap-1 text-small font-normal text-success-text">
          <CheckCircle size={13} weight="bold" aria-hidden />{words.none}会議として残しました。もう聞きません。
        </p>
      ) : done !== null ? (
        <p role="status" className="mt-2 flex items-center gap-1 text-small font-normal text-success-text">
          <CheckCircle size={13} weight="bold" aria-hidden />「{done}」につなぎました。続きは AI に話しかけてください。
        </p>
      ) : (
        <>
          {noCandidateLine && <p className="mt-2 text-small font-normal text-text">{noCandidateLine}</p>}
          {choices.length > 0 && (
            <ul className="mt-2 space-y-1">
              {choices.map(c => (
                <li key={c.id}>
                  <label className="flex cursor-pointer items-center gap-2 text-small font-normal text-text">
                    <input type="radio" name={`minutes-deal-${card.id}`} value={c.id} checked={chosen === c.id} onChange={() => setChosen(c.id)} disabled={busy} />
                    {c.title}{c.typeLabel ? <span className="text-text-muted">（{c.typeLabel}）</span> : null}
                  </label>
                </li>
              ))}
            </ul>
          )}
          {listed?.more && <p className="mt-1 text-small font-normal text-text-muted">ほかにもあります。見つからなければ、名前を AI に伝えてください。</p>}
          {choices.length > 0 && <p className="mt-2 text-small font-normal text-text-muted">{meetingLinkSentence(word, null)}</p>}
          {error && <p role="alert" className="mt-2 text-small font-normal text-danger-text">{error}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            {choices.length > 0 && (
              <Button size="sm" disabled={!chosen || busy} onClick={() => void choose()}>{busy ? 'つないでいます…' : 'これにする'}</Button>
            )}
            <Button size="sm" variant={choices.length > 0 ? 'ghost' : 'secondary'} disabled={busy} onClick={() => void decline()}>{words.noneLong}</Button>
          </div>
        </>
      )}
    </div>
  )
}, (prev, next) => prev.card.id === next.card.id)
