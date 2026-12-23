import { createAnthropic } from '@ai-sdk/anthropic'
import { wrapLanguageModel, defaultSettingsMiddleware, extractReasoningMiddleware } from 'ai'
import type { AgentConnection } from './connection'
import { AGENTS } from '../../shared/agents/registry'

const API_KEY_TASKS = AGENTS['api-key'].tasks

/**
 * The longest reply of a chat turn, thinking included. Said here: @ai-sdk/anthropic 3.0.45 gives a model it does not
 * know 4,096, which cuts a reply off (the member sees half an answer).
 */
const CHAT_MAX_OUTPUT_TOKENS = 64_000

export function createApiConnection(config: { getApiKey: () => string | undefined }): AgentConnection {
  return {
    id: 'anthropic-api',
    ownsConversation: false,
    authenticationError: () => config.getApiKey() ? undefined : 'APIキーが設定されていません。',
    createChatModel(request) {
      // An unattended step needs the restrictions it names; this mode has none of them built (ai-turns.md).
      if (request.unattended) throw new Error('API key: unattended AI turns are not supported')
      // No turn without its own tools is built here (registry `dropsOwnTools`): never run as if they were gone.
      if (request.ownTools !== undefined && request.ownTools !== 'all') throw new Error('API key: a turn without its own tools is not supported')
      return wrapLanguageModel({
        model: createAnthropic({ apiKey: config.getApiKey() })(API_KEY_TASKS.chat!),
        middleware: [
          defaultSettingsMiddleware({ settings: { maxOutputTokens: CHAT_MAX_OUTPUT_TOKENS } }),
          extractReasoningMiddleware({ tagName: 'think' }),
        ],
      })
    },
    createTitleModel: () => createAnthropic({ apiKey: config.getApiKey() })(API_KEY_TASKS.title!),
    readMetadata: () => ({}),
  }
}
