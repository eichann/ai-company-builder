// Gate files: the one place in the code that checks something that cannot be undone once it goes
// wrong (a private folder's words reaching a public place, a log line carrying what a member wrote,
// a call Google should not get, a real key reaching the practice copy). Each gate is registered in its
// own file, gates/<gate file's name>.mjs (`export default { file, types }`), collected here; two checks read
// the list (shared/guardrails/guardrails-checks.mjs, run by the "Lint (changed files)" job):
//
// 1. Every gate file starts with one line saying what breaks without it and which incident showed
//    it: `// これを外すと起きる事故：…（#1278）`. A later change that wants to loosen the file reads that
//    first. A file registered in gates/ without that line fails the check.
// 2. `types`: names of types that only this file may make (a "checked" value: a row someone may
//    read, a body that was checked as it is sent, …). Anywhere else, a cast into one of them — `as`,
//    `<T>x`, `x as any` handed where one is expected, an `any` value assigned to one, or `x!` that
//    yields one — is an ESLint error (shared/guardrails/eslint-rule.mjs, wired into the server's and
//    the app's eslint.config.mjs). A new checked type adds its name to its gate's file in gates/;
//    a name must be unique in the repository.
//
// A new gate is a new file in gates/: no shared line to edit, so parallel changes do not collide (the one list here
// was edited by every guard and conflicted ~10 times on 12/18–19). Paths are from the repository root.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const GATES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'gates')

/** Every gate, one per file in gates/ (sorted by file name, so the order does not depend on the disk). */
export const GATES = await Promise.all(fs.readdirSync(GATES_DIR).filter(f => f.endsWith('.mjs')).sort()
  .map(async f => ({ ...(await import(pathToFileURL(path.join(GATES_DIR, f)).href)).default, registeredIn: f })))

/** Guarded type name → the gate file that alone may make it (the ESLint rule's option). */
export const GUARDED_TYPES = Object.fromEntries(GATES.flatMap(g => g.types.map(t => [t, g.file])))
