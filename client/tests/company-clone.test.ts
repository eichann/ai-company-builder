// The company's folder a plugin's screen reads a prepared document in (features/fs/company-roots.ts `companyCloneAmong`).
// Guards: the clone itself says whose it is, so a member who never pressed 同期 is found too; another company's clone, one
// of another server, a folder inside the clone and two clones of the company are not taken.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { companyCloneAmong, companyRootRefusal } from '../electron/features/fs/company-roots'
import { originRefusal, type OriginVerdict } from '../electron/sync/remote'

const SERVER = 'https://acb.example'

test('the company\'s own clone is found before its first sync, and nothing else is', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-clone-'))
  try {
    const clone = (name: string, companyId: string) => {
      const dir = path.join(base, name)
      execFileSync('git', ['init', '-q', dir])
      execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', `${SERVER}/api/git-http/${companyId}.git`])
      return dir
    }
    const mine = clone('mine', 'c1')
    const other = clone('other', 'c2')
    const plain = path.join(base, 'plain')
    const inside = path.join(mine, '営業部')
    for (const dir of [plain, inside]) fs.mkdirSync(dir)
    const deps = {
      serverUrl: () => SERVER, originRefusal: () => null,
      // As git answers: a folder inside a clone tells the clone's origin.
      originOf: async (dir: string) => { try { return execFileSync('git', ['-C', dir, 'config', '--local', '--get', 'remote.origin.url'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() } catch { return null } },
    }
    assert.equal(await companyCloneAmong(deps, 'c1', [other, plain, inside, mine]), mine)
    assert.equal(await companyCloneAmong(deps, 'c1', [other, plain, inside]), null)
    assert.equal(await companyCloneAmong({ ...deps, originRefusal: dir => (dir === mine ? originRefusal('other-server') : null) }, 'c1', [mine]), null)
    assert.equal(await companyCloneAmong(deps, 'c1', [mine, clone('again', 'c1')]), null)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('a folder git could not tell anything about is refused as not known; another server\'s folder is refused as that', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-root-'))
  try {
    fs.mkdirSync(path.join(folder, '.git'))
    const refusal = (verdict: OriginVerdict) => companyRootRefusal({
      isMine: async () => true, folderKind: async () => 'git', originOf: async () => null, serverUrl: () => SERVER,
      originRefusal: () => originRefusal(verdict), chosenBefore: () => false,
    }, 'c1', folder)
    for (const verdict of ['no-answer', 'git-not-started'] as const) {
      assert.deepEqual(await refusal(verdict), { error: originRefusal(verdict)?.message, notKnown: true })
    }
    assert.deepEqual(await refusal('other-server'), { error: originRefusal('other-server')?.message })
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})
