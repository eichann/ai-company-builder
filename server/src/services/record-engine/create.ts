// これを外すと起きる事故：後から決まった人だけが入れるはずの欄（決めた人・承認した日など）に、記録を作る人が最初から値を入れてしまい、決まりを通っていない記録が残る（#1417）
/** Creating a record that lives on the server (records.md "The state engine"). */
import { SERVICE_OWNED_TYPES } from '../../../shared/core/core-types'
import { canReadPrivateScope, findPrivateScope, FULL_ACCESS_ROLES } from '../../../shared/core/permissions'
import { implementsInterface, normalizeRecordTitle, noTurnStates } from '../../../shared/core/record-types'
import type { LedgerChange, LedgerEntry, LedgerValue } from '../../../shared/core/record-ledger'
import { fileLinkPath, newRecordId, RECORD_ID_RE } from '../../../shared/core/records'
import { isSameOrAncestorPath, normalizeRepoPath, pathKey } from '../../../shared/core/paths'
import type { RecordSummary } from '../../../shared/types/records'
import type { RecordLinkRow, RecordMemberSet } from '../../ports/records'
import type { HeldInWrite } from '../../ports/transactions'
import type { Member } from '../access'
import { ok, refuse, type Outcome, type Refusal } from '../outcome'
import { currentTypes } from '../record-index'
import { RECORDS_DISABLED } from '../records'
import { acceptanceOf, MESSAGE_SOURCE_TYPES, messageOriginLinks, proposalOf, SLOT_FIELDS, TASK_KIND_FIELD } from '../../../shared/core/core-types'
import { DEFAULT_TASK_SETTINGS, replyTarget } from '../../../shared/core/task-settings'
import { applyAcceptance } from './acceptance'
import { OUT_OF_REACH, outOfReach, type EngineContext } from './context'
import { interfaceLinkMisses, interfaceLinkRefusal } from './links'
import { AI_ASKS_BY_CARD, ASSIGNEE_CANNOT_READ, outsideTypeAudience, OWNER_CANNOT_READ, REVIEWER_CANNOT_READ, bad, FILE_NOT_LINKABLE, fileLinksUnavailable, FOLDER_NOT_PLACEABLE, featureOffRefusal, LINK_TARGET_NOT_FOUND, PLACE_REQUIRED, AI_PLACE_REQUIRED, AI_PLUGIN_PLACE_REQUIRED, AI_FROM_MESSAGE_OWN_ONLY, runFenceRefusal, TYPE_CREATED_BY_SERVICE } from './refusals'
import { placeFromMessageForAi, writtenPlaceOf, type AiPlacementFromMessage } from './ai-placement'
import { askersOf } from '../../../shared/core/ok-askers'
import { readsRecord, rulesRefusal, writerOk } from './type-rules'
import { mayAct } from './act'
import { CREATE_NOT_ALLOWED } from '../../../shared/core/type-create'
import type { ActorInput } from './types'
import { checkValue, notOnCreate } from '../../../shared/core/record-values'
import { provenance } from './values'
import { MEETING_OUTPUT_KEY_MAX } from '../../../shared/core/meeting-outputs'
import { slotQuote } from '../../../shared/core/source-slot-candidates'
import { decideSlot, similarInSlot, slotScope } from '../source-slot-candidates'
import { meetingFolder, meetingMembers, membersList, withNamedPeople } from './members'
import { inheritedAudience, placeBesideParent } from './audience'
import { inAudience } from '../record-access'
import { placeOfRow } from './service-writer'
import { coreStepCreateTypes } from '../../../shared/core/ai-runs'
import { aiMayPlace, chosenReaders, defaultBundleFolder, type MadePlace } from '../../../shared/core/bundle-place'
import { followLinkMisses, followLinkName, followLinkRefusal, followWords, linkedParent, PLACE_NOT_FOR_TYPE, placeWithin, PRIVATE_NOT_FOR_TYPE, WIDER_THAN_BUNDLE } from './bundle-place'
import { notInStep } from '../not-in-step'

export function creating(ctx: EngineContext) {
  const { deps, companyData, transactions, clock, open, canRead, placeFolder, quietly, tell, summaryOf } = ctx
  /**
   * What the member's AI makes, placed as the member would expect (records.md "Where the AI puts
   * a request", owner decision 2026-11-03): a request about the member alone → owner-only with
   * the member as assignee; a department asked for → the department of the consultation (`defaultFolder`,
   * sent by the app), else the member's own (所属), the member assigned. A meeting's outputs keep their own
   * place (minutes.md). Nothing that fits → nothing added: `create` then decides (owner-only, or refused).
   * A released app's `defaultPlace: 'company'` (its 全社 tab) is not used: a tab is not a person saying this
   * record is for everyone (records.md "The AI never makes it company-wide").
   */
  function aiPlacement(member: Member, body: unknown): unknown {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return body
    const { defaultFolder, ...rest } = body as Record<string, unknown>
    delete rest.defaultPlace
    const onScreen = typeof defaultFolder === 'string' && defaultFolder.trim() !== '' ? defaultFolder : null
    // A list of members says where it goes (records.md "Members-only records"): no defaults added.
    if (rest.members !== undefined && rest.members !== null) return rest
    const placeSaid = (rest.folder !== undefined && rest.folder !== null) || (rest.place !== undefined && rest.place !== null)
    const opened = open(member)
    const def = opened && typeof rest.type === 'string' ? currentTypes(opened.records).get(rest.type)?.definition : undefined
    const links = rest.links
    // Made for its parent (`place_follows`: a やること for its まとまり, a 収録 for its 番組): it takes the parent's
    // place (create), never the consultation's department nor a new まとまり's default one.
    const followLink = def ? followLinkName(def) : null
    const forParent = followLink !== null && typeof links === 'object' && links !== null && (links as Record<string, unknown>)[followLink] != null
    // A new まとまり (案件・プロジェクト) belongs to the member's own department (所属) unless the AI names
    // one (records.md "A task and its 案件・プロジェクト"): the one on screen when it is theirs, else their first.
    if (opened && def && implementsInterface(def, 'bundle') && !placeSaid && !forParent && rest.personal !== true) {
      const folder = departmentFor(member, onScreen)
      return folder !== null ? { ...rest, folder } : rest
    }
    // A business plugin's type that follows a parent, made without one (step 2b, the owner's open question; the
    // safe side): never owner-only (not for its type), so the department on screen, else nothing added and
    // `create` refuses. A request type gets the same from the request defaults below (with its assignee filled).
    const isRequest = !!def && implementsInterface(def, 'work') && def.fields.assignee?.source === 'server'
    if (opened && def && followLink !== null && !forParent && !placeSaid && rest.personal === undefined && !isRequest
      && opened.records.typeVersions().some(t => t.name === def.name && t.source === 'plugin')) {
      return onScreen !== null ? { ...rest, folder: onScreen } : rest
    }
    if (!opened || !def || !implementsInterface(def, 'work') || def.fields.assignee?.source !== 'server') return rest
    if (typeof links === 'object' && links !== null && (links as Record<string, unknown>).meeting !== undefined) return rest
    if (rest.fields !== undefined && (typeof rest.fields !== 'object' || rest.fields === null || Array.isArray(rest.fields))) return rest
    const fields = { ...(rest.fields as Record<string, unknown> | undefined) }
    const said = fields.assignee
    const noAssignee = said === undefined || said === null
    const someoneElse = typeof said === 'string' && said !== member.userId
    const personalAllowed = !opened.records.typeVersions().some(t => t.name === def.name && t.source === 'plugin')
    // (Never a field the type says is not given at creation: the AI said nothing of it, so nothing is added.)
    if (noAssignee && !def.fields.assignee.onCreate) fields.assignee = member.userId
    if (rest.personal === true) return { ...rest, fields }
    if (rest.personal === undefined && !placeSaid && !someoneElse && personalAllowed) return { ...rest, personal: true, fields }
    if (placeSaid || forParent) return { ...rest, fields }
    // 「部署のやることにして」 (the one way here that names nobody else): the department on screen, else the member's
    // own (所属; owner decision 2026-12-11). A business plugin's type says which: on screen, or refused in `create`.
    const folder = onScreen ?? (personalAllowed && rest.personal === false && !someoneElse ? departmentFor(member, null) : null)
    return { ...rest, fields, ...(folder !== null ? { folder } : {}) }
  }

  /** The department what is made for the member belongs to: their own (所属), the one on screen when it is theirs or they have none; null = none. */
  function departmentFor(member: Member, onScreen: string | null): string | null {
    const handle = companyData.forCompany(member.companyId)
    return defaultBundleFolder({
      departments: handle.departments.list().map(d => ({ id: d.id, folder: d.folder })),
      mine: handle.tasks.departmentIdsOf(member.userId),
      onScreen,
    })
  }

  /**
   * A built-in 「AI の番」 step's run creates only what its job needs (`CORE_STEP_CREATE_TYPES`,
   * ai-turns.md): text from outside starts it, so an AI whose token is bound to such a run gets
   * 403 `NOT_IN_STEP` for any other type, before anything is checked or written. A business
   * plugin's step has its own gate (C4); a consultation's token is not bound to a run.
   */
  function builtInStepRefusal(member: Member, actor: ActorInput, body: unknown) {
    if (actor.kind !== 'ai' || !actor.runId) return null
    const run = companyData.forCompany(member.companyId).aiRuns.byId(actor.runId)
    const types = run ? coreStepCreateTypes(run.step) : undefined
    if (types === undefined) return null
    const type = typeof body === 'object' && body !== null ? (body as { type?: unknown }).type : undefined
    return typeof type === 'string' && types.includes(type) ? null : notInStep()
  }

  /** What a create's body would make, as `ownAiMakes` asks it. */
  function madeOf(body: unknown): { type: unknown; assignee?: unknown; meetingId?: unknown; interactionId?: unknown } {
    const b = (typeof body === 'object' && body !== null ? body : {}) as { type?: unknown; fields?: { assignee?: unknown } | null; links?: { meeting?: unknown; interaction?: unknown } | null }
    const first = (link: unknown) => (Array.isArray(link) ? link[0] : link)
    return { type: b.type, assignee: b.fields?.assignee, meetingId: first(b.links?.meeting), interactionId: first(b.links?.interaction) }
  }

  /**
   * Whether a body links a record the member reads that carries a received message's words (`MESSAGE_SOURCE_TYPES`):
   * what the AI makes from it is the member's own (`create` decides; records.md "Where the AI puts a request").
   */
  function linksMessage(member: Member, body: Record<string, unknown>): boolean {
    const opened = open(member)
    const links = body.links
    if (!opened || typeof links !== 'object' || links === null || Array.isArray(links)) return false
    const ids = Object.values(links as Record<string, unknown>).flatMap(v => (Array.isArray(v) ? v : [v]))
      .filter((v): v is string => typeof v === 'string' && RECORD_ID_RE.test(v))
    return ids.length > 0 && opened.records.byIds(ids).some(r => MESSAGE_SOURCE_TYPES.includes(r.type) && opened.reader.record(r))
  }

  /**
   * The AI's defaults (`aiPlacement`), except for what it makes from a message: no screen hint and no department of the
   * member's — nothing said is the member's own (a business plugin's type, which cannot be, is left for `create` to
   * refuse); only a place the AI said itself reaches `create`, which refuses it (Codex review of F02).
   */
  function aiDefaults(member: Member, body: unknown): unknown {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return aiPlacement(member, body)
    const b = body as Record<string, unknown>
    if (!linksMessage(member, b)) return aiPlacement(member, body)
    const { defaultFolder: _f, defaultPlace: _p, ...rest } = b
    void _f; void _p
    const said = [rest.folder, rest.place, rest.members, rest.personal].some(v => v !== undefined && v !== null)
    const opened = open(member)
    const plugin = !!opened && opened.records.typeVersions().some(t => t.name === rest.type && t.source === 'plugin')
    return aiPlacement(member, said || plugin ? rest : { ...rest, personal: true })
  }

  /**
   * The member's AI names nobody else (とまり design D7, piece U4; records.md "Where the AI puts a request"): a person
   * field (担当・確かめる人・頼んだ人・責任者…) holding another member would make the record reach them with nobody having
   * pressed anything, so it is refused before the engine checks or writes anything (403 `AI_ASKS_BY_CARD`); the member asks
   * through the 「頼む案」 card or the task list, with their own session (`create`, untouched). One exception: a meeting's
   * homework (minutes.md "Reading", "The AI's proposals") — a type with a proposal rule (`proposalOf`: task), its origin
   * link (`meeting`) naming a live meeting the member reads, starting where the proposal rule decides (no state, the
   * initial one or the proposal one — never `preparing`, which the AI could then hand on itself): it follows the company's
   * 「会議から AI が作るやること」 (a proposal nobody is told of until a person adds it, by default). A meeting not read, a
   * missing or removed one, and any other link count as none, so the answer tells nothing about them.
   */
  function othersNamedRefusal(member: Member, body: unknown) {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return null
    const b = body as Record<string, unknown>
    const opened = open(member)
    const def = opened && typeof b.type === 'string' ? currentTypes(opened.records).get(b.type)?.definition : undefined
    if (!opened || !def) return null
    const fields = b.fields
    if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) return null
    const namesOthers = Object.entries(fields as Record<string, unknown>)
      .some(([name, value]) => def.fields[name]?.kind === 'person' && typeof value === 'string' && value !== member.userId)
    if (!namesOthers) return null
    const refusal = refuse('forbidden', AI_ASKS_BY_CARD.error, { code: AI_ASKS_BY_CARD.code })
    const proposal = proposalOf(def.name)
    const state = b.state
    const startsAsDecided = state === undefined || state === null || state === def.initial || state === proposal?.state
    if (!proposal || !startsAsDecided || def.links[proposal.origin]?.target !== 'meeting') return refusal
    const links = b.links
    const said = typeof links === 'object' && links !== null && !Array.isArray(links) ? (links as Record<string, unknown>)[proposal.origin] : undefined
    const meetingIds = (Array.isArray(said) ? said : [said]).filter((v): v is string => typeof v === 'string' && RECORD_ID_RE.test(v))
    const fromMeeting = meetingIds.length > 0 && opened.records.byIds(meetingIds)
      .some(r => r.type === 'meeting' && r.removedAt === null && opened.reader.record(r))
    return fromMeeting ? null : refusal
  }

  /**
   * A request the AI makes from a message that came in (an origin link to an interaction: a task's
   * もとの連絡; inbox.md "A task from a message", owner FB #13) never lands without a due: the
   * deadline the AI read in the message (`fields.due`, kept), else the company's reply 目安 from
   * when the message came — the rule a 返事のお願い uses (`replyTarget`: 翌営業日 / 当日中, weekends,
   * public and company holidays). A person may change or remove it afterwards.
   */
  function messageDue(member: Member, body: unknown): unknown {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return body
    const b = body as Record<string, unknown>
    const opened = open(member)
    const def = opened && typeof b.type === 'string' ? currentTypes(opened.records).get(b.type)?.definition : undefined
    if (!opened || !def || !implementsInterface(def, 'work') || def.fields.due?.source !== 'server' || def.fields.due.kind !== 'date' || def.fields.due.onCreate) return body
    if (b.fields !== undefined && (typeof b.fields !== 'object' || b.fields === null || Array.isArray(b.fields))) return body
    const fields = (b.fields ?? {}) as Record<string, unknown>
    if (fields.due !== undefined && fields.due !== null) return body
    const links = b.links
    if (typeof links !== 'object' || links === null || Array.isArray(links)) return body
    const said = messageOriginLinks(def).map(name => (links as Record<string, unknown>)[name]).find(v => v !== undefined)
    const target = Array.isArray(said) ? said[0] : said
    if (typeof target !== 'string' || !RECORD_ID_RE.test(target)) return body
    // Only a message the member reads (else `create` refuses the link with its usual answer).
    const row = opened.records.byIds([target]).find(r => r.removedAt === null && opened.reader.record(r))
    if (!row) return body
    let occurred: string | null = null
    try {
      const v = (JSON.parse(opened.records.states([row.id])[0]?.fields ?? '{}') as Record<string, unknown>).occurred_at
      occurred = typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null
    } catch { occurred = null }
    const at = occurred ?? clock.now()
    const due = deps.replyGuideline?.(member.companyId, at) ?? replyTarget(at, DEFAULT_TASK_SETTINGS.reply).date
    return { ...b, fields: { ...fields, due } }
  }

  /**
   * `create_who` (type-create.ts) of a type, judged as an action's `who` on a record not made yet: `dept_manager` manages
   * the folder it is put in; `role:<name>` is held on the まとまり it is made in (its `bundle` link), else company-wide.
   */
  function mayCreate(type: string, who: string[], member: Member, actor: ActorInput, folder: string | null, links: readonly RecordLinkRow[]): boolean {
    const manages = folder !== null && deps.managedFolders(member.companyId, member.userId).some(f => isSameOrAncestorPath(f, folder))
    // No まとまり: an id no record has, which plugin-roles reads as the company's own assignment.
    const bundle = links.find(l => l.name === 'bundle' && l.targetId !== null)?.targetId ?? ''
    const holds = (role: string) => ctx.roles()?.holdsOnRecord(member.companyId, type, bundle, role, member.userId) === true
    return mayAct(who, member, actor, {}, manages, holds, false)
  }

  const api = {
    /**
     * Before a create, an AI's create (`byAi`: after its defaults) or a share that names a folder
     * (the routes call it first; the engine itself is synchronous): a folder that is not in the
     * company folder gets the same answer as one inside a private folder (`FOLDER_NOT_PLACEABLE`),
     * so an answer never tells whether a private folder of that name exists (audit B-M1). Not
     * known (no repository, git failed, no `folderExists`) → left to `create` / `share`.
     */
    async checkPlace(member: Member, body: unknown, byAi = false): Promise<Outcome<null>> {
      if (!deps.folderExists) return ok(null)
      const placed = byAi ? aiDefaults(member, body) : body
      if (typeof placed !== 'object' || placed === null || Array.isArray(placed)) return ok(null)
      const raw = (placed as Record<string, unknown>).folder
      const f = typeof raw === 'string' ? normalizeRepoPath(raw) : null
      if (!f) return ok(null)
      // A private folder the member reads is not in the company repository: the engine alone decides
      // there (`placeFolder` allows only a まとまり's own one). An unreadable one still gets the answer below.
      const scopes = companyData.forCompany(member.companyId).scopes.listWithRules()
      // Without the shared folder a place is a department or a place made inside one (a scope row). For anyone but an
      // owner/admin (who read every place) a path below a department names a place only when it is at or below such a
      // place: a read-restricted place they cannot read then answers exactly like a path that names none (both
      // `FOLDER_NOT_PLACEABLE`), where "any path below a department" took the missing one and refused the hidden one.
      if (deps.hasCompanyFolder && !deps.hasCompanyFolder(member.companyId) && !FULL_ACCESS_ROLES.has(member.role)) {
        const key = pathKey(f)
        const departments = companyData.forCompany(member.companyId).departments.listUnordered().map(d => pathKey(d.folder))
        const named = departments.includes(key)
          || scopes.some(s => s.path !== '' && !departments.includes(pathKey(s.path)) && isSameOrAncestorPath(s.path, f))
        if (!named) return bad(FOLDER_NOT_PLACEABLE.error, FOLDER_NOT_PLACEABLE.code)
      }
      const priv = findPrivateScope(scopes, f)
      if (priv && canReadPrivateScope(priv, member.userId, member.role)) return ok(null)
      let exists: boolean | null
      try { exists = await deps.folderExists(member.companyId, f) } catch { exists = null }
      return exists === false ? bad(FOLDER_NOT_PLACEABLE.error, FOLDER_NOT_PLACEABLE.code) : ok(null)
    },

    /**
     * The member's AI (`POST /api/records-ai/item`, tool records_create): `create` after the
     * AI's defaults (`aiPlacement`, and a due for what comes from a message: `messageDue`). The
     * answer says where it went (`placed`), for the AI to tell. `call` (plugin-steps.ts `callOf`; not said: nobody asked) —
     * `unpressed`: made by a run on a record that began by itself, its member's alone. The member asked for it (`aiMayPlace`)
     * only in their own turn (`askedTurn`, their words in this very turn), never in a run, whoever's press began the run.
     */
    createByAi(member: Member, actor: ActorInput, body: unknown, held?: HeldInWrite<Refusal>, call: { asked: boolean; inRun: boolean; unpressed: boolean } = { asked: false, inRun: true, unpressed: false }) {
      const outsideStep = builtInStepRefusal(member, actor, body)
      if (outsideStep) return outsideStep
      const others = othersNamedRefusal(member, body)
      if (others) return others
      const off = deps.ownAiMakes?.(member, actor, madeOf(body)) ?? null
      if (off) return off
      return api.create(member, actor, messageDue(member, aiDefaults(member, body)), { ...(call.unpressed ? { alone: true as const } : {}), asked: call.asked && !call.inRun && !!actor.askedTurn && !actor.runId }, held)
    },

    /**
     * A record that lives on the server (types with storage `server` or
     * `either`; a company's own file-backed type is created by writing its file).
     *
     * `chosen.id` (a plugin screen's declared create, services/operations): the record's id, derived from the screen's
     * own request id so that the same request again finds this record instead of making a second one. An id already
     * taken makes nothing (`ID_TAKEN`): the write's transaction refuses it.
     *
     * `chosen.alone` (what a plugin's step that began by itself makes, plugin-steps.ts): checked as made in the folder
     * given, and stored as the member's alone — no owner or admin reads it — until `share` places it.
     *
     * `chosen.asked`: a member asked their AI for it (`aiMayPlace`; left out: nobody did).
     */
    create(member: Member, actor: ActorInput, body: unknown, chosen?: { id?: string; alone?: true; asked?: boolean }, held?: HeldInWrite<Refusal>): Outcome<{ record: RecordSummary; entry: LedgerEntry | null; reused?: true; note?: string; similar?: { id: string; title: string }; placed?: { personal: boolean; folder: string | null; membersOnly?: true } }> {
      const opened = open(member)
      if (!opened) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const { records, reader } = opened
      const b = body as Record<string, unknown> | null
      if (typeof b !== 'object' || b === null || Array.isArray(b)) return bad('The body must be an object')
      if (typeof b.type !== 'string') return bad('type is required')
      const def = currentTypes(records).get(b.type)?.definition
      if (!def) return bad('Unknown type', 'TYPE_UNKNOWN')
      if (SERVICE_OWNED_TYPES.includes(def.name)) return bad(TYPE_CREATED_BY_SERVICE.error, TYPE_CREATED_BY_SERVICE.code)
      // A feature turned off makes nothing new (「使う機能」: a `project` while プロジェクト is off).
      const off = featureOffRefusal(deps, member.companyId, def.name)
      if (off) return off
      if (def.storage === 'file') return bad('Records of this type are files: create the file', 'FILE_RECORD')
      // One rule for a title, here and in 「件名を直す」 (task version 16): NFC, trimmed, 1–200 characters, one line.
      const titled = normalizeRecordTitle(b.title)
      if ('error' in titled) return bad(titled.error)
      b.title = titled.title
      if (b.summary !== undefined && (typeof b.summary !== 'string' || b.summary.length > 300)) return bad('summary: up to 300 characters')
      // The item key of a meeting's output (minutes.md "Outputs made once"): one line, with a meeting link.
      if (b.key !== undefined && b.key !== null && (typeof b.key !== 'string' || b.key.trim() === '' || b.key.length > MEETING_OUTPUT_KEY_MAX || /[\r\n]/.test(b.key))) {
        return bad(`key: 1–${MEETING_OUTPUT_KEY_MAX} characters on one line`)
      }
      const itemKey = typeof b.key === 'string' ? b.key.normalize('NFC').trim() : null
      // The basis quote of a meeting's output (task version 13, the source's slot): its identity there.
      const quote = b.quote === undefined || b.quote === null ? null : slotQuote(b.quote)
      if (b.quote !== undefined && b.quote !== null && quote === null) return bad('quote: the minutes text the output rests on, copied as is (6–300 characters)', 'BAD_QUOTE')
      // `personal: true` = owner-only (「持ち主だけ」): the creator alone sees it, never with a folder.
      if (b.personal !== undefined && typeof b.personal !== 'boolean') return bad('personal must be true or false')
      let personalOwner = b.personal === true ? member.userId : null
      // A business plugin's types (deal, customer) are the place other records take their readers
      // from (approvals, minutes, sent mail): never owner-only — also when a company extends one.
      if (personalOwner !== null && records.typeVersions().some(t => t.name === def.name && t.source === 'plugin')) {
        return bad('この種類の記録は自分用にはできません', 'PERSONAL_NOT_FOR_TYPE')
      }
      if (personalOwner !== null && b.folder !== undefined && b.folder !== null) {
        return bad('自分用の記録には部署を指定できません。部署に出すときは「部署に出す」を使ってください', 'PERSONAL_WITH_FOLDER')
      }
      // `members` = members-only (「この人たちだけ」, records.md "Members-only records"): the creator and these.
      const isPluginType = records.typeVersions().some(t => t.name === def.name && t.source === 'plugin')
      let members: string[] | null = null
      // Groups / departments on the list: only ever inherited here (a meeting's, a まとまり's); a person adds them by 招待する.
      let memberSets: RecordMemberSet[] = []
      if (b.members !== undefined && b.members !== null) {
        if (personalOwner !== null || (b.folder !== undefined && b.folder !== null)) {
          return bad('見る人を選んだ記録には、自分用や部署を一緒に指定できません', 'MEMBERS_WITH_PLACE')
        }
        if (isPluginType) return bad('この種類の記録は見る人を選んで作れません', 'MEMBERS_NOT_FOR_TYPE')
        const list = membersList(b.members, id => deps.isMember(member.companyId, id))
        if (!Array.isArray(list)) return bad(list.error, list.code)
        members = [...new Set([member.userId, ...list])]
      }
      // `place: 'company'` = 全社, said on purpose (records.md "全社 is a choice"): never with another place.
      if (b.place !== undefined && b.place !== null && b.place !== 'company') return bad('place: "company" (the whole company) or left out', 'BAD_PLACE')
      const companySaid = b.place === 'company'
      if (companySaid && (personalOwner !== null || members !== null || (b.folder !== undefined && b.folder !== null))) {
        return bad('会社全体と、自分用・部署・見る人は一緒に指定できません', 'PLACE_CONFLICT')
      }
      let folder: string | null = null
      if (b.folder !== undefined && b.folder !== null) {
        // A 非公開 案件・プロジェクト (records.md "Private 案件・プロジェクト"): a まとまり made by a person in its own
        // private folder — exactly that folder, by someone who may manage it (owner/admin, the
        // department's manager: who may create a private folder there). Anything else stays refused.
        const scopes = companyData.forCompany(member.companyId).scopes.listWithRules()
        const ownPrivate = (f: string) => actor.kind === 'human' && implementsInterface(def, 'bundle')
          && scopes.some(s => s.repoId !== null && pathKey(s.path) === pathKey(f))
          && (FULL_ACCESS_ROLES.has(member.role) || deps.managedFolders(member.companyId, member.userId).some(d => isSameOrAncestorPath(d, f) && pathKey(d) !== pathKey(f)))
        const f = placeFolder(member, def.name, b.folder, reader, ownPrivate)
        if (typeof f !== 'string') return f
        folder = f
      }
      const isMember = (id: string) => deps.isMember(member.companyId, id)
      const fields: Record<string, LedgerValue> = {}
      const rawFields = (b.fields ?? {}) as Record<string, unknown>
      if (typeof rawFields !== 'object' || rawFields === null || Array.isArray(rawFields)) return bad('fields must be an object')
      for (const [name, value] of Object.entries(rawFields)) {
        const f = def.fields[name]
        if (!f || f.source !== 'server') return bad(`${name} is not a server field of ${def.name}`)
        // Who accepted is the engine's to write (records.md "Acceptance"), never a create's.
        if (name === acceptanceOf(def.name)?.acceptedBy) return bad(`${name} is set by accepting`, 'BAD_VALUE')
        // 「似ている案」 and 「別のもの」 are the slot's and the person's (task version 13), never a create's.
        if (name === SLOT_FIELDS.similarTo || name === SLOT_FIELDS.apartBy) return bad(`${name} is set by the server`, 'BAD_VALUE')
        // A task's kind (「議事録を確認する」) is the minutes service's alone (records.md "Task version 11"): a set watch tells such a
        // やること by it (jobs.md "The set watch (schema 5)"), so neither a person nor an AI may make one that looks like it.
        if (def.name === 'task' && name === TASK_KIND_FIELD) return bad(`${name} is set by the server`, 'BAD_VALUE')
        // Money (`money: true`) is written only through an approval request (plugins.md "Money"), never by a create.
        if (f.money) return bad(`「${f.label}」はお金の欄です。承認のお願いを通してだけ書けます`, 'MONEY_NEEDS_APPROVAL')
        // Decided later only, by what the type lets set it (`on_create: refuse`): given in any way, nothing is made.
        if (f.onCreate) { const no = notOnCreate(f); return bad(no.error, no.code) }
        const v = checkValue(f, value, isMember)
        if (v !== null && typeof v === 'object') return bad(`${name}: ${v.error}`, 'BAD_VALUE')
        if (f.kind === 'record' && outOfReach(member, v)) return bad(`${name}: ${OUT_OF_REACH}`, 'BAD_VALUE')
        fields[name] = v
      }
      // The state it starts in: `initial`, or one the type lists in `create_states` (task: `preparing`, the AI's turn).
      let initial = def.initial
      if (b.state !== undefined && b.state !== null && b.state !== def.initial) {
        if (typeof b.state !== 'string' || !(def.createStates ?? []).includes(b.state)) {
          return bad(`state: ${[def.initial, ...(def.createStates ?? [])].filter(Boolean).join(' / ')}`, 'BAD_STATE')
        }
        initial = b.state
      }
      // A まとまり always has a 責任者 (owner FB #34, 2026-11-13: one the AI made without `owner` had
      // nobody who could end it or name one): none given → the member who creates it — the person, or
      // the person whose AI made it. A named owner keeps the checks above (a member of this company).
      if (implementsInterface(def, 'bundle') && def.fields.owner?.kind === 'person' && def.fields.owner.source === 'server') {
        fields.owner ??= member.userId
      }
      if (implementsInterface(def, 'work')) {
        fields.requested_by ??= member.userId
        fields.next_actor ??= fields.assignee ?? null
      }
      const links: RecordLinkRow[] = []
      const rawLinks = (b.links ?? {}) as Record<string, unknown>
      if (typeof rawLinks !== 'object' || rawLinks === null || Array.isArray(rawLinks)) return bad('links must be an object')
      if (chosen?.id !== undefined && !(RECORD_ID_RE.test(chosen.id) && chosen.id.startsWith(`${def.name}-`))) return bad('id: a record id of this type', 'BAD_ID')
      let id = chosen?.id ?? newRecordId(def.name, deps.ids.newToken().slice(0, 16))
      // A chosen id already there (removed or not, whoever's): nothing is made. Nothing here awaits, so no second create
      // can come between this check and the write.
      if (chosen?.id !== undefined && records.find(id) !== null) return bad('This record was already made', 'ID_TAKEN')
      for (const [name, value] of Object.entries(rawLinks)) {
        const l = def.links[name]
        if (!l) return bad(`${name} is not a link of ${def.name}`)
        const targets = Array.isArray(value) ? value : [value]
        if (targets.length > 50) return bad('At most 50 targets per link')
        for (const t of targets) {
          if (l.target === 'file') {
            const noFolder = fileLinksUnavailable(deps.hasCompanyFolder, member.companyId)
            if (noFolder) return noFolder
            const p = typeof t === 'string' ? fileLinkPath(t) : null
            if (!p) return bad(`${name}: a company path`)
            // As linking later: a file the member reads, never inside a private folder (the record is outside every one).
            if (!reader.file(p) || findPrivateScope(companyData.forCompany(member.companyId).scopes.listWithRules(), p)) {
              return bad(FILE_NOT_LINKABLE.error, FILE_NOT_LINKABLE.code)
            }
            links.push({ sourceId: id, name, position: links.length, targetId: null, targetPath: p, createdBy: member.userId })
          } else {
            if (typeof t !== 'string' || !RECORD_ID_RE.test(t)) return bad(`${name}: a record id`)
            // A live record the member reads: someone else's owner-only record, a private one and a
            // missing one get the same answer (none of them is named or confirmed). An interface link
            // is answered by its own check below (BAD_LINK, also one answer for missing / unreadable /
            // of another kind), so each link has exactly one refusal for an unseen target.
            // The parent a record follows has its own one answer (`BAD_LINK`, below).
            if (!l.targetIsInterface && name !== followLinkName(def) && !records.byIds([t]).some(r => reader.record(r))) {
              return bad(LINK_TARGET_NOT_FOUND.error, LINK_TARGET_NOT_FOUND.code)
            }
            links.push({ sourceId: id, name, position: links.length, targetId: t, targetPath: null })
          }
        }
        if (interfaceLinkMisses(records, l, targets as string[], r => reader.record(r)).length > 0) {
          const r = interfaceLinkRefusal(name, l)
          return refuse('bad-request', r.error, { code: r.code })
        }
        // The parent a record follows (`place_follows`) is a live record of the link's type that the creator reads:
        // missing, unreadable, removed and of another kind get the one answer `BAD_LINK` (nothing about it leaks).
        if (name === followLinkName(def) && followLinkMisses(records, l, targets as string[], r => reader.record(r)).length > 0) {
          const r = followLinkRefusal(records, name, l)
          return refuse('bad-request', r.error, { code: r.code, link: r.link })
        }
      }
      // Made by the AI from a message that came in (records.md "What the AI makes from a message", owner decisions #712
      // 2026-11-20 and 2026-12-13): the member's own (本人だけ), whatever the AI said or its parent's place would give —
      // received mail is the recipient's alone, and only the member widens it afterwards (「部署に出す」). One check, on
      // what it links: a record of the message's kinds (`MESSAGE_SOURCE_TYPES`), however the link is named or typed. The
      // place is `placeFromMessageForAi`'s alone (ai-placement.ts), and it is what is written below, whatever came between.
      let fromMessage: AiPlacementFromMessage | null = null
      if (actor.kind === 'ai' && links.some(l => l.targetId !== null) && records.byIds(links.flatMap(l => (l.targetId ? [l.targetId] : [])))
        .some(r => MESSAGE_SOURCE_TYPES.includes(r.type))) {
        fromMessage = placeFromMessageForAi(member, { pluginType: isPluginType, members, folder, companySaid })
        if (fromMessage === null) return bad(AI_FROM_MESSAGE_OWN_ONLY.error, AI_FROM_MESSAGE_OWN_ONLY.code)
        // So that nothing below gives it a parent's, a meeting's or a default place; the place written is decided once, below.
        personalOwner = fromMessage.owner
      }
      // Made from a members-only meeting: members-only too — the meeting's list and the people named
      // here (records.md "Members-only records"); never placed wider by the system.
      const meetingList = personalOwner === null ? meetingMembers(records, links) : null
      // The AI may narrow a meeting's list but not widen it: showing it to others is a person's act.
      if (meetingList !== null && members !== null && actor.kind === 'ai') {
        const allowed = new Set(withNamedPeople([member.userId, ...meetingList.readers], def, fields))
        if (members.some(u => !allowed.has(u))) return bad('会議に出ていない人を、AI が見る人に足すことはできません', 'MEMBERS_NOT_IN_MEETING')
      }
      const inherited = members === null ? meetingList : null
      if (inherited !== null) {
        if (folder !== null || companySaid) return bad('見る人が決まった会議からできた記録には、部署を指定できません', 'MEMBERS_WITH_PLACE')
        if (isPluginType) return bad('この種類の記録は見る人を選んで作れません', 'MEMBERS_NOT_FOR_TYPE')
        members = withNamedPeople([member.userId, ...inherited.users], def, fields)
        memberSets = inherited.sets
      }
      // A record whose type follows its parent (`place_follows`: a やること its まとまり, a 収録 its 番組) is never
      // seen by more people than the parent (records.md "Following the parent's 見える範囲", "A task and its
      // 案件・プロジェクト"): with no place of its own it takes the parent's (`placeOfRow`'s three kinds); a place
      // given is kept only when it is within. Owner-only stays owner-only. A type that may be neither owner-only
      // nor members-only (a business plugin's) is refused under such a parent (`PLACE_NOT_FOR_TYPE`).
      // An audience (records.md "Audiences") its parent or meeting has is taken, whatever place is given: it only narrows.
      const sourced = inheritedAudience(records, def, links, { folder, personalOwner, members, memberSets, audience: null })
      if (sourced === 'refused') return bad(followWords(def.name, WIDER_THAN_BUNDLE).error, WIDER_THAN_BUNDLE.code)
      // And the one its type is in (some types' records are only some members' to see): never two. Nothing here awaits,
      // so it is the one in force at the write below.
      const ofType = deps.typeAudience?.(member.companyId, def.name) ?? null
      if (!inAudience(ofType, member)) return outsideTypeAudience(def.label)
      if (ofType && sourced && ofType.id !== sourced.id) return bad(followWords(def.name, WIDER_THAN_BUNDLE).error, WIDER_THAN_BUNDLE.code)
      const ruled = sourced ?? ofType
      // A place came from what it links (a parent, a meeting): not "nothing given" (below).
      let inheritedPlace = false
      // What it is made for, by place: the parent it follows, else its meeting (`aiMayPlace` below).
      let source: MadePlace | null = null
      if (followLinkName(def) !== null && personalOwner === null) {
        const bundle = linkedParent(records, def, links, r => reader.record(r))
        source = bundle
        if (bundle && folder === null && members === null && !companySaid) {
          const from = placeOfRow(bundle)
          if (('personalOwner' in from || 'members' in from) && isPluginType) return bad(PLACE_NOT_FOR_TYPE.error, PLACE_NOT_FOR_TYPE.code)
          if ('personalOwner' in from) personalOwner = from.personalOwner
          else if ('members' in from) { members = [...from.members]; memberSets = [...(from.memberSets ?? [])] }
          else folder = from.folder
          inheritedPlace = true
        } else if (bundle) {
          const scopes = companyData.forCompany(member.companyId).scopes.listWithRules()
          const task = { id: '', type: def.name, scopeId: null, path: null, folder, personalOwner, members, memberSets, audience: ruled, typeAudience: null }
          if (!placeWithin(member.companyId, scopes, id => deps.roleOf(member.companyId, id), placeBesideParent(records, task, bundle), bundle)) {
            const r = followWords(def.name, WIDER_THAN_BUNDLE)
            return bad(r.error, r.code)
          }
        }
      }
      // 全社 is a choice (records.md "全社 is a choice", owner decision 2026-11-23): nothing given is no
      // longer quietly the whole company.
      if (folder === null && personalOwner === null && members === null && !companySaid && !inheritedPlace) {
        // Made from a meeting (made before members-only meetings): where the meeting is — its folder as stored (the
        // member reads the meeting, so never wider than it; not checked by `placeFolder`, which is for a folder given),
        // the whole company, or its owner's alone (the member, who reads it; never a plugin's type).
        const fromMeeting = meetingFolder(records, links)
        if (fromMeeting && 'folder' in fromMeeting) folder = fromMeeting.folder
        else if (fromMeeting && 'personalOwner' in fromMeeting && fromMeeting.personalOwner === member.userId && !isPluginType) personalOwner = member.userId
        else if (actor.kind === 'ai') {
          // The AI said nowhere and nobody else is named: the member's own (本人だけ); the answer's `placed` says so.
          if (!isPluginType && b.personal !== false && withNamedPeople([member.userId], def, fields).length === 1) personalOwner = member.userId
        } else if (deps.placeRequired?.(member.companyId)) {
          // Released apps send nothing for 全社 (a person's create): still the whole company, until every active
          // member's app says 全社 explicitly (`placeRequired`); then refused.
          return bad(PLACE_REQUIRED.error, PLACE_REQUIRED.code)
        }
      }
      // The one check that the AI makes nothing the whole company sees (records.md "The AI never makes it company-wide"):
      // on the place it ends up in, so no default, hint or marker above can get round it.
      if (actor.kind === 'ai') {
        const fromMeeting = meetingFolder(records, links)
        const from = source ?? (fromMeeting && 'folder' in fromMeeting ? { folder: fromMeeting.folder, personalOwner: null, members: null } : null)
        // Of the links themselves, not of the place they gave: a meeting or a parent that gives none is still what it is made from.
        const targets = links.flatMap(l => (l.targetId === null ? [] : [{ link: l.name, id: l.targetId }]))
        // A type that follows a parent is made for one, also when none is named: without it nothing says who may read it.
        const fromRecord = followLinkName(def) !== null || records.byIds(targets.map(t => t.id)).some(r => r.type === 'meeting')
        // A business plugin's 「見られる人」 (`ofType`) as read above for this write (plugins.md "Who sees its records").
        const made = { readers: isPluginType ? chosenReaders(ofType) : null, asked: chosen?.asked === true, fromRecord }
        // Allowed for those chosen readers alone: it stands in the department the business's records are put in, when they
        // are (`typePlace`), else the readers of the rest would be fewer than its own. One it cannot be put in: refused.
        const ownPlace = aiMayPlace({ folder, personalOwner, members }, from, { ...made, asked: false })
        let placed = ownPlace || aiMayPlace({ folder, personalOwner, members }, from, made)
        if (placed && !ownPlace) {
          const its = deps.typePlace ? deps.typePlace(member.companyId, def.name) : { folder: null }
          const at = its?.folder ? placeFolder(member, def.name, its.folder, reader) : null
          placed = its !== null && (its.folder === null || typeof at === 'string')
          if (typeof at === 'string') folder = at
        }
        if (!placed) {
          const r = isPluginType ? AI_PLUGIN_PLACE_REQUIRED : AI_PLACE_REQUIRED
          return bad(r.error, r.code)
        }
      }
      // Made from a received message: written exactly where `placeFromMessageForAi` decided, nothing above can widen it.
      if (fromMessage !== null) {
        ({ folder, personalOwner, members } = writtenPlaceOf(fromMessage, member))
        memberSets = []
      }
      // Where it was asked for: what the two checks of a folder below look at, also of one kept its maker's alone.
      const askedFolder = folder
      if (chosen?.alone) { personalOwner = member.userId; folder = null; members = null; memberSets = [] }
      // Owner-only in the end (the AI's default, an owner-only meeting): its owner's alone, outside any audience.
      const audience = personalOwner === null ? ruled : null
      const place = { id: '', type: def.name, scopeId: null, path: null, folder, personalOwner, members, memberSets, audience, typeAudience: null }
      // A business plugin's record, wherever its folder came from (given, its parent's, a message's): never a private one.
      if (isPluginType && askedFolder !== null && findPrivateScope(companyData.forCompany(member.companyId).scopes.listWithRules(), askedFolder)) {
        return bad(PRIVATE_NOT_FOR_TYPE.error, PRIVATE_NOT_FOR_TYPE.code)
      }
      // Who may make one (`create_who`, type-create.ts), now that its place is known: an action's who, the record not made yet.
      if (def.createWho && !mayCreate(def.name, def.createWho, member, actor, askedFolder, links)) {
        return refuse('forbidden', actor.kind === 'ai' ? CREATE_NOT_ALLOWED.ai : CREATE_NOT_ALLOWED.person, { code: CREATE_NOT_ALLOWED.code })
      }
      if (typeof fields.assignee === 'string' && !canRead(member.companyId, fields.assignee, place)) {
        return bad(ASSIGNEE_CANNOT_READ, 'ASSIGNEE_CANNOT_READ')
      }
      if (typeof fields.reviewer === 'string' && !canRead(member.companyId, fields.reviewer, place)) {
        return bad(REVIEWER_CANNOT_READ, 'REVIEWER_CANNOT_READ')
      }
      if (implementsInterface(def, 'bundle') && typeof fields.owner === 'string' && !canRead(member.companyId, fields.owner, place)) {
        return bad(OWNER_CANNOT_READ, 'OWNER_CANNOT_READ')
      }
      // What an AI makes from a meeting is a candidate in the meeting's slot (出どころの枠, minutes.md
      // "Outputs made once"): the one place that decides new or already there is source-slot-candidates.
      // A person's create is free (only a hint in the answer), and so is an owner-only one (「あなただけ」
      // is never compared).
      const meetingId = def.links.meeting?.target === 'meeting' ? links.find(l => l.name === 'meeting' && l.targetId)?.targetId ?? null : null
      if (itemKey !== null && !meetingId) return bad('key: only for a record linked to its meeting (links.meeting)', 'KEY_NEEDS_MEETING')
      if (quote !== null && !meetingId) return bad('quote: only for a record linked to its meeting (links.meeting)', 'QUOTE_NEEDS_MEETING')
      const basis = def.fields[SLOT_FIELDS.basis]
      if (quote !== null && basis?.source === 'server' && fields[SLOT_FIELDS.basis] === undefined) {
        if (basis.onCreate) { const no = notOnCreate(basis); return bad(no.error, no.code) }
        fields[SLOT_FIELDS.basis] = quote
      }
      let similar: { id: string; title: string } | null = null
      let slotNote: string | null = null
      if (meetingId && actor.kind === 'ai' && personalOwner === null) {
        const slot = decideSlot(records, r => reader.record(r), deps.tokenDigest, {
          slot: { sourceId: meetingId, linkName: 'meeting', kind: def.name }, title: b.title as string, quote, serialKey: itemKey, scope: slotScope(actor),
        })
        if (slot.kind === 'existing') return ok({ record: summaryOf(records, slot.row.id, reader), entry: null, reused: true as const, note: slot.note })
        if (slot.id !== null) {
          id = slot.id
          for (const l of links) l.sourceId = slot.id
        }
        if (slot.similarTo && def.fields[SLOT_FIELDS.similarTo]?.source === 'server') {
          similar = slot.similarTo
          fields[SLOT_FIELDS.similarTo] = slot.similarTo.id
        }
        slotNote = slot.note
      } else if (meetingId && actor.kind === 'human' && personalOwner === null) {
        // A person's create stays free (§10): never refused or merged, only told 「似ているやることがあります」.
        similar = similarInSlot(records, r => reader.record(r), { slot: { sourceId: meetingId, linkName: 'meeting', kind: def.name }, title: b.title as string })
      }
      // A proposal (案, task version 11): the AI's homework of a meeting, as the company says.
      const proposal = proposalOf(def.name)
      if (proposal && actor.kind === 'ai' && deps.proposesFromMeeting && (def.proposalStates ?? []).includes(proposal.state)
        && links.some(l => l.name === proposal.origin && l.targetId !== null) && (initial === def.initial || initial === proposal.state)) {
        initial = deps.proposesFromMeeting(member.companyId) ? proposal.state : def.initial
      }
      // Acceptance (records.md "Acceptance"): asked of someone else → 引き受け待ち unless the setting accepts it.
      const origin = acceptanceOf(def.name)?.origin
      initial = applyAcceptance(deps, {
        companyId: member.companyId, type: def.name, typeVersion: def.version, personal: personalOwner !== null, state: initial, fields,
        // The creator is the one asking (a `requested_by` in the body never makes it the assignee's own).
        assigneeChanged: true, memberId: member.userId, actorKind: actor.kind, onBehalfOf: null,
        originIds: links.filter(l => l.name === origin && l.targetId !== null).map(l => l.targetId as string), records,
      })
      const at = clock.now()
      const changes: LedgerChange[] = [
        { field: 'state', before: null, after: initial },
        ...Object.entries(fields).filter(([, v]) => v !== null).map(([field, after]) => ({ field, before: null, after })),
      ]
      const entry: LedgerEntry = {
        recordId: id, version: 1, action: 'create', fromState: null, toState: initial, actorId: member.userId, actorKind: actor.kind,
        actorSource: actor.source ?? null, at, note: '', changes, attachments: [], decision: null, isDecision: false,
        typeVersion: def.version, reversesVersion: null, ...provenance(actor),
        // Made from a plugin's screen (its declared create, services/operations): the ledger names the plugin, as for an action.
        ...(actor.via ? { via: { plugin: actor.via.plugin, version: actor.via.version } } : {}),
      }
      const fenced = transactions.run(() => {
        // The run's fence again, in the write's transaction (the route awaited the place check since the token's), and
        // what the caller holds in it.
        const gives = (f: string) => def.fields[f]?.source === 'server' && !def.fields[f].money && !def.fields[f].onCreate && f !== SLOT_FIELDS.apartBy
        const refusal = runFenceRefusal(deps, member, actor) ?? held?.check()
          ?? rulesRefusal(records, { type: def.name, before: null, after: fields, by: actor, gives, roleLabel: r => ctx.roles()?.labelOnType(member.companyId, def.name, r) ?? null,
            writerOks: writerOk(ctx, member, actor, null, { type: def.name, id: null, place: folder ?? '', askers: () => askersOf(null, { after: fields, moves: false, askedBy: [member.userId] }) }), recordId: null, readable: readsRecord(records, reader) })
        if (refusal) return refusal
        records.upsert({
          id, type: def.name, typeVersion: def.version, scopeId: null, path: null, folder, personalOwner, members, audience, typeAudience: null,
          title: b.title as string, summary: typeof b.summary === 'string' ? b.summary : '', createdAt: at, updatedAt: at, removedAt: null,
        })
        if (members !== null) records.addMembers(id, members, member.userId, at)
        if (members !== null && memberSets.length > 0) records.addMemberSets(id, memberSets, member.userId, at)
        records.replaceLinks(id, links)
        if (!records.writeState({ recordId: id, state: initial, fields: JSON.stringify(fields), version: 1, updatedAt: at }, 0)) throw new Error('record id taken')
        records.appendLedger(entry)
        held?.keep(id)
        return null
      })
      if (fenced) return fenced
      // While it is the AI's turn nobody is told: the person hears when the AI hands it over. A proposal (案) tells nobody either.
      if (initial === null || !noTurnStates(def).has(initial)) tell(member, [fields.next_actor, fields.assignee], { type: def.name, entry, fields })
      else quietly(member.companyId, { type: def.name, entry, fields })
      return ok({
        record: summaryOf(records, id, reader), entry, placed: {
          personal: personalOwner !== null, folder,
          // Some people only: a list, or — with no folder — an audience naming less than the whole company (never told 「会社全体」).
          ...(members !== null || (folder === null && chosenReaders(audience) === 'some') ? { membersOnly: true as const } : {}),
        },
        ...(similar ? { similar, ...(slotNote ? { note: slotNote } : {}) } : {}),
      })
    },
  }
  return api
}
