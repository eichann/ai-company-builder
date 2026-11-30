/**
 * Every sentence a member reads that names the outside system a business
 * plugin reaches through its connector (plugins.md "The outside system's
 * name"). The core names no service: each sentence takes the system's display
 * name — the key broker's label of a built-in service, else the connector
 * declaration's `label` (`outsideName`) — so a second connector reads its own
 * name, and the first connector's sentences read exactly as they did before.
 * Test: `tests/unit/outside-words.test.ts` (each sentence for the first connector's name equal
 * to the text it replaced).
 */
import { builtinBrokerService } from '../../shared/core/key-broker'
import type { PluginManifest } from '../../shared/core/plugins'

/** When the outside system cannot be named (a plugin not on the shelf, a business plugin without a connector). */
export const OUTSIDE_FALLBACK = 'つなぎ先'

/** The outside system's display name for a (combined or connector) declaration. */
export function outsideName(manifest: Pick<PluginManifest, 'service' | 'label'>): string {
  return builtinBrokerService(manifest.service)?.label ?? (manifest.label || OUTSIDE_FALLBACK)
}

/** A built-in service's display name by its id (the key broker's label), or null. */
export function outsideNameOfService(service: string): string | null {
  return builtinBrokerService(service)?.label ?? null
}

export const outsideWords = (s: string) => ({
  // ── the undo, the create's undo and 「もう一度作る」 (review §5.4, design §4-4) ──
  undoNotice: `${s} のワークフローや通知など、変更のあとに ${s} 側で起きたことは元に戻りません。`,
  createUndoNotice: `${s} のごみ箱に移します。作ったあとに ${s} 側で起きたこと（ワークフローや通知など）は元に戻りません。`,
  recreateWarning: `${s} で見つからなかったため、もう一度作ります。前に送ったものがあとから ${s} に現れると、二つになることがあります。${s} の画面で無いことを確かめてから押してください。`,
  notRecreatable: `「${s} で見つからなかった」作る操作だけ、もう一度作れます（先に「もう一度確かめる」を押してください）`,

  // ── running or not ──
  notActive: `いまは ${s} とつながっていません（止められているか、設定が足りません）`,
  notConnected: `いまは ${s} とつながっていません`,
  cannotRead: `いまは ${s} を読めません`,

  // ── the outside account ──
  accountChangedImport: `${s} のアカウントが、この接続のものと違います。新しい接続にするかを管理者が決めてください`,
  accountNotConfirmed: `${s} と確かめられませんでした`,
  accountUnconfirmable: `${s} のアカウントを確かめられません`,
  recordOfOtherAccount: `この記録は別の ${s} のアカウントのものです`,
  accountOfRecord: `${s} のアカウントを確かめられないか、この記録のものと違います`,
  accountOfApproval: `${s} のアカウントを確かめられないか、承認のときと違います`,
  changeOfOtherAccount: `この変更は別の ${s} のアカウントでしたものです`,
  changeOfOtherAccountNoUndo: `この変更は別の ${s} のアカウントでしたものです。書き戻せません`,
  changeOfOtherConnectionNoUndo: `この変更は別の ${s} のアカウント（接続）でしたものです。書き戻せません`,
  operationOfOtherAccount: `この操作は別の ${s} のアカウントでしたものです。取り消せません`,

  // ── reading and writing ──
  unreadable: `${s} から読めませんでした`,
  currentUnreadable: `${s} から今の値を読めませんでした`,
  currentUnreadableNothingChanged: `${s} から今の値を読めませんでした（何も変えていません）`,
  changedFirst: `${s} 側で先に変わっていました。最新の値を見てからもう一度お試しください`,
  changedAfterApproval: `承認のあとで ${s} の値が変わったため、書いていません。もう一度お願いしてください`,
  changedSinceNoUndo: `${s} 側でそのあとに変わっているため、書き戻せません`,
  staleApproval: `${s} 側で変わっています。もう一度お願いし直してください`,
  notSent: `${s} に送れませんでした`,
  writeFailed: `${s} に書けませんでした（何も変わっていません）`,
  observedNoUndo: `${s} でその値になったことは分かりましたが、ACB が書いたと確かめられないため、書き戻せません`,
  unconfirmedNoUndo: `${s} に書けたと確かめられていない変更は、書き戻せません`,

  // ── the admin's settings ──
  autoAcknowledgement: `この欄の変更をきっかけに動く ${s} のワークフローがないか確かめました`,
})

export type OutsideWords = ReturnType<typeof outsideWords>

/** A business plugin asked for a connector's settings: where they are (its connector, by name when known). */
export const notAConnectorText = (connector: string | null) =>
  `業務のプラグインには、つなぎ先の設定（鍵・中継で読める人・接続）はありません。それはつなぎ先${connector ? `（例：${connector}）` : ''}で設定します`
