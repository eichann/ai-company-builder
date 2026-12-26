// A key hint is written once, the Mac's way (「⌘⇧C」, 「⌘+Enter」), and read here as this PC's keyboard has it: on Windows
// 「Ctrl+Shift+C」. The shortcuts themselves take either key (shared/commands/define.ts `matchesKey`).

const NAMES: Record<string, string> = { '⌃': 'Ctrl', '⌘': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift' }
const ORDER = ['Ctrl', 'Alt', 'Shift']

/** `text` with every hint in it as Windows writes it. */
export function windowsKeyHints(text: string): string {
  // 「⌘/Ctrl」 names both already.
  return text.replace(/⌘\/Ctrl/g, 'Ctrl').replace(/([⌃⌘⌥⇧]+)\+?(?=([A-Za-z0-9↑↓←→])?)/g, (_, keys: string, next?: string) => {
    const names = [...new Set([...keys].map(key => NAMES[key]))].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)).join('+')
    return next ? `${names}+` : names
  })
}

const WINDOWS = typeof navigator !== 'undefined' && navigator.platform.startsWith('Win')

/** `text` with its key hints as this PC's keyboard has them. Every hint on a screen goes through it (keyHints.test.ts). */
export function keyHints(text: string): string {
  return WINDOWS ? windowsKeyHints(text) : text
}
