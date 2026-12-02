// What a reply says the member must set up before the AI can go on: the key broker's relay ends a "no key" answer with
// `[ACB_NO_KEY:<service>]` (shared/core/key-broker.ts `brokerNoKeyMessage`), the Google relay a missing permission of the
// member's own with `[ACB_GOOGLE_GRANT:<service>]` (shared/core/google-relay.ts `googleGrantMessage`), and a tool's output or
// the AI's text carries it. Only the name inside the marker is taken from what was printed — never anything around it.
import { findBrokerNoKeyServices } from '../../../../shared/core/key-broker'
import { findGoogleGrantServices, type GoogleRelayService } from '../../../../shared/core/google-relay'

/** At most this much of one part is searched (the marker sits in a short error answer). */
const PART_LIMIT = 256 * 1024

type Part = { type: string; text?: unknown; output?: unknown; errorText?: unknown }

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  try { return JSON.stringify(value) } catch { return '' }
}

/** The names one marker kind gives in a message's tool outputs and the AI's text, first seen first, each once. */
function markedNamesOf<T extends string>(parts: readonly Part[], find: (text: string) => T[]): T[] {
  const out: T[] = []
  for (const part of parts) {
    const isTool = part.type === 'dynamic-tool' || part.type.startsWith('tool-')
    if (part.type !== 'text' && !isTool) continue
    const texts = isTool ? [textOf(part.output), textOf(part.errorText)] : [textOf(part.text)]
    for (const text of texts) {
      for (const name of find(text.slice(0, PART_LIMIT))) if (!out.includes(name)) out.push(name)
    }
  }
  return out
}

/** Services named by "no key" answers in a message's parts. */
export function brokerKeyNeedsOf(parts: readonly Part[]): string[] {
  return markedNamesOf(parts, findBrokerNoKeyServices)
}

/** Google relay services the member's own permission is missing for (B3: 「設定を開く」). */
export function googleGrantNeedsOf(parts: readonly Part[]): GoogleRelayService[] {
  return markedNamesOf(parts, findGoogleGrantServices)
}
