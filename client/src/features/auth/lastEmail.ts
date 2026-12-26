// The address last signed in with on this PC, per server, so the next sign-in starts at the password. Only the address,
// in localStorage: never the password. It stays after a sign-out; emptying the field takes it away at once, and the next
// sign-in that goes through keeps the address used then.

const KEY_PREFIX = 'lastSignInEmail:'

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
const key = (server: string) => KEY_PREFIX + server.replace(/\/+$/, '')

/** The address to start with; '' when none is kept (or storage refused). */
export function readLastEmail(server: string, store: Store = localStorage): string {
  try { return store.getItem(key(server)) ?? '' } catch { return '' }
}

/** Keeps the address; an empty one takes the kept one away. Not being able to is no reason to stop a sign-in. */
export function keepLastEmail(server: string, email: string, store: Store = localStorage): void {
  try {
    if (email) store.setItem(key(server), email)
    else store.removeItem(key(server))
  } catch { /* the field starts empty next time */ }
}
