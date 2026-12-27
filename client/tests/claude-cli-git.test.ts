// Settings say that Git for Windows is missing only when Windows shows no sign of it (electron/services/claude-cli.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { windowsGitMissing } from '../electron/services/claude-cli'
import { withSignIn } from '../electron/services/claude-sign-in'

const env = { Path: 'C:\\Windows;"D:\\tools\\git\\cmd";', ProgramFiles: 'E:\\Programs', LOCALAPPDATA: 'C:\\Users\\社員\\AppData\\Local' }
const having = (...files: string[]) => (file: string) => files.includes(file)

test('missing is said only when there is no sign of Git: a usual place, PATH and the member\'s own choice each count', () => {
  assert.equal(windowsGitMissing(env, having()), true)
  assert.equal(windowsGitMissing({}, having()), true)
  for (const found of ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files (x86)\\Git\\bin\\bash.exe', 'E:\\Programs\\Git\\bin\\bash.exe',
    'C:\\Users\\社員\\AppData\\Local\\Programs\\Git\\bin\\bash.exe', 'D:\\tools\\git\\cmd\\git.exe', 'D:\\tools\\git\\cmd\\git.cmd']) assert.equal(windowsGitMissing(env, having(found)), false, found)
  assert.equal(windowsGitMissing({ ...env, CLAUDE_CODE_GIT_BASH_PATH: 'F:\\bash.exe' }, having()), false)
})

test('…and it reaches the settings with the account\'s state', () => {
  const installed = { available: true, cliPath: 'C:\\claude.exe', version: 'installed', error: null, checkedAt: 0 }
  const check = { signIn: { state: 'unknown' }, signInSupported: true } as const
  assert.equal(withSignIn({ ...installed, gitMissing: true }, check).gitMissing, true)
  assert.equal('gitMissing' in withSignIn(installed, check), false)
})
