// サイトで見た状況を記録に入れる所。この見本では、人がサイトを見て押す。
window.found = (r, { button, act, askFor, seenNow }) => [
  button('まだ待っている', () => act(r, 'still_waiting', seenNow())),
  button('承認された', () => act(r, 'approved', seenNow())),
  button('差し戻された', async () => {
    const said = await askFor(`${r.title}が差し戻されましたか？`, '差し戻された', [{ key: 'return_reason', label: '差し戻しの理由', kind: 'long_text' }])
    if (said) await act(r, 'returned', { ...said, ...seenNow() })
  }),
]
