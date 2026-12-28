/**
 * The operator that stays for a whole piece of site work (`openClaudeBrowserOperator`): it is the same closed start as one
 * step's, asked again and again. Protected: the same arguments but for its fixed prompt and every start's checks at every
 * answer; told whole once, then what changed, whole again for the work; one that fails is never asked again, the next is told
 * everything anew; what is no step of the work never reaches it; nothing of it is left once it is closed; the one switch.
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { openClaudeBrowserOperator, type BrowserOperatorStepJob } from '../electron/agents/claude-browser-operator'
import { browserOperatorOf } from '../electron/agents/registry'
import { AGENTS } from '../shared/agents/registry'
import { BROWSER_OPERATOR_LIMITS, browserOperatorArgs } from '../shared/browser-operator'
import { OPERATOR_REASON_LINE } from '../shared/browser-browse'
import { BROWSER_OPERATOR_WORK_PREVIEW_PROMPT, BROWSER_OPERATOR_WORK_PROMPT, WORK_GETS_BOTH } from '../shared/browser-frame-writes'
import { BROWSER_OPERATOR_SESSION_PROMPT, operatorSessionMaterial } from '../shared/browser-operator-session'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { writeFakeProgram } from './fake-program'

const MODEL = AGENTS['claude-code'].tasks.browserOperator!
let dir: string
let cli: { path: string; pathDirs: string[] }

/** Answers each message with the next of `answers.json`: its lines, `$INIT` for the closed start's own. */
const FAKE = `const fs = require('fs'); const path = require('path')
const here = path.dirname(process.argv[1])
const model = process.argv[process.argv.indexOf('--model') + 1]
fs.appendFileSync(path.join(here, 'starts.jsonl'), JSON.stringify({ pid: process.pid, argv: process.argv.slice(2), cwd: process.cwd() }) + '\\n')
let said = ''
process.stdin.on('data', d => {
  said += d
  for (let i = said.indexOf('\\n'); i >= 0; i = said.indexOf('\\n')) {
    const line = said.slice(0, i); said = said.slice(i + 1)
    fs.appendFileSync(path.join(here, 'told.jsonl'), JSON.stringify({ pid: process.pid, content: JSON.parse(line).message.content }) + '\\n')
    const file = path.join(here, 'answers.json'), left = JSON.parse(fs.readFileSync(file, 'utf8'))
    const lines = left.shift() || []
    fs.writeFileSync(file, JSON.stringify(left))
    const init = { type: 'system', subtype: 'init', cwd: process.cwd(), model, permissionMode: 'dontAsk', tools: [], mcp_servers: [], slash_commands: [], skills: [], plugins: [], agents: [] }
    const flood = lines.find(l => l && l.flood)
    if (flood) { lines.splice(lines.indexOf(flood), 1); setTimeout(() => process.stdout.write('x'.repeat(flood.flood)), 150) }
    process.stdout.write(lines.map(l => (l === '$INIT' ? JSON.stringify(init) : l && l.init ? JSON.stringify(Object.assign({}, init, l.init)) : typeof l === 'string' ? l : JSON.stringify(l)) + '\\n').join(''))
  }
})
process.stdin.on('end', () => process.exit(0))
`
before(() => {
  dir = fs.realpathSync(makeTempDir('acb-operator-session-'))
  const file = writeFakeProgram(dir, 'claude', FAKE)
  cli = { path: file, pathDirs: [dir] }
})
after(() => fs.rmSync(dir, { recursive: true, force: true }))

const answer = (text: string) => ({ type: 'result', subtype: 'success', is_error: false, result: text })
const lines = <T>(name: string): T[] => { try { return fs.readFileSync(path.join(dir, name), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) } catch { return [] } }
const starts = () => lines<{ pid: number; argv: string[]; cwd: string }>('starts.jsonl')
const told = () => lines<{ pid: number; content: Array<{ type: string; text?: string }> }>('told.jsonl').map(t => ({ pid: t.pid, material: JSON.parse(t.content[0].text!), images: t.content.length - 1 }))
function answers(...all: unknown[][]) {
  fs.writeFileSync(path.join(dir, 'answers.json'), JSON.stringify(all))
  for (const f of ['starts.jsonl', 'told.jsonl']) fs.rmSync(path.join(dir, f), { force: true })
}
const job = (material: unknown, o: Partial<BrowserOperatorStepJob> = {}): BrowserOperatorStepJob =>
  ({ cli, model: MODEL, material, signal: new AbortController().signal, timeoutMs: 20_000, parentEnv: { PATH: process.env.PATH }, prompt: 'work', ...o })
const gone = async (pid: number) => {
  for (let i = 0; i < 100; i++) { try { process.kill(pid, 0) } catch { return true } await new Promise(r => setTimeout(r, 20)) }
  return false
}

test('one operator answers every step of the preview and the work: started once, closed as one step\'s is, with its own fixed prompt', async () => {
  answers(['$INIT', answer('one')], ['$INIT', answer('two')], [answer('three')])
  const operator = openClaudeBrowserOperator()
  assert.deepEqual(await operator.step(job({ phase: 'preview', page: 1, history: [] }, { prompt: 'work-preview', image: { mediaType: 'image/jpeg', data: new Uint8Array([0xff, 0xd8]) } })), { ok: true, text: 'one' })
  assert.deepEqual(await operator.step(job({ phase: 'preview', page: 2, history: [] }, { prompt: 'work-preview' })), { ok: true, text: 'two' })
  // A CLI that says its start once only is as good.
  assert.deepEqual(await operator.step(job({ phase: 'work', page: 3, history: [] })), { ok: true, text: 'three' })
  const [start, ...more] = starts()
  assert.equal(more.length, 0)
  assert.deepEqual(start.argv, browserOperatorArgs(MODEL, 'work-session'))
  assert.deepEqual(start.argv.slice(0, -1), browserOperatorArgs(MODEL).slice(0, -1), 'the closed start, but for its prompt')
  assert.deepEqual(told().map(t => t.images), [1, 0, 0])
  await operator.close()
  assert.equal(await gone(start.pid), true, 'nothing of it runs on')
  assert.equal(fs.existsSync(start.cwd), false, 'its folder is gone')
  assert.deepEqual(await operator.step(job({ phase: 'work' })), { ok: false, code: 'cancelled' }, 'closed: never asked again')
  assert.equal(starts().length, 1)
})

test('every answer is checked, a later one like the first: a start that is no longer closed, a tool asked for, no JSON', async () => {
  for (const [bad, code] of [
    [[{ init: { tools: ['Bash'] } }, answer('x')], 'init-mismatch'],
    [[{ init: { mcp_servers: [{ name: 'acb' }] } }, answer('x')], 'init-mismatch'],
    [['$INIT', { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }, answer('x')], 'tool-asked'],
    [[{ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }, answer('x')], 'tool-asked'],
    [['not json'], 'bad-answer'],
    [['$INIT', { type: 'result', subtype: 'error_during_execution', is_error: true }], 'bad-answer'],
  ] as Array<[unknown[], string]>) {
    answers(['$INIT', answer('one')], bad)
    const operator = openClaudeBrowserOperator()
    assert.equal((await operator.step(job({ phase: 'work', page: 1 }))).ok, true)
    assert.deepEqual(await operator.step(job({ phase: 'work', page: 2 })), { ok: false, code }, JSON.stringify(bad))
    assert.equal(await gone(starts()[0].pid), true, 'it is ended')
    await operator.close()
  }
})

test('what it writes while nothing is asked is held to the same limit: one that goes on writing is ended', async () => {
  answers(['$INIT', answer('one'), { flood: BROWSER_OPERATOR_LIMITS.outputBytes + 1 }])
  const operator = openClaudeBrowserOperator()
  assert.equal((await operator.step(job({ phase: 'work', page: 1 }))).ok, true)
  assert.equal(await gone(starts()[0].pid), true)
  await operator.close()
})

test('an operator that failed, or ended by itself, is never asked again: the next one is told everything', async () => {
  answers(['$INIT', answer('one')], ['$INIT'], ['$INIT', answer('again')])
  const operator = openClaudeBrowserOperator()
  const all = (page: number) => ({ phase: 'work', page, steps: '手順', history: [{ number: 1 }] })
  await operator.step(job(all(1)))
  assert.deepEqual(await operator.step(job(all(2), { timeoutMs: 700 })), { ok: false, code: 'timeout' })
  assert.deepEqual(await operator.step(job(all(3))), { ok: true, text: 'again' })
  assert.equal(starts().length, 2)
  const [first, second, third] = told()
  assert.deepEqual(first.material, all(1))
  assert.deepEqual(second.material, { phase: 'work', page: 2 })
  assert.deepEqual(third.material, all(3), 'the new one knows nothing of before')
  assert.notEqual(third.pid, second.pid)
  await operator.close()
})

const picture = { mediaType: 'image/jpeg' as const, data: new Uint8Array([0xff, 0xd8]) }
const at = (address: string, phase = 'work') => job({ phase, page: { address: { outside: address }, screen: { width: 800, height: 600 } } }, { image: picture })
/** What it was told of the picture at each of `jobs`, answering each with the next of `says`. */
async function pictures(says: string[], jobs: BrowserOperatorStepJob[]) {
  answers(...says.map(s => ['$INIT', answer(s)]))
  const operator = openClaudeBrowserOperator()
  const said = []
  for (const j of jobs) said.push(await operator.step(j))
  await operator.close()
  // The picture, its size and what the app hears always agree: without the one there is not the other.
  told().forEach((t, i) => assert.deepEqual([t.material.page.screen !== undefined, said[i]], [t.images === 1, { ok: true, text: says[i], ...(t.images === 1 ? {} : { unseen: true }) }]))
  return told().map(t => t.images)
}

test('the picture goes along the first time, on another page or part of the work, and when it was asked for', async () => {
  const back = '{"do":"back"}'
  assert.deepEqual(await pictures([back, '次。{"do":"scroll","to":"down", "see": true}', '{"do":"back","see":false}', back, back, back], [at('/a'), at('/a'), at('/a'), at('/a'), at('/b'), at('/b', 'preview')]), [1, 0, 1, 0, 1, 1])
})

test('one that works by position on a page sees it every time from then on, until it goes elsewhere', async () => {
  const press = '{"do":"click","x":10,"y":20}', key = '{"do":"key","key":"Tab"}'
  assert.deepEqual(await pictures([key, press, key, key, key, key], [at('/a'), at('/a'), at('/a'), at('/a'), at('/b'), at('/b')]), [1, 0, 1, 1, 1, 0])
})

test('nothing of its prompt asks for notes or says that a picture comes every time', () => {
  assert.doesNotMatch(BROWSER_OPERATOR_SESSION_PROMPT, /"notes"|毎回/)
})

test('a CLI that puts a summary in the place of what it was told is ended, and the same step is answered by a new one told everything: no failure', async () => {
  const all = (page: number) => ({ phase: 'work', page, person: { said: ['削除は押さない'] }, steps: '手順', history: [{ number: 1 }] })
  const compacting = { type: 'system', subtype: 'status', status: 'compacting' }, boundary = { type: 'system', subtype: 'compact_boundary' }
  // While it answers (the notice before, or only the one after), and between two questions.
  for (const [first, second] of [[[], [compacting, answer('x')]], [[], ['$INIT', boundary, answer('x')]], [[boundary], null]] as Array<[unknown[], unknown[] | null]>) {
    answers(['$INIT', answer('one'), ...first], ...(second ? [second] : []), ['$INIT', answer('two')], ['$INIT', answer('three')])
    const operator = openClaudeBrowserOperator()
    assert.equal((await operator.step(job(all(1)))).ok, true)
    if (!second) assert.equal(await gone(starts()[0].pid), true)
    assert.deepEqual(await operator.step(job(all(2))), { ok: true, text: 'two' })
    assert.equal(await gone(starts()[0].pid), true)
    assert.deepEqual(told().at(-1)!.material, all(2), 'everything as it was given')
    assert.deepEqual(await operator.step(job(all(3))), { ok: true, text: 'three' })
    assert.equal(starts().length, 2)
    await operator.close()
  }
})

test('the app gone, even without a word (a crash), the operator that stays ends by itself', async () => {
  answers(['$INIT', answer('one')])
  const file = path.join(dir, 'app.mts')
  const module = (p: string) => JSON.stringify(pathToFileURL(path.join(import.meta.dirname, '..', p)).href)
  fs.writeFileSync(file, `import { openClaudeBrowserOperator } from ${module('electron/agents/claude-browser-operator.ts')}
const said = await openClaudeBrowserOperator().step({ ...${JSON.stringify({ cli, model: MODEL, material: { phase: 'work' }, timeoutMs: 20_000, parentEnv: { PATH: process.env.PATH }, prompt: 'work' })}, signal: new AbortController().signal })
console.log(JSON.stringify(said)); setInterval(() => {}, 1000)`)
  const app = spawn(process.execPath, ['--import', 'tsx', file], { cwd: path.join(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'inherit'] })
  try {
    const [said] = await once(app.stdout, 'data')
    assert.match(String(said), /"ok":true/)
    const { pid } = starts()[0]
    process.kill(pid, 0)
    app.kill('SIGKILL')
    assert.equal(await gone(pid), true)
  } finally { app.kill('SIGKILL') }
})

test('stopped or closed in the middle of an answer: the step ends at once and nothing runs on', async () => {
  for (const how of ['stop', 'close'] as const) {
    answers(['$INIT'])
    const operator = openClaudeBrowserOperator()
    const stop = new AbortController()
    const step = operator.step(job({ phase: 'work' }, { signal: stop.signal }))
    while (told().length === 0) await new Promise(r => setTimeout(r, 20))
    if (how === 'stop') stop.abort()
    else void operator.close()
    assert.deepEqual(await step, { ok: false, code: 'cancelled' }, how)
    assert.equal(await gone(starts()[0].pid), true, how)
    await operator.close()
  }
})

test('pointing at a value and reading are asked of a start of their own: what the operator saw is not in it, nor the other way round', async () => {
  answers(['$INIT', answer('one')], ['$INIT', answer('read')], ['$INIT', answer('two')])
  const operator = openClaudeBrowserOperator()
  await operator.step(job({ phase: 'work', page: 1 }))
  // A start for one step waits for the end of what it is told, so it ends once it answered.
  assert.deepEqual(await operator.step(job({ task: 't' }, { prompt: 'reading' })), { ok: true, text: 'read' })
  await operator.step(job({ phase: 'work', page: 2 }))
  const [a, b, c] = told()
  assert.equal(a.pid, c.pid)
  assert.notEqual(a.pid, b.pid)
  assert.deepEqual(starts()[1].argv, browserOperatorArgs(MODEL, 'reading'))
  await operator.close()
})

test('it is told every line the operators of one step are told: what must not be pressed or followed is written once, for all of them', () => {
  const [, preview, work] = BROWSER_OPERATOR_SESSION_PROMPT.split(/^# phase が .*$/m).map((part) => part.split('\n'))
  for (const [part, prompt] of [[preview, BROWSER_OPERATOR_WORK_PREVIEW_PROMPT], [work, BROWSER_OPERATOR_WORK_PROMPT]] as const) {
    // Only two lines are its own: what it gets with a step, and what it writes beside an answer.
    const left = prompt.split('\n').filter((line) => !part.includes(line))
    assert.deepEqual(left.map((line) => line === OPERATOR_REASON_LINE || line.includes(WORK_GETS_BOTH)), [true, true])
  }
})

test('after the first time it is told the page and what changed; what is gone is null; another part of the work is told whole', () => {
  const first = { phase: 'work', page: { text: 'a' }, round: 1, roundsLeft: 9, steps: '手順', history: [{ number: 1, outcome: 'ok' }], writes: [], retry: 'もう一度', notes: { outside: '' } }
  assert.equal(operatorSessionMaterial(null, first), first)
  const next = { ...first, round: 2, roundsLeft: 8, history: [{ number: 1, outcome: 'stopped' }, { number: 2, outcome: 'ok' }, { number: 3, outcome: 'ok' }], writes: [{ number: 1 }], retry: undefined }
  assert.deepEqual(operatorSessionMaterial(first, next), {
    phase: 'work', page: { text: 'a' }, round: 2, roundsLeft: 8, writes: [{ number: 1 }], retry: null,
    // A line of the history the app had to correct is told again.
    history: next.history,
  })
  assert.deepEqual(operatorSessionMaterial(next, { ...next, history: [...next.history, { number: 4 }] }), { phase: 'work', page: { text: 'a' }, round: 2, roundsLeft: 8, history: [{ number: 4 }] })
  // The work's history starts anew: a line like the preview's is no line it was told.
  const preview = { ...first, phase: 'preview' }
  assert.equal(operatorSessionMaterial(preview, first), first)
})

test('one switch: only where it is on does an operator stay; off, the agent still has the one of a step', () => {
  const cli = AGENTS['claude-code'].browserOperatorCli as { stays?: boolean }
  const was = cli.stays
  try {
    for (const stays of [true, false]) {
      cli.stays = stays
      const operator = browserOperatorOf('claude-code')
      assert.deepEqual([typeof operator?.step, typeof operator?.open], ['function', stays ? 'function' : 'undefined'])
    }
  } finally { cli.stays = was }
})
