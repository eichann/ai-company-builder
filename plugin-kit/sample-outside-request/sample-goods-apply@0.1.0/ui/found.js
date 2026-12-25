// サイトで見た状況を記録に入れる所。今は人がサイトを見て押す。
// AI がサイトの状況を記録に入れられるようになったら、差し替えるのはこのファイルと、型の still_waiting・approved・returned だけ。
window.found = (r, { button, act, askFor }) => {
  const seen = () => ({ seen_at: new Date().toISOString() })
  return [
    button('まだ待っている', () => act(r, 'still_waiting', seen())),
    button('承認された', () => act(r, 'approved', seen())),
    button('差し戻された', async () => {
      const said = await askFor(`${r.title}が差し戻されましたか？`, '差し戻された', [{ key: 'return_reason', label: '差し戻しの理由', kind: 'long_text' }])
      if (said) await act(r, 'returned', { ...said, ...seen() })
    }),
  ]
}
