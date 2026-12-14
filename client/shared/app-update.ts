/**
 * The server's refusal of an app older than its minimum (server.md "The minimum app version"): what main keeps and
 * the renderer's 「アプリを新しくしてください」 banner shows.
 */
import { APP_UPDATE_REQUIRED, APP_UPDATE_REQUIRED_STATUS } from '../../shared/core/client-version'

export interface AppUpdateRequired {
  /** The oldest version the server answers (`major.minor.patch`), or null when it did not say. */
  minVersion: string | null
  /** Where the server says the app is downloaded (https only), or null: then the member asks their admin. */
  downloadUrl: string | null
}

function httpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.toString() : null
  } catch {
    return null
  }
}

/** The refusal from an answer's status and JSON body; null for any other answer. */
export function appUpdateRequiredFrom(status: number, body: unknown): AppUpdateRequired | null {
  if (status !== APP_UPDATE_REQUIRED_STATUS || !body || typeof body !== 'object') return null
  const b = body as { code?: unknown; minVersion?: unknown; appDownloadUrl?: unknown }
  if (b.code !== APP_UPDATE_REQUIRED) return null
  return {
    minVersion: typeof b.minVersion === 'string' && /^\d+\.\d+\.\d+$/.test(b.minVersion) ? b.minVersion : null,
    downloadUrl: httpsUrl(b.appDownloadUrl),
  }
}
