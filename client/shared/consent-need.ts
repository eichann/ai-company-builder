/**
 * A tool call the server refused because a permission of the member's own is missing: the chat offers the consent right
 * there (ConsentNeededCard). Which service and which permission come from the refusal's own field
 * (`needs<Service>Consent: '<feature>'`), so no service is named here. Only the app's record tools are believed, and what
 * may really be asked for is main's list (electron/features/consent/ipc.ts): a press is always the member's.
 */
import { outputTexts } from './tool-display'

export interface ConsentNeed {
  provider: string
  feature: string
}

export type ConsentStartResult = { success: true } | { success: false; error: string }

const REFUSAL_FIELD = /^needs([A-Z][a-z]+)Consent$/
const WORD = /^[a-z_]{1,30}$/

/** The need a server refusal's fields carry, if any. */
export function consentOfRefusal(fields: Record<string, unknown>): ConsentNeed | undefined {
  for (const [key, feature] of Object.entries(fields)) {
    const service = REFUSAL_FIELD.exec(key)?.[1]
    if (service && typeof feature === 'string' && WORD.test(feature)) return { provider: service.toLowerCase(), feature }
  }
  return undefined
}

const RECORD_TOOL = 'mcp__acb_records__'

type Part = { type: string; toolName?: unknown; output?: unknown }

function parsed(text: string): unknown {
  try { return JSON.parse(text) } catch { return undefined }
}

/** The needs of a reply's refused calls, each once, with the refusal's sentence. */
export function consentNeedsOf(parts: readonly Part[]): Array<ConsentNeed & { reason: string }> {
  const needs = new Map<string, ConsentNeed & { reason: string }>()
  for (const part of parts) {
    const toolName = part.type === 'dynamic-tool' ? String(part.toolName) : part.type.startsWith('tool-') ? part.type.slice('tool-'.length) : ''
    if (!toolName.startsWith(RECORD_TOOL)) continue
    // The answer as text (or MCP content), or already parsed by the agent's provider.
    const texts = outputTexts(part.output)
    for (const answer of texts.length ? texts.map(parsed) : [part.output]) {
      const { consent, error } = (answer ?? {}) as { consent?: Partial<ConsentNeed>; error?: unknown }
      const { provider, feature } = consent ?? {}
      if (typeof error !== 'string' || typeof provider !== 'string' || typeof feature !== 'string' || !WORD.test(provider) || !WORD.test(feature)) continue
      needs.set(`${provider}:${feature}`, { provider, feature, reason: error })
    }
  }
  return [...needs.values()]
}
