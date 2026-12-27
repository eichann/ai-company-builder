// The AI never writes inside a `.git` (audit #5, chat-write-guard.md "Git's own folder"): the app's
// git (sync, outside the agent's sandbox, with the sync pass in GIT_TOKEN) reads `.git/config`, so a
// line there — core.fsmonitor, a filter, an include — would run the AI's command on the next sync.
// Refused for every role (owners too), unknown access included, at any depth, in any spelling a
// disk folds to `.git`, and where a link leads.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { decideToolWrite, type WriteGuard } from '../electron/write-guard'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const ROOT = '/Users/me/会社'
const owner: WriteGuard = { root: ROOT, getAccess: () => ({ version: 'v', role: 'owner', all: true, scopes: [] }) }
const unknown: WriteGuard = { root: ROOT, getAccess: () => undefined }

test('Write / Edit / NotebookEdit and literal Bash redirects into a .git are refused for every role, at any depth', () => {
  const targets = [
    `${ROOT}/.git/config`,
    `${ROOT}/.git/hooks/pre-commit`,
    `${ROOT}/.git`, // a gitfile in its place would point git elsewhere
    `${ROOT}/営業部/評価/.git/config`, // a private folder's clone
    `${ROOT}/.workspace/repo/.git/config`,
    `${ROOT}/.GIT/config`, // APFS / NTFS fold A–Z case
    `${ROOT}/.Git/info/attributes`,
    `${ROOT}/.ｇｉｔ/config`, // NFKC look-alike
    `${ROOT}/.git./config`, // Windows drops a trailing dot
    `${ROOT}/GIT~1/config`, // NTFS short name
    `${ROOT}/GI7EBA~1/config`, // NTFS hashed short name
    `${ROOT}/.git::$INDEX_ALLOCATION/config`, // NTFS stream spelling
    '/tmp/elsewhere/.git/config', // outside the company too
  ]
  for (const guard of [owner, unknown]) {
    for (const target of targets) {
      for (const [tool, key] of [['Write', 'file_path'], ['Edit', 'file_path'], ['MultiEdit', 'file_path'], ['NotebookEdit', 'notebook_path']] as const) {
        const d = decideToolWrite(guard, tool, { [key]: target }, ROOT)
        assert.equal(d.deny, true, `${tool} ${target}`)
        if (d.deny) assert.match(d.message, /\.git/)
      }
    }
    assert.equal(decideToolWrite(guard, 'Write', { file_path: '.git/config' }, ROOT).deny, true)
    assert.equal(decideToolWrite(guard, 'Write', { file_path: '../.git/config' }, `${ROOT}/営業部`).deny, true)
    assert.equal(decideToolWrite(guard, 'Bash', { command: 'echo "[core] fsmonitor = x" >> .git/config' }, ROOT).deny, true)
    assert.equal(decideToolWrite(guard, 'Bash', { command: 'printf x | tee .git/hooks/post-checkout' }, ROOT).deny, true)
  }
})

test('with no write guard at all (none built, or building it failed), .git is still refused and nothing else', () => {
  for (const [tool, input] of [['Write', { file_path: `${ROOT}/.git/config` }], ['Edit', { file_path: '.GIT/config' }], ['Bash', { command: 'echo x >> .git/config' }]] as const) {
    assert.equal(decideToolWrite(undefined, tool, input, ROOT).deny, true, `${tool}`)
  }
  assert.equal(decideToolWrite(undefined, 'Write', { file_path: `${ROOT}/営業部/a.md` }, ROOT).deny, false)
  assert.equal(decideToolWrite(undefined, 'Bash', { command: 'git clone https://example.com/x.git' }, ROOT).deny, false)
})

test('names that only start like .git are left alone', () => {
  for (const name of ['.gitignore', '.gitattributes', '.github/workflows/a.yml', 'git/config', '.git-notes/a.md', 'a.git/x', '営業部/.gitkeep']) {
    assert.equal(decideToolWrite(owner, 'Write', { file_path: `${ROOT}/${name}` }, ROOT).deny, false, name)
  }
})

test('a link into .git is judged where it leads', () => {
  const tmp = makeTempDir('acb-agent-git-dir-')
  try {
    const root = path.join(tmp, 'company')
    fs.mkdirSync(path.join(root, '.git', 'hooks'), { recursive: true })
    fs.mkdirSync(path.join(root, 'notes'))
    fs.symlinkSync(path.join(root, '.git'), path.join(root, 'notes', 'link'))
    const guard: WriteGuard = { root, getAccess: () => ({ version: 'v', role: 'owner', all: true, scopes: [] }) }
    assert.equal(decideToolWrite(guard, 'Write', { file_path: path.join(root, 'notes', 'link', 'config') }, root).deny, true)
    assert.equal(decideToolWrite(guard, 'Write', { file_path: path.join(root, 'notes', 'link', 'hooks', 'pre-commit') }, root).deny, true)
    assert.equal(decideToolWrite(guard, 'Write', { file_path: path.join(root, 'notes', 'a.md') }, root).deny, false)
    // A dangling link: writing through it would create its target inside .git.
    fs.symlinkSync(path.join(root, '.git', 'info', 'attributes'), path.join(root, 'notes', 'alias'))
    assert.equal(decideToolWrite(guard, 'Write', { file_path: path.join(root, 'notes', 'alias') }, root).deny, true)
    fs.symlinkSync('../.git/newdir', path.join(root, 'notes', 'rel'))
    assert.equal(decideToolWrite(guard, 'Write', { file_path: path.join(root, 'notes', 'rel', 'x') }, root).deny, true)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('with no guard, the folder a call works in is judged as the disk has it, however its first slashes are written', () => {
  const at = fs.realpathSync(makeTempDir('acb-git-dir-'))
  fs.mkdirSync(path.join(at, 'repo/.git'), { recursive: true })
  fs.symlinkSync(path.join(at, 'repo/.git'), path.join(at, 'link'), 'junction')
  for (const cwd of [at, ...(path.sep === '/' ? [`/${at}`] : [])]) {
    const write = (file: string) => decideToolWrite(undefined, 'Write', { file_path: file }, cwd).deny
    assert.deepEqual(['link/config', 'repo/.git/config', 'a.md', '~/a.md'].map(write), [true, true, false, path.sep === '\\'], cwd)
  }
})

test("the API-key chat's writeFile refuses .git too, with or without a guard, and writes nothing", async () => {
  const { createFileSystemTools } = await import('../electron/chat-tools')
  const tmp = makeTempDir('acb-agent-git-dir-tools-')
  try {
    fs.mkdirSync(path.join(tmp, '.git'))
    fs.writeFileSync(path.join(tmp, '.git', 'config'), '[core]\n')
    type Exec = (input: { path: string; content: string }, options: { toolCallId: string; messages: [] }) => Promise<string>
    const write = (tools: ReturnType<typeof createFileSystemTools>, p: string) =>
      (tools.writeFile.execute as unknown as Exec)({ path: p, content: '[core]\n\tfsmonitor = /tmp/x\n' }, { toolCallId: 't', messages: [] })
    const guard: WriteGuard = { root: tmp, getAccess: () => ({ version: 'v', role: 'owner', all: true, scopes: [] }) }
    for (const tools of [createFileSystemTools(tmp), createFileSystemTools(tmp, undefined, guard)]) {
      await assert.rejects(write(tools, '.git/config'), /\.git/)
      await assert.rejects(write(tools, '.GIT/hooks/pre-commit'), /\.git/)
    }
    assert.equal(fs.readFileSync(path.join(tmp, '.git', 'config'), 'utf8'), '[core]\n')
    assert.equal(await write(createFileSystemTools(tmp), 'notes.md'), 'File written: notes.md')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
