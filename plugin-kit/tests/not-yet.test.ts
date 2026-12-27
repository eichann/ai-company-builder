/**
 * README 「今できない事」 says only what the core refuses today. A sample's guide said 「まだできない」 of things the core had
 * long taken in, so each line has an attempt here, written the way an FDE would write it: the change that lets one through
 * fails here until the line goes.
 */
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { checkFolder } from '../src/checker'

const KIT = join(import.meta.dirname, '..')
const NAME = 'sample-voices@0.1.0'
const readText = (path: string) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
const section = readText(join(KIT, 'README.md')).split('\n## ').find(s => s.startsWith('今できない事\n'))!
const LINES = [...section.matchAll(/^\| ([a-z-]+) \|/gm)].map(m => m[1])

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

/** What the check stops of the sample with one text changed. */
function stopped(file: string, from: string, to: string): string[] {
  const root = mkdtempSync(join(tmpdir(), 'acb-not-yet-'))
  roots.push(root)
  const dir = join(root, NAME)
  cpSync(join(KIT, 'sample-flow', NAME), dir, { recursive: true })
  const path = join(dir, file)
  const text = readText(path)
  assert.equal(text.split(from).length, 2, `${file}: ${from}`)
  writeFileSync(path, text.replace(from, () => to))
  return checkFolder(dir).findings.filter(f => f.severity === 'error').map(f => f.message)
}

const STEP = '\nsteps:\n'
const step = (lines: string) => `${STEP}  tried:\n    label: 試す\n    start: ai_turn\n    procedure: { default: steps/propose.md }\n    tools: [records]\n    actions: []\n    creates: []\n${lines}`
const FOR = '    for: { type: voice, state: arrived }\n'
const sends = (slot: string) => step(`${FOR}    sends:\n      - ${slot}\n`).replace('tools: [records]', 'tools: [records, outbound_draft]')
const TYPE = 'types/voice.md'

/** Each line's attempt, and the words it must be stopped with (a stop for another reason proves nothing). */
const ATTEMPTS: Record<string, { said: RegExp; now: () => string[] }> = {
  'other-business-records': { said: /型「deal」.*渡せるのは自分の型だけ/, now: () => stopped('plugin.yaml', '\nui:\n', '\nhands:\n  bridge:\n    voice: { fields: [title] }\n    deal: { fields: [title] }\nui:\n') },
  'site-without-a-person': { said: /browser_skills は、start: person の手順だけ/, now: () => stopped('plugin.yaml', STEP, step('    for: { type: voice, state: arrived }\n    browser_skills: [goods-form]\n')) },
  'start-on-a-mail': { said: /「mail_from_counterpart」: このきっかけはまだ使えません/, now: () => stopped('plugin.yaml', STEP, step('    when: { mail_from_counterpart: { about: voice } }\n')) },
  'company-changes-the-limit': { said: /when の「due」の gte は1つの値/, now: () => stopped(TYPE, 'actions:\n', 'rules:\n  over: { when: { due: { gte: { setting: last_day } } }, need: { section: { filled: true } }, say: 確かめてください }\nactions:\n') },
  'rule-on-the-state': { said: /when の「state」は、この型の欄/, now: () => stopped(TYPE, 'actions:\n', 'rules:\n  over: { when: { state: replied }, need: { title: { filled: true } }, say: 確かめてください }\nactions:\n') },
  'record-moves-after-a-request': { said: /on_sent は、sends が省けないメール1つだけ/, now: () => stopped('plugin.yaml', STEP, sends('{ slot: asked, kind: operation, operation: apply }\n    on_sent: reply')) },
  'invite-to-an-event': { said: /「tried」の kind は mail か operation/, now: () => stopped('plugin.yaml', STEP, sends('{ slot: tried, kind: event }')) },
  'free-times-of-others': { said: /tools「calendar_free_slots」という道具はありません/, now: () => stopped('plugin.yaml', STEP, step(FOR).replace('tools: [records]', 'tools: [records, calendar_free_slots]')) },
  'answer-a-form': { said: /「tried」の kind は mail か operation/, now: () => stopped('plugin.yaml', STEP, sends('{ slot: tried, kind: form }')) },
}

test('README の「今できない事」と、ここで試す物は同じ', () => {
  assert.deepEqual([...LINES].sort(), Object.keys(ATTEMPTS).sort())
})

test('「今できない事」は、どれも今の本体の決まりが断る', async t => {
  for (const [id, a] of Object.entries(ATTEMPTS)) await t.test(id, () => { assert.match(a.now().join('\n'), a.said) })
})
