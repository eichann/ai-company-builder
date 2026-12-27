// 社内の OK が要る値（型の rules の ok_by）。どの値から要るかは画面に書かず、サーバーに聞く。OK は ACB の承認のカードで出す。
window.ok = {
  /** この申請で頼んだ OK。waiting: 待っている相手の名前（待っていなければ null）、said: 上に1行で出すこと。 */
  async read(call, id) {
    const { approvals } = await call('approvals.status', { recordId: id })
    const [last] = approvals
    // outdated: 頼んだ後に中身が変わり、OK が出ても書かれない。待たずに、頼み直す。
    const waits = approvals.find(a => a.state === 'pending' && !a.outdated)
    return {
      waiting: waits ? waits.waitingFor : null,
      said: waits || !last ? '' : last.outdated || last.state === 'stale' ? '頼んだ後に中身が変わったので、OK をもう一度頼んでください。'
        : last.state === 'sent_back' ? `${last.byName ? `${last.byName}さんから、` : ''}OK が出ずに戻されました。理由は ACB の承認のお願いで見られます。` : '',
    }
  },
  /** その変更に要る OK の説明。要らなければ空。 */
  async needed(call, recordId, action, input) {
    return (await call('records.ok_needed', { recordId, action, input })).oks.map(o => o.say).join('\n')
  },
}
