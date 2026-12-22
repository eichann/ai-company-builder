/**
 * The demo script's `clock` (when design §8 「デモ（台本）」): a step started by a time of day, shown as an example of its
 * run. Guards: the time names the plugin's one step started then (or `run` picks it), else the FDE is told which there
 * are; a clock step is not a person's press and needs the run's recorded output; that output must be something the step
 * may write (`stepRunMayWrite`, the server's rule); the band says it is an example, never that the clock moved, and an
 * ordinary step has none.
 */
import { strict as assert } from 'node:assert'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { demoScriptFor } from '../src/demo/export'
import { clockBandText } from '../src/demo/clock-band'
import { readDemoScript } from '../src/demo/script'
import { loadPlugin } from '../src/load'
import { slotsOf } from '../src/preview-server'
import { existsSync } from 'node:fs'

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })
const SCRIPT_DIR = join(demoScriptFor(SAMPLE_DIR, existsSync)!, '..')

const timedStep = (name: string, at: string, actions: string) => `  ${name}:\n    label: 朝の確かめ ${name}\n    when: { every: day, at: "${at}" }\n    start: ai_turn\n    procedure: { default: steps/reflect-meeting.md, overridable: false }\n    tools: [records]\n    actions: ${actions}\n    creates: []\n`

/** The sample plugin with timed steps added, and its demo script with `lines` as one more step. */
function read(timed: string, lines: string) {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-clock-'))
  roots.push(root)
  const dir = join(root, 'sample-corporate-sales@0.1.0')
  cpSync(SAMPLE_DIR, dir, { recursive: true })
  const manifest = readFileSync(join(dir, 'plugin.yaml'), 'utf8')
  writeFileSync(join(dir, 'plugin.yaml'), manifest.replace('steps:\n', `steps:\n${timed}`))
  cpSync(SCRIPT_DIR, join(root, 'demo'), { recursive: true })
  const script = join(root, 'demo', 'script.yaml')
  writeFileSync(script, readFileSync(script, 'utf8') + `  - title: 朝 8 時\n    screen: タブ「案件」\n${lines}`)
  const loaded = loadPlugin(dir, SAMPLE_DATA)
  return readDemoScript(script, loaded, slotsOf(loaded))
}
const problems = (r: ReturnType<typeof read>) => (r.ok ? [] : r.problems).join('\n')
const MORNING = timedStep('morning_check', '08:00', '[deal.finish_after_meeting]')

test('a clock step names the step started at that time; its recorded output is replayed with the band', () => {
  const r = read(MORNING, '    clock: "08:00"\n    ai: ai/reflect-meeting.json\n')
  assert.ok(r.ok, problems(r))
  const step = r.script.steps.at(-1)!
  assert.deepEqual(step.clock, { at: '08:00', step: 'morning_check', label: '朝の確かめ morning_check' })
  assert.equal(clockBandText(step), '08:00 に動く手順「朝の確かめ morning_check」の、AI の実行の例です')
  // Every other step has no band (the player hides it again).
  assert.equal(clockBandText(r.script.steps[0]), null)
})

test('the time must be one a timed step starts at; several at once need run, and run must start then', () => {
  assert.match(problems(read(MORNING, '    clock: "8:00"\n    ai: ai/reflect-meeting.json\n')), /時:分/)
  assert.match(problems(read(MORNING, '    clock: "09:00"\n    ai: ai/reflect-meeting.json\n')), /09:00 に動く手順がありません（時刻で動く手順：morning_check（08:00））/)
  const two = MORNING + timedStep('second', '08:00', '[deal.finish_after_meeting]')
  assert.match(problems(read(two, '    clock: "08:00"\n    ai: ai/reflect-meeting.json\n')), /2 つあります。run で/)
  assert.ok(read(two, '    clock: "08:00"\n    run: second\n    ai: ai/reflect-meeting.json\n').ok)
  assert.match(problems(read(MORNING, '    clock: "08:00"\n    run: nope\n    ai: ai/reflect-meeting.json\n')), /run「nope」は時刻で動く手順にありません/)
  assert.match(problems(read(MORNING + timedStep('evening', '18:00', '[]'), '    clock: "08:00"\n    run: evening\n    ai: ai/reflect-meeting.json\n')), /動くのは 18:00 です/)
  assert.match(problems(read(MORNING, '    run: morning_check\n    ai: ai/reflect-meeting.json\n')), /run は clock といっしょに/)
})

test('a clock step is no person\'s press, needs the run\'s output, and that output must be one the step may write', () => {
  assert.match(problems(read(MORNING, '    clock: "08:00"\n    ai: ai/reflect-meeting.json\n    press: { button: 決める }\n')), /press・then は書けません/)
  assert.match(problems(read(MORNING, '    clock: "08:00"\n')), /AI の出力の記録（ai）を書いてください/)
  const noAction = timedStep('morning_check', '08:00', '[]')
  assert.match(problems(read(noAction, '    clock: "08:00"\n    ai: ai/reflect-meeting.json\n')), /手順「朝の確かめ morning_check」では［.+］を実行できません/)
})
