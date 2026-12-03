// Each channel and each window.electronAPI key is declared once in the IPC
// contract. The contract's composites (IpcInvokeChannels, …, ElectronAPI in
// shared/ipc-contract.ts) may `extends` area interfaces; TypeScript accepts
// the same member in two of them when both have the same type, so a channel or
// a key copied into a second area would compile, and the inventory would show
// one line for it. This test is what refuses the copy.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'
import { contractFromSource, duplicateContractMembers } from './ipc-harness/inventory.ts'

test('no channel or ElectronAPI key is declared in two interfaces of the IPC contract', () => {
  assert.deepEqual(duplicateContractMembers(), [], 'Declare each member once (shared/ipc-contract.ts or one area file)')
})

/** A small contract of the real one's shape: the composites' file first, then one area file. */
function withContract(area: string[], composites: string[], check: (files: string[]) => void): void {
  const dir = makeTempDir('acb-ipc-contract-members-')
  try {
    fs.mkdirSync(path.join(dir, 'ipc'))
    const areaFile = path.join(dir, 'ipc', 'fs.ts')
    fs.writeFileSync(areaFile, [...area, ''].join('\n'))
    const contract = path.join(dir, 'ipc-contract.ts')
    fs.writeFileSync(contract, [
      "import type { FsApi, FsInvokeChannels } from './ipc/fs'",
      ...composites,
      'export interface IpcSendChannels {}',
      'export interface IpcSyncChannels {}',
      'export interface IpcEventChannels {}',
      '',
    ].join('\n'))
    check([contract, areaFile])
  } finally {
    removeTempDir(dir)
  }
}

test('a member declared both in a composite and in an area it extends is found, whatever its quoting', () => {
  // The guard over a small contract, so it is known to catch what TypeScript
  // lets through (the real contract has no duplicate to show it on).
  withContract([
    "export interface FsInvokeChannels { 'fs:read': { args: [path: string]; result: string } }",
    "const WRITE = 'writeFile' as const",
    "export interface FsApi { ['readFile']: (path: string) => Promise<string>; [WRITE](): void }",
  ], [
    "export interface IpcInvokeChannels extends FsInvokeChannels { \"fs:read\": { args: [path: string]; result: string }; 'fs:write': { args: []; result: void } }",
    'export interface ElectronAPI extends FsApi { readFile: (path: string) => Promise<string>; writeFile(): void; listFiles(): void; listFiles(x: string): void }',
  ], files => {
    const found = duplicateContractMembers(files)
    assert.equal(found.length, 3, found.join('\n'))
    assert.match(found[0], /^ElectronAPI\.readFile: ElectronAPI \(.*\), FsApi \(.*\)$/)
    assert.match(found[1], /^ElectronAPI\.writeFile: ElectronAPI \(.*\), FsApi \(.*\)$/)
    assert.match(found[2], /^IpcInvokeChannels\.fs:read: IpcInvokeChannels \(.*\), FsInvokeChannels \(.*\)$/)
  })
})

test('a type name exported by two of the contract\'s files stops the inventory instead of hiding one of them', () => {
  withContract([
    'export interface FsInvokeChannels {}',
    'export interface FsApi {}',
    'export interface Payload { path: string }',
  ], [
    'export interface IpcInvokeChannels extends FsInvokeChannels {}',
    'export interface ElectronAPI extends FsApi {}',
    'export interface Payload { path: string; size: number }',
  ], files => {
    assert.throws(() => contractFromSource(files), /Payload is exported by both/)
  })
})
