'use client'

// Replacing a company key's value (`PUT /broker/keys/:keyId/secret`): only the value changes; where it
// goes, who may use it and every connector using it stay. The new value is a password field, sent once.
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { BrokerKeySummary } from '@/lib/api'
import { checkBrokerSecret } from '@/lib/key-broker'

export function ReplaceForm({ k, busy, onSubmit, onCancel }: { k: BrokerKeySummary; busy: boolean; onSubmit: (secret: string) => void; onCancel: () => void }) {
  const [secret, setSecret] = useState('')
  const check = secret ? checkBrokerSecret(secret) : null
  const bad = check !== null && 'error' in check
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (secret && !bad) onSubmit(secret.trim())
      }}
    >
      <DialogHeader>
        <DialogTitle>「{k.displayName}」のキーを差し替え</DialogTitle>
        <DialogDescription>新しいキーを貼り付けます。今のキー（…{k.last4}）は上書きされます。宛先や使える人はそのままです。</DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor="replace-secret">新しいキー</Label>
        <Input id="replace-secret" type="password" autoComplete="off" spellCheck={false} value={secret} onChange={(e) => setSecret(e.target.value)} />
        {bad && <p className="text-body text-destructive" role="alert">キーは8文字以上、空白なしで貼り付けてください</p>}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          キャンセル
        </Button>
        <Button type="submit" disabled={busy || !secret || bad}>
          差し替える
        </Button>
      </DialogFooter>
    </form>
  )
}
