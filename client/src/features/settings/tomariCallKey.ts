// The key that calls とまり, as the settings catch it (T14; T11 listens for it): a key press becomes a choice, or the
// reason it is refused — with no ⌘ / Ctrl, or a key the app already uses (a catalog shortcut, the voice key), or one
// the OS takes for itself. Pure (the settings' component hands the press and the voice key in).
import { COMMAND_AREAS, shortcutOf, type KeyInput } from '../../../shared/commands/define'
import { COMMANDS } from '../../../shared/commands/catalog'
import { callKeyProblem, sameCallKey, type TomariCallKey } from '../../../shared/tomari-settings'

/** What a press is: a choice, a refusal in plain words, or nothing yet (a modifier alone, a held key, Japanese input). */
export type CallKeyCatch = { key: TomariCallKey } | { refused: string } | null

export const CALL_KEY_NEEDS_MOD = '⌘ か Ctrl と一緒に、英字・数字・スペースのどれかを押してください'

export function catchCallKey(input: KeyInput & { code: string; repeat?: boolean }, voiceKey: TomariCallKey | null): CallKeyCatch {
  if (input.isComposing || input.repeat || ['Meta', 'Control', 'Alt', 'Shift'].includes(input.key)) return null
  const key: TomariCallKey = { code: input.code, meta: input.metaKey, ctrl: input.ctrlKey, alt: input.altKey, shift: input.shiftKey }
  const problem = callKeyProblem(key)
  if (problem === 'shape') return { refused: CALL_KEY_NEEDS_MOD }
  if (problem === 'os') return { refused: 'そのキーはパソコンが使っています。ほかのキーにしてください' }
  if (voiceKey && sameCallKey(key, voiceKey)) return { refused: 'そのキーは音声入力に使っています。ほかのキーにしてください' }
  const taken = shortcutOf(COMMANDS, input, COMMAND_AREAS)
  if (taken) {
    const title = (COMMANDS as Record<string, { title?: string }>)[taken]?.title
    return { refused: `そのキーは${title ? `「${title}」` : 'ほかの操作'}に使っています。ほかのキーにしてください` }
  }
  return { key }
}

/** The key as the member reads it: ⌘⇧Space on a Mac, Ctrl + Shift + Space elsewhere. */
export function formatCallKey(key: TomariCallKey, mac: boolean): string {
  const name = key.code === 'Space' ? 'Space' : key.code.replace(/^(Key|Digit)/, '')
  if (mac) return `${key.ctrl ? '⌃' : ''}${key.alt ? '⌥' : ''}${key.shift ? '⇧' : ''}${key.meta ? '⌘' : ''}${name}`
  return [...(key.ctrl ? ['Ctrl'] : []), ...(key.alt ? ['Alt'] : []), ...(key.shift ? ['Shift'] : []), ...(key.meta ? ['Win'] : []), name].join(' + ')
}
