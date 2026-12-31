// The consent the chat's 「許可が要ります」 card starts (consent:start): the same request the settings screen makes, for a
// service main wired here and one of the permissions listed for it. Nothing else can be asked for, and only a member's
// press reaches this channel: no AI tool does.

import type { IpcRegistrar } from '../../ipc/registrar'
import type { ConsentStartResult } from '../../../shared/consent-need'

export interface ConsentProvider {
  start(companyId: string, feature: string): Promise<ConsentStartResult>
}

const invalid = { success: false, error: '入力が正しくありません。' } as const

/** One service's consent, for these permissions only; `connect` is its own settings request. */
export function consentProvider<F extends string>(features: readonly F[], connect: (companyId: string, features: F[]) => Promise<ConsentStartResult>): ConsentProvider {
  return {
    async start(companyId, asked) {
      const feature = features.find(f => f === asked)
      return feature ? connect(companyId, [feature]) : invalid
    },
  }
}

export function registerConsentIpc(ipc: IpcRegistrar, providers: Readonly<Record<string, ConsentProvider>>): void {
  ipc.handle('consent:start', async (_, companyId: string, provider: string, feature: string) => {
    if (typeof companyId !== 'string' || !companyId || typeof provider !== 'string' || !Object.prototype.hasOwnProperty.call(providers, provider)) return invalid
    return providers[provider].start(companyId, feature)
  })
}
