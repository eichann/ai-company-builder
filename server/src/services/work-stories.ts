/**
 * 「仕事の説明」 (shared/core/work-story.ts): the record, what each person is still writing, and the versions handed over.
 *
 * - Who sees one is its list 「この人たちだけ」 and nothing else: it starts with the person who speaks, and grows and shrinks
 *   by the ordinary ways of such a record (record-engine/share.ts). Every way in below goes through `opened`, which asks
 *   first whether this member reads the record: a version or a draft is never answered without it.
 * - A draft is its writer's alone, whoever else is on the list: the store is only ever asked for the caller's own.
 * - A version never changes (the table refuses it). This service reads them; making one is a person's press.
 * - The company's switch 「仕事の説明」 off (`typeOff`): nothing is made and no draft is saved; what there is stays readable.
 */
import { FEATURE_OFF } from '../../shared/core/features'
import { workStoryProblems, type WorkStory } from '../../shared/core/work-story'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { RecordRow } from '../ports/records'
import type { Transactions } from '../ports/transactions'
import type { WorkStoryVersionRow } from '../ports/work-stories'
import type { Member } from './access'
import { ok, refuse, type Outcome, type Refusal } from './outcome'
import type { ActorInput, ServiceRecordWriter } from './record-engine'

export const WORK_STORY_TYPE = 'work_story'

/** A version without its text; `erased`: its text is gone (the operator's erasure). */
export type StoryVersionLine = Pick<WorkStoryVersionRow, 'version' | 'kind' | 'base' | 'madeBy' | 'madeAt' | 'hash'> & { erased?: true }
export interface StoryDraft { rev: number; base: number | null; story: WorkStory; updatedAt: string }
export interface StoryView {
  id: string
  title: string
  /** False while the company's switch is off: nothing can be written. */
  writable: boolean
  versions: StoryVersionLine[]
  /** The caller's own. */
  draft: StoryDraft | null
}

export interface WorkStoryServiceDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  /** The records are off for the company: the answer, else null. */
  recordsOff: (member: Member) => Refusal | null
  /** The record of `type` as the member reads it now, else the answer for one that does not exist (records.ts). */
  opened: (member: Member, recordId: string, type: string) => Outcome<RecordRow>
  writer: Pick<ServiceRecordWriter, 'create'>
  /** The company's switch is off, or the type is kept 「見るだけ」. */
  typeOff: (companyId: string, type: string) => boolean
}

const off = () => refuse('conflict', FEATURE_OFF.error, { code: FEATURE_OFF.code })
const lineOf = ({ version, kind, base, madeBy, madeAt, hash, story }: WorkStoryVersionRow): StoryVersionLine =>
  ({ version, kind, base, madeBy, madeAt, hash, ...(story === null ? { erased: true as const } : {}) })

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

  return {
    /** Begin one: `{ story }`. The record, read by its speaker alone, and their draft, together or not at all. */
    create(member: Member, actor: ActorInput, body: unknown): Outcome<{ id: string; rev: number }> {
      const recordsOff = deps.recordsOff(member)
      if (recordsOff) return recordsOff
      if (deps.typeOff(member.companyId, WORK_STORY_TYPE)) return off()
      const given = storyIn(body)
      if (!given.ok) return given
      return deps.transactions.run(() => {
        const made = deps.writer.create(member.companyId, {
          type: WORK_STORY_TYPE, title: given.story.title, members: [member.userId], fields: { assignee: member.userId },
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

    get(member: Member, storyId: string): Outcome<StoryView> {
      const found = opened(member, storyId)
      if (!found.ok) return found
      const { written, row } = found
      const d = written.draftOf(row.id, member.userId)
      return ok({
        id: row.id, title: row.title, writable: !deps.typeOff(member.companyId, WORK_STORY_TYPE),
        versions: written.versions(row.id).map(lineOf),
        draft: d && { rev: d.rev, base: d.base, story: JSON.parse(d.story) as WorkStory, updatedAt: d.updatedAt },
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
      return saved ? ok({ rev: rev + 1 }) : refuse('conflict', '読んだ後に、この下書きが書き変わりました。もう一度読んでから直してください', { code: 'DRAFT_MOVED' })
    },
  }
}

export type WorkStoryService = ReturnType<typeof createWorkStories>
