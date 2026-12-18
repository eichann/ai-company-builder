// ACB foundation: the 「AIへの相談」 group of a record's 「つながっているもの」, used by the records and
// tasks features' cards (the screen hands both the same consultations and 「相談する」).
import { ChatCircleDots, Plus } from '@phosphor-icons/react'
import { runCommand } from '../commands/commands'
import type { ReactNode } from 'react'
import type { LinkedGroupExtra, LinkedRow } from './LinkedColumn'

/** One consultation linked to the record (this PC's history); `main`: the record is its main topic (主な話題). */
export interface LinkedConsultation { sessionId: string; title: string; updatedAt: string; main?: boolean; /** Put away (「しまったもの」): opening it brings it back. */ archived?: boolean }

const NAME = 'AIへの相談'

/** A consultation's time as its lists show it (「12/1 09:08」; empty when unreadable). */
export function consultationWhen(at: string): string {
  const d = new Date(at)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** ［この件を相談する］'s words: with a consultation linked already it continues one (decision 8 of 2026-11-28). */
export function consultAboutLabel(linked: number): string {
  return linked > 0 ? 'この件を相談する・続きから' : 'この件を相談する'
}

/**
 * Which button was pressed: `start` = ［相談する］ (the latest about it, else a new one whose first message has the AI read
 * it, `chat.consultAbout`), `fresh` = ［＋新しい相談］ (a new one, the same first message), `ask` = ［この件を相談する］ (the
 * one linked to it, else a new one that waits for the member's words: nothing is sent, `chat.openAbout`).
 */
export type ConsultPress = 'start' | 'fresh' | 'ask'

/**
 * Its rows (each opens in the chat), the group's one button (owner 2026-11-02): with a
 * consultation about it already, its row opens it, so only ［＋新しい相談］ (`fresh`); with none,
 * ［相談する］ starts one — and ［この件を相談する］ beside the card's title (`ask`, UX stage 5 S7): the
 * consultation linked to this thing continues (its main topic first), else a new one waits for the member to write.
 */
export function consultationLinks(consultations: readonly LinkedConsultation[], onConsult?: (press: ConsultPress) => void, onDetach?: (sessionId: string) => void): { rows: LinkedRow[]; extra: LinkedGroupExtra | null; ask: ReactNode } {
  const rows: LinkedRow[] = consultations.map(c => ({
    key: `consultation:${c.sessionId}`, name: NAME, kind: 'consultation', label: c.title, sub: c.archived ? `しまったもの・${consultationWhen(c.updatedAt)}` : consultationWhen(c.updatedAt),
    onOpen: () => { void runCommand('chat.openConsultation', { sessionId: c.sessionId }).catch(() => {}) },
    // A task's consultation (owner decision 2026-11-03): taken off, it no longer links its new files here.
    // Only a main topic is taken off here; another link is not this card's topic to take off.
    ...(onDetach && c.main !== false ? { menu: [{ label: 'このやることから外す', hint: '相談は残ります。新しく作ったファイルも、もうつなぎません', onClick: () => onDetach(c.sessionId) }] } : {}),
  }))
  if (!onConsult) return { rows, extra: null, ask: null }
  return {
    rows,
    ask: (
      <button type="button" data-consult-about onClick={() => onConsult('ask')}
        title={rows.length > 0 ? 'この件につながっている相談の続きを、右に開きます' : 'この件について、新しく AI に相談します'}
        className="inline-flex shrink-0 items-center whitespace-nowrap gap-1 rounded-control border border-border-control bg-surface-raised px-2 py-0.5 text-small text-link hover:bg-selected-bg">
        <ChatCircleDots size={13} aria-hidden />{consultAboutLabel(rows.length)}
      </button>
    ),
    extra: {
      name: NAME, kind: 'consultation',
      action: (
        <div className="flex items-center gap-1 pt-0.5">
          {rows.length === 0
            ? <button type="button" onClick={() => onConsult('start')} title="AI に相談を始めます"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-small font-medium text-link hover:bg-selected-bg"><ChatCircleDots size={13} />相談する</button>
            : <button type="button" onClick={() => onConsult('fresh')} title="これまでの相談とは別に、新しく相談を始めます"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-small text-gray-500 hover:bg-gray-100 hover:text-link dark:text-zinc-400 dark:hover:bg-zinc-800"><Plus size={10} />新しい相談</button>}
        </div>
      ),
    },
  }
}
