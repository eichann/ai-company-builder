// A business plugin's step started by a time reads a site with nobody there (`site_reads`; shared/core/step-site-reads.ts):
// the run's AI has one tool, which names a Skill the step wrote down and a record. The site, the words, and the fields that
// leave and come back are the step's own, as its person accepted them; the way through the site is the operator's judgement,
// as in any read task (browse.ts, through which every read here goes: nothing is written, one run on a site at a time).
//
// What always holds, and what holds it:
// - only what was accepted: the Skill as it is now is held against the step in the very read that uses it (`siteReadHolds`);
// - the person's window is theirs: a site they have open is not read, however the run was allowed to start; one they come
//   to meanwhile is let go of at once and not gone back to;
// - one read at a time, however many the AI asks for at once; only a window a read opened is closed after it;
// - a login that is not there costs no run: the run is not taken, and the person is told on the screen and, away, outside ACB;
// - nobody is there to see a mark: the AI's own reading (`byAi`) is never passed on (`goesOnAlone`). A required one leaves
//   none of that record's values to write; an optional one leaves its own field unchanged and does not hold the rest back;
// - a number not yet on the site is an ordinary result (`not-found`), not a failed read: it goes to a person only when
//   every record the run tried was so;
// - a read the AI asked for and did not finish is known (`left`), so that it is not told as done;
// - the record is read with the run's own token; a value the Skill requires and that is not read for certain leaves none to write.
// To throw it away: this file, `siteReads` in ai-turns/job-runs.ts, and their lines in main.ts.
import { z } from 'zod'
import type { Pointed } from '../../../shared/browser-point'
import { siteReadAsked, siteReadHolds, type StepSiteRead } from '../../../../shared/core/step-site-reads'
import type { BrowserSkillOperation } from '../../../../shared/core/browser-skill-operation'
import type { RecordDetail } from '../../../../shared/types/records'
import { recordToolDisplay } from '../../../shared/acb-tool-displays'
import type { SiteWait } from '../../../shared/ai-turns'
import { SITE_READ_TOOL } from '../../../shared/ai-turn-steps/job'
import { BROWSER_BROWSE_WORDS as BW, type BrowserBrowseStop } from '../../../shared/browser-browse'
import { carriedWordsForAi, type CarriedValue } from '../../../shared/browser-carried'
import type { RecordToolProvider } from '../../records/tools'
import type { RecordTurnAccess } from '../../records/api'
import { wireBrowserBrowse, type BrowserBrowseDeps } from './browse'
import { createCarriedValues } from './carried-values'
import type { BrowserController } from './controller'
import type { LoginWaits } from './login-wait'
import { createOpenPart } from './part'
import type { SkillPart } from './skill-steps'

export interface StepSiteReadsDeps {
  /** What a read task runs on (main's own, shared with it: the same busy sites, values read, server and operator). */
  browse: BrowserBrowseDeps & Required<Pick<BrowserBrowseDeps, 'carried' | 'busyWindows' | 'openWindow'>>
  windows: Pick<BrowserController, 'siteForRun' | 'personAt' | 'letGo' | 'loginMet'>
  /** What became of a stop at a sign-in the person was to be told of (login-wait.ts). */
  loginWaits: Pick<LoginWaits, 'settled'>
  /** This PC may be used for the company's sites, asked of the server when it is not known yet. */
  pcUsable(companyId: string): Promise<boolean>
  skill(companyId: string, skill: string): Promise<SkillPart | 'absent' | 'unread' | 'broken'>
  agent(): string
}

export interface SiteReadingRun {
  companyId: string; conversationId: string; reads: readonly StepSiteRead[]
  /** The sites whose open window the person pressed to let this run start despite; never permission to read in that window. */
  lent?: ReadonlySet<string>
}
/** A run not taken yet: when to ask again, and what the person could do about it (absent: another work of the AI's is there). */
export interface SiteReadsWait { retryAfterMs: number; waits?: SiteWait }

/** Asked again this long after its login was not there. */
export const SITE_READ_AGAIN_MS = 10 * 60_000
/** The same after its window was in use: closing it is enough, and it is to start soon after. */
export const SITE_WINDOW_AGAIN_MS = 2 * 60_000
/** Records one run reads, at most (its own minutes end it sooner; each read has a read task's steps and time). */
export const SITE_READS_PER_RUN = 20
/** How often it is looked at whether the person came to the window. */
const PERSON_CHECK_MS = 500

const NOT_WRITTEN = 'この記録は変えないでください。'
export const SITE_READ_WORDS = {
  badAsk: (reads: readonly StepSiteRead[]) => `サイトは見ていません。skill と record（記録の id）だけを渡してください。この手順で読めるのは、${reads.map(r => `「${r.skill}」で種類 ${r.record} の記録`).join('、')}です。`,
  tooMany: `サイトを見られるのは、1回の自動の仕事で${SITE_READS_PER_RUN}件までです。残りは見ていないと、最後の説明に書いてください。${NOT_WRITTEN}`,
  personHere: `サイトは見ていません。そのサイトの窓を本人が使っているため、この回では、もう見に行きません。${NOT_WRITTEN}`,
  busy: `サイトは見ていません。同じサイトで、AI の別の作業が動いています。ほかの記録を先に進めてから、もう一度だけ試してください。それでも読めなければ、${NOT_WRITTEN}`,
  needLogin: `サイトのログインが切れているため、読めませんでした。この回では、もう見に行きません。${NOT_WRITTEN}`,
  changed: {
    site: 'サイトは見ていません。Skill の開くサイトが、任された時から変わっています。業務プラグインを作る人が直し、担当者が受け取り直すまで読めないと、最後の説明に書いてください。',
    takes: 'サイトは見ていません。Skill がサイトに渡す項目が、任された時から増えています。業務プラグインを作る人が直し、担当者が受け取り直すまで読めないと、最後の説明に書いてください。',
  },
  notFound: 'まだサイトに載っていません。この記録は何も変えず、最後の説明に「まだ載っていません」と1行書いてください。',
  stopped: {
    'need-person': `人の判断が要る画面になったので、読まずに止まりました。${NOT_WRITTEN}`,
    blocked: `画面が先に進めず、読めませんでした。${NOT_WRITTEN}`,
  } satisfies Record<Exclude<BrowserBrowseStop, 'need-login' | 'not-found'>, string>,
  notWhole: (missing: readonly string[]) => `必ず要る値（${missing.map(l => `「${l}」`).join('・')}）が確かに読めなかったので、ほかの値も渡しません。読めたことにせず、${NOT_WRITTEN}`,
  partly: (missing: readonly string[]) => `確かに読めなかった項目：${missing.map(l => `「${l}」`).join('・')}。その欄は変えず、最後の説明に書いてください。`,
  otherwiseWords: (labels: readonly string[]) => `${labels.map(l => `「${l}」`).join('・')}は、画面に見つかりましたが、見出し・言葉の違いのため、人が見て確かめるまで使いません。最後の説明に「${labels.join('・')}は変えていません」と書いてください。毎回こうなる時は、業務プラグインを作る人が手順の書き方を画面に合わせると読めるようになります。`,
  otherwiseValue: (labels: readonly string[]) => `${labels.map(l => `「${l}」`).join('・')}は、画面に見つかりましたが、値の書き方の違いのため、人が見て確かめるまで使いません。最後の説明に「${labels.join('・')}は変えていません」と書いてください。手順の書き方を直しても読めないので、業務プラグインを作る人に相談してください。`,
  twice: `${BW.twice}${NOT_WRITTEN}`,
  nothing: `値は1つも確かに読めませんでした。${NOT_WRITTEN}`,
  done: 'サイトを読みました（サイトは何も変えていません）。',
} as const

const isStop = (reason: string | undefined): reason is keyof typeof SITE_READ_WORDS.stopped => reason !== undefined && Object.prototype.hasOwnProperty.call(SITE_READ_WORDS.stopped, reason)

/**
 * Whether a value read may go on with nobody there to look at it: the app's own reading alone (owner decision 2026-12-27).
 * The AI's (`byAi`) may be another thing's on some page, and only a person can tell.
 */
export const goesOnAlone = (p: Pick<Pointed, 'byAi'>): boolean => p.byAi === undefined
/** What an AI reading was held back for; without a cause, never say the procedure's words can put it right. */
const aiCause = (p: Pointed | undefined): 'words' | 'value' | null => p?.byAi === undefined ? null : p.byAiCause ?? 'value'

/** A run's tool, and what it left unread. `signed-out`: a site asked for a login meanwhile; `not-found-only`: every record it tried was not on the site yet. */
export interface StepSiteTool { tool: RecordToolProvider; left(): 'signed-out' | 'unread' | 'not-found-only' | null }

export function createStepSiteReads(deps: StepSiteReadsDeps) {
  /** Sites whose missing login the person is told of → the run that tells it, until the login is there again. */
  const telling = new Map<string, string>()

  const toldKey = (companyId: string, host: string) => `${deps.browse.userId()}\0${companyId}\0${host}`

  /** The person is told outside ACB as for any read task that met a login: by a run that ended there (login-wait.ts). */
  async function tellLogin(companyId: string, host: string): Promise<void> {
    const key = toldKey(companyId, host)
    const before = telling.get(key)
    if (before !== undefined && deps.loginWaits.settled(before) !== 'no') return
    const started = await deps.browse.api.runStart(companyId, { host })
    const runId = started.kind === 'ok' ? (started.value as { runId?: unknown } | null)?.runId : null
    if (typeof runId !== 'string') return
    const ended = await deps.browse.api.runFinish(companyId, runId, { outcome: 'stopped', reason: 'need-login', steps: [] })
    if (ended.kind === 'ok') telling.set(key, runId)
  }

  async function read(run: SiteReadingRun, since: number, over: Map<string, string>, asked: { read: StepSiteRead; recordId: string }, access: RecordTurnAccess, turn: AbortSignal): Promise<{ words: string; read?: true; signedOut?: true; notFound?: true }> {
    const { companyId, conversationId } = run
    const { site, record } = asked.read
    const lent = run.lent?.has(site) === true
    const busy = () => deps.browse.busyWindows.has(`${companyId}\0${site}`)
    // Before whose window it is: one the AI works in for a consultation is there too, and is not the person's.
    if (busy()) return { words: SITE_READ_WORDS.busy }
    if (deps.windows.siteForRun(companyId, site) === 'window-open') { over.set(site, SITE_READ_WORDS.personHere); return { words: SITE_READ_WORDS.personHere } }
    let came = false
    const theirs = () => (came ||= deps.windows.personAt(companyId, site, lent ? since : undefined))
    let opened = false
    let gives: BrowserSkillOperation['gives'] = {}
    let missing: string[] = []
    let kept: CarriedValue[] = []
    let reason: string | undefined
    /** Seen by the AI's reading alone, split by what its words mean for whoever keeps the procedure. */
    let otherwiseWords: string[] = []
    let otherwiseValue: string[] = []
    const { browse } = deps
    const task = wireBrowserBrowse({
      ...browse,
      // Nobody is there to press it: the person is told as for any run that met a login (`tellLogin`).
      loginAsk: undefined,
      window: (c, host) => (theirs() ? null : browse.window(c, host)),
      openWindow: async (c, host, signal) => {
        const found = await browse.openWindow(c, host, signal)
        if (found.kind === 'opened') opened = true
        return found
      },
      part: async (c, ask) => {
        const found = await deps.skill(c, ask.skill)
        const holds = typeof found === 'string' ? null : siteReadHolds(asked.read, found.operation)
        if (holds && !holds.ok) return { refused: SITE_READ_WORDS.changed[holds.changed] }
        if (typeof found !== 'string') gives = found.operation.gives
        return createOpenPart({
          agent: deps.agent, skill: async () => found,
          records: { openTurnFor: async () => ({ access: {
            scope: 'read', boundToRun: true, close: async () => {},
            call: async (method, path, body) => {
              const detail = await access.call(method, path, body, turn) as RecordDetail
              if (detail.record.type !== record) throw new Error('another type of record')
              return detail
            },
          } }) },
        })(c, holds ? { ...ask, with: holds.fields } : ask)
      },
      carried: {
        ...browse.carried,
        keep: (scope, host, labels, points, own) => {
          otherwiseWords = labels.filter((_, i) => aiCause(points[i]) === 'words')
          otherwiseValue = labels.filter((_, i) => aiCause(points[i]) === 'value')
          const a = [scope, host, labels, points.map(p => (goesOnAlone(p) ? p : { value: { kind: 'unsure' as const }, line: null })), own] as const
          // Tried in a store of its own first: a value held but not told could still be named by a guessed number.
          const would = createCarriedValues({ every: () => () => {} }).keep(...a)
          missing = Object.values(gives).filter(g => g.required).map(g => g.label).filter(label => !would.some(v => v.label === label))
          return kept = missing.length > 0 ? [] : browse.carried.keep(...a)
        },
      },
      api: { ...browse.api, runFinish: (c, id, body) => { reason = body.reason; return browse.api.runFinish(c, id, body) } },
    })
    const cut = new AbortController()
    const watch = setInterval(() => { if (theirs()) cut.abort() }, PERSON_CHECK_MS)
    try {
      const got = await task.browse({ companyId, conversationId, site: '', task: '', items: [], signal: AbortSignal.any([turn, cut.signal]), part: { skill: asked.read.skill, record: asked.recordId } })
      const ends = theirs() ? SITE_READ_WORDS.personHere : reason === 'need-login' ? SITE_READ_WORDS.needLogin : null
      if (ends) {
        over.set(site, ends)
        if (ends !== SITE_READ_WORDS.needLogin) return { words: ends }
        deps.windows.loginMet(companyId, site)
        return { words: ends, signedOut: true }
      }
      if (got.kind === 'refused') return { words: `${got.words}\n${NOT_WRITTEN}` }
      if (got.twice) return { words: SITE_READ_WORDS.twice }
      if (reason === 'not-found') return { words: SITE_READ_WORDS.notFound, notFound: true }
      if (isStop(reason)) return { words: SITE_READ_WORDS.stopped[reason] }
      const unlike = [
        ...(otherwiseWords.length > 0 ? [SITE_READ_WORDS.otherwiseWords(otherwiseWords)] : []),
        ...(otherwiseValue.length > 0 ? [SITE_READ_WORDS.otherwiseValue(otherwiseValue)] : []),
      ]
      if (missing.length > 0) return { words: [SITE_READ_WORDS.notWhole(missing), ...unlike].join('\n') }
      if (kept.length === 0) return { words: [SITE_READ_WORDS.nothing, ...unlike].join('\n') }
      const left = Object.values(gives).map(g => g.label).filter(label => !kept.some(v => v.label === label))
      return { words: [SITE_READ_WORDS.done, carriedWordsForAi(kept), ...(left.length > 0 ? [SITE_READ_WORDS.partly(left)] : []), ...unlike].join('\n'), read: true as const }
    } finally {
      clearInterval(watch)
      if (opened && !busy()) deps.windows.letGo(companyId, site)
    }
  }

  return {
    /** This PC and its AI can run such a step for the company now: else its turns are not asked for. */
    async able(companyId: string): Promise<boolean> {
      return deps.browse.aiSwitch() && deps.browse.operator() !== null && await deps.pcUsable(companyId).catch(() => false)
    },

    /** Before the run is taken: null = every site it reads can be gone to now; else it is asked again (no try is spent). */
    async wait(companyId: string, reads: readonly StepSiteRead[], lent?: ReadonlySet<string>): Promise<SiteReadsWait | null> {
      let wait: SiteReadsWait | null = null
      for (const site of new Set(reads.map(r => r.site))) {
        const is = deps.windows.siteForRun(companyId, site)
        if (is === 'free') telling.delete(toldKey(companyId, site))
        const busy = deps.browse.busyWindows.has(`${companyId}\0${site}`)
        if (!busy && (is === 'free' || (is === 'window-open' && lent?.has(site)))) continue
        const waits: SiteWait | null = busy || is === 'free' ? null : { host: site, for: is === 'window-open' ? 'window' : is === 'need-login' ? 'login' : 'not-listed' }
        if (!wait?.waits) wait = { retryAfterMs: busy || is === 'window-open' ? SITE_WINDOW_AGAIN_MS : SITE_READ_AGAIN_MS, ...(waits ? { waits } : {}) }
        if (is === 'need-login') await tellLogin(companyId, site).catch(() => {})
      }
      return wait
    },

    /** The run's one tool, and what it left. Made once for a run: what it counts and what it gave up on are the run's. */
    toolOf(run: SiteReadingRun): StepSiteTool {
      let calls = 0
      const since = Date.now()
      /** What each validly asked read came to, retried or not: the latest answer decides what its record counts as. */
      const outcomes = new Map<string, 'unread' | 'not-found' | 'read'>()
      let signedOut = false
      /** The reads, one after another. */
      let queue: Promise<unknown> = Promise.resolve()
      /** Sites this run goes to no more, and what is said of each. */
      const over = new Map<string, string>()
      const tool: RecordToolProvider = (access, signal) => Promise.resolve({
        specs: [{
          name: SITE_READ_TOOL, readOnly: true, display: recordToolDisplay(SITE_READ_TOOL),
          schema: z.object({
            skill: z.string().describe('この手順に書かれた、サイトを読む Skill の名前'),
            record: z.string().describe('読む相手の記録の id'),
          }).strict(),
          description: 'サイトを1件読む（読むだけ。サイトには何も書かない）。渡すのは Skill の名前と記録の id だけ。どのサイトで何を調べ、どの欄に入れるかは、手順に書かれている。\n' +
            '1つずつ呼ぶ。読んだ値は番号で返るので、その記録の操作の欄に番号のまま入れる。読めなかったときは、その記録を変えない。\n' +
            'Reads one record\'s thing on a site, never writes there. Give only the Skill and the record\'s id; values come back by number.',
        }],
        instructions: '',
        async execute(name, input) {
          if (name !== SITE_READ_TOOL) return JSON.stringify({ error: 'この道具はありません。' })
          const asked = siteReadAsked(run.reads, input)
          if (!asked) return SITE_READ_WORDS.badAsk(run.reads)
          const turn = signal ?? new AbortController().signal
          const key = `${asked.read.skill}\0${asked.recordId}`
          outcomes.set(key, 'unread')
          const mine = queue.then(async () => {
            if (turn.aborted) return `${BW.failed}\n${NOT_WRITTEN}`
            const ended = over.get(asked.read.site)
            if (ended) return ended
            if (calls >= SITE_READS_PER_RUN) return SITE_READ_WORDS.tooMany
            calls++
            const got: Awaited<ReturnType<typeof read>> = await read(run, since, over, asked, access, turn).catch(() => ({ words: `${BW.failed}\n${NOT_WRITTEN}` }))
            outcomes.set(key, got.read ? 'read' : got.notFound ? 'not-found' : 'unread')
            if (got.signedOut) signedOut = true
            return got.words
          })
          queue = mine
          return mine
        },
      })
      return {
        tool,
        left: () => {
          const states = [...outcomes.values()]
          if (states.length === 0) return null
          if (states.includes('unread')) return signedOut ? 'signed-out' : 'unread'
          return states.every(s => s === 'not-found') ? 'not-found-only' : null
        },
      }
    },
  }
}

export type StepSiteReads = ReturnType<typeof createStepSiteReads>
