// どの案を人に見てもらうか。AI の「はっきりしている」だけに頼らず、見れば分かることは、ここでプログラムが見る。
// 業務に合わせて直すのは、このファイルから。
window.voices = (() => {
  const OPTIONS = {
    category: { request: '要望', trouble: '困りごと', question: '質問', praise: 'よかった声' },
    section: { facility: '設備係', operation: '業務係', welfare: '厚生係', publicity: '広報係' },
  }
  const listed = options => Object.entries(options).map(([value, label]) => ({ value, label }))
  /** 人が決める3つの欄。AI の案は、頭に ai_ を付けた別の欄にある。 */
  const FIELDS = [
    { key: 'category', label: '分け方', kind: 'choice', options: listed(OPTIONS.category) },
    { key: 'section', label: '受け持つ係', kind: 'choice', options: listed(OPTIONS.section) },
    { key: 'due', label: '返事の期限', kind: 'date' },
  ]
  const has = (options, value) => Object.prototype.hasOwnProperty.call(options, value)

  /** 見てほしい訳。空の並びなら、はっきりしている。today は YYYY-MM-DD。 */
  function reasonsToLook(voice, today) {
    const f = voice.fields
    const found = FIELDS.flatMap(({ key, label }) => {
      const value = f[`ai_${key}`]
      if (!value) return [`${label}が空`]
      if (OPTIONS[key] && !has(OPTIONS[key], value)) return [`${label}が一覧にない`]
      return key === 'due' && value < today ? [`${label}が過ぎている`] : []
    })
    return f.ai_unclear ? [...found, f.ai_unclear] : found
  }

  /** AI の案と違う値で決まった欄の名前。 */
  const putRight = voice => FIELDS.filter(({ key }) => voice.fields[key] !== voice.fields[`ai_${key}`]).map(({ label }) => label)

  return { FIELDS, OPTIONS, reasonsToLook, putRight }
})()
