// 「許可が要ります」: a tool call was refused for a permission of the member's own (shared/consent-need.ts). The press opens the
// same consent the settings screen starts; afterwards ［もう一度頼む］ sends the request again as the member's own message.
// The app is not told whether they allowed it: if not, the call is refused again and a new card says so.
import { memo, useContext, useState } from 'react'
import type { ConsentNeed } from '../../../../shared/consent-need'
import { useAppStore } from '../../../stores/appStore'
import { Button, Callout } from '../../../shared/ui/primitives'
import { startConsent } from '../api/consent'
import { ReviewActionsContext } from '../review-context'

/** What ［許可したので、もう一度頼む］ says for the member. */
export const CONSENT_ASK_AGAIN = '許可したので、さっきの作業をもう一度してください。'

export const ConsentNeededCard = memo(function ConsentNeededCard({ provider, feature, reason }: ConsentNeed & { reason: string }) {
  const companyId = useAppStore(s => s.currentCompany?.id)
  const { say } = useContext(ReviewActionsContext)
  const [step, setStep] = useState<'offer' | 'opening' | 'opened' | 'asked'>('offer')
  const [error, setError] = useState<string | null>(null)

  const open = async () => {
    if (!companyId) return
    const back = step === 'opened' ? 'opened' : 'offer'
    setStep('opening')
    setError(null)
    const r = await startConsent(companyId, provider, feature)
    if (r.success) { setStep('opened'); return }
    setError(r.error)
    setStep(back)
  }

  return (
    <div role="group" aria-label="許可が要ります" className="my-2">
      <Callout tone="warning" title="許可が要ります">
        <p>{reason}</p>
        {step === 'opened' && <p role="status" className="mt-1">ブラウザで許可の画面を開きました。{say ? '許可し終えたら、下のボタンを押してください。' : '許可し終えたら、AI にもう一度頼んでください。'}</p>}
        {step === 'asked' && <p role="status" className="mt-1">AI にもう一度頼みました。</p>}
        {error && <p role="alert" className="mt-1 text-danger-text">{error}</p>}
        {step !== 'asked' && (
          <div className="mt-2 flex flex-wrap gap-2">
            {step === 'opened' && say
              ? <>
                  <Button size="sm" variant="primary" onClick={() => { setStep('asked'); say(CONSENT_ASK_AGAIN) }}>許可したので、もう一度頼む</Button>
                  <Button size="sm" variant="ghost" onClick={() => void open()}>許可の画面をもう一度開く</Button>
                </>
              : <Button size="sm" variant="primary" disabled={step === 'opening' || !companyId} onClick={() => void open()}>ブラウザで許可する</Button>}
          </div>
        )}
      </Callout>
    </div>
  )
})
