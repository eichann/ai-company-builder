import { statfs } from 'fs/promises'
import type { DiskSpace } from '../ports/disk-space'

/** The free space of the file system holding `dir` (statfs: blocks available to an unprivileged process × block size). */
export function statfsDiskSpace(dir: string): DiskSpace {
  return {
    async freeBytes() {
      const s = await statfs(dir)
      return Number(s.bavail) * Number(s.bsize)
    },
  }
}
