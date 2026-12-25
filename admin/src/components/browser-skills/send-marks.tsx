'use client'

import { useState } from 'react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  SEND_IN_HOUSE, SEND_MARKED, SEND_MARK_BUTTON, SEND_UNDO_LABEL, SEND_UNDO_PLACEHOLDER, SEND_UNMARKED, SEND_UNMARK_BUTTON, SENDS_NOTE, SENDS_TITLE, sendMarkedBy,
} from '@/lib/agent-browser-skills'
import { browserSkillsApi, type BrowserSkillView } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { formatDateTime } from '@/lib/format'

/** Which of a Skill's writes a person sends may go as a list by one press, and where such a send is taken back. */
export function SendMarks({ companyId, skill, onChanged }: { companyId: string; skill: BrowserSkillView; onChanged: () => void }) {
  const [asking, setAsking] = useState<number | null>(null)
  const [undo, setUndo] = useState('')
  const [inHouse, setInHouse] = useState(false)
  const [busy, setBusy] = useState(false)
  const sends = skill.sends ?? []
  if (sends.length === 0) return null

  const save = async (write: number, undoWords: string | null) => {
    setBusy(true)
    try {
      await browserSkillsApi.mark(companyId, { skill: skill.path, declarationHash: skill.declarationHash, write, ...(undoWords === null ? { undoWords } : { undoWords, inHouse: true }) })
      toast.success(undoWords === null ? '1件ずつに戻しました' : 'まとめて押せるようにしました')
      setAsking(null)
      setUndo('')
    } catch (err) {
      toast.error('変えられませんでした', { description: describeError(err) })
    } finally {
      setBusy(false)
      onChanged()
    }
  }

  return (
    <div data-send-marks>
      <p className="text-small font-semibold">{SENDS_TITLE}</p>
      <p className="text-small text-muted-foreground">{SENDS_NOTE}</p>
      <ul aria-label={SENDS_TITLE} className="mt-1 space-y-2 text-small">
        {sends.map((s) => (
          <li key={s.write} data-send={s.write} className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 break-all">{s.line}</span>
              <Badge variant={s.mark ? 'success' : 'info'}>{s.mark ? SEND_MARKED : SEND_UNMARKED}</Badge>
              {s.mark
                ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void save(s.write, null)}>{SEND_UNMARK_BUTTON}</Button>
                : asking !== s.write && <Button size="sm" variant="outline" disabled={busy} onClick={() => { setAsking(s.write); setUndo(''); setInHouse(false) }}>{SEND_MARK_BUTTON}</Button>}
            </div>
            {s.mark && <p className="text-muted-foreground">{sendMarkedBy(s.mark.byName, formatDateTime(s.mark.at), s.mark.undoWords)}</p>}
            {!s.mark && asking === s.write && (
              <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (undo.trim() !== '' && inHouse) void save(s.write, undo.trim()) }}>
                <label className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  {SEND_UNDO_LABEL}
                  <Input value={undo} maxLength={200} placeholder={SEND_UNDO_PLACEHOLDER} onChange={(e) => setUndo(e.target.value)} className="min-w-0 flex-1" />
                </label>
                <label className="flex basis-full items-center gap-2">
                  <input type="checkbox" checked={inHouse} onChange={(e) => setInHouse(e.target.checked)} />
                  {SEND_IN_HOUSE}
                </label>
                <Button size="sm" type="submit" disabled={busy || undo.trim() === '' || !inHouse}>{SEND_MARK_BUTTON}</Button>
                <Button size="sm" type="button" variant="outline" disabled={busy} onClick={() => setAsking(null)}>やめる</Button>
              </form>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
