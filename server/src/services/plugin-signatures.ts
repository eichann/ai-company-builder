/**
 * P3 (`.claude/rules/plugin-trust.md` "P3: the server's shelf"; design 署名の検証 v3 §11–§13): a package is offered to
 * a company, runs on the server for it and is handed to its apps only when **that company's** signed list — accepted
 * and still fresh by this server's clock (`companyTrustToServe`, the same checks the app makes) — carries its exact
 * `id@version` and fingerprint v2, at or above the list's floor (`signedPackageProblem`, the one rule the app's gate
 * asks too).
 *
 * One switch (`PLUGIN_SIGNATURES`, `lib/config.ts`): `required` (the default) or `not-required` (the operator's path
 * until the owner has signed the lists: everything is allowed, as before — and each package that **would** be refused
 * is logged, `[plugins] signatures: would refuse …`, once per company × package an hour, so the operator sees when
 * none is left before turning the check on).
 *
 * - `allows` reads the company's documents again when their files changed (the trust service's stamp), then answers.
 * - `allowsNow` answers from the last read with no await, for a caller that awaited `allows` (or a listing that did)
 *   and checks again in one synchronous stretch before acting — like the operator's stop (`stoppedNow`). Never read for
 *   the company yet → no (fails closed); the time is checked now, so an expiry needs no new read.
 *
 * This is the server's part: it keeps a company's own server-side use (operations, the bridge, what is handed to its
 * apps) inside the signed list. It is not the protection against a taken-over server — the app's gate is
 * (`client/electron/features/plugins/gate.ts`).
 */
import { signedPackageProblem, type SignedPackageAsk } from '../../shared/core/plugin-trust'
import type { TargetsDocument } from '../../shared/core/plugin-trust-documents'

export interface SignedListSource {
  /** The company's accepted list and until when it lets code run (server clock), read again if its files changed; null = none. */
  signedList(companyId: string): Promise<{ list: TargetsDocument; until: number } | null>
  /** The last read's answer for the company (no await); undefined = never read. */
  signedListNow(companyId: string): { list: TargetsDocument; until: number } | null | undefined
}

export interface PluginSignatures {
  readonly required: boolean
  /** May this package be used for this company now (its list read again when changed)? */
  allows(companyId: string, pkg: SignedPackageAsk): Promise<boolean>
  /** The same from the last read, no await (never read → false when required). */
  allowsNow(companyId: string, pkg: SignedPackageAsk): boolean
}

export const WOULD_REFUSE_LOG_EVERY_MS = 60 * 60_000

export function createPluginSignatures(deps: {
  required: boolean; lists: SignedListSource; nowMs: () => number; log?: Pick<Console, 'warn'>
}): PluginSignatures {
  const log = deps.log ?? console
  const judge = (signed: { list: TargetsDocument; until: number } | null | undefined, pkg: SignedPackageAsk): boolean =>
    !!signed && deps.nowMs() < signed.until && signedPackageProblem(signed.list, pkg) === null
  /** Not required: what would have been refused, said once per company × package an hour (names and ids only). */
  const told = new Map<string, number>()
  function tellWouldRefuse(companyId: string, pkg: SignedPackageAsk, signed: { list: TargetsDocument; until: number } | null): void {
    const key = `${companyId}\0${pkg.id}@${pkg.version}\0${pkg.fingerprint}`
    const at = told.get(key)
    if (at !== undefined && deps.nowMs() - at < WOULD_REFUSE_LOG_EVERY_MS) return
    told.set(key, deps.nowMs())
    const why = !signed ? 'no-list' : deps.nowMs() >= signed.until ? 'not-fresh' : (signedPackageProblem(signed.list, pkg) ?? 'refused')
    log.warn(`[plugins] signatures: would refuse ${pkg.id}@${pkg.version} for company=${companyId} (${why}); PLUGIN_SIGNATURES=not-required lets it run`)
  }
  return {
    required: deps.required,
    async allows(companyId, pkg) {
      const signed = await deps.lists.signedList(companyId)
      const ok = judge(signed, pkg)
      if (!deps.required) {
        if (!ok) tellWouldRefuse(companyId, pkg, signed)
        return true
      }
      return ok
    },
    allowsNow(companyId, pkg) {
      if (!deps.required) return true
      return judge(deps.lists.signedListNow(companyId), pkg)
    },
  }
}

/** The package as the shelf holds it, asked of the list: its v2 fingerprint whatever its contract. */
export const signedAskOf = (p: { pkg: { manifest: { id: string; version: string } }; fingerprintV2: string }): SignedPackageAsk =>
  ({ id: p.pkg.manifest.id, version: p.pkg.manifest.version, fingerprint: p.fingerprintV2 })
