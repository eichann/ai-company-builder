/**
 * Words of 「止めた外部の読み込み先」 on 「ブラウザ操作」 (services/browser-blocked-hosts.ts): what a site's pages tried to
 * load from outside and the members' windows refused, one row each, for an owner / admin to add or keep out.
 */
import type { BrowserBlockedHostItem } from './api'

export const BLOCKED_TITLE = '止めた外部の読み込み先'

export const BLOCKED_INTRO =
  'メンバーの PC で、サイトのページが外部から読み込もうとして、止めたものです。広告や追跡のための読み込みも混ざるので、1件ずつ確かめて、必要なものだけ追加してください。追加すると、そのサイトの「詳しい設定」に入ります。新しい版のアプリは外部の部品を止めないので、追加が要るのは主に古い版のアプリです。'

/** Shown under a program's row: a program runs inside the page with the member's login. */
export const BLOCKED_PROGRAM_NOTE =
  'プログラムは、ログインしたままの画面の中で動きます。サイトを作った人や担当の人に、必要なものか確かめてから追加してください。'

/** Shown when the site has no 「詳しい設定」 yet: the first addition makes one (it replaces what the app carries). */
export const BLOCKED_FIRST_SETTING_NOTE =
  'このサイトの「詳しい設定」はまだありません。追加すると「詳しい設定」ができ、アプリに入っている決まりの代わりに、こちらを使います。'

export const BLOCKED_ADD = '追加する'
export const BLOCKED_KEEP_OUT = '追加しない'

/** One row's sentence (「画面の言葉の正」 §6 「外部プログラム」). */
export function blockedRowText(item: BrowserBlockedHostItem): string {
  const what = item.kind === 'script' ? 'プログラム' : '画像や文字の形など'
  const who = item.foundBy ? `${item.foundBy}さんの PC で見つけました` : 'メンバーの PC で見つけました'
  const times = item.count > 1 ? `・${item.count} 回` : ''
  return `「${item.site}」のページが、外部から${what}を読み込もうとしています（${item.host}・${who}${times}）`
}

export const blockedDoneText = (host: string, added: boolean) => (added ? `${host} を追加しました` : `${host} は追加しないことにしました`)
