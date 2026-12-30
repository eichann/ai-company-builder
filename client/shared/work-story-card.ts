/**
 * The card of a 「仕事の説明」: which of its contents to show, and what may be pressed on it. The server decides every press
 * (server/src/services/work-stories.ts); this only chooses what stands before the person, so that nobody has to choose.
 */
import type { WorkStory } from '../../shared/core/work-story'
import type { StoryVersionLine, StoryRead } from '../../shared/types/work-stories'

export const STORY_ID_RE = /^work_story-[A-Za-z0-9_-]{1,100}$/

/** What is before the person: their own writing not handed over yet, or a version. */
export interface StoryChoice {
  /** null: the person's own draft. */
  version: number | null
  /** The version it is shown against. */
  against: number | null
  /**
   * How the work is now, when this was not written from it: what changed there since is not in it, and it would take its
   * place. Two that parted from one version are not compared (`compareWithBase`), so nothing stands beside it.
   */
  behind?: number
  /** The one main press: hand over, propose, agree. `pass`: how the work is now may go to one more person, as it is. Null: only to be read. */
  press: 'handOver' | 'propose' | 'agree' | 'pass' | null
}

const last = (view: StoryRead, fits: (v: StoryVersionLine) => boolean) => [...view.versions].reverse().find(v => !v.erased && fits(v))
export const newestNow = (view: StoryRead) => last(view, v => v.kind === 'now')

/** Whether `version` (null: none) goes on from how the work is now, by what each was written from, or says just the same as it. */
function onNow(view: StoryRead, version: number | null, now: StoryVersionLine): boolean {
  for (let at = view.versions.find(v => v.version === version); at; at = view.versions.find(v => v.version === at!.base && v.version < at!.version)) {
    if (at.version === now.version || at.hash === now.hash) return true
  }
  return false
}

/** What a writing that would change how the work is now is told against: the work now, or nothing and that it is behind. */
function toldAgainst(view: StoryRead, from: number | null): Pick<StoryChoice, 'against' | 'behind'> {
  const now = view.versions.filter(v => v.kind === 'now').at(-1)
  if (!now) return { against: from }
  return onNow(view, from, now) ? { against: now.version } : { against: null, behind: now.version }
}

/** A proposal of someone else: the one who spoke may agree to it, once more too when the work has been said another way since. */
export function mayAgree(view: StoryRead, me: string, v: StoryVersionLine): boolean {
  const now = view.versions.filter(o => o.kind === 'now').at(-1)
  return view.writable && view.speaker === me && v.kind === 'proposal' && v.madeBy !== me && !v.erased && !(now?.base === v.version && now.hash === v.hash)
}

/** A proposal that came after how the work is now, still to be answered. */
export const proposalWaiting = (view: StoryRead, me: string) => last(view, v => mayAgree(view, me, v) && v.version > (newestNow(view)?.version ?? 0))

/** The person's draft, unless it says just what the version it is written from does: right after a hand-over it does, and must not hide what comes back. */
export const openDraft = (view: StoryRead) => (view.draft && view.versions.find(v => v.version === view.draft!.base)?.hash !== view.draft.hash ? view.draft : null)

/** `asked`: a version chosen from 「これまでの版」. Null: there is nothing left to show. */
export function chooseStory(view: StoryRead, me: string, asked?: number): StoryChoice | null {
  const now = newestNow(view)
  const draft = asked === undefined ? openDraft(view) : null
  if (draft) return { version: null, ...toldAgainst(view, draft.base), press: !view.writable ? null : view.speaker === me ? 'handOver' : draft.base === null ? null : 'propose' }
  const v = asked === undefined ? proposalWaiting(view, me) ?? now ?? last(view, () => true) : view.versions.find(o => o.version === asked && !o.erased)
  if (!v) return null
  // A proposal still to be answered is told against how the work is now: agreeing replaces all of it. One that is over is
  // told against its own base.
  if (mayAgree(view, me, v)) return { version: v.version, ...toldAgainst(view, v.version), press: 'agree' }
  return { version: v.version, against: v.kind === 'proposal' ? v.base : null, press: view.writable && v === now ? 'pass' : null }
}

/** Who was given it last: the first choice for the next time. */
export const lastReceiver = (view: StoryRead, me: string) => [...view.tasks].reverse().find(t => t.assignee !== '' && t.assignee !== me && t.assignee !== view.speaker)?.assignee ?? null

/** What the card draws, read together so that a press sends just what is on it. */
export interface StoryCardNow {
  view: StoryRead
  me: string
  choice: StoryChoice | null
  story: WorkStory | null
  against: WorkStory | null
}

export type StoryPress =
  | { kind: 'read'; version?: number }
  /** `rev`: the speaker's own draft. `version`: how the work is now, as it is, by anyone who sees it. */
  | { kind: 'handOver'; requestId: string; recordVersion: number; of: { rev: number } | { version: number }; hash: string; assignee: string; to?: { type: 'group' | 'department'; id: string } }
  | { kind: 'propose'; requestId: string; recordVersion: number; rev: number; hash: string }
  | { kind: 'agree'; version: number; requestId: string; recordVersion: number; hash: string }
  | { kind: 'discard'; rev: number }

/** `now` null: not theirs to see (any more); absent: not read. `untold`: it was done, and whoever it concerns is not told (off the list since). `unanswered`: whether it was done is not known. */
export type StoryCardResult = { ok: true; now?: StoryCardNow | null; removed?: true; untold?: true } | { ok: false; said: string; now?: StoryCardNow | null; unanswered?: true }

const text = (v: unknown, max = 200): v is string => typeof v === 'string' && v !== '' && v.length <= max
const count = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0

/** Only these presses, in this shape: anything else is no press. */
export function readStoryPress(value: unknown): StoryPress | null {
  if (typeof value !== 'object' || value === null) return null
  const v = value as Record<string, unknown>
  const seen = text(v.requestId, 64) && count(v.recordVersion) && text(v.hash) ? { requestId: v.requestId, recordVersion: v.recordVersion, hash: v.hash } : null
  switch (v.kind) {
    case 'read': return v.version === undefined ? { kind: 'read' } : count(v.version) ? { kind: 'read', version: v.version } : null
    case 'discard': return count(v.rev) ? { kind: 'discard', rev: v.rev } : null
    case 'agree': return seen && count(v.version) ? { kind: 'agree', version: v.version, ...seen } : null
    case 'propose': return seen && count(v.rev) ? { kind: 'propose', rev: v.rev, ...seen } : null
    case 'handOver': {
      const to = v.to as { type?: unknown; id?: unknown } | undefined
      const from = v.of as { rev?: unknown; version?: unknown } | undefined
      const of = count(from?.rev) ? { rev: from.rev } : count(from?.version) ? { version: from.version } : null
      if (!seen || !of || !text(v.assignee)) return null
      if (to === undefined) return { kind: 'handOver', of, assignee: v.assignee, ...seen }
      return (to?.type === 'group' || to?.type === 'department') && text(to.id) ? { kind: 'handOver', of, assignee: v.assignee, to: { type: to.type, id: to.id }, ...seen } : null
    }
    default: return null
  }
}

export const STORY_WORDS = {
  label: '仕事の説明',
  loading: '読んでいます…',
  again: 'もう一度',
  failed: '読めませんでした。つながりを確かめて、もう一度開いてください。',
  unsure: '届いたか分かりませんでした。下は、いまの状態です。',
  notHere: 'この画面では開けません。',
  gone: 'この説明は、いまは見られません。',
  empty: 'ここに出せる中身は、もうありません。',
  mine: '書きかけ（見えるのは、あなただけです）',
  now: '今の仕事',
  proposal: '提案',
  hand: '渡す',
  handOver: (who: string) => `${who}に渡す`,
  propose: (who: string) => `${who}に提案する`,
  agree: 'これでお願いする',
  keepOwn: '渡さない（今の仕事にする）',
  self: '自分',
  keep: '今の仕事として残す',
  /** Said every time: the card does not know who is on the list, and whoever is reads the version at once, untold. */
  keeping: 'この説明をいま見られる人には、この版も見えます。見る人は足しません。取り消せません。ほかの人には、後から渡せます。',
  kept: '今の仕事の説明として残しました。',
  handedOwn: (who: string) => `${who}に渡しました。見る担当はあなたで、やることに入っています。`,
  goes: '渡るのは、この図と説明の文です。書いてあることは、そのまま相手に見えます。',
  /** Said of whom it goes to, whether or not they see it already; a group is whoever is in it, now or later. */
  goesTo: (who: string, group: boolean) => `${who}${group ? 'に入っている人（後から入った人も）' : ''}と、いま見られる人みんなに見えます。渡すと、取り消せません。`,
  toAll: '見られる人みんなに見えます。取り消せません。',
  /** `what`: 書きかけ or 提案. */
  behind: (what: string, version: number, press: StoryChoice['press'] | 'keep') =>
    `この${what}は、今の仕事（${version}版）が変わる前の版から書いたものです。変わった所が入っていないことがあります。${press === null ? '' : press === 'propose' ? '相手がこの提案でお願いすると、置き換わります。' : press === 'agree' ? 'お願いすると、置き換わります。' : press === 'keep' ? '残すと、置き換わります。' : '渡すと、置き換わります。'}`,
  seeNow: '今の仕事を見る',
  earlier: '前の版と提案も、相手に見えます。',
  agreeing: '押すと、この中身が今の仕事の説明になります。違う所は、AI への相談でそのまま言えます。',
  to: '渡す相手',
  looks: '見る担当',
  choose: '選んでください',
  sets: 'まとまり・部署',
  people: '人',
  versions: 'これまでの版',
  newest: '一番新しいものに戻る',
  discard: '書きかけを消す',
  discardAsk: 'この書きかけを消しますか？',
  discardLine: '消すと、元に戻せません。渡した版は残ります。',
  invite: '見る人を足す',
  inviteNote: '足した人は、この説明の今の版・前の版・提案を見られます。あなたの書きかけは見えません。一度足すと、取り消すことはできません。',
  tooEarly: '中身を見てから、もう一度押してください。',
  handed: (who: string) => `${who}に渡しました。やることが届いています。`,
  proposed: (who: string) => `${who}に提案を送りました。やることが届いています。`,
  agreed: (who: string) => `今の仕事の説明になりました。${who}にやることが届いています。`,
  agreedUntold: (who: string) => `今の仕事の説明になりました。${who}は、もう見る人に入っていないので、お知らせは届きません。`,
  pass: 'ほかの人にも渡す',
  passFirst: 'ほかの人に渡す',
  speakerGone: '話した人が会社を抜けたので、提案は送れません。変えたい時は、自分の説明を新しく始めてください。',
  nowSide: '今の仕事',
  thenSide: '前の説明',
  proposalSide: '提案',
  draftSide: '書きかけ',
  discarded: '書きかけを消しました。',
  came: (who: string) => `${who}から提案が届いています。`,
  see: '見る',
} as const
