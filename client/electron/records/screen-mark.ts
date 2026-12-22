/**
 * The consultation AI's tool for the plugin screen on view (係 C2, shared/screen-events.ts): put a mark on the screen's
 * fields. Added to one turn's record tools by the chat server, only for a member's own message whose screen said what it
 * shows; the mark is decided by `markFor` (the member's read and the plugin's read, both now) and goes out as a
 * transient part of the reply, never stored, never with a value or free text.
 */
import { z } from 'zod'
import { SCREEN_MARKS, SCREEN_MARK_MAX_FIELDS, MARKS_SHAPE, changedBy, markFor, type FieldsRead, type ScreenEvent } from '../../shared/screen-events'
import { recordToolDisplay } from '../../shared/acb-tool-displays'
import type { RecordToolDescriptor, RecordTools } from './tools'

export const SCREEN_MARK_TOOL = 'screen_mark'
/** The most marks one reply puts on the screen (what the AI could carry in where and how often it marks stays small). */
export const SCREEN_MARKS_PER_TURN = 5

export const SCREEN_MARK_INSTRUCTIONS = '\n\n【画面に印を出す】メンバーが業務の画面を開いています。答えの中で画面の特定の欄を見てほしい時は、screen_mark で印を出せます（recordId・fields は画面が伝えた記録と欄の名前、mark は look＝見てほしい・check＝確かめてほしい・changed＝変えた）。印に文は付けられません。説明は答えの文に書いてください。'

const SPEC: RecordToolDescriptor = {
  name: SCREEN_MARK_TOOL,
  description: 'メンバーがいま開いている業務の画面で、記録の欄に印を出します（look / check / changed）。画面が伝えた記録と欄だけ。値や文は渡せません。',
  schema: z.object({
    recordId: z.string(),
    fields: z.array(z.string()).max(SCREEN_MARK_MAX_FIELDS),
    mark: z.enum(SCREEN_MARKS),
  }),
  readOnly: true,
  pureRead: true,
  display: recordToolDisplay(SCREEN_MARK_TOOL),
}

export const isPluginRef = (v: unknown): v is { pluginId: string; version: string } =>
  !!v && typeof v === 'object' && typeof (v as { pluginId?: unknown }).pluginId === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test((v as { pluginId: string }).pluginId)
  && typeof (v as { version?: unknown }).version === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test((v as { version: string }).version)
  && Object.keys(v).length === 2

/**
 * The turn's record tools with the mark tool; the others as they were, except that a write tool tells the screen which of
 * the records it says it shows the write changed (`consult_changed`: the screen reads them again).
 */
export function withScreenMarkTool(records: RecordTools, turn: {
  said: { recordId: string | null; selected: readonly string[] }
  member: FieldsRead
  plugin: FieldsRead
  consultId: string
  emit: (event: ScreenEvent) => void
}): RecordTools {
  let marks = 0
  return {
    ...records,
    specs: [...records.specs, SPEC],
    async execute(name, input) {
      if (name !== SCREEN_MARK_TOOL) {
        const spec = records.specs.find(s => s.name === name)
        // Only a tool that reads and nothing else is passed by (`readOnly` is not enough: a connector's 「取り込む」 writes).
        if (!spec || spec.pureRead) return records.execute(name, input)
        const { result, changed } = await changedBy(() => records.execute(name, input), turn.said, turn.member, turn.plugin)
        if (changed.length > 0) turn.emit({ kind: 'consult_changed', consultId: turn.consultId, recordIds: changed })
        return result
      }
      if (marks >= SCREEN_MARKS_PER_TURN) return JSON.stringify({ error: `1回の答えで出せる印は ${SCREEN_MARKS_PER_TURN} つまでです。` })
      // The slot is taken before the reads are awaited (calls made at the same time count too) and given back on a refusal.
      marks++
      const r = await markFor(input, turn.said, turn.member, turn.plugin)
      if (!r.ok) { marks--; return JSON.stringify({ error: r.why }) }
      turn.emit({ kind: 'consult_show', consultId: turn.consultId, shape: MARKS_SHAPE, data: r.mark })
      return '画面に印を出しました。'
    },
  }
}
