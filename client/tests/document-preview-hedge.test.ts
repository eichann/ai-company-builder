// Quick Look sometimes never ends (electron/features/document-preview/quick-look.ts): the same drawing is started once
// more without cutting off a document that is only slow, and the first successful answer is used.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { drawWithQuickLook, hedged } from '../electron/features/document-preview/quick-look.ts'

type Control<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (error?: unknown) => void }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error?: unknown) => void
  const promise = new Promise<T>((done, failed) => { resolve = done; reject = failed })
  return { promise, resolve, reject }
}

/** A test that waits for a broken hedge forever would say nothing; after this, it has failed instead. */
async function within<T>(promise: Promise<T>, ms = 1_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('the answer did not arrive')), ms) }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

const later = () => new Promise(resolve => setTimeout(resolve, 15))
const outerSignal = () => new AbortController().signal

test('a stuck first attempt is answered by the second, and the first is aborted', async () => {
  const signals: AbortSignal[] = []
  const answer = hedged((_n, signal) => {
    signals.push(signal)
    return signals.length === 1 ? new Promise<string>(() => {}) : Promise.resolve('second')
  }, 2, outerSignal())

  assert.equal(await within(answer), 'second')
  assert.equal(signals.length, 2)
  assert.equal(signals[0].aborted, true)
})

test('an answer before the delay starts no second attempt', async () => {
  let started = 0
  const answer = await within(hedged(() => { started++; return Promise.resolve('quick') }, 2, outerSignal()))

  assert.equal(answer, 'quick')
  await later()
  assert.equal(started, 1)
})

test('a failure before the delay is final and starts no second attempt', async () => {
  let started = 0
  const broken = new Error('broken')

  await assert.rejects(
    within(hedged<string>(() => { started++; return Promise.reject(broken) }, 2, outerSignal())),
    error => error === broken,
  )
  await later()
  assert.equal(started, 1)
})

test('a slow first attempt is not cut off and answers when it finishes first', async () => {
  const first = deferred<string>()
  const secondStarted = deferred<void>()
  const signals: AbortSignal[] = []
  let calls = 0
  const answer = hedged((_n, signal) => {
    calls++
    signals.push(signal)
    if (calls === 1) return first.promise
    secondStarted.resolve(undefined)
    return new Promise<string>(() => {})
  }, 2, outerSignal())

  await within(secondStarted.promise)
  assert.equal(signals[0].aborted, false)
  first.resolve('first')
  assert.equal(await within(answer), 'first')
  assert.equal(signals[1].aborted, true)
})

test('after one attempt fails, the other\'s success is still the answer', async () => {
  const attempts: Array<Control<string>> = []
  const secondStarted = deferred<void>()
  const answer = hedged(() => {
    const one = deferred<string>()
    attempts.push(one)
    if (attempts.length === 2) secondStarted.resolve(undefined)
    return one.promise
  }, 2, outerSignal())

  await within(secondStarted.promise)
  attempts[0].reject(new Error('first broken'))
  attempts[1].resolve('second')
  assert.equal(await within(answer), 'second')
})

test('after the second begins, one failure waits for the other; both failing fails', async () => {
  const attempts: Array<Control<string>> = []
  const secondStarted = deferred<void>()
  const answer = hedged(() => {
    const one = deferred<string>()
    attempts.push(one)
    if (attempts.length === 2) secondStarted.resolve(undefined)
    return one.promise
  }, 2, outerSignal())
  let settled = false
  const watched = answer.then(() => { settled = true }, () => { settled = true })

  await within(secondStarted.promise)
  attempts[0].reject(new Error('first broken'))
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(settled, false)
  attempts[1].reject(new Error('second broken'))
  await assert.rejects(within(answer), /broken/)
  await watched
  assert.equal(settled, true)
})

test('an outside stop aborts both attempts and fails with its reason', async () => {
  const outer = new AbortController()
  const signals: AbortSignal[] = []
  const secondStarted = deferred<void>()
  const answer = hedged((_n, signal) => {
    signals.push(signal)
    if (signals.length === 2) secondStarted.resolve(undefined)
    return new Promise<string>(() => {})
  }, 2, outer.signal)

  await within(secondStarted.promise)
  const reason = new Error('asked to stop')
  outer.abort(reason)
  await assert.rejects(within(answer), error => error === reason)
  assert.deepEqual(signals.map(signal => signal.aborted), [true, true])
})

test('an empty drawing that finishes first does not stop the later one', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acb-quick-look-')))
  const copy = path.join(root, 'document.doc')
  fs.writeFileSync(copy, 'the document')
  const secondStarted = deferred<void>()
  const finishSecond = deferred<void>()
  let started = 0
  let firstEnded = false
  const run = async (command: string, args: string[]) => {
    assert.equal(command, '/usr/bin/qlmanage')
    started++
    const preview = path.join(args[2], 'document.doc.qlpreview')
    fs.mkdirSync(preview, { recursive: true })
    if (started === 1) {
      await secondStarted.promise
      firstEnded = true
      return
    }
    secondStarted.resolve(undefined)
    await finishSecond.promise
    fs.writeFileSync(path.join(preview, 'Preview.html'), '<html><body>後の結果</body></html>')
  }

  const answer = drawWithQuickLook(copy, 'doc', root, outerSignal(), run, 2)
  await within(secondStarted.promise)
  assert.equal(firstEnded, true)
  finishSecond.resolve(undefined)
  const parts = await within(answer)
  assert.equal(started, 2)
  assert.ok(parts?.[0].html.includes('後の結果'))
})
