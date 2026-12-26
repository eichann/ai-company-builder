// A stand-in for the server's applications as far as a list needs them (its own rules are tested in the server): a row is
// drafted, registered on a card, pressed, let in, and its one permit asks for the very digest that was pressed.
import type { BrowserLinesAnswer } from '../electron/features/browser/lines-api'

interface Permit { application?: { id: string; page: number; part: string } }

export function createListServer(over: {
  log: string[]
  /** Added to the log's line when a row is let in. */
  onAdmit?: () => string
  register?: () => BrowserLinesAnswer | null
  admit?: (n: number) => BrowserLinesAnswer | null
  confirm?: () => BrowserLinesAnswer
  /** What the record says of every write, whatever this PC heard. */
  recorded?: string
  /** A server that does not say whether a refusal was looked at again. */
  older?: true
}) {
  const { log } = over
  const requests = new Map<string, { id: string; version: number; part: string; state: string; item: string; origin: string }>()
  const cards = new Map<string, Array<{ id: string; version: number }>>()
  const writes = new Map<string, { id: string; state: string; checked: boolean; confirmed: { answer: string } | null }>()
  let ids = 0
  let admits = 0
  const ok = (value: unknown): BrowserLinesAnswer => ({ kind: 'ok', value })
  const no = (code: string): BrowserLinesAnswer => ({ kind: 'refused', code, reason: null, retryAfterSec: null })
  return {
    requests,
    /** The run's own calls (frame-writes.ts). */
    frames: {
      async framePermit(_c: string, runId: string, b: Permit): Promise<BrowserLinesAnswer> {
        const r = requests.get(b.application?.id ?? '')
        log.push(`permit ${r?.item}`)
        if (!r || r.state !== 'sending' || r.part !== b.application?.part || b.application.page !== 1) return no('BROWSER_REQUEST_PART_MISMATCH')
        writes.set(runId, { id: r.id, state: 'permitted', checked: false, confirmed: null })
        return ok({ write: 1, frame: 1, permittedAt: new Date().toISOString(), validMs: 5000 })
      },
      async frameReport(_c: string, runId: string, b: { result: string; checked?: string }): Promise<BrowserLinesAnswer> {
        log.push(`report ${b.result}`)
        const w = writes.get(runId)!
        w.state = b.result
        w.checked = b.checked === 'unchanged'
        requests.get(w.id)!.state = b.result
        return ok({})
      },
    },
    /** The list's calls (list-work.ts). */
    requestsApi: {
      async requestDraft(_c: string, b: { origin: string; item: string; parts: string[]; payload: string }) {
        const key = `${b.origin}|${b.item}`
        const before = requests.get(key)
        log.push(`draft ${b.item}`)
        if (before && !['drafted', 'approved'].includes(before.state)) return no('BROWSER_REQUEST_SENT')
        const r = before ?? { id: key, version: 0, part: '', state: 'drafted', item: b.item, origin: b.origin }
        if (r.part !== b.parts[0]) Object.assign(r, { version: r.version + 1, part: b.parts[0], state: 'drafted' })
        requests.set(key, r)
        return ok({ id: r.id, version: r.version, state: r.state })
      },
      async requestPressRegister(_c: string, b: { requests: Array<{ id: string; version: number }>; list?: true }) {
        const refused = over.register?.()
        if (refused && b.list) return refused
        log.push(`card ${b.list ? 'list' : 'one'} ${b.requests.length}`)
        if (!b.requests.every(r => requests.get(r.id)?.state === 'drafted' && requests.get(r.id)?.version === r.version)) return no('BROWSER_REQUEST_NOT_DRAFTED')
        const token = `t${++ids}`
        cards.set(token, b.requests)
        return ok({ pressToken: token, expiresAt: new Date(Date.now() + 600_000).toISOString() })
      },
      async requestPress(_c: string, b: { pressToken: string }) {
        log.push('press')
        for (const r of cards.get(b.pressToken) ?? []) requests.get(r.id)!.state = 'approved'
        return ok({})
      },
      async requestAdmit(_c: string, _run: string, id: string) {
        const r = requests.get(id)!
        log.push(`admit ${r.item}${over.onAdmit?.() ?? ''}`)
        const other = over.admit?.(++admits)
        if (other) return other
        if (r.state !== 'approved') return no('BROWSER_REQUEST_NOT_PRESSED')
        r.state = 'sending'
        return ok({})
      },
      async frameGet(_c: string, runId: string) {
        const w = writes.get(runId)
        const state = over.recorded ?? w?.state
        return ok({ writes: w ? [{ write: 1, state, confirmed: w.confirmed, ...(state === 'refused' && !over.older ? { checked: w.checked } : {}) }] : [] })
      },
      async frameConfirm(_c: string, runId: string, b: { write: number; answer: string }) {
        log.push(`confirm ${b.answer}`)
        const w = writes.get(runId)
        if (!w || (w.state !== 'unknown' && !(w.state === 'refused' && !w.checked))) return no('BROWSER_FRAME_NOT_UNKNOWN')
        const other = over.confirm?.()
        if (other?.kind === 'refused') return other
        w.confirmed = { answer: b.answer }
        // Kept, though the app may not hear of it.
        return other ?? ok({})
      },
    },
  }
}
