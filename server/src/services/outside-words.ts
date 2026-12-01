/**
 * The member-facing sentences naming the outside system (plugins.md "The outside system's name"): the sentences are
 * one copy in `shared/core/outside-words.ts`, shared with the app; the display name they take is decided here.
 */
import { builtinBrokerService } from '../../shared/core/key-broker'
import type { PluginManifest } from '../../shared/core/plugins'
import { OUTSIDE_FALLBACK } from '../../shared/core/outside-words'

export * from '../../shared/core/outside-words'

/** The outside system's display name for a (combined or connector) declaration. */
export function outsideName(manifest: Pick<PluginManifest, 'service' | 'label'>): string {
  return builtinBrokerService(manifest.service)?.label ?? (manifest.label || OUTSIDE_FALLBACK)
}

/** A built-in service's display name by its id (the key broker's label), or null. */
export function outsideNameOfService(service: string): string | null {
  return builtinBrokerService(service)?.label ?? null
}
