'use client'

// The endpoint's secret, shown this once (webhooks.md): ACB keeps it only sealed, so it cannot be shown again. The admin
// copies it into the outside service; closing this forgets it.
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'

export function SecretOnce({ url, secret, onDone }: { url: string; secret: string; onDone: () => void }) {
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(`${what}をコピーしました`)
    } catch {
      toast.error('コピーできませんでした。選んでコピーしてください')
    }
  }
  return (
    <Callout variant="warning" title="この秘密は今だけ表示します" role="alert">
      <div className="space-y-2">
        <p>外のサービスの設定に、受け口の URL と秘密を入れてください。この画面を閉じると、秘密はもう表示できません（作り直しはできます）。</p>
        <div className="space-y-1">
          <div className="text-small">受け口の URL</div>
          <div className="flex items-center gap-2">
            <code className="break-all font-mono text-small">{url}</code>
            <Button size="sm" variant="outline" onClick={() => void copy(url, 'URL')}>コピー</Button>
          </div>
        </div>
        <div className="space-y-1">
          <div className="text-small">秘密</div>
          <div className="flex items-center gap-2">
            <code className="break-all font-mono text-small" data-testid="webhook-secret">{secret}</code>
            <Button size="sm" variant="outline" onClick={() => void copy(secret, '秘密')}>コピー</Button>
          </div>
        </div>
        <Button size="sm" onClick={onDone}>入れました（閉じる）</Button>
      </div>
    </Callout>
  )
}
