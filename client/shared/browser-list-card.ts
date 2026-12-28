/**
 * A list's card as main hands it to the window, what the member may do on it, and the fixed words the consultation AI hears
 * (owner decision 2026-12-24, 案2; electron/features/browser/list-work.ts drives it). Pure.
 */
import type { RecordLine } from './browser-for-record'
import type { ListLook } from './browser-already-there'
import type { ListEdits, ListPerson, ListRowStates, ListStop, ListTable } from './browser-list'

/** A list's card in a reply and in 受け箱 (main's own id). */
export const BROWSER_LIST_REF_RE = /^bq_[0-9a-f]{32}$/

/** Which column of the table goes under which heading of the site (the Skill's `bind` label). */
export interface ListColumn { column: string; label: string }

/** What each press does to a row, in the card's words. */
export const LIST_VERB = '入れる'

export interface BrowserListView {
  title: string
  /** The record of a business step it is for, in one line (browser-for-record.ts). */
  about?: RecordLine
  siteLabel: string
  verb: string
  table: ListTable
  edits: ListEdits
  states: ListRowStates
  phase: 'first' | 'rest' | 'running' | 'each' | 'stopped' | 'finished'
  /** The write is the person's own to send: what one press may not stand for goes on its own card. */
  person?: ListPerson
  /** Another list took its rows over: nothing more can be done here. */
  ended?: true
  stop?: ListStop
  /** Stopped at a login with rows already in, and the app cannot tell the site's account: it goes on only by the member's own press. */
  accountUnchecked?: true
  busy: boolean
  /** Whether the rows are at the site already, looked at before the first goes (absent: a list from before that). */
  look?: ListLook
  /** The rows are looked for on the site's own list, after they went. */
  checking?: true
  /** Columns rewritten the way the site writes a number or a day: one cell before and after. */
  respelled?: Array<{ column: string; from: string; to: string }>
  /** The table's words the AI took for a choice of the site's (「初級」 → 「初級講座」): shown before anything leaves. */
  chosen?: Array<{ column: string; from: string; to: string }>
  /** What every row carries that no heading of the table shows: the column it repeats, or its one value. */
  beside?: Array<{ name: string; column: string } | { name: string; value: string }>
  /** The file the table came from, by its company path; `byAi`: the AI made it in this consultation. Absent: a list kept before this. */
  file?: { path: string; byAi: boolean }
  /** Columns of the file that go nowhere. */
  leftOut: string[]
  /** A row on its own card being entered (`of`: how many go so after the press, `nth` among them); `places`: its write as it is held, waiting for the member's press (null: not yet). */
  first?: { row: number; nth: number; of?: number; /** Why it was left for last. */ why?: string; places: Array<{ column: string | null; name: string; value: string }> | null }
  /** Why the last act did not go through. */
  message?: string
  /** Past its days: it goes from this PC once it was looked at. */
  leaving?: true
}
export type BrowserListResult = { ok: true; view: BrowserListView } | { ok: false; message: string }

export type BrowserListAction =
  | { do: 'first'; row: number; pressed: boolean }
  /** The row whose own card is up is left out, and the list goes on. */
  | { do: 'skip'; row: number }
  /** The rows an earlier list sent, once more. */
  | { do: 'take-before' }
  | { do: 'edit'; edits: ListEdits }
  /** The rest, with exactly the edits the card showed. */
  | { do: 'press'; edits: ListEdits }
  | { do: 'answer'; row: number; was: boolean }
  | { do: 'pause' } | { do: 'cancel' } | { do: 'open-site' }
  /** `sameAccount`: the member's word that the site has the account of before, where the app cannot tell (`accountUnchecked`). */
  | { do: 'go-on'; sameAccount?: true }

const isRow = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const byRow = (v: unknown, one: (x: unknown) => boolean): boolean => isMap(v) && Object.entries(v).every(([k, x]) => /^\d{1,6}$/.test(k) && one(x))
const isEdits = (v: unknown): v is ListEdits =>
  isMap(v) && byRow(v.cells, row => byRow(row, c => typeof c === 'string')) && byRow(v.go, g => typeof g === 'boolean')

/** An act of the card, read strictly; null when it is none. */
export function readBrowserListAction(v: unknown): BrowserListAction | null {
  if (!isMap(v)) return null
  const a = v
  switch (a.do) {
    case 'first': return isRow(a.row) && typeof a.pressed === 'boolean' ? { do: 'first', row: a.row, pressed: a.pressed } : null
    case 'skip': return isRow(a.row) ? { do: 'skip', row: a.row } : null
    case 'edit':
    case 'press': return isEdits(a.edits) ? { do: a.do, edits: { cells: a.edits.cells, go: a.edits.go } } : null
    case 'answer': return isRow(a.row) && typeof a.was === 'boolean' ? { do: 'answer', row: a.row, was: a.was } : null
    case 'take-before':
    case 'pause':
    case 'cancel':
    case 'open-site': return { do: a.do }
    case 'go-on': return { do: 'go-on', ...(a.sameAccount === true ? { sameAccount: true as const } : {}) }
    default: return null
  }
}

/** What the card and the consultation AI are told beside the list's own words (browser-list.ts). */
export const BROWSER_LIST_TOOL_WORDS = Object.freeze({
  // To the AI.
  started: (rows: number) => `${rows} 行の一覧のカードを相談に出しました。最初の 2 件は、係の AI がサイトに入れて送る前に止め、ユーザーがカードで 1 件ずつ確かめて押します。そのあと、残りを 1 枚の表で見て、まとめて任せるかをユーザーが決めます。このあとはアプリが進めるので、待たずに相談を続けてください。何件入ったかはカードに出ます（あなたには見えないので、推測して書かない）。`,
  oneByOne: 'この PC では、どこまで入れたかを安全に残せないため、まとめては始めませんでした。サイトには何も書いていません。list を入れずに、1 行ずつ browser_work で頼んでください（1 件ごとに結果を確かめてから次へ進む。for_record は付けない。元の仕事は、全部済んだ後にユーザーがその画面で次へ進める）。そうしてよいか、先にユーザーに聞いてください。',
  badTable: (problem: string) => `この表は、まとめて入れられません：${problem}。サイトには何も書いていません。ユーザーにそう伝えてください。`,
  tooManyRows: (rows: number, max: number) => `この表は ${rows} 行あります。一度に頼めるのは ${max} 行までです。サイトには何も書いていません。表を分けてもらうよう、ユーザーに伝えてください。`,
  noColumn: (column: string) => `list の columns の「${column}」という見出しが、表にありません。サイトには何も書いていません。表の見出しをそのまま書いて、もう一度呼んでください。`,
  badColumns: 'list の columns が正しくありません。表の見出し（column）と、Skill の bind の見出し（label。40字まで）を 1 対 1 で、16 個まで書いてください。サイトには何も書いていません。',
  unfinished: 'この表と同じ行を入れた一覧が、前のカードで途中のまま残っています。同じ行を二重に入れないように、新しくは始めていません。サイトには何も書いていません。ユーザーに、前のカードから続けてくださいと伝えてください。',
  otherList: 'このサイトでは、いま別の一覧を入れています。終わってから、もう一度頼むようユーザーに伝えてください。',
  badFile: 'その表を読めませんでした。会社のフォルダの中の CSV ファイルを、フォルダからのパスで書いてください。サイトには何も書いていません。',
  fileTooLarge: 'その表は大きすぎて読めません。必要な行だけの CSV に分けてもらうよう、ユーザーに伝えてください。サイトには何も書いていません。',
  fileLetters: 'その表の文字を読めませんでした（UTF-8 か Shift_JIS の CSV だけ読めます）。CSV として保存し直してもらうよう、ユーザーに伝えてください。サイトには何も書いていません。',
  fileNotTable: 'そのファイルは、1 行目が見出しで、どの行も同じ数のマスが並ぶ表になっていません。直してもらうよう、ユーザーに伝えてください。サイトには何も書いていません。',
  noSkill: 'まとめて入れるには、会社の Skill が要ります。skill にその名前を入れて、もう一度呼んでください。サイトには何も書いていません。',
  alone: 'list と一緒に使えるのは site・task・skill・said だけです（values・items・files・picked・decision・trial・draft は入れない）。サイトには何も書いていません。',
  // To the member, on the card (why a list stands still).
  siteRefuses: 'サイトに続けて断られました',
  late: '任せてから時間がたちました',
  skillChanged: '作業の手順か承認が変わったので、最初の 2 件から確かめ直します',
  otherAccount: 'サイトに、この一覧を始めた時と違うアカウントでログインしています。前と同じアカウントでログインし直してください',
  /** The site's account changed while a row was being filled in. */
  accountChanged: '行を入れている間に、サイトにログインしているアカウントが変わりました。その行は送っていません。前と同じアカウントでログインし直してください',
  /** Not another account: the page did not say whose it is. */
  accountUnread: 'サイトにどのアカウントでログインしているか、読み取れませんでした（違うアカウントとは限りません）。その行は送っていません。サイトを開いて、ログインした後の画面が出るか確かめてください',
  notKept: 'どこまで入れたかを、この PC に残せませんでした',
  differs: (row: number) => `${row + 1}行目が、送った値と違って入っているかもしれません。サイトで見てください`,
  stillBefore: (row: number) => `${row + 1}行目は送りましたが、読み直しても、まだ送る前の値のままです。入ったかは分かりません。サイトで見てください`,
  personSends: 'この手順は、1件ずつ中身を確かめて送る決まりです。管理者が管理画面の「Skill の承認」で「まとめて押せるようにする」を選ぶと、まとめて押せるようになります。',
  /** A file goes with it: no admin's choice changes that. */
  sendsFile: 'この手順はファイルも送るので、1件ずつ中身を確かめて送ります。',
  notAhead: 'この手順は、管理者の「前もって承認」がまだです。',
  manyWrites: 'この手順は、1件で何回もサイトに書くので、まとめて任せる形にまだ合いません。',
  outside: 'この手順で承認されていない欄か送り先への書き込みがありました。',
  deletes: 'この手順は、サイトの物を消す作業です。まとめて任せることはできません。',
  notBound: (label: string) => `「${label}」は、この手順がサイトに入れる項目にありません。`,
  noPlace: (label: string) => `この手順の「${label}」に入れる列が、表にありません。`,
  inDoubt: '前に送って、入ったか分からない書き込みが残っています。相談で同じ作業を1件だけ頼むと、カードで答えられます',
  restarted: 'サーバーが新しくなったので、任せ直しが要ります',
  refused: 'サーバーが、いまは受け付けませんでした',
  siteRefused: (status: number | null) => `サイトが受け付けませんでした${status === null ? '' : `（番号 ${status}）`}`,
  cardLate: '10分のあいだ押されなかったので、送っていません',
  notLeft: '送る直前に止まりました',
  noWrite: 'サイトの画面で、送る所まで進めませんでした',
  notNow: 'いまは、この操作ができません。カードを見直してください。',
  offline: 'サーバーにつながりませんでした。少し待ってから、もう一度押してください。',
  tooEarly: 'まだ答えられません。1分ほど待って、サイトの画面で確かめてから押してください。',
  changed: '表が変わりました。もう一度見てから押してください。まだ送っていません。',
  gone: 'この一覧は、この PC にはもうありません（別の PC で始めたか、日がたって消えました）。',
  leaving: 'この一覧は、しばらく触られていないので、もうすぐこの PC から消えます。入ったか分からない行を、サイトで確かめておいてください。',
  notMainWindow: 'この一覧のカードは、始めた相談を開いている窓で押してください。',
} as const)
