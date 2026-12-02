// 「Google の許可が要ります」 (B3): a script hit the Google relay's refusal for a permission of the member's own
// (`[ACB_GOOGLE_GRANT:<service>]`). Offers Settings → Google where pressing ［許可する］ helps, else says who can; the words
// come from the member's relay view now (`googleGrantCardWords`), never from what was printed around the marker.
import { memo } from 'react'
import { googleGrantCardWords } from '../../../../shared/google'
import type { GoogleRelayService } from '../../../../../shared/core/google-relay'
import { runCommand, useCommandAvailable } from '../../../shared/commands/commands'
import { useAppStore } from '../../../stores/appStore'
import { useMyGoogleRelay } from '../hooks/useMyGoogleRelay'
import { Button, Callout } from '../../../shared/ui/primitives'

export const GoogleGrantNeededCard = memo(function GoogleGrantNeededCard({ service }: { service: GoogleRelayService }) {
  const companyId = useAppStore(s => s.currentCompany?.id)
  const { loadRef, relay } = useMyGoogleRelay(companyId)
  const canOpen = useCommandAvailable('settings.openGoogle')
  const words = googleGrantCardWords(relay ?? null, service)
  return (
    <div ref={loadRef} role="group" aria-label={words.title} className="my-2">
      <Callout tone="warning" title={words.title}>
        <p>{relay === undefined ? '設定を確かめています…' : words.text}</p>
        {relay !== undefined && words.offer && (canOpen
          ? <Button size="sm" variant="primary" className="mt-2" onClick={() => void runCommand('settings.openGoogle', {})}>Google の設定を開く</Button>
          : <p className="mt-1 text-text-muted">メインの画面の「設定 → Google」から許可できます。</p>)}
      </Callout>
    </div>
  )
})
