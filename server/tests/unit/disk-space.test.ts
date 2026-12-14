/**
 * The free disk the floor is compared with (`adapters/disk-space.ts`, push-check.md "Limits on receiving"): the bytes
 * an unprivileged process may still use on the file system holding the folder, as `df` reports them — not blocks, not
 * the root-reserved total.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { statfsDiskSpace } from '../../src/adapters/disk-space'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'

describe('statfsDiskSpace', () => {
  it('answers the bytes available where the folder lives, as df counts them', async () => {
    const dir = makeTempDir('acb-disk-space-')
    try {
      const free = await statfsDiskSpace(dir).freeBytes()
      // POSIX df: 1024-byte blocks, the 4th column is what is available to non-root users.
      const line = execFileSync('df', ['-Pk', dir]).toString().trim().split('\n').pop()!
      const dfAvailable = Number(line.trim().split(/\s+/)[3]) * 1024
      // Other processes write meanwhile: the two readings agree within 256 MB.
      expect(Math.abs(free - dfAvailable)).toBeLessThan(256 * 1024 ** 2)
    } finally {
      removeTempDir(dir)
    }
  })

  it('fails when the folder cannot be read (the service refuses then)', async () => {
    await expect(statfsDiskSpace('/no/such/folder/acb').freeBytes()).rejects.toThrow()
  })
})
