// 1件が今どこで止まっていて、次に何をするか。担当が替わっても、この1行だけで続きができるように書く。
window.where = (() => {
  const { date } = window.acbUi
  const day = d => date(d) || '出した日は未記入'
  const time = t => new Date(t).toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })

  /** 番号は、いつも出した日と一緒に。 */
  const numbered = f => `番号 ${f.number}（${day(f.applied_on)} に出した物）`
  /** 出し直す時に「前の番号」へ残す文。 */
  const numbersBefore = f => [f.numbers_before, `${f.number}（${day(f.applied_on)}）`].filter(Boolean).join('、')

  /** nameOf: 人の id → 名前（分からなければ空）。sending: この画面から始めた AI が、まだ動いている。 */
  function line(r, nameOf, sending) {
    const f = r.fields
    const site = f.sent_to || window.request.sentTo
    const by = nameOf(f.applicant) ? `${nameOf(f.applicant)}さんが出し、` : ''
    // 出し直している間の number は前の番号なので、ここでは出さない（前の番号は別の行に出る）。
    if (r.state === 'preparing') return f.numbers_before
      ? `差し戻しを直しているところです。次は、中身を直して「${site}」に出し直します。`
      : `まだ出していません。次は、「${site}」に出します。`
    if (r.state === 'confirming') return sending
      ? `AI が「${site}」に入れています。送る前に、確かめるカードが「AIへの相談」に出ます。`
      : `${day(f.applied_on)} に出しかけて、届いたかをまだ確かめていません。次は、「${site}」を開いて、届いているか見ます。確かめるまで、もう一度は出せません。`
    if (r.state === 'applied') return `${numbered(f)}は、${by}承認を待っています。${f.seen_at ? `最後に見たのは ${time(f.seen_at)} です。` : 'まだ状況を見ていません。'}次は、「${site}」で状況を見ます。`
    if (r.state === 'returned') return `${numbered(f)}が差し戻されました。次は、理由を見て、直して出し直します。`
    if (r.state === 'approved') return `${numbered(f)}が承認されました。`
    return f.number ? `${numbered(f)}を取り下げました。` : '出さずにやめました。'
  }
  return { line, numbersBefore }
})()
