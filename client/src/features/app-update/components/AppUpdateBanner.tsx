import { useState } from 'react'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { Button, Callout } from '../../../shared/ui/primitives'
import { onAppUpdateRequired, openDownload, type AppUpdateRequired } from '../api'

/**
 * 「アプリを新しくしてください」 (server.md "The minimum app version"): shown over every screen once the server refused
 * this build as older than its minimum. Drawn on top, never in place of the screen, so nothing open is unmounted —
 * an unsaved edit stays where it is — and foldable to a small button, so it never hides a control the member needs
 * (「自分の版を保存」 at the bottom of a comparison).
 */
export function AppUpdateBanner() {
  const [required, setRequired] = useState<AppUpdateRequired | null>(null)
  const [folded, setFolded] = useState(false)
  useIpcEvent(onAppUpdateRequired, setRequired)
  if (!required) return null
  const { downloadUrl, minVersion } = required
  if (folded) {
    return (
      // Bottom left, away from the chat's send button; only the button itself takes clicks.
      <div className="pointer-events-none fixed bottom-0 left-0 z-toast p-3" data-testid="app-update-banner">
        <Button variant="primary" size="sm" className="pointer-events-auto" onClick={() => setFolded(false)}>アプリを新しくしてください</Button>
      </div>
    )
  }
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-toast p-3" data-testid="app-update-banner">
      <Callout
        tone="warning"
        role="alert"
        className="pointer-events-auto mx-auto max-w-[var(--size-dialog-lg)] shadow-pop"
        title="アプリを新しくしてください"
        action={
          <div className="flex gap-2">
            {downloadUrl ? <Button variant="primary" onClick={() => void openDownload(downloadUrl)}>新しいアプリをダウンロード</Button> : null}
            <Button variant="ghost" onClick={() => setFolded(true)}>小さくする</Button>
          </div>
        }
      >
        このアプリは古いため、サーバーが受け付けなくなりました{minVersion ? `（${minVersion} 以上が必要です）` : ''}。
        {downloadUrl ? '新しいアプリを入れ直すと、今までどおり使えます。' : '新しいアプリは管理者から受け取ってください。'}
        パソコンの中のファイルは消えません。
      </Callout>
    </div>
  )
}
