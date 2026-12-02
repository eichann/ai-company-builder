// The new 受け箱 (notifications.md "The new 受け箱"): the app's own types and pure rules around the server's 決めること
// (`shared/types/decide-list.ts`), used by main (the read), the 受け箱 (features/decide) and the やること list (⑦'s mark).

/**
 * A mark on a row of the member's やること, handed in from outside the task list (AppShell: ⑦ 「戻ってきた仕事」, read from
 * the server's 決めること by record id — never a field of the record). `stopped` reads red.
 */
export interface RowMark {
  tone: 'back' | 'stopped'
  /** The one short line said after the title (「案ができました」). */
  words: string
}
