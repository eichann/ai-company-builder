// この仕事の言葉。別の申請に写す時に、画面で変えるのはこのファイルだけ。
window.request = {
  type: 'supply_request',          // types/ の型の名前
  step: 'apply',                   // plugin.yaml の steps の名前
  heading: '備品の購入申請',
  title: '買う物',
  sentTo: '備品の申請サイト',      // 出す先を、会社での呼び方で
  // 申請の中身（型の欄と同じ名前）。kind は text / long_text / number / money / date
  contents: [
    { key: 'place', label: '受け取る場所', kind: 'text' },
    { key: 'reason', label: '使う理由', kind: 'long_text' },
    { key: 'amount', label: '金額（円）', kind: 'money' },     // OK が要る欄は最後に。OK を出す人が、ほかの欄も見られる
  ],
}
