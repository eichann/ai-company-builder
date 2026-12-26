// The fake disk of a preview page, listed as main lists the real one: every path the screen gets is made by the app's
// own `screenPath`, never cast. A single path in a fake calls `screenPath` itself.
import type { DirectoryEntry, DirectoryTreeNode } from '../../../shared/ipc-contract'
import { screenPath } from '../../../shared/pc-path'

/** `disk`: a folder's full path to what is in it (read at each call, so a page may change it). */
export function diskListing(disk: Record<string, Array<{ name: string; isDirectory: boolean }>>) {
  const listDir = (dir: string): DirectoryEntry[] => (disk[dir] ?? []).map(e => ({ ...e, path: screenPath(`${dir}/${e.name}`) }))
  const tree = (dir: string, depth: number, max: number): DirectoryTreeNode[] =>
    listDir(dir).map(e => (e.isDirectory && depth < max ? { ...e, children: tree(e.path, depth + 1, max) } : e))
  return { listDir, tree }
}
