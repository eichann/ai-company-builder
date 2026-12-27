// One piece of fictional work (arranging recruiting interviews) at three points: while it is told, told to its end, and a
// proposal made from that.
import type { WorkStory } from '../../../../shared/core/work-story'

const FLOW = `flowchart TD
  s1["応募のメールが届く"] --> s2["応募者の表に書き足す"]
  s2 --> s3{{"書類を見て、会うか決める"}}
  s3 -->|会う| s4["面接の日を決める"]
  s3 -->|見送る| s7["見送りのメールを送る"]
  s4 --> s5["面接をする"]
  s5 --> s6{{"通すか決める"}}
  s6 -->|通す| s8["条件を伝える"]
  s6 -->|見送る| s7`

const TITLE = '採用の面接の調整'
const TROUBLE = '面接の日を決めるのに、応募した人と面接官の間を何度も行ったり来たりします。急ぎの時ほど抜けが出ます。'

export const TALKING: WorkStory = {
  format: 1, title: TITLE, trouble: TROUBLE, flow: FLOW, from: [],
  notes: [
    { at: 's1', text: '求人サイトから、1日に2〜5件届きます。朝と夕方の2回、まとめて見ています。' },
    { at: 's2', text: 'メールを見ながら、表に手で写します。名前・連絡先・希望の仕事の3つです。1件3分ほどです。' },
    { at: 's3', text: '部長が履歴書を見て決めます。経験の年数と、通える場所かを見ています。' },
  ],
  open: [{ at: 's3', text: '部長が3日以上返事をしない時に、だれが催促するか' }],
}

export const DONE: WorkStory = {
  ...TALKING,
  notes: [
    ...TALKING.notes,
    { at: 's3', text: 'ふだんは翌日に返事が来ます。' },
    { at: 's4', text: '面接官の予定表を見て、空いている時間を3つ選んでメールで送ります。返事が来たら会議室を取ります。' },
    { at: 's4', text: '合う日が無い時は、もう一度3つ出します。この前は4往復しました。' },
    { at: 's5', text: '面接官が2人で話を聞き、その日のうちに感想の紙を書きます。' },
    { at: 's6', text: '2人の感想がそろったら、部長が決めます。片方だけの時は待ちます。' },
    { at: 's6>s7', text: '面接まで進んだ人には、部長が一言書き足します。' },
    { at: 's7', text: '決まった文のメールを、応募者の表で「見送り」にしてから送ります。二度送らないように、表を先に見ます。' },
    { at: 's8', text: '電話で伝えて、同じ内容をメールでも送ります。返事は1週間待ちます。' },
    { at: 'any', text: '応募した人から「やめます」と連絡が来たら、そこで終わりにします。取った会議室も消します。' },
  ],
  open: [
    ...TALKING.open,
    { at: 's4', text: '食い違い：返事を待つのは3日と聞きましたが、別の時は1週間と聞きました' },
  ],
}

export const COMPARED: WorkStory = {
  ...DONE,
  flow: FLOW
    .replace('s2["応募者の表に書き足す"]', 's2["応募者の表に自動で入る"]')
    .replace('s4["面接の日を決める"]\n', 's9["空いている時間を3つ出す"]\n')
    .replace('  s4 --> s5', '  s9 --> s10["応募した人が日を選ぶ"]\n  s10 --> s5'),
  from: [{ at: 's9', was: ['s4'] }, { at: 's10', was: ['s4'] }],
  notes: [
    ...DONE.notes.filter(n => n.at !== 's2' && n.at !== 's4'),
    { at: 's2', text: 'メールが届いたら、名前・連絡先・希望の仕事を表に入れます。読み取れなかった時だけ、田中さんに知らせます。' },
    { at: 's9', text: '面接官の予定表から、AI が空いている時間を3つ選びます。送る前に、田中さんが見て押します。' },
    { at: 's10', text: '応募した人が1つ選ぶと、会議室も一緒に取れます。合う日が無い時は、田中さんに知らせます。' },
  ],
  open: [
    { at: 's3', text: '部長が3日以上返事をしない時に、だれが催促するか' },
    { at: 's9', text: '面接官の予定表を、AI が見てよいか' },
  ],
}

/** A large fictional work: groups of ten, a branch every six boxes that meets again, a way back every twenty. */
export function large(count: number): WorkStory {
  const work = ['届いた書類を確かめる', '台帳に書き足す', '部長に見てもらう', '返事を待つ', '予定表に入れる', 'お礼のメールを送る', '金額を計算する', '請求書を作る', '倉庫に連絡する', '控えを残す']
  const parts = ['受け付け', '下調べ', '見積もり', '社内の承認', '契約', '手配', '納品', '検収', '請求', '締め']
  const lines: string[] = []
  for (let i = 1; i <= count; i++) {
    const fork = i % 6 === 3 && i + 3 <= count
    if (i % 10 === 1) lines.push(`subgraph g${Math.ceil(i / 10)}["${parts[Math.floor(i / 10) % 10]}（${Math.floor(i / 100) + 1}回目）"]`)
    lines.push(fork ? `s${i}{{"${work[i % 10]}か決める"}}` : `s${i}["${work[i % 10]}"]`)
    if (i % 10 === 0 || i === count) lines.push('end')
  }
  for (let i = 1; i < count; i++) {
    const at = i % 6
    if (at === 3 && i + 3 <= count) lines.push(`s${i} -->|はい| s${i + 1}`, `s${i} -->|いいえ| s${i + 2}`)
    else lines.push(`s${i} --> s${at === 4 && i > 3 && i + 2 <= count ? i + 2 : i + 1}`)
    if (i % 20 === 0) lines.push(`s${i} -->|やり直し| s${i - 9}`)
  }
  return {
    format: 1, title: '架空の受注から締めまで', trouble: '', flow: `flowchart TD\n${lines.join('\n')}`, from: [], open: [{ at: 's120', text: '控えを何年残すか' }],
    notes: Array.from({ length: count }, (_, i) => ({ at: `s${i + 1}`, text: `${work[(i + 1) % 10]}時に見る物と、決め方の説明です。` })),
  }
}
