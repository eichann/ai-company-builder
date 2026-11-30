// The key that calls とまり, as the settings catch it (T14; T11 listens for it): a key press becomes a choice, or the
// reason it is refused — with no ⌘ / Ctrl, or a key the app already uses (a catalog shortcut, the voice key), or one
// the OS takes for itself. Pure (the settings' component hands the press and the voice key in).
import { COMMAND_AREAS, shortcutOf, type KeyInput } from '../../../shared/commands/define'
import { COMMANDS } from '../../../shared/commands/catalog'
import { isTomariCallKey, sameCallKey, type TomariCallKey } from '../../../shared/tomari-settings'

/** What a press is: a choice, a refusal in plain words, or nothing yet (a modifier alone, a held key, Japanese input). */
export type CallKeyCatch = { key: TomariCallKey } | { refused: string } | null

// ⌘Q quits, ⌘W closes the window, ⌘H hides the app, ⌘M minimizes it, ⌘Space / Ctrl+Space switch the input language.
const OS_KEYS: ReadonlyArray<Omit<TomariCallKey, 'ctrl' | 'meta'> & { mod: 'meta' | 'ctrl' }> = [
  { mod: 'meta', code: 'KeyQ', alt: false, shift: false },
  { mod: 'meta', code: 'KeyW', alt: false, shift: false },
  { mod: 'meta', code: 'KeyH', alt: false, shift: false },
  { mod: 'meta', code: 'KeyM', alt: false, shift: false },
  { mod: 'meta', code: 'Space', alt: false, shift: false },
  { mod: 'ctrl', code: 'Space', alt: false, shift: false },
]

export const CALL_KEY_NEEDS_MOD = '⌘ か Ctrl と一緒に、英字・数字・スペースのどれかを押してください'

export function catchCallKey(input: KeyInput & { code: string; repeat?: boolean }, voiceKey: TomariCallKey | null): CallKeyCatch {
  if (input.isComposing || input.repeat || ['Meta', 'Control', 'Alt', 'Shift'].includes(input.key)) return null
  const key: TomariCallKey = { code: input.code, meta: input.metaKey, ctrl: input.ctrlKey, alt: input.altKey, shift: input.shiftKey }
  if (!isTomariCallKey(key)) return { refused: CALL_KEY_NEEDS_MOD }
  if (OS_KEYS.some(k => k.code === key.code && k.alt === key.alt && k.shift === key.shift && key[k.mod] && !key[k.mod === 'meta' ? 'ctrl' : 'meta'])) {
    return { refused: 'そのキーはパソコンが使っています。ほかのキーにしてください' }
  }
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
