// A file of a message is one the member dropped on the input (a table so given may go into a site with one press:
// electron/features/browser/member-given.ts). Guards: nothing the AI writes, no draft or message of the app carries one.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { slashed } from '../../../../shared/testing/paths'

const dir = import.meta.dirname
const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8')
const sources = (fs.readdirSync(dir, { recursive: true }) as string[]).map(slashed).filter(f => /\.tsx?$/.test(f) && !f.includes('.test.'))

void test('only a drop adds a file to the input; the rest of the input\'s ways give back what was there', () => {
  const hook = read('hooks/useComposerAttachments.ts')
  const adds = [...hook.matchAll(/update\(\{[^\n]*filePaths: ([^\n]*?) \}\)/g)].map(m => m[1])
  assert.deepEqual(adds, ['[...current.filePaths, ...newPaths]', 'current.filePaths.filter((_, i) => i !== index)', '[...value.filePaths]', '[]'])
  // The one that adds is the drop, and `setAttachments` is called for messages given back to the input alone.
  assert.ok(hook.indexOf('...newPaths]') > hook.indexOf('const handleDrop =') && hook.indexOf('...newPaths]') < hook.indexOf('const removeImage ='))
  assert.deepEqual(sources.filter(f => /\.setAttachments\(/.test(read(f))), ['hooks/useSteering.ts'])
})

void test('a message goes with files only from the input, from what waited there, or as the edit of one that had them', () => {
  const calls = sources.flatMap(f => [...read(f).matchAll(/\bsendTurn(?:Ref\.current)?\(([^\n]*)/g)].map(m => m[1].split(',').map(a => a.trim())[2]).filter(a => a !== undefined && a !== 'undefined'))
  assert.deepEqual(calls, ['filePaths', 'filePaths', 'referenceFilesRef.current.get(messageId)'])
  assert.deepEqual(sources.filter(f => /\bstageFilePaths\(/.test(read(f))), ['components/ChatConversation.tsx'])
})
