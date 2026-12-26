/**
 * The names a page's scripts make at their top level, when one of them cannot be made: the whole script then does not
 * run, and the screen stays white with nothing said. The scripts of a page share that level with each other and with the
 * window, some of whose names no script may take (`top`, `location`…).
 *
 * Asked of the engine itself (each script only read, never run: `vm.Script`), so what is inside a function is not taken for the top level.
 */
import { Script } from 'node:vm'

/** The window's own names no script may make again: its properties that cannot be redefined (ui-test/self/parts.spec.ts compares with Chromium). */
export const WINDOW_NAMES = ['window', 'document', 'location', 'top'] as const

export interface PageScript { path: string; text: string }
export interface NameClash { path: string; line: number; name: string; /** Whose the name is already. */ with: 'window' | 'script' }

/** The first name of `text` that `before` has already, and its line. Any other mistake in the script is not this check's. */
function clash(before: string, text: string): { name: string; line: number } | null {
  try {
    new Script(`${before}\n${text}`, { filename: 'page.js', lineOffset: -before.split('\n').length })
    return null
  } catch (e) {
    const name = /^Identifier '([^']+)' has already been declared$/.exec(e instanceof Error ? e.message : '')?.[1]
    return name === undefined ? null : { name, line: Number(/^page\.js:(-?\d+)/.exec((e as Error).stack ?? '')?.[1] ?? 1) }
  }
}

/** `var top` alone runs (its value is just never kept), so only a declaration that stops the script is a clash. */
function windowClash(text: string): { name: string; line: number } | null {
  for (const name of WINDOW_NAMES) {
    const c = clash(`let ${name};`, text)
    if (c && (clash(`var ${name};`, text) || new RegExp(`\\bfunction\\s*\\*?\\s*${name}\\b`).test(text.split('\n')[c.line - 1] ?? ''))) return c
  }
  return null
}

/** `scripts`: one page's classic scripts in the order it loads them (a module has a top level of its own). */
export function nameClashes(scripts: readonly PageScript[]): NameClash[] {
  const out: NameClash[] = []
  let before = ''
  for (const s of scripts) {
    const own = windowClash(s.text)
    const others = own ? null : clash(before, s.text)
    if (own) out.push({ path: s.path, ...own, with: 'window' })
    else if (others) out.push({ path: s.path, ...others, with: 'script' })
    // Read with the ones after it only while it is a script that runs.
    else if (clash('', s.text) === null) before += `\n${s.text}\n;`
  }
  return out
}
