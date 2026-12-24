// The trial's window test with one guard off by its number, one after another (trial-files-window.yml). Never merged.
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
const file = 'client/electron/browser-window.ts'
const GUARDS = {
  1: ['; missed = state.files?.close() ?? null }', ' }'],
  2: ['  state.files?.close()\n  state.files = null\n}', '}'],
  3: ['            fileDue = false\n', ''],
  4: ['              if (fileDue) state.files?.open()\n', ''],
  5: ['state.files = work ? null : files ?? null', 'state.files = files ?? null'],
  6: ['            state.files?.open()\n            contents.sendInputEvent', '            contents.sendInputEvent'],
  7: ['...(missed ? { download: missed } : {}), ', ''],
  8: ['okUnsent = null; fileDue = false; missed', 'okUnsent = null; missed'],
}
const whole = fs.readFileSync(file, 'utf8')
for (const [on] of Object.values(GUARDS)) if (whole.split(on).length !== 2) throw new Error('a guard was not found once')
if (process.argv[2] === 'check') process.exit(0)
let bad = false
for (const n of process.argv.slice(2).map(Number)) {
  if (n !== 0) fs.writeFileSync(file, whole.replace(...GUARDS[n]))
  const run = spawnSync('npx', ['tsx', '--test', 'tests/browser-receive-electron.test.ts'], { cwd: 'client', encoding: 'utf8', timeout: 270_000 })
  fs.writeFileSync(file, whole)
  if (n === 0) console.log(run.stdout, run.stderr)
  const failed = run.stdout.split('\n').filter(l => l.startsWith('not ok'))
  const why = run.stdout.split('\n').filter((l, i, all) => /error: \|-/.test(all[i - 1] ?? ''))
  console.log(`== guard ${n}: exit ${run.status}`, failed, why)
  if ((run.status === 0) !== (n === 0)) bad = true
}
process.exit(bad ? 1 : 0)
