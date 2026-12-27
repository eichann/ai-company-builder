/**
 * How far the sample goes through: a list taken from one site, put in order, checked by a person once and entered into
 * another and into a sheet. One place says of every stage what is expected of it today, and the run is held to it both
 * ways: a stage that worked and no longer does is red, and so is one that works by now and is still written as not there.
 * The feature that brings a stage changes its line here, in its own pull request. Pure.
 */

export interface Stage {
  id: string
  /** What is seen when it works. */
  what: string
  /** Absent: it works, and the run shows it. */
  missing?: {
    /** What it waits for. */
    for: string
    /** There is nothing to start it by yet, so the run says nothing of it. Absent: the run tries it, and it must fail. */
    noEntry?: true
  }
}

export const SAMPLE_STAGES: readonly Stage[] = [
  { id: '1', what: 'サイトAで押して、CSV が届く', missing: { for: 'ファイルの受け取り', noEntry: true } },
  { id: '2', what: 'CSV を行に読む（会社のフォルダに置いた物）' },
  { id: '3', what: '届いた行を、次の仕事まで持つ', missing: { for: '届いた CSV を持つ所', noEntry: true } },
  { id: '4', what: '届いた行を、そのまま一覧の元にする', missing: { for: '届いた CSV を持つ所', noEntry: true } },
  { id: '5a', what: '日付や桁の書き方を、サイトBに合わせて直す' },
  { id: '5b', what: '入れる前に、列を合わせて書き方を直す', missing: { for: '列を合わせる段', noEntry: true } },
  { id: '6', what: 'もうある行と、番号が同じで中身が違う行を分ける', missing: { for: 'サイトBにある行を先に読む段', noEntry: true } },
  { id: '7', what: 'サイトBに入れる（押すのは3回）' },
  { id: '8', what: '表に入れる（1回押す）', missing: { for: '行をまとめて表に入れる口', noEntry: true } },
  { id: '9', what: '間をあけて読み直し、入ったかを確かめる（登録の番号を返すサイト）。出てこない行は「分からない」で、送り直さない' },
  { id: '9b', what: '登録の番号を返さないサイトで、入ったかを確かめる', missing: { for: '一覧から自分の入れた行を探す段', noEntry: true } },
  { id: '10a', what: 'もう一度頼んで、新しく入るのは0（同じ人・同じ PC）' },
  { id: '10b', what: 'もう一度頼んで、新しく入るのは0（別の PC）', missing: { for: 'サイトBにある行を先に読む段' } },
  { id: '11', what: '途中で人が止めて続ける：同じ押しのまま残りが入り、二重は0' },
  { id: '12', what: '途中でアプリを閉じて開き直す：ひとりでに送らず、もう一度押すと残りだけ入る' },
  { id: '13', what: 'サイトは保存したのに答えが来ない：「分からない」で止まり、［入っていた］の後は残りだけ入る' },
  { id: '14', what: 'サイトは保存せず答えも来ない：［入っていなかった］の後、次の押しで1回だけ入る' },
  { id: '15', what: 'ログインが切れ、同じ人で入り直す：その行から続く' },
  { id: '16', what: 'ログインが切れ、別のアカウントで入り直す：残りを送らずに止まる' },
  { id: '17', what: '表に入れた直後に答えが来ない：表を読んで決め、二重に入れない', missing: { for: '行をまとめて表に入れる口', noEntry: true } },
]

/** What the run saw of a stage; `saw`: the counts it went by, for a stage that did not work. */
export interface StageRun { ok: boolean; saw: string }

/** What is wrong between the stages as written and as run, each in a line; empty: the list says how it is. */
export function stageProblems(stages: readonly Stage[], ran: Readonly<Record<string, StageRun>>): string[] {
  const known = new Map(stages.map(s => [s.id, s]))
  return [
    ...stages.filter(s => stages.find(o => o.id === s.id) !== s).map(s => `${s.id}: 同じ番号が2つある`),
    ...Object.keys(ran).filter(id => !known.has(id)).map(id => `${id}: 段の一覧に無い`),
    ...stages.flatMap((s) => {
      const r = Object.prototype.hasOwnProperty.call(ran, s.id) ? ran[s.id] : null
      if (s.missing?.noEntry) return r ? [`${s.id}: 入り口が無いと書いてあるのに、動かしている`] : []
      if (!r) return [`${s.id}: 動かしていない`]
      if (s.missing) return r.ok ? [`${s.id}: もう通る。一覧の「まだ」を外す`] : []
      return r.ok ? [] : [`${s.id}: 通らなくなった（${r.saw}）`]
    }),
  ]
}

/** Where the whole of it, stage after stage in one go, stops first: it is said, never counted as gone through. */
export const firstMissing = (stages: readonly Stage[]): Stage | null => stages.find(s => s.missing) ?? null

/** The stages as a table, for the page of the run on GitHub. */
export function stageTable(stages: readonly Stage[], ran: Readonly<Record<string, StageRun>>): string {
  const cell = (t: string) => t.replace(/\|/g, '／').replace(/\s*\n\s*/g, ' ')
  const now = (s: Stage) => {
    const r = ran[s.id]
    if (s.missing?.noEntry) return 'まだ（入り口が無い）'
    if (s.missing) return r?.ok ? '**通る（一覧は「まだ」）**' : 'まだ'
    return r?.ok ? '通る' : '**通らない**'
  }
  const stop = firstMissing(stages)
  return ['### 見本の通し：どこまで通るか', '', '| 段 | 確かめる事 | 今 | 足りない物・見た数 |', '|---|---|---|---|',
    ...stages.map(s => `| ${s.id} | ${cell(s.what)} | ${now(s)} | ${cell([s.missing?.for, ran[s.id] && !ran[s.id].ok ? ran[s.id].saw : ''].filter(Boolean).join('。'))} |`),
    '', stop ? `はじめから続けて：まだ（最初に止まる段＝${stop.id}）` : 'はじめから続けて：通しで動かす試験を足す', ''].join('\n')
}
