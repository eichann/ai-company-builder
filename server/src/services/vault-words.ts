/** What a member reads when the vault that keeps the services' keys cannot be used now (ports/secret-cipher.ts). */
export const KEY_VAULT_BUSY = { error: '鍵の金庫に、いまつながりません。少し待ってから、もう一度お試しください。', code: 'KEY_VAULT_BUSY' } as const
/** The same, of something that was to be sent: known to have stopped before it left. */
export const NOT_SENT_VAULT_TEXT = '鍵の金庫に、いまつながらないため、何も送っていません。少し待ってから、もう一度お試しください（続くときは、管理者に相談してください）。'
