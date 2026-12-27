/**
 * Where a path someone wrote lies (shared/pc-path.ts), asked on this PC, which knows its own names: a network
 * folder under one of them is not said to be elsewhere (`unknown`). The guards ask here, not shared/pc-path.ts (tests/pc-path.test.ts).
 */
import os from 'node:os'
import { isShareOf, isUnreadFromTop as isUnreadWord, isWindowsFolder, placeInCompany as placeOf, type WrittenPlace } from '../shared/pc-path'

/** The names and addresses this PC has on the network. */
export const thisPcNames = (): string[] => [os.hostname(), ...Object.values(os.networkInterfaces()).flatMap(all => all ?? []).map(at => at.address)]

const isOwnShare = (root: string, written: string | undefined): boolean =>
  written !== undefined && /^[\\/]{2}/.test(written) && isWindowsFolder(root) && !/^[\\/]{2}/.test(root) && isShareOf(thisPcNames(), written)

export function placeInCompany(root: string, target: string, cwd?: string): WrittenPlace {
  return isOwnShare(root, target) || isOwnShare(root, cwd) ? { kind: 'unknown' } : placeOf(root, target, cwd)
}

export function isUnreadFromTop(root: string, word: string, cwd?: string): boolean {
  return isOwnShare(root, word) || isUnreadWord(root, word, cwd)
}
