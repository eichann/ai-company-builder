import { useState } from 'react'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { Button, Callout } from '../../../shared/ui/primitives'
import { onAppUpdateRequired, openDownload, type AppUpdateRequired } from '../api'

/**
 * 「アプリを新しくしてください」 (server.md "The minimum app version"): shown over every screen once the server refused
 * this build as older than its minimum. Drawn on top, never in place of the screen, so nothing open is unmounted —
 * an unsaved edit stays where it is.
 */
export function AppUpdateBanner() {
  const [required, setRequired] = useState<AppUpdateRequired | null>(null)
  useIpcEvent(onAppUpdateRequired, setRequired)
  if (!required) return null
  const { downloadUrl, minVersion } = required
  return (
    <div className="fixed inset-x-0 bottom-0 z-toast p-3" data-testid="app-update-banner">
      <Callout
        tone="warning"
        role="alert"
        className="mx-auto max-w-[var(--size-dialog-lg)] shadow-pop"
        title="アプリを新しくしてください"
        action={downloadUrl ? <Button variant="primary" onClick={() => void openDownload(downloadUrl)}>新しいアプリをダウンロード</Button> : undefined}
      >
        このアプリは古いため、サーバーが受け付けなくなりました{minVersion ? `（${minVersion} 以上が必要です）` : ''}。
        {downloadUrl ? '新しいアプリを入れ直すと、今までどおり使えます。' : '新しいアプリは管理者から受け取ってください。'}
        パソコンの中のファイルは消えません。
      </Callout>
    </div>
  )
}
