// ③ The small box after ［レビュー完了］ (とまり design §2-4 場面2, piece T13): 「AI に直してもらう」 or 「このまま（あとで）」.
// Nothing starts until the member presses; other people's comments go only after their own ［伝える］ press, as outside
// text. Shown only for a review main answered for (`reviewEnd.ts`: とまり shown). 「人に見てもらう…」 (stage 2, U5, N19): the
// members the server says could open the document, then the 「頼む案」 card (T8's) carrying it — created only on ［頼む］.
import { useState } from 'react'
import { Button, Callout } from '../../../shared/ui/primitives'
import { TOMARI_REVIEW_MAX_CHARS, tomariReviewWords } from '../../../../shared/tomari-review'
import type { TomariReviewResult } from '../../../../shared/tomari-review'
import { handTomariReview } from '../api'
import { closeReviewEnd, useReviewEnd, type ReviewEnd } from '../reviewEnd'
import { readDocumentOpeners, type DocumentOpeners } from '../api/showToPerson'
import { ShowToPerson } from './ShowToPerson'


export function TomariReviewChoice({ filePath }: { filePath: string }) {
  const end = useReviewEnd(filePath)
  // A new completion is a new box (its own steps).
  return end ? <ChoiceBox key={end.seq} end={end} /> : null
}

type Step = 'choose' | 'others' | 'sending' | 'later' | 'show' | { done: TomariReviewResult }

const FAILED: Record<Exclude<TomariReviewResult, { ok: true }>['reason'], string> = {
  'not-shown': 'いまは AI に渡せません。',
  'not-pressed': '押したことを確かめられませんでした。もう一度押してください。',
  'too-long': `コメントが長いため、まとめて渡せません（${TOMARI_REVIEW_MAX_CHARS.toLocaleString()}字まで）。相談を開いて頼んでください。`,
  refused: 'いまは渡せませんでした。少し待ってから、もう一度押してください。',
  failed: '伝えられませんでした。相談を開いて頼んでください。',
}

function doneWords(result: Extract<TomariReviewResult, { ok: true }>, title: string | null): string {
  if (result.to === 'consultation') {
    return `「${title || '資料を作った相談'}」に、コメントをあなたの言葉のまま渡しました。${result.waiting ? '相談が作業中なら、終わってから届きます。' : ''}進み具合は「頼んだこと」に出ます。`
  }
  return `とまりが新しい相談を始めて、コメントを渡しました。${result.waiting ? 'ほかの相談が終わってから始めます。' : ''}進み具合は「頼んだこと」に出ます。`
}

function ChoiceBox({ end }: { end: ReviewEnd }) {
  const [step, setStep] = useState<Step>('choose')
  const [openers, setOpeners] = useState<DocumentOpeners | null>(null)
  // 「人に見てもらう…」: who could open the document is asked at the press.
  const show = () => {
    setStep('show')
    setOpeners(null)
    void readDocumentOpeners(end.companyId, end.document, end.userId).then(setOpeners, () => setOpeners({ kind: 'failed' }))
  }
  const { own, others } = end.parts
  const close = () => closeReviewEnd(end.seq)

  /** The press: exactly the words shown — the member's comments, and the others' only when `withOthers`. */
  const send = async (withOthers: boolean) => {
    const words = tomariReviewWords(end.document, end.parts, withOthers)
    if (words.length > TOMARI_REVIEW_MAX_CHARS) { setStep({ done: { ok: false, reason: 'too-long' } }); return }
    setStep('sending')
    setStep({ done: await handTomariReview(end.companyId, end.target.conversationId, end.document, words) })
  }

  return (
    <section aria-label="レビューが終わりました" data-review-end className="mx-4 mt-2 rounded-card border border-[color:var(--color-border)] bg-surface-raised p-3 text-small text-text shadow-pop">
      <h3 className="mb-1 text-body font-strong">レビューが終わりました（あなたのコメント {own.length} 件）</h3>
      {step === 'choose' && <>
        <p className="mb-2 text-text-muted">このあと、どうしますか？ 何も選ばなければ、何も始まりません。</p>
        {own.length > 0 && (
          // What 「AI に直してもらう」 sends as the member's words: shown before the press.
          <ul data-review-own className="mb-2 max-h-40 overflow-auto rounded-control bg-surface-sunken px-2 py-1">
            {own.map((c, i) => <li key={i} className="text-caption">「{c.quote}」：{c.body}</li>)}
          </ul>
        )}
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="primary" onClick={() => (others.length > 0 ? setStep('others') : void send(false))}>AI に直してもらう</Button>
          <Button size="sm" onClick={show}>人に見てもらう…</Button>
          <Button size="sm" variant="ghost" onClick={() => setStep('later')}>このまま（あとで）</Button>
        </div>
        <p className="mt-2 text-caption text-text-subtle">
          {end.target.consultationTitle !== null
            ? `「AI に直してもらう」は、この資料を作った相談「${end.target.consultationTitle || '名前のない相談'}」に、あなたのコメントをそのまま渡します。相談が作業中なら、終わってから届きます。`
            : '「AI に直してもらう」は、とまりが新しい相談を始めて、あなたのコメントをそのまま渡します。'}
        </p>
      </>}
      {step === 'others' && <div className="space-y-1.5" data-review-others>
        <p className="text-text-muted">ほかの人のコメントと返信が {others.length} 件あります。いっしょに伝えるときは、あなたの頼みではなく「外から来た文」として渡します。</p>
        <ul className="max-h-40 overflow-auto rounded-control bg-surface-sunken px-2 py-1">
          {others.map((o, i) => <li key={i} className="text-caption">{o.who}さん{o.kind === 'reply' ? 'の返信' : ''}：{o.body}</li>)}
        </ul>
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="primary" onClick={() => void send(true)}>ほかの人のコメントも伝える</Button>
          {own.length > 0 && <Button size="sm" onClick={() => void send(false)}>あなたのコメントだけ渡す</Button>}
          <Button size="sm" variant="ghost" onClick={() => setStep('choose')}>戻る</Button>
        </div>
      </div>}
      {step === 'show' && <ShowToPerson end={end} openers={openers} back={() => setStep('choose')} />}
      {step === 'sending' && <p className="text-text-muted" aria-live="polite">渡しています…</p>}
      {step === 'later' && <p className="text-text-muted">何も始めていません。レビューは「レビュー履歴」に残っています。<button type="button" className="ml-1 text-link" onClick={close}>閉じる</button></p>}
      {typeof step === 'object' && (step.done.ok
        ? <p className="text-success-text" role="status">{doneWords(step.done, end.target.consultationTitle)}<button type="button" className="ml-1 text-link" onClick={close}>閉じる</button></p>
        : <Callout tone="warning" role="alert" action={<Button size="sm" variant="ghost" onClick={close}>閉じる</Button>}>{FAILED[step.done.reason]}</Callout>)}
    </section>
  )
}
