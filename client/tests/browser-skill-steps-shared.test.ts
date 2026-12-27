// A company Skill's steps when this PC has none of them yet (electron/features/browser/skill-steps.ts): a Skill the company
// just got works in the next consultation without a sync. Guards, each failing when removed: only the very text the server
// sealed passes; steps here are never replaced; nothing is written to the PC; a file not read whole gives no steps.
import { afterEach, beforeEach, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { skillStepsHereOrShared } from '../electron/features/browser/skill-steps'
import { browserSkillStepsCheck, browserSkillStepsSeal, browserSkillStepsText, type BrowserSkillStepFile } from '../../shared/core/browser-skill-steps'

const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex')
let root: string
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-steps-')) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

/** The server's read as it answers (server/src/lib/company-files.ts `readContent`): lines without their breaks, and the size. */
const server = (files: Record<string, string>, over: Record<string, object | 'down'> = {}) => {
  const asked: string[] = []
  return {
    asked,
    get: async (_c: string, _route: string, q: Record<string, unknown>) => {
      const p = String(q.path)
      asked.push(p)
      if (over[p] === 'down') throw Object.assign(new Error('x'), { code: 'OFFLINE' })
      if (files[p] === undefined) throw Object.assign(new Error('x'), { code: 'NOT_FOUND' })
      const lines = files[p].split('\n').map(l => l.replace(/\r$/, ''))
      if (lines.at(-1) === '') lines.pop()
      const limit = Number(q.limit ?? 2000)
      return { content: lines.slice(0, limit).join('\n'), size: Buffer.byteLength(files[p]), hasMore: lines.length > limit, truncated: false, ...over[p] as object | undefined }
    },
  }
}
const read = (files: ReturnType<typeof server>, skill: string) => skillStepsHereOrShared({ validate: p => p, files: files as never }, 'co-1', root, skill)
const sealOf = (...files: BrowserSkillStepFile[]) => browserSkillStepsSeal(browserSkillStepsText(files), sha)
const steps = '# 備品を登録する\n\n1. 開く\n'
const at = '.claude/skills/shelf'

for (const [what, skill, dir, text] of [
  ['the company\'s', 'shelf', at, steps],
  ['the company\'s, longer than one read\'s usual 2000 lines', 'shelf', at, '1\n'.repeat(3000)],
  ['a department\'s, its last line without a break', '営業/.claude/skills/seats', '営業/.claude/skills/seats', '# 席を予約する\n1. 開く'],
] as const) {
  it(`${what}: none here, so the server's are read, exactly as sealed, and nothing is written here`, async () => {
    const s = server({ [`${dir}/SKILL.md`]: text, [`${dir}/site-notes.md`]: '注意\n' })
    const got = browserSkillStepsCheck(sealOf({ name: 'SKILL.md', text }, { name: 'site-notes.md', text: '注意\n' }), await read(s, skill), sha)
    assert.equal(got.ok && got.steps, `# SKILL.md\n${text}\n\n# site-notes.md\n注意\n`)
    assert.deepEqual(fs.readdirSync(root), [])
  })
}

it('what the server has now but did not seal is not used', async () => {
  const got = browserSkillStepsCheck(sealOf({ name: 'SKILL.md', text: steps }), await read(server({ [`${at}/SKILL.md`]: `${steps}2. 別の事\n` }), 'shelf'), sha)
  assert.deepEqual(got, { ok: false, problem: 'steps-changed' })
})

it('steps on this PC are never replaced by the server\'s: put right here, the run still stops', async () => {
  fs.mkdirSync(path.join(root, at), { recursive: true })
  fs.writeFileSync(path.join(root, at, 'SKILL.md'), '手元で直した\n')
  const s = server({ [`${at}/SKILL.md`]: steps })
  assert.deepEqual(browserSkillStepsCheck(sealOf({ name: 'SKILL.md', text: steps }), await read(s, 'shelf'), sha), { ok: false, problem: 'steps-changed' })
  assert.deepEqual(s.asked, [])
})

it('not read whole, or the server not reached for one of them: no steps, never a part', async () => {
  const files = { [`${at}/SKILL.md`]: steps, [`${at}/site-notes.md`]: '注意\n' }
  for (const s of [
    server(files, { [`${at}/site-notes.md`]: 'down' }), server(files, { [`${at}/SKILL.md`]: { hasMore: true } }), server(files, { [`${at}/SKILL.md`]: { truncated: true } }),
    server({ ...files, [`${at}/SKILL.md`]: '一\r\n二\n三\n四\n' }),
  ]) assert.deepEqual(await read(s, 'shelf'), { kind: 'none' })
  assert.deepEqual(await read(server({ ...files, [`${at}/SKILL.md`]: 'x'.repeat(65 * 1024) }), 'shelf'), { kind: 'too-large' })
})

it('line breaks of the Windows way are put back as they were, letter for letter: the seal is of the file itself', async () => {
  const text = '一\r\n二\r\n'
  assert.deepEqual(await read(server({ [`${at}/SKILL.md`]: text }), 'shelf'), browserSkillStepsText([{ name: 'SKILL.md', text }]))
})

it('a name that is no Skill place asks the server nothing', async () => {
  const s = server({})
  assert.equal(await read(s, '../秘密'), null)
  assert.deepEqual(s.asked, [])
})
