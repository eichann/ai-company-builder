// The trial's one guard off by its number (trial-files-window.yml); 0 leaves the code as it is. Never merged.
import fs from 'node:fs'
const file = 'client/electron/browser-window.ts'
const GUARDS = {
  1: ['            state.files?.close()\n            const dialogs', '            const dialogs'],
  2: ['  state.files?.close()\n  state.files = null\n}', '}'],
  3: ['            fileDue = false\n', ''],
  4: ['              if (fileDue) state.files?.open()\n', ''],
  5: ['state.files = work ? null : files ?? null', 'state.files = files ?? null'],
  6: ['            state.files?.open()\n            contents.sendInputEvent', '            contents.sendInputEvent'],
}
const n = Number(process.argv[2])
if (n !== 0) {
  const [on, off] = GUARDS[n]
  const text = fs.readFileSync(file, 'utf8')
  if (text.split(on).length !== 2) throw new Error(`guard ${n} not found once`)
  fs.writeFileSync(file, text.replace(on, off))
}
