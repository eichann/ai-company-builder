// Rule parity: the name and path rules the server, the desktop app and the
// admin console share must give the same answers on one corpus. Since R2 they
// live in ONE copy, shared/core/ (paths.ts, names.ts, instruction-files.ts);
// what remains to check is that every caller still goes through it, and that
// the copies kept apart ON PURPOSE agree where they must:
//
//   path keys                  shared/core pathKey / nameKey / normalizeRepoPath
//                              (server, app incl. sparse-paths, paths/check
//                              contract) vs push-check rules foldAsciiCase
//                              (bytewise over latin1 — separate by design)
//   department folder names    shared/core names.ts; admin lib/folder-name.ts and
//                              the app's NewFolderDialog.tsx must use it
//   skill folder names         shared/core names.ts; NewSkillWizard.tsx and
//                              CopySkillModal.tsx must use it
//   AI instruction files       shared/core instruction-files.ts (app guard, push
//                              policy) vs push-check rules.ts INSTRUCTION_FILE_RE
//                              (bytewise regex built from the core's names)
//   agent config               shared/core agent-config.ts isAgentConfig (app
//                              guards) vs push-check rules.ts protectedPaths +
//                              agentFolderPaths (bytewise, built from its patterns)
//
// Intended differences (backslashes, '.' segments, NFD in the push checker, a
// local-only Unicode fold) are pinned explicitly below.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { foldAsciiCase as clientFold, normalizeRepoPath } from '../shared/write-access'
import { pathKey as sparsePathKey } from '../shared/sparse-paths'
import { editorOverwriteBackupPlan } from '../shared/editor-disk-state'
import { normalizeReservedPath } from '../../shared/types/private-folders'
import { pathKey as serverPathKey } from '../../shared/core/paths'
import { isValidFolderName as coreFolderName, isValidSkillName, sanitizeSkillNameInput, suggestSkillName } from '../../shared/core/names'
import { instructionFileAllowed, skillFileAllowed } from '../../server/src/lib/push-check/policy'
import { agentFolderPaths, foldAsciiCase as hookFold, instructionFilePaths, localOnlyPaths, personalPaths, protectedPaths, skillFilePaths } from '../../server/src/lib/push-check/rules'
import { isAgentConfig } from '../../shared/core/agent-config'
import { isLocalOnlyPath as coreLocalOnly, isPersonalFolderPath } from '../../shared/core/local-folders'
import { isSkillFile, mayChangeSkillFile } from '../../shared/core/skill-files'
import * as adminFolderNameModule from '../../admin/src/lib/folder-name'
import { isInstructionFile, mayChangeInstructionFile } from '../electron/write-guard'

// admin/ is a CommonJS-typed package: tsx exposes its named exports on `default`.
const adminFolderName: (s: string) => boolean = (adminFolderNameModule as unknown as { default?: typeof adminFolderNameModule }).default?.isValidFolderName
  ?? adminFolderNameModule.isValidFolderName

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** A renderer component that must take a rule from shared/core/names.ts instead of keeping its own regex. */
function assertUsesCoreNames(rel: string, names: string[]) {
  const source = readFileSync(join(repo, rel), 'utf8')
  const m = source.match(/import \{([^}]*)\} from '(?:\.\.\/)+shared\/core\/names'/)
  assert.ok(m, `${rel}: imports nothing from shared/core/names`)
  for (const n of names) assert.ok(m[1].split(',').map(x => x.trim()).includes(n), `${rel}: does not import ${n} from shared/core/names`)
  assert.doesNotMatch(source, /\/\^\[(\\w|a-z0-9)/, `${rel}: keeps a regex literal of its own for the rule`)
}

// ---------------------------------------------------------------------------
// Path key: NFC + A–Z only
// ---------------------------------------------------------------------------

const PATHS = [
  '営業部/提案書.md', 'Sales/Q1/Report.MD', 'sales/q1/report.md', 'SALES', 'がいど/ガイド',
  'がいど/ガイド'.normalize('NFD'), 'Café/É/é', 'Café/É'.normalize('NFD'), 'ｓａｌｅｓ/Ｓａｌｅｓ', 'Σίσυφος/ΣΑΣ',
  'İstanbul/ı', 'Kelvin/K', 'ß/ẞ', '.claude/Skills/My-Skill/SKILL.md', 'a/b/c/d/e/f/g/h', '人事/評価/2026 年度/Ａ.xlsx',
]

test('path keys: every copy computes the same NFC + A–Z-folded key', () => {
  for (const p of PATHS) {
    const expected = p.normalize('NFC').replace(/[A-Z]/g, c => c.toLowerCase())
    const keys: Record<string, string> = {
      'client normalizeRepoPath + foldAsciiCase': clientFold(normalizeRepoPath(p) ?? '<null>'),
      'client sparse-paths pathKey': sparsePathKey(p),
      'shared normalizeReservedPath': normalizeReservedPath(p),
      'shared/core pathKey (server)': serverPathKey(p),
      // The push checker folds git's raw bytes read as latin1 (LC_ALL=C): UTF-8
      // multi-byte sequences never contain 0x41–0x5A, so on NFC input it is the
      // same function. It does not NFC-normalise: git hands it the bytes as pushed.
      'server push-check foldAsciiCase (bytewise)': Buffer.from(hookFold(Buffer.from(p.normalize('NFC'), 'utf8').toString('latin1')), 'latin1').toString('utf8'),
    }
    for (const [copy, key] of Object.entries(keys)) assert.equal(key, expected, `${copy}(${JSON.stringify(p)})`)
  }
})

test('path keys: the intended differences between the copies', () => {
  // Backslashes: the client and the paths/check contract treat '\\' as a
  // separator (paths typed on Windows); the server's own keys only see paths
  // git produced, which never contain one as a separator.
  assert.equal(normalizeReservedPath('a\\B'), 'a/b')
  assert.equal(clientFold(normalizeRepoPath('a\\B')!), 'a/b')
  assert.equal(serverPathKey('a\\B'), 'a\\b')
  // '.' / '..': the client's path normaliser refuses them; key functions keep them.
  assert.equal(normalizeRepoPath('a/../b'), null)
  assert.equal(serverPathKey('a/../b'), 'a/../b')
  // The push checker is bytewise: an NFD name is NOT the same key as its NFC
  // spelling there (everything else normalises first).
  const nfd = 'がいど'.normalize('NFD')
  assert.notEqual(hookFold(Buffer.from(nfd, 'utf8').toString('latin1')), hookFold(Buffer.from('がいど', 'utf8').toString('latin1')))
  // A local-only copy folds full Unicode case (toLowerCase), not A–Z only:
  // deciding where the editor keeps an overwrite backup it treats "É" as "é"
  // — over-inclusive (the private backup location), never the other way.
  const plan = (privateFolder: string, file: string) => editorOverwriteBackupPlan({
    rootPath: '/c', filePath: `/c/${file}`, privateFolders: [privateFolder], insideNestedRepo: false, now: new Date(0),
  })
  for (const p of PATHS) {
    const r = plan(p, `${p.replace(/[A-Z]/g, c => c.toLowerCase())}/x.md`)
    assert.ok('privateFolder' in r && r.privateFolder, `A–Z variants agree with the shared key: ${p}`)
  }
  const unicode = plan('É', 'é/x.md')
  assert.ok('privateFolder' in unicode && unicode.privateFolder, 'editor backup plan folds É/é (Unicode lowercase)')
  assert.notEqual(serverPathKey('É'), serverPathKey('é'), 'the shared rule does not')
})

// ---------------------------------------------------------------------------
// Department folder names (also private folder names: the server uses the same rule)
// ---------------------------------------------------------------------------

const FOLDER_NAMES: Array<[string, boolean]> = [
  ['営業部', true], ['sales', true], ['Sales-2026.v1', true], ['dev_team', true], ['0start', true], ['_x', true],
  ['ひらがな', true], ['カタカナー', true], ['漢字', true], ['ゟ', true], ['ヿ', true], ['鿿', true], ['぀', true], ['゠', true], ['一', true],
  ['.hidden', false], ['-x', false], ['a b', false], ['a/b', false], ['', false], ['営業 部', false], ['a\\b', false],
  ['ｓａｌｅｓ', false], ['Ａ', false], ['㐀', false], ['\uF900', false], ['café', false], ['ＡＢ', false], ['a\n', false],
  ['ﾃｽﾄ', false], ['🙂', false], ['〜', false], ['・', true], ['x.', true], ['々', false],
]

test('department folder names: server, admin and the app accept exactly the same names', () => {
  const copies: Record<string, (s: string) => boolean> = {
    'shared/core names.ts isValidFolderName (server, app)': coreFolderName,
    'admin lib/folder-name.ts isValidFolderName': adminFolderName,
  }
  for (const [name, expected] of FOLDER_NAMES) {
    for (const [copy, accepts] of Object.entries(copies)) {
      assert.equal(accepts(name), expected, `${copy}(${JSON.stringify(name)})`)
    }
  }
  assertUsesCoreNames('client/src/features/files/components/NewFolderDialog.tsx', ['isValidFolderName'])
})

// ---------------------------------------------------------------------------
// Skill folder names
// ---------------------------------------------------------------------------

const SKILL_NAMES: Array<[string, boolean]> = [
  ['my-skill', true], ['skill_2', true], ['0abc', true], ['a', true], ['a'.repeat(50), true],
  ['My-Skill', false], ['-skill', false], ['_skill', false], ['skill.md', false], ['my skill', false], ['', false],
  ['スキル', false], ['ｓｋｉｌｌ', false], ['skill/sub', false], ['café', false],
]

test('skill folder names: one rule, used by the wizard and the copy dialog', () => {
  for (const [name, expected] of SKILL_NAMES) assert.equal(isValidSkillName(name), expected, `isValidSkillName(${JSON.stringify(name)})`)
  // Suggestions and typed input always end up valid (or empty while typing).
  for (const display of ['My Skill', '営業レポート', '  --A b--  ', 'x'.repeat(80), 'Café au lait']) {
    assert.ok(isValidSkillName(suggestSkillName(display, 'new-skill')), `suggestSkillName(${JSON.stringify(display)})`)
  }
  assert.equal(suggestSkillName('営業', 'new-skill'), 'new-skill')
  assert.equal(sanitizeSkillNameInput('My Skill_2!'), 'myskill_2')
  for (const rel of ['client/src/features/skills/components/NewSkillWizard.tsx', 'client/src/features/skills/components/CopySkillModal.tsx']) {
    assertUsesCoreNames(rel, ['isValidSkillName', 'sanitizeSkillNameInput', 'suggestSkillName'])
  }
})

// ---------------------------------------------------------------------------
// AI instruction files (CLAUDE.md, CLAUDE.local.md, AGENTS.md, AGENTS.override.md)
// ---------------------------------------------------------------------------

test('AI instruction files: the chat guard and the push check name the same files and the same managers', () => {
  const files = [
    'CLAUDE.md', 'claude.md', 'Claude.MD', 'CLAUDE.local.md', 'claude.LOCAL.md', 'AGENTS.md', 'agents.md', '営業部/CLAUDE.md',
    'a/b/c/AGENTS.md', 'CLAUDE.md.bak', 'MY-CLAUDE.md', 'CLAUDE.markdown', 'CLAUDE', 'ＣＬＡＵＤＥ.md', 'AGENT.md', 'claude.md/x.txt',
    'CLAUDE.local.md.txt', 'docs/agents.MD', 'AGENTS.override.md', 'x/agents.OVERRIDE.md', 'AGENTS.override.md.bak', 'AGENTS-override.md',
    '.claude/rules/a.md', '営業部/.claude/rules/x/y.MD', '.Claude/Rules/a.md', '.claude/rules/run.sh', '.claude/rules', '.claude/rules/.md',
    '.claude/ruleset/a.md', 'claude/rules/a.md', '.claude/ruleſ/a.md', '.ｃlaude/rules/a.md', 'x.claude/rules/a.md',
  ]
  for (const f of files) {
    // The push checker matches git's bytes read as latin1.
    const server = instructionFilePaths([Buffer.from(f, 'utf8').toString('latin1')]).length > 0
    assert.equal(isInstructionFile(f), server, `isInstructionFile(${JSON.stringify(f)})`)
  }
  const managed = ['営業部', 'Dev', 'がいど'.normalize('NFD')]
  const paths = [
    'CLAUDE.md', '営業部/CLAUDE.md', '営業部/提案/AGENTS.md', '営業部2/CLAUDE.md', 'dev/CLAUDE.md', 'DEV/x/CLAUDE.md',
    'Dev/CLAUDE.md', 'がいど/CLAUDE.md', 'がいど'.normalize('NFD') + '/x/CLAUDE.md', '人事/CLAUDE.md', '営業/CLAUDE.md',
  ]
  for (const p of paths) {
    const client = mayChangeInstructionFile({ role: 'member', managedFolders: managed }, p)
    assert.equal(client, instructionFileAllowed(p, managed), `manager of ${managed.join(', ')} changes ${JSON.stringify(p)}`)
  }
  for (const role of ['owner', 'admin']) assert.equal(mayChangeInstructionFile({ role, managedFolders: [] }, 'CLAUDE.md'), true)
})

test('skill files: the core and the push checker\'s bytewise regex agree on what is one and who may change it', () => {
  const files = [
    '.claude/skills/a/SKILL.md', '.claude/skills/a/make.py', '.claude/agents/x', '.claude/commands/y.md', '.claude/skills', '.claude/commands',
    '営業部/.claude/skills/a/run.sh', 'a/b/.claude/agents/z.py', '.Claude/Skills/a/x', '.CLAUDE/COMMANDS/y', 'がいど'.normalize('NFD') + '/.claude/skills/x',
    '.claude/ſkills/x.py', '.claude/sKills/x.py', '.ｃｌａｕｄｅ/agents/y', '.cl\u200Daude/commands/z',
    '.claude/notes.md', '.claude/skillset/x', '.claude/skills.md', 'claude/skills/x', 'x.claude/skills/y', '.claude', 'skills/a.py', '.claude/hooks/x',
    '.agents/skills/a/SKILL.md', '営業部/.Agents/Skills/a/run.py', '.agents/skills', '.agentſ/skills/x', '.agents/plugins/x', '.agents/agents/x', 'agents/skills/x',
  ]
  for (const f of files) {
    assert.equal(isSkillFile(f), skillFilePaths([Buffer.from(f, 'utf8').toString('latin1')]).length > 0, `isSkillFile(${JSON.stringify(f)})`)
  }
  const paths = ['.claude/skills/a/x.py', '営業部/.claude/skills/a/x.py', '営業部2/.claude/skills/x', 'dev/.claude/agents/y', 'がいど/.claude/commands/z', 'がいど'.normalize('NFD') + '/.claude/commands/z', '人事/.claude/skills/x']
  const cases = [
    { managedFolders: ['営業部'], skillEditing: { everywhere: false, folders: [] } },
    { managedFolders: [], skillEditing: { everywhere: false, folders: ['Dev', 'がいど'.normalize('NFD')] } },
    { managedFolders: [], skillEditing: { everywhere: true, folders: [] } },
    { managedFolders: [], skillEditing: { everywhere: false, folders: [] } },
  ]
  for (const c of cases) {
    for (const p of paths) {
      assert.equal(mayChangeSkillFile({ role: 'member', ...c }, p), skillFileAllowed(p, c.managedFolders, c.skillEditing), `${JSON.stringify(c)} changes ${JSON.stringify(p)}`)
    }
  }
  for (const role of ['owner', 'admin']) assert.equal(mayChangeSkillFile({ role, managedFolders: [], skillEditing: cases[3].skillEditing }, '.claude/skills/x'), true)
})

test('agent config: the core and the push checker\'s bytewise regexes agree on what only owners/admins may change', () => {
  const files = [
    // named config
    '.mcp.json', 'a/.MCP.json', '.claude/settings.json', 'x/.claude/Settings.Local.json', '.claude/hooks/run.sh', '.claude/hooks',
    '.codex/config.toml', 'a/.Codex/rules/x', '.codex', '.claude', '.claude/hooks/CLAUDE.md', '.mcp.jſon', '.claude/hooKs/x',
    // default-deny in .claude/ and .agents/
    '.claude/output-styles/x.md', '.claude/statusline.sh', '.claude/agent-memory/r/MEMORY.md', '営業部/.claude/scripts/a.py',
    '.agents/plugins/marketplace.json', '.Agents/x', 'a/.agents', '.claude/rules/run.sh', '.claude/.DS_Store', '.claudе/x'.replace('е', 'e'),
    '.ｃlaude/x', '.cl\u200Daude/launch.json', '.claude/skillset/x', '.claude/skills.md',
    // their own rules, or nothing at all
    '.claude/skills/a/run.py', '.claude/agents/a.md', '.claude/commands/c.md', '.agents/skills/a/run.py', '.claude/rules/a.md',
    '.claude/CLAUDE.md', '.claude/x/AGENTS.md', 'CLAUDE.md', 'docs/claude/x.md', 'x.claude/y', '.claudex/y', 'agents/x', '.agentsx/y',
    'README.md', '.acb/types/task.md',
  ]
  for (const f of files) {
    const bytes = [Buffer.from(f, 'utf8').toString('latin1')]
    const server = protectedPaths(bytes).length > 0 || agentFolderPaths(bytes).length > 0
    assert.equal(isAgentConfig(f), server, `isAgentConfig(${JSON.stringify(f)})`)
  }
  // The kinds with their own rules are never also listed as agent config.
  for (const f of ['.claude/skills/a/run.py', '.agents/skills/a/x', '.claude/rules/a.md', '営業部/.claude/CLAUDE.md']) {
    assert.equal(agentFolderPaths([f]).length, 0, f)
    assert.equal(isAgentConfig(f), false, f)
  }
})

// ---------------------------------------------------------------------------
// Folders that never leave a PC (.backups, .workspace, .personal; audit #8)
// ---------------------------------------------------------------------------

const LOCAL_FOLDER_PATHS = [
  '.backups/2026/x.md', 'a/.Workspace/tmp.txt', '.backups', 'b/.workspace', '.backupſ/x', 'd/.worKspace', '.ｂackups/x',
  '.personal/a', 'x/.PERSONAL/b', 'x/.personal/.gitignore', '.personal/.gitignore', 'x/.personal/sub/.gitignore', 'y/.personal',
  '営業部/.perſonal/memo.md', 'x/.perſonal/.gitignore', '.personal/.personal/.gitignore',
  '.backupsx/a', 'c/backups/a', 'personal/x', 'a.personal/x', '.workspacex', 'README.md', '営業部/.personalx/a',
]

test('local folders: the push checker and the app\'s sync ask one rule (a link in their place and look-alikes included)', () => {
  for (const f of LOCAL_FOLDER_PATHS) {
    const bytes = [Buffer.from(f, 'utf8').toString('latin1')]
    assert.equal(localOnlyPaths(bytes).length > 0, coreLocalOnly(f), `[LOCAL_ONLY_PATH] ${JSON.stringify(f)}`)
    assert.equal(personalPaths(bytes).length > 0, isPersonalFolderPath(f), `[PERSONAL_PATH] ${JSON.stringify(f)}`)
  }
  for (const f of ['.backups', 'b/.workspace', '.backupſ/x', 'y/.personal', '営業部/.perſonal/memo.md']) {
    assert.ok(coreLocalOnly(f) || isPersonalFolderPath(f), `${f} is never shared`)
  }
  for (const f of ['x/.personal/.gitignore', '.backupsx/a', 'a.personal/x', 'README.md', '資料／.workspace／案.md', '資料/.workspace／/案.md', '資料/／.personal/案.md']) {
    assert.ok(!coreLocalOnly(f) && !isPersonalFolderPath(f), `${f} is shared as usual`)
  }
})

/**
 * Inventory: no code that decides what may be shared keeps its own pattern
 * for these folder names — the push checker and sync once each had one, both
 * requiring a trailing "/", so a link named like the folder passed both.
 * A regex naming one is allowed only in shared/core/local-folders.ts, or in a
 * file listed here with why it is not that decision.
 */
const LOCAL_FOLDER_REGEX_ELSEWHERE: Record<string, string> = {
  'client/electron/features/fs/watchers.ts': 'the file watcher skips them for speed; it decides nothing about sharing',
}

test('local folders: no other regex names .backups / .workspace / .personal', () => {
  const roots = ['server/src', 'client/electron', 'client/shared', 'shared/core']
  const found = new Set<string>()
  const walk = (rel: string) => {
    for (const name of readdirSync(join(repo, rel))) {
      const child = `${rel}/${name}`
      if (name === 'node_modules') continue
      if (statSync(join(repo, child)).isDirectory()) { walk(child); continue }
      if (!/\.(ts|tsx|mjs)$/.test(name) || /\.test\.tsx?$/.test(name) || child === 'shared/core/local-folders.ts') continue
      const code = readFileSync(join(repo, child), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
      if (/\\\.(personal|backups|workspace)|backups\|workspace|workspace\|backups/i.test(code)) found.add(child)
    }
  }
  for (const r of roots) walk(r)
  assert.deepEqual([...found].sort(), Object.keys(LOCAL_FOLDER_REGEX_ELSEWHERE).sort(),
    'a regex naming a local folder: ask shared/core/local-folders.ts instead, or list the file with why it decides nothing about sharing')
})
