// The chosen Skill (plugins.md "The chosen Skill", design memo 2026-12-11 §3-4): the request names the Skill by its place,
// so `/<name>` is exactly that one whatever else has the name, and a Skill deeper than a department is found (its folder
// is handed first). Measured 2026-12-12: without it Claude runs the root's same-named Skill, the first added department's
// between two, and none deeper; Codex gets no department Skill. Main trusts nothing of the request: a real SKILL.md inside
// the company, reached through no link, in no folder left out. A request without it (an older renderer) is unchanged.
import { test } from 'node:test'
import { trustingChatPlace } from './chat-place-trusting.ts'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { MockLanguageModelV3 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { CHOSEN_SKILL_MAX_DEPTH, chosenSkillPathOf } from '../shared/chosen-skill'
import { chosenSkill } from '../electron/features/chat/chosen-skill'
import { buildChatRequestBody, type ChatRequestSources } from '../src/features/chat/chatRequestBody'
import { makeTempDir } from '../../shared/testing/temp-dirs'

test('the request names a Skill folder by its company-relative place; anything else is no choice', () => {
  assert.deepEqual(chosenSkillPathOf({ path: '.claude/skills/foo' }), { path: '.claude/skills/foo', place: '', name: 'foo' })
  assert.deepEqual(chosenSkillPathOf({ path: '営業部/案件A/.claude/skills/foo' }), { path: '営業部/案件A/.claude/skills/foo', place: '営業部/案件A', name: 'foo' })
  const deep = `${Array.from({ length: CHOSEN_SKILL_MAX_DEPTH + 1 }, (_, i) => `d${i}`).join('/')}/.claude/skills/x`
  for (const bad of [
    undefined, null, 'x', { path: 42 }, { path: '' }, { path: '/abs/.claude/skills/x' }, { path: '../.claude/skills/x' },
    { path: '営業部/../.claude/skills/x' }, { path: '.git/.claude/skills/x' }, { path: '営業部/.claude/skills/x/SKILL.md' },
    { path: '営業部/.claude/agents/x' }, { path: '営業部//.claude/skills/x' }, { path: '営業部\\x/.claude/skills/y' },
    { path: '営業部/.claude/skills/.hidden' }, { path: 'ガ/.claude/skills/x'.normalize('NFD') }, { path: deep },
  ]) assert.equal(chosenSkillPathOf(bad), null, JSON.stringify(bad))
})

function world() {
  const base = fs.realpathSync(makeTempDir('acb-chosen-skill-'))
  const root = path.join(base, '会社')
  const outside = path.join(base, 'outside')
  const skill = (dir: string, name = 'foo') => {
    fs.mkdirSync(path.join(dir, '.claude', 'skills', name), { recursive: true })
    fs.writeFileSync(path.join(dir, '.claude', 'skills', name, 'SKILL.md'), '# x\n')
  }
  skill(root)
  skill(path.join(root, '営業部'))
  skill(path.join(root, '総務'))
  skill(path.join(root, '営業部', '案件A'))
  skill(path.join(root, '外した部署'))
  skill(outside)
  fs.mkdirSync(path.join(root, '途中'), { recursive: true })
  fs.symlinkSync(outside, path.join(root, '途中', 'リンク'))
  fs.mkdirSync(path.join(root, '空', '.claude', 'skills', 'foo'), { recursive: true }) // no SKILL.md
  return { root, base, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) }
}

test('main hands only a real SKILL.md inside the company, through no link, in no folder left out, from the root itself', async () => {
  const w = world()
  try {
    const at = (p: string, extra: Partial<{ workingDirectory: string; notDownloaded: string[] }> = {}) =>
      chosenSkill({ companyRoot: w.root, workingDirectory: w.root, requested: { path: p }, ...extra })
    assert.deepEqual(await at('営業部/案件A/.claude/skills/foo'),
      { path: '営業部/案件A/.claude/skills/foo', place: '営業部/案件A', name: 'foo', placeFolder: path.join(w.root, '営業部', '案件A') })
    assert.equal((await at('.claude/skills/foo'))?.placeFolder, null)
    assert.equal(await at('途中/リンク/.claude/skills/foo'), null)
    assert.equal(await at('空/.claude/skills/foo'), null)
    assert.equal(await at('無い/.claude/skills/foo'), null)
    assert.equal(await at('外した部署/.claude/skills/foo', { notDownloaded: ['外した部署'] }), null)
    assert.equal(await at('営業部/案件A/.claude/skills/foo', { notDownloaded: ['営業部/案件A'] }), null)
    assert.equal(await at('営業部/.claude/skills/foo', { workingDirectory: path.join(w.root, '営業部') }), null)
  } finally { w.cleanup() }
})

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }

async function turnOf(root: string, body: Record<string, unknown>) {
  const { startChatServer } = await import('../electron/chat-server')
  let request: { skillFolders?: string[] } | undefined
  let system = ''
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    getWriteGuard: () => ({ root, getAccess: () => undefined }),
    departmentSkillFolders: async () => [path.join(root, '営業部'), path.join(root, '総務')],
    chosenSkill: (input: { companyRoot: string; workingDirectory: string; requested: unknown }) => chosenSkill(input),
    createConnection: () => ({
      id: 'claude-code', ownsConversation: true, authenticationError: () => undefined, readMetadata: () => ({}),
      createTitleModel: () => { throw new Error('no title') },
      createChatModel: (req: { skillFolders?: string[] }) => {
        request = req
        return new MockLanguageModelV3({
          doStream: async (options: { prompt: Array<{ role: string; content: unknown }> }) => {
            system = options.prompt.filter(m => m.role === 'system').map(m => String(m.content)).join('\n')
            return { stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'ok' }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage }] as never }) }
          },
        })
      },
    }),
  } as never)
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST', headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: '/foo ' }] }], companyId: 'co', companyRootPath: root, workingDirectory: root, appSessionId: 'conv-chosen-01', skillDepartments: ['営業部', '総務'], ...body }),
    })
    await res.text()
  } finally { server.server.close() }
  return { folders: request?.skillFolders, system }
}

test('the turn says which Skill /<name> is and hands its own folder first; an older request without it is as before', async () => {
  const w = world()
  try {
    const deep = await turnOf(w.root, { skill: { path: '営業部/案件A/.claude/skills/foo' } })
    assert.deepEqual(deep.folders, [path.join(w.root, '営業部', '案件A'), path.join(w.root, '営業部'), path.join(w.root, '総務')])
    assert.ok(deep.system.includes('営業部/案件A/.claude/skills/foo/SKILL.md'), deep.system)
    assert.match(deep.system, /同じ名前の Skill がほかの場所/)
    // A department's Skill already among the handed folders goes first, once.
    const dept = await turnOf(w.root, { skill: { path: '総務/.claude/skills/foo' } })
    assert.deepEqual(dept.folders, [path.join(w.root, '総務'), path.join(w.root, '営業部')])
    // The root's Skill: nothing more handed, still told which one.
    const rootSkill = await turnOf(w.root, { skill: { path: '.claude/skills/foo' } })
    assert.deepEqual(rootSkill.folders, [path.join(w.root, '営業部'), path.join(w.root, '総務')])
    assert.match(rootSkill.system, /全社の「foo」/)
    // An older renderer, or a choice main refuses: exactly today's turn.
    for (const body of [{}, { skill: { path: '途中/リンク/.claude/skills/foo' } }]) {
      const before = await turnOf(w.root, body)
      assert.deepEqual(before.folders, [path.join(w.root, '営業部'), path.join(w.root, '総務')])
      assert.doesNotMatch(before.system, /この相談で使う Skill/)
    }
  } finally { w.cleanup() }
})

test('the chosen Skill goes with the request that runs it, and with no later one', () => {
  const ref = <T>(current: T) => ({ current })
  const sources: ChatRequestSources = {
    authMode: ref('claude-code'), agentSession: ref(null), workingDirectory: ref('/w'), companyId: ref('c'), companyRootPath: ref('/w'),
    activeDepartment: ref(undefined), modelId: ref(undefined), effort: ref('medium'), promptSuggestions: () => true,
    appSessionId: ref('s1'), claudeSessionId: ref(null), pendingImages: ref([]), pendingFilePaths: ref([]), handoffRequest: ref(null),
    chosenSkill: ref({ path: '営業部/.claude/skills/quote' }),
  }
  assert.deepEqual(buildChatRequestBody(sources).skill, { path: '営業部/.claude/skills/quote' })
  assert.equal(buildChatRequestBody(sources).skill, undefined)
})
