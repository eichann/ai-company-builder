/**
 * 「仕事の説明」 (shared/core/work-story.ts): the record, what each person is still writing, and the versions handed over.
 *
 * - Who sees one is its list 「この人たちだけ」 and nothing else: it starts with the person who speaks, and grows and shrinks
 *   by the ordinary ways of such a record (record-engine/share.ts). Every way in below goes through `opened`, which asks
 *   first whether this member reads the record: a version or a draft is never answered without it.
 * - A draft is its writer's alone, whoever else is on the list: the store is only ever asked for the caller's own.
 * - How the work is now is said by the person who does it (`speakerOf`) and nobody else: only they hand over their own words,
 *   or agree to a proposal. Anyone else on the list proposes, or passes on what is there as it is. Once the speaker has left,
 *   what is there can still be passed on; whoever wants it otherwise begins a story of their own.
 * - A version never changes (the table refuses it), and making one is a person's press (`handOver`, `propose`, `agree`; no AI
 *   route). One movement, `fix`: the version, who receives it on the list by the ordinary 「招待する」, one やること for whoever
 *   is to look, all or nothing. A proposal never changes how the work is said to be now: agreeing makes the next version of it.
 *   Who spoke may also keep their own writing as how the work is now (`mayReceiveOwn`): the version alone, no one added or told.
 * - What is handed over is the story's own words and picture. It holds no file, mail or record: there is no part to put one in.
 * - The company's switch 「仕事の説明」 off (`typeOff`): nothing is made and no draft is saved; what there is stays readable.
 */
import { FEATURE_OFF } from '../../shared/core/features'
import { addBusinessDays } from '../../shared/core/business-days'
import { parseCompanyDay } from '../../shared/core/company-day'
import { canonicalJson } from '../../shared/core/fixed-content'
import { newRecordId } from '../../shared/core/records'
import { mayReceiveOwn, WORK_STORY_REPLY_DAYS, workStoryProblems, type StoryVersionKind, type WorkStory } from '../../shared/core/work-story'
import type { StoryVersionLine, StoryRead, StoryList, StoryListLine } from '../../shared/types/work-stories'
import { hashCanonical, sha256Hex } from '../lib/content-hash'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { RecordRow } from '../ports/records'
import type { Transactions } from '../ports/transactions'
import type { WorkStoryVersionLine } from '../ports/work-stories'
import type { Member } from './access'
import { ok, refuse, type Outcome, type Refusal } from './outcome'
import { onList } from './record-access'
import type { ActorInput, ServiceRecordWriter } from './record-engine'

export const WORK_STORY_TYPE = 'work_story'
const LIST_MAX = 200

export type { StoryVersionLine, StoryRead, StoryList } from '../../shared/types/work-stories'

/** What a press made. `reused`: it was made before, nothing new. `task` null: nobody is told — kept by who spoke, or whoever proposed it is off the list now. */
export interface StoryFixed { version: number; task: string | null; reused?: true }

export interface WorkStoryServiceDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  /** The records are off for the company: the answer, else null. */
  recordsOff: (member: Member) => Refusal | null
  /** The record of `type` as the member reads it now, else the answer for one that does not exist (records.ts). */
  opened: (member: Member, recordId: string, type: string) => Outcome<RecordRow>
  /** The same rule for many records, read once (records.ts): those among `ids`, or of all of the type, that the member reads. */
  reading: (member: Member) => {
    rows: (type: string, ids: readonly string[]) => RecordRow[]
    all: (type: string) => RecordRow[]
  }
  writer: Pick<ServiceRecordWriter, 'create' | 'transition' | 'discard'>
  /** 「招待する」, with every rule of it (record-engine/share.ts). */
  invite: (member: Member, actor: ActorInput, recordId: string, body: unknown) => Outcome<unknown>
  isMember: (companyId: string, userId: string) => boolean
  /** The company's clock, `YYYY-MM-DDTHH:MM`, and its own holidays. */
  companyDay: (companyId: string) => { now: string; holidays: string[] }
  /** The company's switch is off, or the type is kept 「見るだけ」. */
  typeOff: (companyId: string, type: string) => boolean
}

const off = () => refuse('conflict', FEATURE_OFF.error, { code: FEATURE_OFF.code })
const lineOf = ({ version, kind, base, madeBy, madeAt, hash, erased }: WorkStoryVersionLine): StoryVersionLine =>
  ({ version, kind, base, madeBy, madeAt, hash, ...(erased ? { erased: true as const } : {}) })

/** The やること never says which work: a title is seen in notices, and by whoever the やること is shown to later. */
const TASK_TITLE = {
  hand_over: '仕事の説明が届きました', propose: '仕事の説明への提案が届きました', agree: '仕事の説明の提案に「これでお願いします」が届きました',
} as const
type Press = keyof typeof TASK_TITLE
/** Handed to a group with oneself as the one who looks: nothing 「届いた」. */
const OWN_TASK_TITLE = '仕事の説明を見る'
const PERSON = { kind: 'human' } as const
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/
const digest = (parts: string[], length: number) => sha256Hex(new TextEncoder().encode(parts.join('\n'))).slice(0, length)
/** A record's number from the presser's own request id: the same request again finds what it made. */
const idOf = (type: string, parts: string[], length = 24) => newRecordId(type, digest(parts, length))
/** The version a やること is about, written at the end of its number (`…v3`; the rest is hexadecimal), so that no guess tells it. */
const versionOfTask = (task: string): number => Number(/v(\d+)$/.exec(task)?.[1] ?? 0)
const isPositive = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1
const textOf = (v: unknown): string => (typeof v === 'string' ? v : '')
const moved = () => refuse('conflict', '画面を開いた後に、この説明が変わりました。もう一度見てから押してください', { code: 'VERSION_CONFLICT' })
/** Thrown inside the write to undo all of it. */
class Undone { constructor(readonly refusal: Refusal) {} }

/** What a press fixes: the text as it was on screen, from which version, and the presser's draft it came from (null: from a version). */
interface Content { kind: StoryVersionKind; story: WorkStory; hash: string; base: number | null; fromDraft: number | null }

export function createWorkStories(deps: WorkStoryServiceDeps) {
  /** The story as the member reads it now, with what is written of it; else the refusal. */
  function opened(member: Member, storyId: string) {
    const read = deps.opened(member, storyId, WORK_STORY_TYPE)
    return read.ok ? { ok: true as const, row: read.value, written: deps.companyData.forCompany(member.companyId).workStories } : read
  }

  function storyIn(body: unknown): { ok: true; story: WorkStory; text: string } | Refusal {
    const story = (body as { story?: unknown } | null)?.story
    const problems = workStoryProblems(story)
    return problems.length === 0
      ? { ok: true, story: story as WorkStory, text: JSON.stringify(story) }
      : refuse('bad-request', 'The story is not in its shape', { code: 'BAD_STORY', problems: problems.slice(0, 20) })
  }

  /** The caller's own draft, as it was on screen (`rev`, `hash`). */
  function draftSeen(found: Extract<ReturnType<typeof opened>, { ok: true }>, member: Member, b: Record<string, unknown>, kind: StoryVersionKind): Outcome<Content> {
    const d = found.written.draftOf(found.row.id, member.userId)
    if (!d) return refuse('not-found', '書きかけがありません', { code: 'NO_DRAFT' })
    const story = JSON.parse(d.story) as WorkStory
    const hash = hashCanonical(canonicalJson(story))
    return d.rev === b.rev && hash === b.hash ? ok({ kind, story, hash, base: d.base, fromDraft: d.rev }) : moved()
  }

  /** How the work is now, as it was on screen (`version`, `hash`), to be passed on without a word changed. */
  function nowSeen(found: Extract<ReturnType<typeof opened>, { ok: true }>, b: Record<string, unknown>): Outcome<Content> {
    const newest = found.written.versions(found.row.id).filter(v => v.kind === 'now').at(-1)
    const v = newest && newest.version === b.version && newest.hash === b.hash ? found.written.version(found.row.id, newest.version) : null
    return v?.story ? ok({ kind: 'now', story: JSON.parse(v.story) as WorkStory, hash: v.hash, base: v.version, fromDraft: null }) : moved()
  }

  /**
   * The one movement under every press: the version, whoever receives it on the list, one やること and the story's link to
   * it, all or nothing. `to`: who is added (null: whoever is to look, when they do not read it yet). `agree` adds nobody:
   * a proposer taken off the list since is neither put back nor told.
   * The same press again (`requestId`) answers what it made. A press from an older screen (`recordVersion`), or while the
   * switch is off, is refused by the record's own writer, and undone with the rest.
   */
  function fix(
    member: Member, storyId: string, body: unknown, press: Press,
    say: (found: Extract<ReturnType<typeof opened>, { ok: true }>, b: Record<string, unknown>) => Outcome<{ content: Content; assignee: string; to: { type: string; id: string } | null } | { already: number }>,
  ): Outcome<StoryFixed> {
    const found = opened(member, storyId)
    if (!found.ok) return found
    const { row, written } = found
    const { records } = deps.companyData.forCompany(member.companyId)
    const b = (typeof body === 'object' && body !== null && !Array.isArray(body) ? body : {}) as Record<string, unknown>
    if (typeof b.requestId !== 'string' || !REQUEST_ID_RE.test(b.requestId)) return refuse('bad-request', 'requestId: 8–64 letters, digits, - or _', { code: 'REQUEST_ID_REQUIRED' })
    const kind: StoryVersionKind = press === 'propose' ? 'proposal' : 'now'
    // The number of the press, then of whom it goes to: the same press to someone else is told from the same press again.
    const pressOf = idOf('task', [member.companyId, member.userId, row.id, b.requestId], 16)
    const taskOf = (version: number) => `${pressOf}${digest([JSON.stringify([b.assignee ?? null, b.to ?? null])], 8)}v${version}`
    const tasks = tasksOf(member.companyId, row.id)
    const before = tasks.find(t => t.startsWith(pressOf))
    if (before !== undefined) {
      const version = versionOfTask(before)
      const made = written.versions(row.id).find(v => v.version === version)
      return before === taskOf(version) && made?.kind === kind && made.hash === b.hash ? ok({ version, task: before, reused: true }) : refuse('conflict', 'requestId: already used for another press', { code: 'REQUEST_ID_USED' })
    }
    const said = say(found, b)
    if (!said.ok) return said
    if ('already' in said.value) return ok({ version: said.value.already, task: null, reused: true })
    const { content, assignee, to } = said.value
    const own = assignee === member.userId
    if (own && !(press === 'hand_over' && mayReceiveOwn({
      speaker: speakerOf(member.companyId, row.id) === member.userId, from: content.fromDraft === null ? 'version' : 'draft', to: (to?.type ?? null) as 'user' | 'group' | 'department' | null,
    }))) return refuse('bad-request', '自分には渡せません。ほかの人を選んでください', { code: 'TO_SELF' })
    /** Kept by who spoke: the version alone — nobody added, no やること, so nobody told. */
    const keep = own && to === null
    const { now, holidays } = deps.companyDay(member.companyId)
    const due = b.due === undefined ? addBusinessDays(now.slice(0, 10), WORK_STORY_REPLY_DAYS, holidays) : parseCompanyDay(b.due)
    if (due === null) return refuse('bad-request', 'due: YYYY-MM-DD', { code: 'BAD_DUE' })
    const at = deps.clock.now()
    const actor = { id: member.userId, kind: 'human' as const, source: null }
    const undo = (r: Refusal): never => { throw new Undone(r) }
    try {
      return deps.transactions.run(() => {
        const versions = written.versions(row.id)
        // The same words handed to one more person are the same version, not another: how the work is now, as it is.
        const newest = versions.filter(v => v.kind === kind).at(-1)
        const same = newest !== undefined && newest.version === content.base && newest.hash === content.hash ? newest : undefined
        const version = same?.version ?? (versions.at(-1)?.version ?? 0) + 1
        const heard = !keep && (press !== 'agree' || onList(row, assignee))
        const task = heard ? taskOf(version) : null
        if (!same && !written.addVersion({
          storyId: row.id, version, kind, base: content.base, madeBy: member.userId, madeAt: at, hash: content.hash, story: canonicalJson(content.story),
        })) undo(moved())
        // Whoever goes on writing goes on from what they handed over.
        if (content.fromDraft !== null && !written.saveDraft({ storyId: row.id, userId: member.userId, base: version, story: JSON.stringify(content.story), updatedAt: at }, content.fromDraft)) undo(moved())
        let expectedVersion = b.recordVersion as number
        const add = to ?? { type: 'user', id: assignee }
        const listed = add.type === 'user' ? !heard || onList(row, add.id) : (row.memberSets ?? []).some(s => s.type === add.type && s.id === add.id)
        if (!listed) {
          const invited = deps.invite(member, PERSON, row.id, { expectedVersion, add: [{ subjectType: add.type, subjectId: add.id }] })
          if (!invited.ok) return undo(invited)
          expectedVersion += 1
        }
        const linked = deps.writer.transition(member.companyId, {
          recordId: row.id, action: keep ? 'keep' : press, expectedVersion, to: null, ...(task ? { links: { tasks: [...tasks, task] } } : {}), actor, quiet: true,
          ...(kind === 'now' && !same ? { title: content.story.title, ...(versions.length === 0 ? { titleWasOwn: true as const } : {}) } : {}),
        })
        if (!linked.ok) return undo(linked.reason === 'feature-off' ? off() : linked.reason === 'stale' ? moved() : refuse('bad-request', '渡せませんでした', { code: 'STORY_REFUSED' }))
        if (task === null) return ok({ version, task })
        // Last: it tells whoever is to look, and nothing after it can undo it.
        const list = records.byIds([row.id])[0]
        const made = deps.writer.create(member.companyId, {
          type: 'task', id: task, title: own ? OWN_TASK_TITLE : TASK_TITLE[press], members: list.members ?? [], memberSets: list.memberSets ?? [], fields: { assignee, due }, actor,
        })
        if (!made.ok) {
          return undo(made.reason === 'feature-off' ? off()
            : made.reason === 'assignee-cannot-read' ? refuse('bad-request', 'この人には、この説明が見えません。見られる人を選んでください', { code: 'ASSIGNEE_CANNOT_READ' })
              : refuse('bad-request', 'この人には渡せませんでした。会社にいる人か確かめてください', { code: 'STORY_REFUSED' }))
        }
        return ok({ version, task })
      })
    } catch (err) {
      if (err instanceof Undone) return err.refusal
      throw err
    }
  }

  const assigneeOf = (companyId: string, recordId: string): string =>
    textOf((JSON.parse(deps.companyData.forCompany(companyId).records.states([recordId])[0]?.fields ?? '{}') as Record<string, unknown>).assignee)

  /** Who told the work: the record's `assignee`, which no action changes. */
  const speakerOf = assigneeOf

  /**
   * The same ［今の仕事として残す］ again. It leaves no やること to be found by its `requestId`, so it is told by what it left:
   * how the work is now says those words, and the presser's draft is the very one that press wrote (one `rev` on).
   */
  function keptBefore(found: Extract<ReturnType<typeof opened>, { ok: true }>, member: Member, b: Record<string, unknown>): number | null {
    const newest = found.written.versions(found.row.id).filter(v => v.kind === 'now').at(-1)
    if (!newest || newest.madeBy !== member.userId || newest.hash !== b.hash) return null
    const d = found.written.draftOf(found.row.id, member.userId)
    return d && d.base === newest.version && d.rev === Number(b.rev) + 1 && hashCanonical(canonicalJson(JSON.parse(d.story))) === newest.hash ? newest.version : null
  }

  const tasksOf = (companyId: string, storyId: string): string[] =>
    deps.companyData.forCompany(companyId).records.linksFrom([storyId]).flatMap(l => (l.name === 'tasks' && l.targetId !== null ? [l.targetId] : []))

  return {
    /**
     * The stories handed over that the caller reads. Handed over: there is a version of how the work is now, which only a
     * person's press writes. A story still being written is not in it, whoever is on its list.
     */
    list(member: Member): Outcome<StoryList> {
      const recordsOff = deps.recordsOff(member)
      if (recordsOff) return recordsOff
      const { records, workStories: written } = deps.companyData.forCompany(member.companyId)
      const reading = deps.reading(member)
      const handed = (storyId: string) => written.versions(storyId).filter(v => v.kind === 'now' && !v.erased).at(-1)
      const lines = reading.all(WORK_STORY_TYPE).flatMap((row): StoryListLine[] => {
        const now = handed(row.id)
        if (!now) return []
        const made = reading.rows('task', tasksOf(member.companyId, row.id).filter(id => versionOfTask(id) === now.version))
          .sort((x, y) => y.createdAt.localeCompare(x.createdAt))
        const task = made.find(t => assigneeOf(member.companyId, t.id) === member.userId) ?? made[0]
        const due = task ? textOf((JSON.parse(records.states([task.id])[0]?.fields ?? '{}') as Record<string, unknown>).due) : ''
        return [{ id: row.id, title: row.title, speaker: speakerOf(member.companyId, row.id), version: now.version, handedAt: task?.createdAt ?? now.madeAt, due: due || null }]
      })
      lines.sort((x, y) => y.handedAt.localeCompare(x.handedAt))
      return ok({ stories: lines.slice(0, LIST_MAX), ...(lines.length > LIST_MAX ? { more: true as const } : {}) })
    },

    /**
     * ［渡す］ / ［今の仕事として残す］: `{ requestId, recordVersion, hash, rev | version, assignee, to?, due? }`. `rev`: the speaker's own draft as it was on
     * screen becomes how the work is now. `version`: how the work is now, passed on as it is, by anyone on the list. `assignee`: who looks at it (the やること's 担当). `to`: a group or a department to hand it
     * to, `{ type, id }`, `assignee` one of its people; left out, the assignee alone. The record takes the story's title.
     */
    handOver: (member: Member, storyId: string, body: unknown) => fix(member, storyId, body, 'hand_over', (found, b) => {
      const kept = b.version === undefined && b.assignee === member.userId && !b.to ? keptBefore(found, member, b) : null
      if (kept !== null) return ok({ already: kept })
      const content = b.version === undefined ? draftSeen(found, member, b, 'now') : nowSeen(found, b)
      if (!content.ok) return content
      if (b.version === undefined && speakerOf(member.companyId, found.row.id) !== member.userId) {
        return refuse('forbidden', '今の仕事の説明を変えられるのは、話した人だけです。［提案する］で送ってください', { code: 'NOT_SPEAKER' })
      }
      const to = b.to as { type?: unknown; id?: unknown } | null | undefined
      if (typeof b.assignee !== 'string' || (to && !(['user', 'group', 'department'].includes(textOf(to.type)) && typeof to.id === 'string'))) {
        return refuse('bad-request', 'assignee: who looks at it; to: { type: user | group | department, id }', { code: 'BAD_RECEIVER' })
      }
      return ok({ content: content.value, assignee: b.assignee, to: to ? { type: textOf(to.type), id: textOf(to.id) } : null })
    }),

    /** ［提案する］: `{ requestId, recordVersion, rev, hash, due? }` — the presser's draft, made from a version, goes to the person who spoke. How the work is now stays as it was. */
    propose: (member: Member, storyId: string, body: unknown) => fix(member, storyId, body, 'propose', (found, b) => {
      const content = draftSeen(found, member, b, 'proposal')
      if (!content.ok) return content
      const { base, hash } = content.value
      if (base === null) return refuse('bad-request', '提案は、渡された説明を基に書きます', { code: 'NO_BASE' })
      if (found.written.version(found.row.id, base)?.hash === hash) return refuse('bad-request', '渡された説明から、まだ何も変わっていません', { code: 'NOTHING_CHANGED' })
      return ok({ content: content.value, assignee: speakerOf(member.companyId, found.row.id), to: null })
    }),

    /** ［これでお願いする］: `{ requestId, recordVersion, hash, due? }` — by the speaker alone: the proposal on screen, whole, is how the work is from now on (nothing new while it already is); whoever proposed it hears, while on the list. */
    agree: (member: Member, storyId: string, version: number, body: unknown) => fix(member, storyId, body, 'agree', (found, b) => {
      const row = isPositive(version) ? found.written.version(found.row.id, version) : null
      if (!row || row.kind !== 'proposal' || row.story === null) return refuse('not-found', 'この提案は見つかりません', { code: 'STORY_VERSION_NOT_FOUND' })
      if (speakerOf(member.companyId, found.row.id) !== member.userId) return refuse('forbidden', '［これでお願いする］を押せるのは、話した人だけです', { code: 'NOT_SPEAKER' })
      if (row.hash !== b.hash) return moved()
      // Only while it is still how the work is: once the speaker has said otherwise, going back to it is the next version, and is told.
      const newest = found.written.versions(found.row.id).filter(v => v.kind === 'now').at(-1)
      if (newest?.base === version && newest.hash === row.hash) return ok({ already: newest.version })
      return ok({ content: { kind: 'now', story: JSON.parse(row.story) as WorkStory, hash: row.hash, base: version, fromDraft: null }, assignee: row.madeBy, to: null })
    }),

    /**
     * ［書きかけを消す］: `{ rev }` — the caller's own, as it was on screen. A story nobody else is on the list of and nothing was handed
     * over from goes with it (`removed`): one made by mistake leaves nothing behind.
     */
    discardDraft(member: Member, storyId: string, body: unknown): Outcome<{ removed: boolean }> {
      const found = opened(member, storyId)
      if (!found.ok) return found
      if (deps.typeOff(member.companyId, WORK_STORY_TYPE)) return off()
      const { rev } = (body ?? {}) as { rev?: unknown }
      return deps.transactions.run(() => {
        if (!isPositive(rev) || !found.written.dropDraft(found.row.id, member.userId, rev)) {
          return refuse('conflict', '画面を開いた後に、この書きかけが変わりました。もう一度見てから押してください', { code: 'DRAFT_MOVED' })
        }
        const removed = found.written.versions(found.row.id).length === 0
          && deps.writer.discard(member.companyId, found.row.id, { id: member.userId, kind: 'human', source: null })
        return ok({ removed })
      })
    },

    /**
     * Begin one: `{ story, requestId }`. The record, read by its speaker alone, and their draft, together or not at all.
     * The same request again answers the one it made (`reused`), with the draft as it is now.
     */
    create(member: Member, actor: ActorInput, body: unknown): Outcome<{ id: string; rev: number; reused?: true }> {
      const recordsOff = deps.recordsOff(member)
      if (recordsOff) return recordsOff
      if (deps.typeOff(member.companyId, WORK_STORY_TYPE)) return off()
      const given = storyIn(body)
      if (!given.ok) return given
      const { requestId } = body as { requestId?: unknown }
      if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) return refuse('bad-request', 'requestId: 8–64 letters, digits, - or _', { code: 'REQUEST_ID_REQUIRED' })
      const chosen = idOf(WORK_STORY_TYPE, [member.companyId, member.userId, WORK_STORY_TYPE, requestId])
      const before = opened(member, chosen)
      if (before.ok) return ok({ id: chosen, rev: before.written.draftOf(chosen, member.userId)?.rev ?? 0, reused: true })
      return deps.transactions.run(() => {
        const made = deps.writer.create(member.companyId, {
          type: WORK_STORY_TYPE, id: chosen, title: given.story.title, members: [member.userId], fields: { assignee: member.userId },
          actor: { id: member.userId, kind: actor.kind, source: actor.source ?? null, conversationId: actor.conversationId ?? null },
        })
        if (!made.ok) {
          return made.reason === 'feature-off' ? off() : refuse('bad-request', '仕事の説明を作れませんでした', { code: 'STORY_REFUSED' })
        }
        const id = made.record.id
        deps.companyData.forCompany(member.companyId).workStories.saveDraft({ storyId: id, userId: member.userId, base: null, story: given.text, updatedAt: deps.clock.now() }, 0)
        return ok({ id, rev: 1 })
      })
    },

    get(member: Member, storyId: string): Outcome<StoryRead> {
      const found = opened(member, storyId)
      if (!found.ok) return found
      const { written, row } = found
      const d = written.draftOf(row.id, member.userId)
      const story = d && JSON.parse(d.story) as WorkStory
      const { records } = deps.companyData.forCompany(member.companyId)
      const speaker = speakerOf(member.companyId, row.id)
      return ok({
        id: row.id, speaker, speakerHere: deps.isMember(member.companyId, speaker), title: row.title, writable: !deps.typeOff(member.companyId, WORK_STORY_TYPE),
        versions: written.versions(row.id).map(lineOf),
        draft: d && story && { rev: d.rev, hash: hashCanonical(canonicalJson(story)), base: d.base, story, updatedAt: d.updatedAt },
        recordVersion: records.states([row.id])[0]?.version ?? 0,
        tasks: tasksOf(member.companyId, row.id).filter(id => deps.opened(member, id, 'task').ok).map(id => ({ id, version: versionOfTask(id), assignee: assigneeOf(member.companyId, id) })),
      })
    },

    /** One version, whole, as it was handed over: what the AI of whoever builds from it reads. `story` null: erased. */
    version(member: Member, storyId: string, version: number): Outcome<StoryVersionLine & { story: WorkStory | null }> {
      const found = opened(member, storyId)
      if (!found.ok) return found
      const row = Number.isInteger(version) ? found.written.version(found.row.id, version) : null
      if (!row) return refuse('not-found', 'この版は見つかりません', { code: 'STORY_VERSION_NOT_FOUND' })
      if (row.kind === 'unknown') return refuse('conflict', 'この版は、今の ACB では読めない種類です。管理者に相談してください', { code: 'STORY_VERSION_KIND_UNKNOWN' })
      return ok({ ...lineOf(row), story: row.story === null ? null : JSON.parse(row.story) as WorkStory })
    },

    /**
     * Save the caller's own draft: `{ story, rev, base }`. `rev`: the draft they read (0: they had none); it moved meanwhile
     * → 409 and nothing is written over. `base`: the version it is written from, null for none.
     */
    saveDraft(member: Member, storyId: string, body: unknown): Outcome<{ rev: number }> {
      const found = opened(member, storyId)
      if (!found.ok) return found
      if (deps.typeOff(member.companyId, WORK_STORY_TYPE)) return off()
      const given = storyIn(body)
      if (!given.ok) return given
      const { rev, base } = body as { rev?: unknown; base?: unknown }
      if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 0) return refuse('bad-request', 'rev: the draft you read (0: none)', { code: 'REV_REQUIRED' })
      const { written, row } = found
      if (base !== null && !(typeof base === 'number' && Number.isInteger(base) && (written.version(row.id, base)?.kind ?? 'unknown') !== 'unknown')) {
        return refuse('bad-request', 'base: a version of this story, or null', { code: 'BAD_BASE' })
      }
      const saved = written.saveDraft({ storyId: row.id, userId: member.userId, base, story: given.text, updatedAt: deps.clock.now() }, rev)
      return saved ? ok({ rev: saved }) : refuse('conflict', '読んだ後に、この下書きが書き変わりました。もう一度読んでから直してください', { code: 'DRAFT_MOVED' })
    },
  }
}

export type WorkStoryService = ReturnType<typeof createWorkStories>
