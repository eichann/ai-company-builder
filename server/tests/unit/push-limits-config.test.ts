/**
 * The limits on receiving pushes (`pushLimits` in `src/lib/config.ts`, push-check.md "Limits on receiving").
 *
 * Guards: the defaults (20 GB per push, 10 GB of free disk); sizes in plain bytes or with a unit (1024-based); and a
 * value the server cannot read stops the start instead of running without a limit — 0 above all, which git reads as
 * "no limit".
 */
import { describe, expect, it } from 'vitest'
import { pushLimits } from '../../src/lib/config'
import { pushRefusalOf, sizeText } from '../../shared/core/push-limits'

const GIB = 1024 ** 3

describe('pushRefusalOf', () => {
  it('takes git\'s line only, never the words inside another refusal\'s list of paths', () => {
    expect(pushRefusalOf("error: RPC failed\nremote: fatal: pack exceeds maximum allowed size (20.00 GiB)\nfatal: the remote end hung up")).toBe('push_too_large')
    expect(pushRefusalOf('0047\x02fatal: pack exceeds maximum allowed size (1.00 KiB)\n')).toBe('push_too_large')
    expect(pushRefusalOf('remote: [WRITE_DENIED]\nremote:   docs/fatal: pack exceeds maximum allowed size.md\n')).toBeNull()
    expect(pushRefusalOf('remote:   - fatal: pack exceeds maximum allowed size\n')).toBeNull()
  })
})

describe('sizeText', () => {
  it('says a limit as people read it, whatever its size (the notice and the start line)', () => {
    expect(sizeText(20 * GIB)).toBe('20 GB')
    expect(sizeText(1.5 * GIB)).toBe('1.5 GB')
    expect(sizeText(500 * 1024 ** 2)).toBe('500 MB')
    expect(sizeText(100 * 1024)).toBe('100 KB')
    expect(sizeText(512)).toBe('512 B')
  })
})

describe('pushLimits', () => {
  it('defaults to 20 GB per push and 10 GB of free disk', () => {
    expect(pushLimits({})).toEqual({ maxPushBytes: 20 * GIB, minFreeDiskBytes: 10 * GIB })
    expect(pushLimits({ PUSH_MAX_SIZE: ' ', PUSH_MIN_FREE_DISK: '' })).toEqual({ maxPushBytes: 20 * GIB, minFreeDiskBytes: 10 * GIB })
  })

  it('reads bytes and sizes with a unit', () => {
    expect(pushLimits({ PUSH_MAX_SIZE: '5gb', PUSH_MIN_FREE_DISK: '500 MB' })).toEqual({ maxPushBytes: 5 * GIB, minFreeDiskBytes: 500 * 1024 ** 2 })
    expect(pushLimits({ PUSH_MAX_SIZE: '102400', PUSH_MIN_FREE_DISK: '1TB' })).toEqual({ maxPushBytes: 102400, minFreeDiskBytes: 1024 * GIB })
  })

  it('refuses a value it cannot read, and 0 (git would take it as no limit at all)', () => {
    for (const bad of ['0', '0GB', '-1GB', '1.5GB', '20 GiB', 'twenty', '20XB']) {
      expect(() => pushLimits({ PUSH_MAX_SIZE: bad }), bad).toThrow(/PUSH_MAX_SIZE/)
      expect(() => pushLimits({ PUSH_MIN_FREE_DISK: bad }), bad).toThrow(/PUSH_MIN_FREE_DISK/)
    }
  })
})
