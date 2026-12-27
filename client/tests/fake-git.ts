/**
 * A git of a test's own, the same on every system (fake-program.ts): the computer's git, but slow, cut short, or answering
 * late in the places the test names.
 */
import { writeFakeProgram } from './fake-program'

/** What `source` below may use, beside node's own. */
const WORDS = String.raw`
const { spawn, spawnSync } = require('node:child_process')
const { writeSync } = require('node:fs')
const args = process.argv.slice(2)
const print = text => writeSync(1, text)
const complain = text => writeSync(2, text)
/** The computer's git, asked the same: its answer goes on as it comes, or ('pipe') to the caller. */
const askReal = (out = 'inherit') => spawnSync('git', args, { stdio: ['inherit', out, 'inherit'], windowsHide: true })
const asReal = () => process.exit(askReal().status ?? 1)
/** Ended from outside or crashed: a signal; Windows has none, a program that crashes ends there with such a code. */
const cutOff = (signal = 'SIGKILL') => {
  if (process.platform === 'win32') process.exit(0xC0000005)
  process.kill(process.pid, signal)
  for (;;);
}
/** Printed only after this git has ended: something it left running holds its output open until then. */
const later = (ms, text) => spawn(process.execPath, ['-e', 'setTimeout(() => require("fs").writeSync(1, Buffer.from(process.argv[1], "base64")), ' + ms + ')', Buffer.from(text).toString('base64')],
  { cwd: require('node:os').tmpdir(), stdio: ['ignore', 'inherit', 'inherit'], detached: true, windowsHide: true }).unref()
/** No answer for 90 s. (Ended on Windows, only its launcher goes: it looks for that itself.) */
const hang = () => {
  for (const until = Date.now() + 90_000; Date.now() < until;) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200)
    try { process.kill(process.ppid, 0) } catch { break }
  }
  process.exit(1)
}
`

/** Writes the git `name` into `dir`; answers its full path. `source`: what it does, in JavaScript and the words above. */
export const writeFakeGit = (dir: string, name: string, source: string): string => writeFakeProgram(dir, name, `${WORDS}\n${source}\n`)
