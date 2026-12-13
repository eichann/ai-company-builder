// The key broker in the app (key-broker.md): its short-lived tokens (memory
// only, K6) and the member's own API keys (「自分の鍵」).
import { createBrokerTokenStore } from '../../services/broker-token-store'
import type { Session } from '../../services/session'
import type { IpcRegistrar } from '../../ipc/registrar'
import type { PathGuard } from '../ports'
import { registerBrokerIpc } from './ipc'

export interface KeyBrokerWiring {
  serverUrl: () => string
  session: Pick<Session, 'cookies' | 'userId' | 'generation'>
  paths: PathGuard
}

export function wireKeyBroker(ipc: IpcRegistrar, { serverUrl, session, paths }: KeyBrokerWiring) {
  const tokens = createBrokerTokenStore({ baseUrl: serverUrl, cookies: session.cookies, userId: session.userId, generation: session.generation })
  registerBrokerIpc(ipc, { baseUrl: serverUrl, cookies: session.cookies, paths })
  return { tokens }
}
