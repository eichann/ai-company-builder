/**
 * The sentences that name the outside system (services/outside-words.ts, owner decision D13): built from
 * the connector's display name, they read exactly as the hard-coded HubSpot texts they replaced did
 * (main 50e447b9) when that name is 「HubSpot」, and name another connector by its own label.
 */
import { describe, expect, it } from 'vitest'
import { notAConnectorText, outsideName, outsideWords } from '../../src/services/outside-words'

/** Each sentence as it was written in the services before 2026-12-01, word for word. */
const BEFORE: Record<keyof ReturnType<typeof outsideWords>, string> = {
  undoNotice: 'HubSpot のワークフローや通知など、変更のあとに HubSpot 側で起きたことは元に戻りません。',
  createUndoNotice: 'HubSpot のごみ箱に移します。作ったあとに HubSpot 側で起きたこと（ワークフローや通知など）は元に戻りません。',
  recreateWarning: 'HubSpot で見つからなかったため、もう一度作ります。前に送ったものがあとから HubSpot に現れると、二つになることがあります。HubSpot の画面で無いことを確かめてから押してください。',
  notRecreatable: '「HubSpot で見つからなかった」作る操作だけ、もう一度作れます（先に「もう一度確かめる」を押してください）',
  notActive: 'いまは HubSpot とつながっていません（止められているか、設定が足りません）',
  notConnected: 'いまは HubSpot とつながっていません',
  cannotRead: 'いまは HubSpot を読めません',
  accountChangedImport: 'HubSpot のアカウントが、この接続のものと違います。新しい接続にするかを管理者が決めてください',
  accountNotConfirmed: 'HubSpot と確かめられませんでした',
  accountUnconfirmable: 'HubSpot のアカウントを確かめられません',
  recordOfOtherAccount: 'この記録は別の HubSpot のアカウントのものです',
  accountOfRecord: 'HubSpot のアカウントを確かめられないか、この記録のものと違います',
  accountOfApproval: 'HubSpot のアカウントを確かめられないか、承認のときと違います',
  changeOfOtherAccount: 'この変更は別の HubSpot のアカウントでしたものです',
  changeOfOtherAccountNoUndo: 'この変更は別の HubSpot のアカウントでしたものです。書き戻せません',
  changeOfOtherConnectionNoUndo: 'この変更は別の HubSpot のアカウント（接続）でしたものです。書き戻せません',
  operationOfOtherAccount: 'この操作は別の HubSpot のアカウントでしたものです。取り消せません',
  unreadable: 'HubSpot から読めませんでした',
  currentUnreadable: 'HubSpot から今の値を読めませんでした',
  currentUnreadableNothingChanged: 'HubSpot から今の値を読めませんでした（何も変えていません）',
  writeUnsettled: '前の変更が HubSpot に届いたかを確かめています（今回の変更は送っていません）',
  changedFirst: 'HubSpot 側で先に変わっていました。最新の値を見てからもう一度お試しください',
  changedAfterApproval: '承認のあとで HubSpot の値が変わったため、書いていません。もう一度お願いしてください',
  changedSinceNoUndo: 'HubSpot 側でそのあとに変わっているため、書き戻せません',
  staleApproval: 'HubSpot 側で変わっています。もう一度お願いし直してください',
  notSent: 'HubSpot に送れませんでした',
  writeFailed: 'HubSpot に書けませんでした（何も変わっていません）',
  observedNoUndo: 'HubSpot でその値になったことは分かりましたが、ACB が書いたと確かめられないため、書き戻せません',
  unconfirmedNoUndo: 'HubSpot に書けたと確かめられていない変更は、書き戻せません',
  autoAcknowledgement: 'この欄の変更をきっかけに動く HubSpot のワークフローがないか確かめました',
}

describe('the sentences naming the outside system', () => {
  it('read word for word as before when the connector is the built-in HubSpot service, whatever its package is called', () => {
    const name = outsideName({ service: 'hubspot', label: '見本の HubSpot' })
    expect(name).toBe('HubSpot')
    expect(outsideWords(name)).toEqual(BEFORE)
    expect(notAConnectorText(name)).toBe('業務のプラグインには、つなぎ先の設定（鍵・中継で読める人・接続）はありません。それはつなぎ先（例：HubSpot）で設定します')
  })

  it('name another connector by its own declared label, never HubSpot', () => {
    const name = outsideName({ service: 'sample-portal', label: '見本のポータル' })
    expect(name).toBe('見本のポータル')
    for (const text of Object.values(outsideWords(name))) {
      expect(text).toContain('見本のポータル')
      expect(text).not.toMatch(/hubspot/i)
    }
  })
})
