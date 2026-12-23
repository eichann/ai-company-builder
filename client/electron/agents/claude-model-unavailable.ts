/**
 * A Claude turn whose model the member's account cannot use (Opus 5.6 needs 30-day data retention; a model may not have
 * reached an account yet): the member reads which model to choose, never the CLI's English. Wrapped around the connection
 * (agents/registry.ts), so nothing else in the chat knows of it.
 */
import { wrapLanguageModel } from 'ai'
import { AGENTS } from '../../shared/agents/registry'
import type { AgentConnection } from './connection'

const CLAUDE = AGENTS['claude-code']

/** The CLI's line for a 404 on the model (measured on 2.1.304, 2.1.347 and 2.1.357), also written as the reply's text. */
const MODEL_LINE = "There's an issue with the selected model ("
/** …and the API's sentence for an organisation that keeps no data (`API Error: 400 …`, passed on as it is). */
const RETENTION_RE = /API Error: 400\b.*must have data retention enabled/is

export function isClaudeModelUnavailable(error: unknown): boolean {
  const text = (error as { message?: unknown } | undefined)?.message
  return typeof text === 'string' && (text.startsWith(MODEL_LINE) || RETENTION_RE.test(text))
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

export function withModelUnavailableWords(connection: AgentConnection): AgentConnection {
  return {
    ...connection,
    createChatModel(request) {
      const model = connection.createChatModel(request)
      if (typeof model === 'string' || model.specificationVersion !== 'v3') return model
      const toWords = (error: unknown) => isClaudeModelUnavailable(error) ? new Error(modelUnavailableWords(request.modelId)) : error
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
