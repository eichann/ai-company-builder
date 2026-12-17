/**
 * The one switch of P3 (`lib/config.ts` `pluginSignatureMode`, plugin-trust.md "P3"): unset means
 * required, and a value that is neither spelling stops the start instead of being read as off.
 */
import { describe, expect, it } from 'vitest'
import { pluginSignatureMode } from '../../src/lib/config'

describe('PLUGIN_SIGNATURES', () => {
  it('unset or "required" requires signatures; only "not-required" turns them off; anything else throws', () => {
    expect(pluginSignatureMode({})).toBe('required')
    expect(pluginSignatureMode({ PLUGIN_SIGNATURES: '' })).toBe('required')
    expect(pluginSignatureMode({ PLUGIN_SIGNATURES: 'required' })).toBe('required')
    expect(pluginSignatureMode({ PLUGIN_SIGNATURES: 'not-required' })).toBe('not-required')
    for (const v of ['off', 'false', 'no', 'not_required', 'notrequired']) expect(() => pluginSignatureMode({ PLUGIN_SIGNATURES: v })).toThrow(/PLUGIN_SIGNATURES/)
  })
})
