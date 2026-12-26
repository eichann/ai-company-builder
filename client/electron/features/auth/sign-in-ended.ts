// Whether the server has ended this computer's sign-in while the app is open (its time ran out, or it was taken back).
// Every answer of the server passes one place (client-identity.ts), which hands each 401 here. A 401 can also be about a
// short-lived pass of its own (a record token, the broker's), so one that carried this sign-in's cookies makes the app ask
// /api/me once, and only that answer's 401 ends it. Not reached, or a failing server: nothing is known, nothing is said.
import type { Session } from '../../services/session'

export interface SignInEndedDeps {
  session: Pick<Session, 'cookies' | 'userId' | 'generation'>
  serverUrl: () => string
  /** The window hears each change (main.ts). */
  tell: (ended: boolean) => void
  /** Only how long ago matters: a clock that never goes back, whatever the PC's is set to. */
  now?: () => number
}

/** A sign-in the server still knows is not asked about again within this time, however many 401s come. */
export const ASK_AGAIN_MS = 60_000
const ASK_TIMEOUT_MS = 15_000

export type SignInEnded = ReturnType<typeof createSignInEnded>

export function createSignInEnded({ session, serverUrl, tell, now = () => performance.now() }: SignInEndedDeps) {
  // The sign-in (its generation) that ended: another sign-in, or none, is another generation, so this never outlives it.
  let endedGeneration: number | null = null
  let asked: { generation: number; at: number } | null = null
  const ended = () => endedGeneration === session.generation()

  return {
    ended,
    /** A call that carried `cookie` was answered 401. */
    async refused(cookie: string): Promise<void> {
      const generation = session.generation()
      // Nobody signed in yet (the login screen), or the answer to an earlier sign-in's call.
      if (session.userId() === null || cookie !== session.cookies().join('; ') || ended()) return
      if (asked?.generation === generation && now() - asked.at < ASK_AGAIN_MS) return
      asked = { generation, at: now() }
      try {
        const res = await fetch(`${serverUrl()}/api/me`, { headers: { Cookie: cookie }, signal: AbortSignal.timeout(ASK_TIMEOUT_MS) })
        if (res.status !== 401 || session.generation() !== generation) return
        endedGeneration = generation
        tell(true)
      } catch { /* not reached: the next refusal asks again */ asked = null }
    },
    /** Signed in again, or out: the window is told what holds now. */
    changed(): void { tell(ended()) },
  }
}
