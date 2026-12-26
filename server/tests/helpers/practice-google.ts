/**
 * The fake Google on a port of its own, and this process set to use it (a key file for the broker, the fake's address), until
 * `stop()`. Call it before importing the app. What a test adds (its seed, its clients, more settings) it says itself.
 */
import { randomBytes } from 'crypto'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import type { AddressInfo } from 'net'
import { join } from 'path'
import { serve, type ServerType } from '@hono/node-server'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { createFakeGoogle, type FakeGoogle, type FakeGoogleOptions } from '../fakes/google/fake-google'

export async function startPracticeGoogle(o: {
  publicUrl: string
  clients: { clientId: string; clientSecret: string }[]
  /** The fake's own options (its seed, its clock). */
  fake?: FakeGoogleOptions
  /** More settings of the server, taken back by `stop` too. */
  env?: Record<string, string>
  /** Around each answer of the fake (a race test acts there). */
  around?: (req: Request, answer: () => Promise<Response>) => Promise<Response>
}): Promise<{ google: FakeGoogle; stop: () => Promise<void> }> {
  const google = createFakeGoogle(o.fake)
  for (const c of o.clients) google.addClient({ ...c, redirectUris: [`${o.publicUrl}/api/oauth/google/callback`] })
  const answer = async (req: Request, ...rest: unknown[]) => (google.app.fetch as (...a: unknown[]) => Response | Promise<Response>)(req, ...rest)
  const fetch = (req: Request, ...rest: unknown[]) => (o.around ? o.around(req, () => answer(req, ...rest)) : answer(req, ...rest))
  const server = await new Promise<ServerType>(ready => {
    const s = serve({ fetch, port: 0, hostname: '127.0.0.1' }, () => ready(s))
  })
  const kekDir = makeTempDir('acb-google-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  const env = {
    BROKER_KEK_FILE: join(kekDir, 'kek'), PUBLIC_URL: o.publicUrl, ACB_ALLOW_FAKE_UPSTREAMS: '1',
    ACB_FAKE_GOOGLE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, ...o.env,
  }
  Object.assign(process.env, env)
  return {
    google,
    async stop() {
      google.close()
      await new Promise(r => server.close(r))
      rmSync(kekDir, { recursive: true, force: true })
      for (const k of Object.keys(env)) delete process.env[k]
    },
  }
}
