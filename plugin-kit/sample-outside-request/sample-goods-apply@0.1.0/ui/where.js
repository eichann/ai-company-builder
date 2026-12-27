// 1件が今どこまで進んでいて、次にだれが何をするか。担当が替わっても、見ただけで続きができるように書く。
// ctx: { ok: この申請で頼んだ社内の OK（ok.js）, me: 見ている人の id, nameOf: 人の id → 名前, sending: この画面から始めた AI がまだ動いているか }
window.where = (() => {
  const { date } = window.acbUi
  const { sentTo, contents } = window.request
  const time = t => new Date(t).toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  const siteName = f => f.sent_to || sentTo
  const siteOf = f => `「${siteName(f)}」`
  const missing = r => contents.filter(c => r.fields[c.key] == null || r.fields[c.key] === '').map(c => c.label)
  /** 差し戻されて、まだ出し直していない。 */
  const cameBack = r => r.state === 'returned' || (r.state === 'preparing' && Boolean(r.fields.numbers_before))

  /** 出し直す時に「前の番号」へ残す文。番号は、いつも出した日と一緒に。 */
  const numbersBefore = f => [f.numbers_before, `${f.number}（${date(f.applied_on)} に出した物）`].filter(Boolean).join('、')

  /** 次にすることを1つだけ。reason: 差し戻しの理由（直し終えて出すまで）。wait: だれかの返事を待っている。 */
  function next(r, { me, nameOf, sending, ok }) {
    const f = r.fields
    const site = siteOf(f)
    // 自分の番なら名前は付けない。ほかの人が担当の時だけ、だれがするかを付ける。
    const who = f.assignee === me ? '' : nameOf(f.assignee) ? `${nameOf(f.assignee)}さんが` : '担当が'
    const does = (what, detail = '') => ({ what: `${who}${what}`, reason: cameBack(r) ? `理由: ${f.return_reason}` : '', detail: [r.state === 'preparing' ? ok?.said : '', detail].filter(Boolean).join(' '), wait: false })
    if (r.state === 'preparing' && ok?.waiting) return {
      what: `${ok.waiting.length ? `${ok.waiting.map(n => `${n}さん`).join('か')}の` : ''} OK を待っています`.replace(/^ /, ''), wait: true,
      detail: '頼んだ値は、ACB の「承認のお願い」で見られます。OK が出ると入ります。それまでは、中身を直すことも出すこともできません。',
    }
    if (r.state === 'preparing') {
      if (missing(r).length) return does('申請の中身を書く', `まだ書いていない所: ${missing(r).join('、')}`)
      return cameBack(r) ? does(`直して、${siteName(f)}に出し直す`) : does(`${siteName(f)}に出す`)
    }
    if (r.state === 'confirming') return sending
      ? does('カードを確かめて押す', `AI が${site}に入れています。送る前に、「AIへの相談」にカードが出ます。`)
      : does(`${siteName(f)}に届いているか確かめる`, `${date(f.applied_on)} に出しかけて、届いたか分かっていません。確かめるまで、もう一度は出せません。`)
    if (r.state === 'returned') return does('差し戻しを直す')
    if (r.state === 'applied') return {
      what: `承認を待っています（${date(f.applied_on)} から）`, wait: true,
      detail: `${f.seen_at ? `最後に見たのは ${time(f.seen_at)} です。` : ''}${who}${site}で状況を見て、変わっていたら下のボタンで残します。`,
    }
    if (r.state === 'approved') return { what: '承認されました', detail: '', wait: false }
    // 番号があるのは、いま出している物だけ。出し直す前にやめた時は、取り下げたとは言わない。
    return { what: f.number ? '取り下げました' : f.numbers_before ? '出し直さずに、終わりにしました' : '出さずにやめました', detail: '', wait: false }
  }

  /** 段の並び。at: done（済んだ）/ now（今ここ）/ later（これから）。済んだ段には日付と結果。 */
  function steps(r, nameOf) {
    const f = r.fields
    if (r.state === 'withdrawn') return []
    const back = cameBack(r)
    const now = back || (r.state === 'preparing' && missing(r).length) ? 0 : { preparing: 1, confirming: 1, applied: 2, approved: 4 }[r.state]
    const before = r.state === 'returned' ? numbersBefore(f) : f.numbers_before
    const sent = now > 1
    return [
      { label: back ? '差し戻しを直す' : '中身を用意する', date: back ? '' : f.prepared_on, notes: back ? [`差し戻されました（${time(f.seen_at)} に見た時）`] : [] },
      { label: `${siteOf(f)}に出す`, date: sent ? f.applied_on : '', notes: [sent ? `番号 ${f.number}${nameOf(f.applicant) ? `（${nameOf(f.applicant)}さんが出しました）` : ''}` : '', before ? `前に出した番号: ${before}` : ''] },
      { label: '承認を待つ', date: '', notes: [] },
      { label: '承認', date: now === 4 ? f.seen_at : '', notes: [] },
    ].map((s, i) => ({ ...s, date: !s.date ? '' : i === 3 ? time(s.date) : date(s.date), notes: s.notes.filter(Boolean), at: i < now ? 'done' : i === now ? 'now' : 'later' }))
  }
  return { next, steps, missing, cameBack, numbersBefore }
})()
