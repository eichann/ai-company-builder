// Department Skills in an ordinary consultation (B1, plugins.md "Department Skills in a consultation"): the consultation
// works at the company root, and only real department folders inside it — named by the screen, checked by main, reached
// through no link — are handed to Claude Code as folders whose Skills it lists. An unattended step keeps its own read
// places only; a read-only conversation (とまり) gets none; an added folder's CLAUDE.md never loads from the shell's switch.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { claudeCode } from 'ai-sdk-provider-claude-code'
import { createClaudeConnection, type ClaudeConnectionConfig } from '../electron/agents/claude'
import { departmentSkillFolders } from '../electron/features/chat/department-skill-folders'
import { SKILL_DEPARTMENTS_MAX, skillDepartmentsFor, skillDepartmentsOf } from '../shared/department-skills'
import { buildChatRequestBody, type ChatRequestSources } from '../src/features/chat/chatRequestBody'

test('the request names only valid department folders, the shown one first, each once, at most the limit', () => {
  assert.deepEqual(skillDepartmentsFor('営業部', ['総務', '営業部', 'AI戦略推進']), ['営業部', '総務', 'AI戦略推進'])
  assert.deepEqual(skillDepartmentsOf(['..', '.claude', 'a/b', '', 42, '/abs', '営業部', 'EIGYO', 'eigyo']), ['営業部', 'EIGYO'])
  assert.equal(skillDepartmentsOf(Array.from({ length: 20 }, (_, i) => `d${i}`)).length, SKILL_DEPARTMENTS_MAX)
  assert.deepEqual(skillDepartmentsOf('営業部'), [])
})

function world() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acb-dept-skills-')))
  const root = path.join(base, '会社')
  const outside = path.join(base, 'outside')
  const skills = (dir: string) => fs.mkdirSync(path.join(dir, '.claude', 'skills', 'x'), { recursive: true })
  skills(path.join(root, '営業部'))
  fs.mkdirSync(path.join(root, '総務'), { recursive: true }) // no Skills
  fs.mkdirSync(path.join(root, 'ファイル', '.claude'), { recursive: true })
  fs.writeFileSync(path.join(root, 'ファイル', '.claude', 'skills'), '') // a file, not a folder
  skills(path.join(root, '外した部署')) // left out on this PC, a member's own ignored Skill still on disk
  skills(outside)
  fs.symlinkSync(outside, path.join(root, '外へのリンク'))
  fs.mkdirSync(path.join(root, '途中がリンク'), { recursive: true })
  fs.symlinkSync(path.join(outside, '.claude'), path.join(root, '途中がリンク', '.claude'))
  fs.mkdirSync(path.join(root, 'Skillsがリンク', '.claude'), { recursive: true })
  fs.symlinkSync(path.join(outside, '.claude', 'skills'), path.join(root, 'Skillsがリンク', '.claude', 'skills'))
  return { root, base, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) }
}

test('main hands only real department folders inside the company, reached through no link', async () => {
  const w = world()
  try {
    const departments = ['営業部', '総務', 'ファイル', '外へのリンク', '途中がリンク', 'Skillsがリンク', 'まだ無い部署', '外した部署']
    assert.deepEqual(await departmentSkillFolders({ companyRoot: w.root, workingDirectory: w.root, departments, notDownloaded: ['外した部署'] }), [path.join(w.root, '営業部')])
    // A consultation working anywhere but the company root itself gets none.
    assert.deepEqual(await departmentSkillFolders({ companyRoot: w.root, workingDirectory: path.join(w.root, '営業部'), departments }), [])
    assert.deepEqual(await departmentSkillFolders({ companyRoot: w.root, workingDirectory: w.base, departments }), [])
  } finally { w.cleanup() }
})

test('the request body carries the shown department and 所属, and nothing when there is none', () => {
  const ref = <T>(current: T) => ({ current })
  const sources = (shown: string | undefined, own: readonly string[]): ChatRequestSources => ({
    authMode: ref('claude-code' as const), agentSession: ref(null), workingDirectory: ref('/c'), companyId: ref('c1'), companyRootPath: ref('/c'),
    activeDepartment: ref(shown ? { name: shown, folder: shown } : undefined), modelId: ref(undefined), effort: ref('medium'),
    promptSuggestions: () => false, appSessionId: ref('s1'), claudeSessionId: ref(null), pendingImages: ref([]), pendingFilePaths: ref([]),
    handoffRequest: ref(null), ownDepartments: ref(() => own),
  } as unknown as ChatRequestSources)
  assert.deepEqual(buildChatRequestBody(sources('総務', ['営業部'])).skillDepartments, ['総務', '営業部'])
  assert.equal(buildChatRequestBody(sources(undefined, [])).skillDepartments, undefined)
})

const claudeConfig: ClaudeConnectionConfig = {
  getPermissionMode: () => 'bypassPermissions',
  isClaudeCodeAuthenticated: () => true,
  getClaudeCodeCliPath: () => '/test/claude',
  getShellEnv: () => ({ PATH: '/test', CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' }),
}

function optionsOf(request: Record<string, unknown>) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let options: any
  const factory = ((_model: string, o: unknown) => { options = o; return {} as ReturnType<typeof claudeCode> }) as typeof claudeCode
  createClaudeConnection(claudeConfig, factory).createChatModel({ workingDirectory: '/Users/m/会社', ...request })
  return options
}

test('Claude Code lists a consultation\'s department folders; an unattended step and a read-only conversation never get them', () => {
  const folders = ['/Users/m/会社/営業部']
  assert.deepEqual(optionsOf({ skillFolders: folders }).additionalDirectories, folders)
  assert.equal(optionsOf({ skillFolders: folders, ownTools: 'read' }).additionalDirectories, undefined)
  assert.deepEqual(optionsOf({ skillFolders: folders, unattended: { builtinTools: [], readDirs: ['/copy'] } }).additionalDirectories, ['/copy'])
  assert.equal(optionsOf({}).additionalDirectories, undefined)
})

test('an added folder\'s CLAUDE.md is never switched on from the member\'s shell', () => {
  assert.equal(optionsOf({ skillFolders: ['/Users/m/会社/営業部'] }).env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD, undefined)
})
