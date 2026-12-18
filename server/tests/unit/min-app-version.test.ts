/**
 * The minimum desktop-app version (server.md "The minimum app version"): one setting, one rule.
 *
 * - `meetsMinimumAppVersion` (shared/core): the build's major.minor.patch against the minimum — a pre-release
 *   (`-dev`) and the commit date never matter; a version that does not parse never meets it.
 * - `minAppVersion` (lib/config): `MIN_APP_VERSION` unset or empty = off; `major.minor.patch` = on; anything
 *   else stops the server at start (a mistyped value must neither lock everyone out nor silently do nothing).
 */
import { describe, expect, it } from 'vitest'
import { meetsMinimumAppVersion } from '../../shared/core/client-version'
import { minAppVersion } from '../../src/lib/config'

describe('meetsMinimumAppVersion', () => {
  it('compares major.minor.patch numerically', () => {
    expect(meetsMinimumAppVersion('0.8.0+95346af.20261212000000', '0.8.0')).toBe(true)
    expect(meetsMinimumAppVersion('0.8.1+95346af.20261212000000', '0.8.0')).toBe(true)
    expect(meetsMinimumAppVersion('0.10.0+95346af.20261212000000', '0.9.0')).toBe(true)
    expect(meetsMinimumAppVersion('1.0.0', '0.99.99')).toBe(true)
    expect(meetsMinimumAppVersion('0.7.6+95346af.20261203000000', '0.8.0')).toBe(false)
    expect(meetsMinimumAppVersion('0.8.0+95346af.20261212000000', '0.8.1')).toBe(false)
    expect(meetsMinimumAppVersion('0.9.0', '0.10.0')).toBe(false)
  })

  it('a development run counts by its version (its -dev tag does not hold it back)', () => {
    expect(meetsMinimumAppVersion('0.8.0-dev+95346af.20261212000000', '0.8.0')).toBe(true)
    expect(meetsMinimumAppVersion('0.7.9-dev+95346af.20261212000000', '0.8.0')).toBe(false)
  })

  it('a missing or unparsable version never meets the minimum', () => {
    for (const v of [undefined, null, '', 'garbage', '0.8', 'v0.8.0', '0.8.0.1']) {
      expect(meetsMinimumAppVersion(v, '0.8.0'), String(v)).toBe(false)
    }
  })
})

describe('minAppVersion (MIN_APP_VERSION)', () => {
  it('is off when unset or empty', () => {
    expect(minAppVersion({})).toBeNull()
    expect(minAppVersion({ MIN_APP_VERSION: '' })).toBeNull()
    expect(minAppVersion({ MIN_APP_VERSION: '   ' })).toBeNull()
  })

  it('takes major.minor.patch', () => {
    expect(minAppVersion({ MIN_APP_VERSION: ' 0.8.0 ' })).toBe('0.8.0')
  })

  it('refuses anything else, so the server does not start with it', () => {
    for (const v of ['0.8', 'v0.8.0', '0.8.0-dev', '0.8.0+abc', 'latest', '08.0.0']) {
      expect(() => minAppVersion({ MIN_APP_VERSION: v }), v).toThrow(/MIN_APP_VERSION/)
    }
  })
})
