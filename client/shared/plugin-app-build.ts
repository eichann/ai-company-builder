/**
 * A business plugin's package that needs a newer app (`min_app_build`, plugins.md "A package that needs a newer
 * app"): the one rule the app asks before keeping a package. Below it nothing of the package runs here — not its
 * screens, AI turns, a person's steps, outside works, the bridge or its files: the store does not keep it
 * (`electron/features/plugins/store.ts`), so every reader of a kept package finds none, and the entry points that
 * start work ask `needsNewerApp` first. The screens say so instead of vanishing.
 *
 * Read from `plugin.yaml` with the strict YAML subset alone, not the full parser: a declaration this app's parser
 * does not know (a newer contract, a new key) still says its `min_app_build`, and a package whose key cannot be read
 * as a commit date is treated as needing a newer app (the safe side).
 */
import { builtSince, COMMIT_DATE_RE } from '../../shared/core/client-version'
import { isYamlMap, parseYamlLite } from '../../shared/core/yaml-lite'

/** Said where such a plugin's screen would be (its tab). */
export const PLUGIN_NEEDS_NEWER_APP_TEXT = 'このプラグインを使うには、アプリを新しくしてください。'
/** Said when a person starts one of its steps. */
export const PLUGIN_STEP_NEEDS_NEWER_APP_TEXT = 'この手順を使うには、アプリを新しくしてください。'

/** What the screens show of a package this app cannot use: its name and its tab's label and icon. */
export interface PackageNeedingNewerApp {
  label: string
  tab?: { label: string; icon: string }
}

const plainText = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim() !== '' && v.length <= max && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(v) ? v : null

/**
 * Null when this app (`appVersion`, X-ACB-Client-Version's form) may use the package whose `plugin.yaml` is
 * `manifestText`; else what its screens show. No `min_app_build`, or a declaration that does not parse at all (the
 * full parser refuses it later anyway): null. A build without a commit date (`nogit`, unknown) needs one; a
 * development build with a date is judged by that date, as every `builtSince` gate.
 */
export function packageNeedingNewerApp(manifestText: string, appVersion: string | undefined): PackageNeedingNewerApp | null {
  const parsed = parseYamlLite(manifestText)
  if (!parsed.ok || !isYamlMap(parsed.value)) return null
  const m = parsed.value
  if (!Object.prototype.hasOwnProperty.call(m, 'min_app_build')) return null
  const raw = m.min_app_build
  const min = typeof raw === 'string' ? raw : typeof raw === 'number' && Number.isSafeInteger(raw) ? String(raw) : null
  if (min !== null && COMMIT_DATE_RE.test(min) && builtSince(appVersion, min)) return null
  const label = plainText(m.label, 60) ?? plainText(m.id, 80) ?? 'プラグイン'
  const ui = isYamlMap(m.ui) ? m.ui : null
  const tab = ui && isYamlMap(ui.tab) ? ui.tab : null
  const tabLabel = tab ? plainText(tab.label, 200) : null
  const icon = tab && typeof tab.icon === 'string' && /^[A-Za-z]{1,40}$/.test(tab.icon) ? tab.icon : ''
  return { label, ...(tabLabel ? { tab: { label: tabLabel, icon } } : {}) }
}
