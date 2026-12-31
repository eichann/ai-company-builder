// 「ブラウザで許可する」 on the chat's consent card: main starts the consent and opens the browser.
import type { ElectronPort } from '../../../shared/ipc/electron-api'
import type { ConsentStartResult } from '../../../../shared/consent-need'

export async function startConsent(companyId: string, provider: string, feature: string, port: ElectronPort<'startConsent'> = window.electronAPI): Promise<ConsentStartResult> {
  try { return await port.startConsent(companyId, provider, feature) } catch { return { success: false, error: '許可の画面を開けませんでした。少し待ってからもう一度お試しください。' } }
}
