// ACB foundation: the 「AIへの相談」 group of a record's 「つながっているもの」, used by the records and
// tasks features' cards (the screen hands both the same consultations and 「相談する」).
import { ChatCircleDots, Plus } from '@phosphor-icons/react'
import { runCommand } from '../commands/commands'
import type { LinkedGroupExtra, LinkedRow } from './LinkedColumn'

/** One consultation linked to the record (this PC's history); `main`: the record is its main topic (主な話題). */
export interface LinkedConsultation { sessionId: string; title: string; updatedAt: string; main?: boolean }

const NAME = 'AIへの相談'

function when(at: string): string {
  const d = new Date(at)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/**
 * Its rows (each opens in the chat) and the group's one button (owner 2026-11-02): with a
 * consultation about it already, its row opens it, so only ［＋新しい相談］ (`fresh`); with none,
 * ［相談する］ starts one.
 */
export function consultationLinks(consultations: readonly LinkedConsultation[], onConsult?: (fresh: boolean) => void, onDetach?: (sessionId: string) => void): { rows: LinkedRow[]; extra: LinkedGroupExtra | null } {
  const rows: LinkedRow[] = consultations.map(c => ({
    key: `consultation:${c.sessionId}`, name: NAME, kind: 'consultation', label: c.title, sub: when(c.updatedAt),
    onOpen: () => { void runCommand('chat.openConsultation', { sessionId: c.sessionId }).catch(() => {}) },
    // A task's consultation (owner decision 2026-11-03): taken off, it no longer links its new files here.
    // Only a main topic is taken off here; another link is not this card's topic to take off.
    ...(onDetach && c.main !== false ? { menu: [{ label: 'このやることから外す', hint: '相談は残ります。新しく作ったファイルも、もうつなぎません', onClick: () => onDetach(c.sessionId) }] } : {}),
  }))
  if (!onConsult) return { rows, extra: null }
  return {
    rows,
    extra: {
      name: NAME, kind: 'consultation',
      action: (
        <div className="flex items-center gap-1 pt-0.5">
          {rows.length === 0
            ? <button type="button" onClick={() => onConsult(false)} title="AI に相談を始めます"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-small font-medium text-link hover:bg-selected-bg"><ChatCircleDots size={13} />相談する</button>
            : <button type="button" onClick={() => onConsult(true)} title="これまでの相談とは別に、新しく相談を始めます"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-small text-gray-500 hover:bg-gray-100 hover:text-link dark:text-zinc-400 dark:hover:bg-zinc-800"><Plus size={10} />新しい相談</button>}
        </div>
      ),
    },
  }
}
