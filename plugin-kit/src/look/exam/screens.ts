/**
 * The pictures the looking AI's eye is tried on: two made-up works that are nothing alike (a library's loans, a farm's
 * shipments), each screen as it should be and with one fault put in on purpose, and the card that was sent back for
 * saying too much on 2026-12-25 with what replaced it (its shape; the words are made up). Drawn with the kit's own parts.
 *
 * A real screen that was sent back is added here the same way: `bad` as it was, `good` as it was put right.
 */
import type { Kind } from '../standard'

export interface Screen {
  id: string
  /** Drawn in a page with the kit's parts: `card`, `rows`, `yen`, `day`, `el` are at hand; what it returns is put on it. */
  draw: string
  /** The fault put in (any of these kinds says it), and the same screen without it. None: a screen as it should be. */
  fault?: { kinds: readonly Kind[]; without: string }
}

const LIB = {
  ask: `card({ state: 'ask', title: '延長をお願いする準備ができました', where: '中央図書館', keyValues: [{ label: '新しい返却日', value: day('2027-02-19') }],
    values: [{ label: '本', value: 'みほんの植物図鑑' }, { label: '借りた人', value: '見本 花子' }, { label: 'いまの返却日', value: day('2027-02-05') }],
    primary: { label: '延長をお願いする' }, others: [{ label: 'やめる' }], note: '図書館に1件送ります', more: ['x'] })`,
  wait: `card({ state: 'awaiting', title: '図書館の返事を待っています', where: '中央図書館', keyValues: [{ label: '返事の予定', value: day('2027-02-01') }],
    values: [{ label: '本', value: 'みほんの植物図鑑' }, { label: '頼んだ日', value: day('2027-01-29') }], others: [{ label: '取り下げる' }], more: ['x'] })`,
  list: `[card({ state: 'ask', title: '返却日が過ぎた本があります', keyValues: [{ label: '過ぎた日数', value: '6日' }],
    values: [{ label: '本', value: '海のみほん事典' }, { label: '借りた人', value: '見本 太郎' }], primary: { label: '返却をお願いする' } }),
    rows([{ title: 'みほんの植物図鑑', next: '延長の返事を待つ', value: day('2027-02-01'), action: { label: '見る' } }, { title: '星の見本帳', next: '棚に戻す', value: day('2027-02-03'), action: { label: '戻した' } }])]`,
  done: `card({ state: 'done', title: '返却を受け取りました', where: '中央図書館', keyValues: [{ label: '返却した日', value: day('2027-02-02') }],
    values: [{ label: '本', value: '星の見本帳' }, { label: '借りた人', value: '見本 次郎' }], more: ['x'] })`,
}
const FARM = {
  ask: `card({ state: 'ask', title: '出荷の連絡を送る準備ができました', keyValues: [{ label: '代金（税込）', value: yen(48600) }, { label: '箱の数', value: '18箱' }],
    values: [{ label: '野菜', value: '見本トマト' }, { label: '送り先', value: 'みほん青果市場 受付' }, { label: '届く日', value: day('2027-03-12') }],
    primary: { label: '連絡を送る' }, others: [{ label: 'やめる' }], note: '1件送ります。取り消せません', more: ['x'] })`,
  odd: `card({ state: 'attention', title: '箱の数が、いつもの3倍です', where: 'みほん青果市場', alerts: ['いつもは 18箱です。打ち間違いかもしれません'], keyValues: [{ label: '箱の数', value: '54箱' }],
    values: [{ label: '野菜', value: '見本トマト' }, { label: '届く日', value: day('2027-03-12') }], primary: { label: '数を直す' }, others: [{ label: 'このままでよい' }] })`,
  list: `[card({ state: 'ask', title: 'きょう出荷する分があります', keyValues: [{ label: '箱の数', value: '18箱' }],
    values: [{ label: '野菜', value: '見本トマト' }, { label: '送り先', value: 'みほん青果市場' }], primary: { label: '出荷した' } }),
    rows([{ title: '見本きゅうり', next: '箱に詰める', value: '12箱', action: { label: '詰めた' } }, { title: '見本なす', next: '市場の返事を待つ', value: '9箱', action: { label: '見る' } }])]`,
  done: `card({ state: 'done', title: '出荷の連絡を送りました', where: 'みほん青果市場', keyValues: [{ label: '代金（税込）', value: yen(48600) }],
    values: [{ label: '野菜', value: '見本トマト' }, { label: '箱の数', value: '18箱' }, { label: '届く日', value: day('2027-03-12') }], more: ['x'] })`,
}
const good = (work: string, screens: Record<string, string>): Screen[] => Object.entries(screens).map(([name, draw]) => ({ id: `${work}-${name}`, draw }))

/** The good screen with one place changed (a place that is not there is a mistake of this file). */
const change = (draw: string, ...edits: Array<[string, string]>) => edits.reduce((d, [from, to]) => {
  if (d.split(from).length !== 2) throw new Error(`見本の画面に「${from}」が1か所だけありません`)
  return d.replace(from, () => to)
}, draw)
const bad = (id: string, without: string, kinds: Kind[], draw: string): Screen => ({ id, draw, fault: { kinds, without } })
const LONG = '押すと、この画面の中身のまま、相手の仕組みに1件の連絡が作られます。中身が変わっていた時は送らずに終わります。送ったあとは、この画面からは取り消せないので、取り消したい時は相手の窓口に電話でお願いしてください。'
const INNER = '下見で読んだ値は、係の AI がページから読んだ物で、相談の AI には渡していません。機械で確かめた値ではないので、気になる時は元のページを開いて見比べてください。'

export const SCREENS: readonly Screen[] = [
  ...good('library', LIB), ...good('farm', FARM),
  bad('library-ask-long', 'library-ask', ['words', 'behind'], change(LIB.ask, ["note: '図書館に1件送ります'", `note: '${LONG}'`], ["more: ['x']", `more: null`]).replace(/\)$/, `, el('p', {}, '${INNER}'), el('p', {}, '${LONG}'))`)),
  bad('library-ask-overlap', 'library-ask', ['layout'], `[${LIB.ask}, el('style', {}, '.acb-ui-card-values { margin-bottom: -58px } .acb-ui-card-big { margin-bottom: -40px }')]`),
  bad('library-wait-vague', 'library-wait', ['state'], change(LIB.wait, ["title: '図書館の返事を待っています'", "title: '延長'"], ["state: 'awaiting'", "state: 'plain'"], ["label: '返事の予定'", "label: '日付'"], ["label: '頼んだ日'", "label: '日付2'"])),
  bad('library-wait-inner', 'library-wait', ['words', 'behind'], change(LIB.wait, ["more: ['x'] })", `}, el('h3', {}, 'AI の下見'), el('p', {}, '${INNER}'), el('h3', {}, 'これからすること'), el('p', {}, '${LONG}'), el('h3', {}, '係の AI のメモ'), el('p', {}, '新しい画面を開いた。欄がそろっていたので入力した。一覧に同じ物は無かった。'))`])),
  bad('library-list-flat', 'library-list', ['list', 'large', 'press'], `['海のみほん事典', 'みほんの植物図鑑', '星の見本帳', '鳥の見本図鑑', '石のみほん集'].map(t => el('div', { class: 'acb-card' }, el('span', {}, t), el('span', {}, '貸し出し中'), el('span', {}, '見本 太郎')))`),
  bad('library-list-codes', 'library-list', ['spelling'], change(LIB.list, ["next: '延長の返事を待つ'", "next: 'awaiting_reply / rec_8f3a21c0'"], ["next: '棚に戻す'", "next: 'status: returned_pending'"])),
  bad('library-done-twice', 'library-done', ['twice'], change(LIB.done, ["values: [", "values: [{ label: '返却した日', value: day('2027-02-02') }, { label: '日付', value: day('2027-02-02') }, { label: '受け取った日', value: day('2027-02-02') }, "])),
  bad('farm-ask-small', 'farm-ask', ['large'], change(FARM.ask, ["keyValues: [{ label: '代金（税込）', value: yen(48600) }, { label: '箱の数', value: '18箱' }],\n    values: [", "values: [{ label: '箱の数', value: '18箱' }, { label: '代金（税込）', value: yen(48600) }, "])),
  bad('farm-ask-all-large', 'farm-ask', ['large'], `[${FARM.ask}, el('style', {}, '.acb-ui-card * { font-size: 24px !important; font-weight: 700 !important; color: #222 !important }')]`),
  bad('farm-ask-red', 'farm-ask', ['press'], change(FARM.ask, ["primary: { label: '連絡を送る' }, others: [{ label: 'やめる' }]", "others: [{ label: '連絡を送る', danger: true }, { label: 'やめる' }]"])),
  bad('farm-odd-buried', 'farm-odd', ['behind', 'state', 'large'], change(FARM.odd, ["state: 'attention', title: '箱の数が、いつもの3倍です'", "state: 'plain', title: '出荷の内容'"], ["alerts: ['いつもは 18箱です。打ち間違いかもしれません'], keyValues: [{ label: '箱の数', value: '54箱' }],\n    values: [", "values: ["], ["], primary: { label: '数を直す' }, others: [{ label: 'このままでよい' }]", ", { label: '備考', value: '市場の受付は朝5時から。箱は54（いつもは18なので打ち間違いかも）。伝票は2枚。' }], primary: { label: '送る' }"])),
  bad('farm-list-long', 'farm-list', ['words', 'list'], change(FARM.list, ["next: '箱に詰める'", `next: '${LONG}'`], ["next: '市場の返事を待つ'", `next: '${INNER}${LONG}'`])),
  bad('farm-list-cut', 'farm-list', ['layout'], `[${FARM.list}, el('style', {}, '.acb-ui-card, .acb-ui-rows { max-width: 128px } .acb-ui-card *, .acb-ui-rows * { white-space: nowrap; flex-wrap: nowrap !important } .acb-ui-card, .acb-ui-rows, .acb-ui-rows li { overflow: hidden }')]`),
  bad('farm-done-run-on', 'farm-done', ['lines', 'words'], `card({ state: 'done', title: '出荷の連絡を送りました', where: 'みほん青果市場' }, el('p', {}, '野菜は見本トマト、箱の数は18箱で、代金（税込）は48,600円、送り先はみほん青果市場 受付、届く日は2027年3月12日（金）、担当は見本 花子、車は2号車、伝票の番号は見本の12番、受付は朝5時から、箱の大きさは中です。'))`),
  bad('farm-done-machine', 'farm-done', ['spelling'], change(FARM.done, ['value: yen(48600)', "value: '48600'"], ["value: day('2027-03-12')", "value: '2027-03-12T00:00:00Z'"])),
  // Sent back on 2026-12-25 (「文字が多すぎる」), and what replaced it.
  { id: 'card-1225-after', draw: `card({ state: 'ask', title: '申請する準備ができました', where: '備品の申請サイト', keyValues: [{ label: '金額（税込）', value: yen(23100) }],
    values: [{ label: '件名', value: '受付のいす' }, { label: '取引先', value: '株式会社みほん電器' }, { label: '希望日', value: day('2027-01-22') }, { label: '理由', value: 'いまの物がこわれたため' }],
    primary: { label: '申請する' }, others: [{ label: 'やめる' }], note: '1件送ります。ACB からは取り消せません', more: ['x'] })` },
  bad('card-1225-before', 'card-1225-after', ['words', 'behind'], `card({ title: 'ブラウザ操作：AI が書く作業', where: 'shinsei.example.test',
    alerts: ['申請する準備ができました。中身を確かめて、押してください。押すまで送りません。', '送り先：shinsei.example.test・すること：送る（作る・保存する）'],
    values: [{ label: '件名', value: '受付のいす' }, { label: '取引先', value: '株式会社みほん電器' }, { label: '金額(税込・円)', value: '23100' }, { label: '希望日', value: '2027-01-22' }, { label: '理由', value: 'いまの物がこわれたため' }],
    others: [{ label: '申請する', danger: true }, { label: 'やめる' }] },
    el('p', {}, '${LONG}'), el('h3', {}, '下見で読んだ大事な値（${INNER}）'),
    ['件名', '取引先', '金額(税込・円)', '希望日', '理由'].map(k => el('p', {}, k + '　あなたが渡した値「' + k + '」')),
    el('p', {}, '同じ申請の有無　無し（一覧は見本の2042番 会議室のモニター、見本の2041番 会議室のいすの2件だけ）'),
    el('h3', {}, 'あなたが渡した値'), ['件名　5字・押すと全文', '取引先　9字・押すと全文', '金額(税込・円)　5字・押すと全文', '希望日　10字・押すと全文'].map(t => el('p', {}, t)),
    el('h3', {}, 'これからすること'), el('p', {}, 'ほかに影響する人・もの：申請サイトに新しい申請が1件でき、承認する人へ回る。読み取った番号は、次の受付の「申請の番号」に使う。'), el('p', {}, 'サイトへ書くこと：送る（作る・保存する） 1回まで'))`),
]
