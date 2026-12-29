/**
 * A turn whose model the member's account or API key cannot use (Opus 5.6 needs 30-day data retention; a model may not
 * have reached an account yet, or is retired), or whose Claude Code did not run: the member reads what to do, never the
 * provider's English. Wrapped around the connection (agents/registry.ts), so nothing else in the chat knows of it.
 */
import { wrapLanguageModel } from 'ai'
import { AGENTS } from '../../shared/agents/registry'
import { CLAUDE_NOT_STARTED_WORDS } from '../../shared/claude-sign-in'
import type { AgentConnection } from './connection'
import { sdkAgentNeverRan } from './process'

const CLAUDE = AGENTS['claude-code']

/** The CLI's line for a 404 on the model (measured on 2.1.304, 2.1.347 and 2.1.357), also written as the reply's text. */
const MODEL_LINE = "There's an issue with the selected model ("
/** …and the API's sentence for an organisation that keeps no data (`API Error: 400 …`, passed on as it is). */
const RETENTION_RE = /must have data retention enabled/i

/** The same failure in a CLI answer's own text (a one-shot helper's `result` message). */
export function isClaudeModelUnavailableText(text: unknown): boolean {
  return typeof text === 'string' && (text.startsWith(MODEL_LINE) || (/API Error: 400\b/.test(text) && RETENTION_RE.test(text)))
}

export function isClaudeModelUnavailable(error: unknown): boolean {
  return isClaudeModelUnavailableText((error as { message?: unknown } | undefined)?.message)
}

/** What the member reads; `modelId` is the UI key the turn ran on (none = the chat's default). */
export function modelUnavailableWords(modelId: string | undefined): string {
  const label = (id: string | undefined) => CLAUDE.models.find(m => m.id === id)?.label
  const id = modelId || CLAUDE.defaultModel
  const used = label(id)
  const other = id === CLAUDE.fallbackModel ? undefined : label(CLAUDE.fallbackModel)
  return `いまの Claude のアカウントでは、${used ? `「${used}」` : '選んでいるモデル'}を使えません（会社の Claude の契約や設定によることがあります）。`
    + `入力欄のそばのモデル名を押して、${other ? `「${other}」` : 'ほかのモデル'}を選んでから、もう一度送ってください。`
}

/** The API key's own chat (the Anthropic API itself): a 404 for the model — a retired one too — or the retention 400. */
function isApiModelUnavailable(error: unknown): boolean {
  const { statusCode, message } = (error ?? {}) as { statusCode?: unknown; message?: unknown }
  return statusCode === 404 || (statusCode === 400 && typeof message === 'string' && RETENTION_RE.test(message))
}

/** That path has no model to choose: another way to connect, or the person who made the key. */
export const API_MODEL_UNAVAILABLE_WORDS = 'この API キーでは、相談に使う AI を使えません（Anthropic の契約や設定によることがあります）。'
  + '「認証設定」で「Claude Max / Pro」など、ほかのつなぎ方を選ぶか、管理者に相談してください。'

/** How one agent's failure is recognised, and what the member reads for it. */
interface Unavailable { is(error: unknown): boolean; words(modelId: string | undefined): string }
const CLAUDE_CODE: Unavailable[] = [{ is: isClaudeModelUnavailable, words: modelUnavailableWords }, { is: sdkAgentNeverRan, words: () => CLAUDE_NOT_STARTED_WORDS }]
export const API_KEY_UNAVAILABLE: readonly Unavailable[] = [{ is: isApiModelUnavailable, words: () => API_MODEL_UNAVAILABLE_WORDS }]

type Part = { type: string; id?: string; delta?: string; error?: unknown }

/** The failure's words replaced, and the CLI's English line (a text block of its own) left out of the reply. */
function plainWords<P extends { type: string }>(toWords: (error: unknown) => unknown): TransformStream<P, P> {
  const held = new Map<string, { parts: P[]; text: string }>()
  return new TransformStream<P, P>({
    transform(part, controller) {
      const { type, id = '', delta = '', error } = part as Part
      if (type === 'error') { controller.enqueue({ ...part, error: toWords(error) }); return }
      if (type === 'text-start') { held.set(id, { parts: [part], text: '' }); return }
      const block = type === 'text-delta' || type === 'text-end' ? held.get(id) : undefined
      if (!block) { controller.enqueue(part); return }
      block.parts.push(part)
      block.text += delta
      const isLine = block.text.startsWith(MODEL_LINE)
      // Held only while it may still be the line; a reply passes from its first differing character.
      if (type === 'text-delta' && (isLine || MODEL_LINE.startsWith(block.text))) return
      held.delete(id)
      if (!isLine) for (const kept of block.parts) controller.enqueue(kept)
    },
    // A block the stream never closed (stopped midway): only the CLI's line is dropped.
    flush(controller) {
      for (const block of held.values()) if (!block.text.startsWith(MODEL_LINE)) for (const kept of block.parts) controller.enqueue(kept)
    },
  })
}

export function withModelUnavailableWords(connection: AgentConnection, unavailable: readonly Unavailable[] = CLAUDE_CODE): AgentConnection {
  return {
    ...connection,
    createChatModel(request) {
      const model = connection.createChatModel(request)
      if (typeof model === 'string' || model.specificationVersion !== 'v3') return model
      const toWords = (error: unknown) => {
        const known = unavailable.find(u => u.is(error))
        return known ? new Error(known.words(request.modelId)) : error
      }
      return wrapLanguageModel({ model, middleware: {
        specificationVersion: 'v3',
        wrapStream: async ({ doStream }) => {
          try {
            const result = await doStream()
            return { ...result, stream: result.stream.pipeThrough(plainWords(toWords)) }
          } catch (error) { throw toWords(error) }
        },
      } })
    },
  }
}
