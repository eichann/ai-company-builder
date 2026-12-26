// What sync tells the member when it could not reach the server or kept the
// server's version of a file: plain Japanese, no Git words (members have no Git
// vocabulary: CLAUDE.md). Main writes these into the sync result (sync/git-sync.ts);
// the renderer's notice uses the same ones as fallbacks (features/sync/model.ts).
// tests/sync-notice-text.test.ts reads every export of this file for Git words.

/** The title bar button that shows what sync kept (BackupHistorySlideOver). */
export const BACKUP_HISTORY_BUTTON = '［バックアップ履歴］'

/** Where the member finds their own version of a file the server's version replaced. */
export const YOUR_VERSION_IN_BACKUP_HISTORY = `あなたが変えていた版は、タイトルバーの${BACKUP_HISTORY_BUTTON}に保存してあります。`

/** A file put back to the server's version (permission refused): where the member's edit went. */
export const YOUR_EDITED_VERSION_IN_BACKUP_HISTORY = `あなたが編集した版は、タイトルバーの${BACKUP_HISTORY_BUTTON}に保存してあります。`

/**
 * The member's work is committed on this computer but did not reach the server
 * (offline, the server down, a teammate's push in between): the next sync sends it.
 */
export const PUSH_FAILED_MESSAGE = 'このPCには保存しましたが、サーバーに届けられませんでした。インターネットにつながっているか確かめて、もう一度［サーバーと同期］を押してください。'
/** A teammate's sync arrived first, every time this one tried: nothing is wrong with the connection. */
export const PUSH_OVERTAKEN_MESSAGE = 'このPCには保存しましたが、ほかの人の同期と重なったため、サーバーに届けられませんでした。少し待ってから、もう一度［サーバーと同期］を押してください。'

/**
 * The server refused what this sync sent because one push was over its size limit (push-check.md "Limits on
 * receiving"): sending it again changes nothing until less is sent at once. The next sync sends the unpushed work as
 * it is then (git-sync.ts squashes it), so moving newly added large files out of the company folder is a way through
 * (a shared file moved out is deleted for everyone: the sentence says so). It never
 * promises the admins were told: their notice can be switched off.
 */
export const PUSH_TOO_LARGE_MESSAGE = 'このPCには保存しましたが、一度に送る量がサーバーの上限を超えたため、サーバーに届けられませんでした。新しく加えた大きなファイルを会社フォルダの外へ移してから、もう一度［サーバーと同期］を押すと、残りの変更が届きます。前から共有しているファイルを移すと、ほかの人の手元からも消えます。わからないときは管理者に相談してください。'

/** The server's disk is nearly full (same rule): nothing to do on this PC but wait, or ask an admin. */
export const SERVER_DISK_LOW_MESSAGE = 'このPCには保存しましたが、サーバーの空き容量が足りないため、サーバーに届けられませんでした。空きができたら、もう一度［サーバーと同期］を押すと届きます。しばらくしても届かないときは、管理者に相談してください。'

/** Refused files were put back, then the rest did not reach the server. */
export function refusedThenPushFailedMessage(refusedWhat: string, toServerVersion: boolean, whyNotSent: string): string {
  return `${refusedWhat}ファイルを${toServerVersion ? 'サーバーの状態に戻しました' : '元に戻しました'}。${whyNotSent}`
}

/**
 * Nothing to send, and neither the fetch nor the pull reached the server: the
 * member must not read 「同期が完了しました」 when nothing was checked.
 */
export const SERVER_UNREACHABLE_MESSAGE = 'サーバーにつながらなかったため、同期できませんでした。このPCの内容はそのまま残っています。インターネットにつながっているか確かめて、もう一度［サーバーと同期］を押してください。'

/** Nothing to send, and the server refused this app's sign-in (an expired session): reaching it is not the problem. */
export const SIGN_IN_REFUSED_MESSAGE = 'サーバーへのログインが切れたため、同期できませんでした。このPCの内容はそのまま残っています。ログインし直してから、もう一度［サーバーと同期］を押してください。'

/**
 * Files someone else changed at the same place: the server's version was kept
 * (`kept`), or the server had deleted it and the deletion was followed (`deleted`).
 */
export function sameFileChangedMessage(kept: number, deleted: number): string {
  const parts: string[] = []
  if (kept > 0) parts.push(`${kept}件のファイルは、ほかの人も同じところを変えていたため、サーバーの版を残しました。`)
  if (deleted > 0) parts.push(`${deleted}件のファイルは、あなたが変えている間にほかの人が削除していたため、削除しました。`)
  parts.push(YOUR_VERSION_IN_BACKUP_HISTORY)
  return parts.join('')
}

/** Sync could not put the server's version in place: everything was undone, the work stays here. */
export const SAME_FILE_UNRESOLVED_MESSAGE = `ほかの人も同じところを変えていたファイルを、自動でそろえられませんでした。あなたの変更はこのPCに残っています。あなたが変えていた版は、タイトルバーの${BACKUP_HISTORY_BUTTON}にも保存してあります。`

/** Which files are too large to share could not be found out: nothing was sent. */
export const LARGE_FILES_UNKNOWN_MESSAGE = '大きすぎて共有できないファイルがないかを確認できなかったため、同期を中止しました。変更はこのPCに残っています。もう一度同期しても直らないときは、管理者に連絡してください。'

/** A private folder everyone can see now, whose unsent edits on this computer could not be set aside yet. */
export function madePublicWaitingMessage(folder: string): string {
  return `『${folder}』は全員に公開されましたが、このPCの変更をまだ確かめられていないため、同期を中止しました。変更はこのPCに残っています。もう一度同期しても直らないときは、管理者に連絡してください。`
}

/** New files whose size could not be read (the computer was busy): the next sync looks at them again. */
export const unreadFilesNote = (count: number): string =>
  `${count}件の新しいファイルは大きさを読み取れなかったため、まだ共有していません（このPCに残っています）。次の同期でもう一度確かめます。`

/** After 「非公開フォルダ『…』を同期できませんでした。」. Git could not say what is there: nothing was tried and nothing changed. */
export const PRIVATE_FOLDER_UNKNOWN_MESSAGE = 'このフォルダの今の状態を確かめられなかったため、何も変えずに残してあります。もう一度同期しても直らないときは、管理者に連絡してください。'

/** The same place. What is there could not be moved aside: the download was never tried. */
export const PRIVATE_FOLDER_NOT_PLACED_MESSAGE = 'このフォルダを置く場所を用意できなかったため、ダウンロードしていません。もう一度同期しても直らないときは、管理者に連絡してください。'
