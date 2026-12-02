// 「Google の許可が要ります」 (B3): a script hit the Google relay's refusal for a permission of the member's own
// (`[ACB_GOOGLE_GRANT:<service>]`). Offers Settings → Google where pressing ［許可する］ helps, else says who can; the words
// come from the member's relay view now (`googleGrantCardWords`), never from what was printed around the marker.
import { memo } from 'react'
import { GoogleLogo } from '@phosphor-icons/react'
import { googleGrantCardWords } from '../../../../shared/google'
import type { GoogleRelayService } from '../../../../../shared/core/google-relay'
import { runCommand, useCommandAvailable } from '../../../shared/commands/commands'
import { useAppStore } from '../../../stores/appStore'
import { useMyGoogleRelay } from '../hooks/useMyGoogleRelay'
import { PRIMARY_ACTION } from '../../../shared/ui/buttonStyles'

export const GoogleGrantNeededCard = memo(function GoogleGrantNeededCard({ service }: { service: GoogleRelayService }) {
  const companyId = useAppStore(s => s.currentCompany?.id)
  const { loadRef, relay } = useMyGoogleRelay(companyId)
  const canOpen = useCommandAvailable('settings.openGoogle')
  const words = googleGrantCardWords(relay ?? null, service)
  return (
    <div ref={loadRef} role="group" aria-label={words.title} className="my-2 rounded-card border border-amber-500/40 bg-amber-500/5 p-3">
      <div className="flex items-center gap-1.5 text-sm font-medium text-gray-900 dark:text-zinc-100">
        <GoogleLogo size={15} weight="bold" aria-hidden className="text-amber-500" />
        {words.title}
      </div>
      <p className="mt-1 text-xs text-gray-600 dark:text-zinc-300">{relay === undefined ? '設定を確かめています…' : words.text}</p>
      {relay !== undefined && words.offer && (canOpen
        ? (
          <button type="button" onClick={() => void runCommand('settings.openGoogle', {})}
            className={`mt-2 rounded-control px-3 py-1.5 text-xs ${PRIMARY_ACTION}`}>
            Google の設定を開く
          </button>
        )
        : <p className="mt-1 text-caption font-normal text-gray-500">メインの画面の「設定 → Google」から許可できます。</p>)}
    </div>
  )
})
