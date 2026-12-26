// What the sign-in screens say when a sign-in did not go through. The server's own words are Better Auth's, in English,
// and never reach the screen: the answer is told apart by its status, and one nobody planned for gets a plain sentence.

export const SIGN_IN_WORDS = {
  wrong: 'メールアドレスかパスワードが違います。招待のメールのページで決めたものを、もう一度入れてください。',
  badEmail: 'メールアドレスの形が正しくありません。入力を確かめてください。',
  busy: 'ログインの回数が多いため、いまは受け付けられません。1分ほど待ってから、もう一度お試しください。',
  offline: 'サーバーにつながりませんでした。インターネットの接続を確かめてから、もう一度お試しください。',
  serverTrouble: 'サーバーがうまく動いていないようです。少し待ってから、もう一度お試しください。',
  otherPerson: 'いま開いている画面の人とは、別の人のログインです。［別の人でログインする］を押してください。',
  other: 'ログインできませんでした。もう一度試しても同じときは、管理者に相談してください。',
} as const

/** The sentence for a refused sign-in, from the answer's status and Better Auth's code. */
export function signInRefusalText(status: number, code?: unknown): string {
  if (code === 'INVALID_EMAIL') return SIGN_IN_WORDS.badEmail
  if (status === 401) return SIGN_IN_WORDS.wrong
  if (status === 429) return SIGN_IN_WORDS.busy
  if (status >= 500) return SIGN_IN_WORDS.serverTrouble
  return SIGN_IN_WORDS.other
}
