// Each channel and each window.electronAPI key is declared once in the IPC
// contract. The contract's composites (IpcInvokeChannels, …, ElectronAPI in
// shared/ipc-contract.ts) may `extends` area interfaces; TypeScript accepts
// the same member in two of them when both have the same type, so a channel or
// a key copied into a second area would compile, and the inventory would show
// one line for it. This test is what refuses the copy.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'
import path from 'node:path'
import { duplicateContractMembers } from './ipc-harness/inventory.ts'

test('no channel or ElectronAPI key is declared in two interfaces of the IPC contract', () => {
  assert.deepEqual(duplicateContractMembers(), [], 'Declare each member once (shared/ipc-contract.ts or one area file)')
})

test('a member declared both in a composite and in an area it extends is found, whatever its quoting', () => {
  // The guard over a small contract of the same shape, so it is known to catch
  // what TypeScript lets through (the real contract has no duplicate to show it on).
  const dir = makeTempDir('acb-ipc-contract-members-')
  try {
    fs.mkdirSync(path.join(dir, 'ipc'))
    const area = path.join(dir, 'ipc', 'fs.ts')
    fs.writeFileSync(area, [
      "export interface FsInvokeChannels { 'fs:read': { args: [path: string]; result: string } }",
      'export interface FsApi { readFile: (path: string) => Promise<string> }',
      '',
    ].join('\n'))
    const contract = path.join(dir, 'ipc-contract.ts')
    fs.writeFileSync(contract, [
      "import type { FsApi, FsInvokeChannels } from './ipc/fs'",
      "export interface IpcInvokeChannels extends FsInvokeChannels { \"fs:read\": { args: [path: string]; result: string }; 'fs:write': { args: []; result: void } }",
      'export interface IpcSendChannels {}',
      'export interface IpcSyncChannels {}',
      'export interface IpcEventChannels {}',
      'export interface ElectronAPI extends FsApi { readFile: (path: string) => Promise<string>; writeFile(): void; writeFile(x: string): void }',
      '',
    ].join('\n'))
    const found = duplicateContractMembers([contract, area])
    assert.equal(found.length, 2, found.join('\n'))
    assert.match(found[0], /^ElectronAPI\.readFile: ElectronAPI \(.*\), FsApi \(.*\)$/)
    assert.match(found[1], /^IpcInvokeChannels\.fs:read: IpcInvokeChannels \(.*\), FsInvokeChannels \(.*\)$/)
  } finally {
    removeTempDir(dir)
  }
})
