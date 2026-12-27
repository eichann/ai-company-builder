/**
 * 「AI の囲い」 on a Windows PC's places (client/shared/agents/sandbox-policy.ts, sandbox-windows.ts), and the Mac's
 * places as they were before Windows' were read. The app still only records on Windows (sandbox-policy.test.ts).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  claudeSandboxOptions, codexSandboxConfig, decideTurnSandbox, deniedFileToolPlace, resolveSandbox, sandboxConcern, sandboxKeepsPlaceUnread,
  CODEX_SANDBOX_PROFILE, type SandboxHost,
} from '../shared/agents/sandbox-policy'

const HOME = 'C:\\Users\\member'
const COMPANY = `${HOME}\\Documents\\会社`
const USER_DATA = `${HOME}\\AppData\\Roaming\\ai-company-builder`
const host: SandboxHost = {
  home: HOME, companyRoot: COMPANY, appDataDirs: [USER_DATA], toolDirs: ['C:\\Program Files\\nodejs', `${HOME}\\AppData\\Local\\Programs\\Git\\bin`],
  windows: { pcNames: ['MEMBER-PC', '192.168.1.20'] },
}
const settings = { allowedDomains: ['api.github.com'], deniedReadPaths: ['~/社外秘', '/d/給与'] }
const resolved = resolveSandbox(settings, host)
const noDisk = (absolute: string) => absolute

test('every place to deny is there in the PC\'s own spelling: secrets, logins, the app\'s data, the company\'s own', () => {
  for (const place of [
    `${HOME}\\.ssh`, `${HOME}\\.aws`, `${HOME}\\.config\\gh\\hosts.yml`, `${HOME}\\_netrc`, `${HOME}\\.codex\\auth.json`, `${HOME}\\.claude\\.credentials.json`,
    `${HOME}\\AppData\\Local\\Google\\Chrome`, `${HOME}\\AppData\\Local\\Microsoft\\Edge`, `${HOME}\\AppData\\Roaming\\Mozilla\\Firefox`,
    `${HOME}\\AppData\\Roaming\\Microsoft\\Protect`, `${HOME}\\AppData\\Roaming\\Microsoft\\Credentials`, USER_DATA, `${HOME}\\社外秘`, 'D:\\給与',
  ]) assert.ok(resolved.denyRead.includes(place), place)
  for (const place of [...resolved.denyRead, ...resolved.allowWrite]) assert.match(place, /^[A-Z]:\\[^/]+$/, place)
  assert.ok(!resolved.denyRead.some(place => /\\Library\\/.test(place)), 'no Mac place')
  assert.equal(resolved.windows?.unread, false)
  // Programs' data moved by the company: denied there, and in the usual folders too.
  const moved = resolveSandbox(settings, { ...host, windows: { dataDirs: { roaming: '\\\\files\\home\\member', local: 'E:/Local' } }, agentConfigDirs: { codex: 'E:\\codex\\' } })
  for (const place of ['\\\\files\\home\\member\\gnupg', 'E:\\Local\\Google\\Chrome', `${HOME}\\AppData\\Local\\Google\\Chrome`, 'E:\\codex\\auth.json']) assert.ok(moved.denyRead.includes(place), place)
})

test('each agent is handed those places in its own spelling', () => {
  const codex = codexSandboxConfig(resolved) as { permissions: Record<string, { filesystem: Record<string, string> }> }
  assert.equal(codex.permissions[CODEX_SANDBOX_PROFILE].filesystem[`${HOME}\\.ssh`], 'deny')
  const claude = claudeSandboxOptions(resolved)
  assert.ok(claude.sandbox.filesystem.denyRead.includes(`${HOME}\\.ssh`))
  assert.ok(claude.permissionsDeny.includes('Read(//c/Users/member/.ssh/**)'))
})

test('a place to deny that cannot be read is never left out silently: such a turn is not enforced as if it were closed', () => {
  for (const odd of [
    { ...host, appDataDirs: ['\\\\files\\hidden$\\member'] }, { ...host, appDataDirs: ['C:data'] }, { ...host, agentConfigDirs: { codex: 'codex-home' } },
    { ...host, windows: { dataDirs: { roaming: '\\\\?\\Volume{1}\\Roaming' } } },
  ]) {
    const at = resolveSandbox(settings, odd)
    assert.equal(at.windows?.unread, true)
    const turn = decideTurnSandbox({ ...settings, mode: 'enforce', onUnavailable: 'stop' }, odd, true)
    assert.ok(turn.mode === 'observe' && turn.degraded && turn.onUnavailable === 'stop')
    assert.equal(sandboxKeepsPlaceUnread(at, `${HOME}\\.ssh\\x`, COMPANY), false)
  }
  assert.equal(decideTurnSandbox({ ...settings, mode: 'enforce', onUnavailable: 'stop' }, host, true).mode, 'enforce')
})

test('the company folder is re-opened only in a place the company denied around it, never in a secret place', () => {
  const wide = resolveSandbox({ ...settings, deniedReadPaths: ['~/Documents'] }, host)
  assert.deepEqual(wide.allowRead, [COMPANY])
  assert.deepEqual(resolveSandbox({ ...settings, deniedReadPaths: ['/c/Users'] }, { ...host, companyRoot: HOME, toolDirs: [`${HOME}\\.ssh\\bin`] }).allowRead, [])
  // A short name may be the secret place's folder.
  assert.deepEqual(resolveSandbox({ ...settings, deniedReadPaths: ['/c/Users'] }, { ...host, companyRoot: `${HOME}\\AppData\\Local\\GOOGLE~1\\Chrome\\x`, toolDirs: [] }).allowRead, [])
  assert.equal(sandboxKeepsPlaceUnread(resolved, `${USER_DATA}\\Partitions`, COMPANY), true)
  assert.equal(sandboxKeepsPlaceUnread(resolved, `${COMPANY}\\x`, COMPANY), false)
  assert.equal(sandboxKeepsPlaceUnread(resolved, 'E:\\x', COMPANY), false)
})

const SECRET_SPELLINGS = [
  `${HOME}\\.ssh\\id`, 'C:/Users/member/.ssh/id', '/c/Users/member/.ssh/id', 'c:\\USERS\\Member\\.SSH\\id', '~/.ssh/id', '~\\.ssh\\id', '\\Users\\member\\.ssh\\id',
  '\\\\?\\C:\\Users\\member\\.ssh\\id', '..\\..\\.ssh\\id', '../../.ssh/id', 'C:\\Users\\member\\Documents\\..\\.ssh\\id', 'C:\\Users\\MEMBER~1\\.ssh\\id',
  `${HOME}\\AppData\\Local\\GOOGLE~1\\Chrome\\Login Data`, '\\\\MEMBER-PC\\Users\\member\\.ssh\\id', '\\\\192.168.1.20\\share\\x', '\\\\localhost\\C$\\Users', `${HOME}\\.ssh\\id:x`, 'C:.ssh\\id', 'D:\\給与\\a.csv',
]
const OPEN_SPELLINGS = [`${COMPANY}\\a.md`, 'a.md', './部署/a.md', '/c/Users/member/Documents/会社/a.md', `${HOME}\\.sshconfig-notes.md`, 'D:\\資料\\a.csv', '\\\\files\\share\\a.md', '../メモ.md']

test('a file tool reaches no denied place by any spelling, a link, or a search from above', () => {
  const at = { home: HOME, cwd: COMPANY, realPath: noDisk }
  for (const file_path of SECRET_SPELLINGS) {
    for (const tool of ['Read', 'Write']) assert.ok(deniedFileToolPlace(resolved, tool, { file_path }, at), `${tool} ${file_path}`)
    assert.equal(sandboxConcern(resolved, 'Read', { file_path }, HOME, COMPANY), 'read', file_path)
  }
  for (const file_path of OPEN_SPELLINGS) {
    assert.equal(deniedFileToolPlace(resolved, 'Read', { file_path }, at), undefined, file_path)
    assert.equal(sandboxConcern(resolved, 'Read', { file_path }, HOME, COMPANY), undefined, file_path)
  }
  // Read from another folder it climbs past the drive's top: not read, so closed.
  assert.ok(deniedFileToolPlace(resolveSandbox({ ...settings, deniedReadPaths: [] }, host), 'Read', { file_path: '..\\..\\Users\\member\\.ssh\\id' }, { ...at, cwd: 'C:\\a' }))
  const linked = { ...at, realPath: (absolute: string) => absolute.replace(`${COMPANY}\\keys`, `${HOME}\\.ssh`) }
  assert.ok(deniedFileToolPlace(resolved, 'Read', { file_path: 'keys/id' }, linked))
  for (const [tool, input] of [
    ['Grep', { pattern: 'x', path: HOME }], ['Grep', { pattern: 'x', path: '/c' }], ['LS', { path: 'C:\\' }], ['Glob', { pattern: '~\\.ssh\\*' }], ['Glob', { pattern: 'C:\\Users\\member\\.ssh\\*' }],
    ['Glob', { pattern: '*\\..\\..\\.ssh\\*' }], ['Glob', { pattern: '**/*', path: '~' }],
  ] as const) assert.ok(deniedFileToolPlace(resolved, tool, input, at), `${tool} ${JSON.stringify(input)}`)
  for (const [tool, input] of [['Grep', { pattern: 'x' }], ['Glob', { pattern: '**/*.md' }], ['Glob', { pattern: '部署\\*.md' }]] as const) assert.equal(deniedFileToolPlace(resolved, tool, input, at), undefined, `${tool} ${JSON.stringify(input)}`)
  // The company folder in a folder the company denied: it stays readable, what lies beside it does not.
  const wide = resolveSandbox({ ...settings, deniedReadPaths: ['~/Documents'] }, host)
  assert.equal(deniedFileToolPlace(wide, 'Read', { file_path: 'a.md' }, at), undefined)
  assert.ok(deniedFileToolPlace(wide, 'Read', { file_path: '..\\ほか\\a.md' }, at))
})

test('a command that names a denied place is told, in the words of each of Windows\' shells', () => {
  for (const command of [
    'cat ~/.ssh/id', 'cat /c/Users/member/.ssh/id', 'cat "$HOME/.ssh/id"', 'cat C:\\\\Users\\\\member\\\\.ssh\\\\id', 'type %USERPROFILE%\\.ssh\\id', 'type %HOMEDRIVE%%HOMEPATH%\\.ssh\\id',
    'Get-Content $env:USERPROFILE\\.ssh\\id', 'gc "${env:UserProfile}\\.SSH\\id"', 'Get-ChildItem $env:LOCALAPPDATA\\Google\\Chrome', 'dir "%APPDATA%\\Microsoft\\Protect"', 'gc D:\\給与\\a.csv', 'type "\\\\?\\C:\\Users\\member\\.ssh\\id"',
  ]) assert.equal(sandboxConcern(resolved, 'Bash', { command }, HOME, COMPANY), 'read', command)
  // A whole drive or share.
  const whole = { ...resolved, denyRead: ['E:\\', '\\\\files\\hr\\'] }
  for (const command of ['type E:\\a.csv', 'cat /e/a.csv', 'dir E:', 'type \\\\files\\hr\\a.csv', 'dir \\\\files\\hr']) assert.equal(sandboxConcern(whole, 'Bash', { command }, HOME, COMPANY), 'read', command)
  for (const command of ['type D:\\a.csv', 'dir \\\\files\\hr2']) assert.equal(sandboxConcern(whole, 'Bash', { command }, HOME, COMPANY), undefined, command)
  for (const command of ['cat a.md', 'type 部署\\a.md', 'cat ~/.sshconfig', 'Get-ChildItem $env:TEMP', 'dir C:\\Users']) assert.equal(sandboxConcern(resolved, 'Bash', { command }, HOME, COMPANY), undefined, command)
})

test('a Mac\'s places are what they were', () => {
  const home = '/Users/member'
  const company = `${home}/Documents/acme`
  const mac = resolveSandbox({ allowedDomains: ['api.github.com'], deniedReadPaths: ['~/Documents', '/Volumes/Share/'] }, {
    home, companyRoot: company, appDataDirs: [`${home}/Library/Application Support/ai-company-builder`], toolDirs: ['/opt/homebrew/bin', `${home}/.ssh/bin`, 'C:\\bin', '\\bin'],
    serverHost: 'acb.example.jp', agentConfigDirs: { codex: '//opt/codex/', claude: 'relative' }, windows: { dataDirs: { roaming: 'C:\\R' }, pcNames: ['member-pc'] },
  })
  const support = `${home}/Library/Application Support`
  assert.deepEqual(mac, {
    allowedDomains: ['api.github.com', 'acb.example.jp'],
    denyRead: [
      ...['.ssh', '.aws', '.azure', '.config/gcloud', '.gnupg', '.kube', '.netrc', '.docker/config.json', '.git-credentials', '.config/gh/hosts.yml', 'Library/Keychains'].map(p => `${home}/${p}`), '/Library/Keychains',
      ...['Library/Cookies', 'Library/Safari', 'Library/Containers/com.apple.Safari'].map(p => `${home}/${p}`),
      ...['Google/Chrome', 'Microsoft Edge', 'BraveSoftware', 'Arc', 'Vivaldi', 'com.operasoftware.Opera', 'Firefox', '1Password'].map(p => `${support}/${p}`),
      `${home}/Library/Group Containers/2BUA8C4S2C.com.1password`, `${support}/Bitwarden`, `${home}/.password-store`,
      `${home}/.codex/auth.json`, '//opt/codex/auth.json', `${home}/.claude/.credentials.json`, `${support}/ai-company-builder`, `${home}/Documents`, '/Volumes/Share',
    ],
    allowRead: [company],
    allowWrite: ['.npm', 'Library/Caches/pip', '.cache/pip', '.cache/uv', 'Library/Caches/pnpm'].map(p => `${home}/${p}`),
  })
  // A backslash, a drive or a Windows variable is an ordinary part of a name there.
  const at = { home, cwd: company, realPath: noDisk }
  for (const file_path of ['C:\\Users\\member\\.ssh\\id', '\\\\server\\share\\x', '~\\.ssh\\id', 'a:b']) {
    assert.equal(deniedFileToolPlace(mac, 'Read', { file_path }, at), undefined, file_path)
    assert.equal(sandboxConcern(mac, 'Read', { file_path }, home), undefined, file_path)
  }
  assert.equal(sandboxConcern(mac, 'Bash', { command: 'type %USERPROFILE%\\.ssh\\id' }, home), undefined)
  assert.equal(sandboxConcern(mac, 'Bash', { command: 'cat $HOME/.ssh/id' }, home), 'read')
  assert.equal(sandboxConcern(mac, 'Bash', { command: `cat ${home}/.SSH/id` }, home), undefined)
})
