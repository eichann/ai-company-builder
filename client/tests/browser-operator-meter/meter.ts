// The Electron side of the operator meter: the app's real window, the real work/browse loops and guards, a fake server, the
// sample sites, and either the real operator CLI (`METER_MODE=ai`) or a fixed list of presses (`script`: no AI, no cost).
// Writes one JSON line per run to METER_OUT. Prompt texts, page texts and answers are not kept unless METER_KEEP=1 (all fictional).
import { app, type WebContents } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createBrowserWindowShell } from '../../electron/browser-window'
import { browserPartition } from '../../electron/features/browser/controller'
import { browserLoginHelpers } from '../../shared/browser-checkers'
import { wireBrowserWork } from '../../electron/features/browser/work'
import { wireBrowserBrowse } from '../../electron/features/browser/browse'
import { createOperatorQuestions } from '../../electron/features/browser/operator-questions'
import { createBrowserContext } from '../../electron/features/browser/context'
import { createRunAttachments } from '../../electron/features/browser/attach-files'
import type { PreviewOperator } from '../../electron/features/browser/preview'
import type { BrowserLinesAnswer } from '../../electron/features/browser/lines-api'
import { resolveClaudeBrowserOperatorCli, runClaudeBrowserOperatorStep } from '../../electron/agents/claude-browser-operator'
import { startHostProcess } from '../../electron/host-process'
import { browserOperatorArgs } from '../../shared/browser-operator'
import { AGENTS } from '../../shared/agents/registry'
import { startSites } from './sites'
import { TASKS, type Task } from './tasks'

// Measured while someone works on this Mac: the run never becomes the app in front.
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
const dir = process.env.METER_DIR!,
  port = Number(process.env.METER_PORT),
  OUT = process.env.METER_OUT!,
  MODE = process.env.METER_MODE ?? 'script'
const KEEP = process.env.METER_KEEP === '1',
  IDS = (process.env.METER_TASKS ?? '').split(',').filter(Boolean),
  TIMES = Number(process.env.METER_TIMES ?? '1')
app.commandLine.appendSwitch('host-rules', `MAP op.test 127.0.0.1:${port}`)
app.setPath('userData', path.join(dir, 'userData'))
const cert = new crypto.X509Certificate(fs.readFileSync(path.join(dir, 'cert.pem')))
const print = `sha256/${crypto.createHash('sha256').update(cert.raw).digest('base64')}`
app.on('session-created', s =>
  s.setCertificateVerifyProc((r, cb) => cb(r.hostname === 'op.test' && r.certificate.fingerprint === print ? 0 : -3)),
)
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
const ok = (value: unknown): BrowserLinesAnswer => ({ kind: 'ok', value })
const len = (v: unknown) => (v === undefined ? 0 : JSON.stringify(v).length)

interface Step {
  prompt: string
  systemChars: number
  materialChars: number
  text: number
  elements: number
  elementCount: number
  history: number
  given: number
  imageBytes: number
  imageSize: string
  ms: number
  did: string
  retry: boolean
  prefaced: boolean
  refused: number
  usage?: { in: number; cacheRead: number; cacheWrite: number; out: number; usd: number; apiMs: number }
  material?: unknown
  answer?: string
}
type Material = {
  page: { text: { outside: string }; elements: Array<{ ref: number; role: string; name: { outside: string } }> }
  history: Array<{ outcome?: string }>
  retry?: string
  task?: unknown
  person?: unknown
  steps?: unknown
  plan?: unknown
  frames?: unknown
  items?: unknown
  files?: unknown
  request?: unknown
}

function operatorFor(task: Task, steps: Step[]): PreviewOperator {
  const model = AGENTS['claude-code'].tasks.browserOperator as string
  let at = 0,
    tail = false
  const scripted = (m: Material, prompt: string): string => {
    if (prompt === 'work-preview') return JSON.stringify({ do: 'plan', summary: task.label, affects: 'なし', values: [], unread: [] })
    if (tail)
      return JSON.stringify(
        m.page.text.outside.includes('受け付けました')
          ? { do: 'done', result: '済み', unread: [] }
          : { do: 'stop', why: 'blocked', unread: [], question: null },
      )
    const s = task.script?.[at++]
    if (!s) return JSON.stringify({ do: 'stop', why: 'blocked', unread: [], ...(prompt === 'work' ? { question: null } : {}) })
    const { name, last, ...rest } = s
    if (last) tail = true
    if (rest.do === 'done') return JSON.stringify({ ...rest, result: m.page.text.outside.slice(0, 1500), unread: [] })
    if (rest.do === 'stop') return JSON.stringify({ ...rest, unread: [], question: null })
    if (name === undefined) return JSON.stringify(rest)
    return JSON.stringify({ ...rest, ref: m.page.elements.filter(e => e.name.outside === name).at(-1)?.ref ?? -1 })
  }
  return {
    model,
    async resolve(cliPath, env) {
      return MODE === 'ai'
        ? resolveClaudeBrowserOperatorCli(cliPath, AGENTS['claude-code'].browserOperatorCli?.min ?? '', env)
        : { ok: true, cli: { path: '/bin/true', pathDirs: [] } }
    },
    async step(job) {
      const m = job.material as Material
      const prompt = job.prompt as 'work' | 'work-preview' | 'browse'
      const started = Date.now()
      let usage: Step['usage']
      let failed = ''
      const r =
        MODE === 'ai'
          ? await runClaudeBrowserOperatorStep(job, (start => {
              const child = startHostProcess(start)
              let buf = ''
              child.stdout.on('data', (c: Buffer) => {
                buf += c.toString('utf8')
                for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
                  const line = buf.slice(0, i)
                  buf = buf.slice(i + 1)
                  try {
                    const v = JSON.parse(line) as {
                      type?: string
                      usage?: Record<string, number>
                      total_cost_usd?: number
                      duration_api_ms?: number
                    }
                    if (v.type === 'result')
                      usage = {
                        in: v.usage?.input_tokens ?? 0,
                        cacheRead: v.usage?.cache_read_input_tokens ?? 0,
                        cacheWrite: v.usage?.cache_creation_input_tokens ?? 0,
                        out: v.usage?.output_tokens ?? 0,
                        usd: v.total_cost_usd ?? 0,
                        apiMs: v.duration_api_ms ?? 0,
                      }
                  } catch {
                    /* not a whole line */
                  }
                }
              })
              return child
            }) as typeof startHostProcess)
          : { ok: true as const, text: scripted(m, prompt) }
      if (!r.ok) failed = r.code
      const said = r.ok ? r.text.trim() : ''
      let did = failed ? `failed:${failed}` : 'not-json'
      if (r.ok)
        try {
          did = String((JSON.parse(said.slice(Math.max(0, said.indexOf('{')))) as { do?: unknown }).do)
        } catch {
          /* told as is */
        }
      const { page, history, ...rest } = m
      steps.push({
        prompt,
        systemChars: browserOperatorArgs('m', prompt).at(-1)!.length,
        materialChars: len(m),
        text: len(page.text),
        elements: len(page.elements),
        elementCount: page.elements.length,
        history: len(history),
        given: len(rest),
        imageBytes: job.image?.data.length ?? 0,
        imageSize: `${job.image?.width ?? 0}x${job.image?.height ?? 0}`,
        ms: Date.now() - started,
        did,
        retry: m.retry !== undefined,
        prefaced: r.ok && !said.startsWith('{'),
        refused: history.filter(h => h.outcome === 'refused' || h.outcome === 'failed').length,
        ...(usage ? { usage } : {}),
        ...(KEEP ? { material: m, answer: r.ok ? r.text : failed } : {}),
      })
      return r
    },
  }
}

async function main() {
  const sites = await startSites(dir, port)
  const shell = createBrowserWindowShell({
    // `--shown`: on the screen, behind every window (as the app shows the AI's); otherwise never on the screen at all.
    ...(process.env.METER_SHOWN === '1' ? {} : { show: false }),
    log: { warn: () => {} },
    loginHelpers: browserLoginHelpers([]),
    standInRoot: () => path.join(dir, 'stand-ins'),
  })
  fs.mkdirSync(path.join(dir, 'stand-ins'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'company', '法務'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'company', '法務', '見本契約書.pdf'), `%PDF-METER ${'x'.repeat(2000)}`)
  for (const task of TASKS.filter(t => IDS.length === 0 || IDS.includes(t.id)))
    for (let n = 1; n <= TIMES; n++) {
      sites.reset()
      const win = shell.open({ openedBy: 'ai',
        partition: browserPartition(`u-${task.id}-${n}`, 'company-1', 'op.test'),
        site: { host: 'op.test', level: 'write', assetHosts: [] },
        onClosed: () => {},
      })
      await win.whenLoaded!(new AbortController().signal)
      await (win as unknown as { webContents: WebContents }).webContents.loadURL(`https://op.test${task.start}`)
      await wait(500)
      task.before?.(sites)
      const steps: Step[] = []
      const operator = operatorFor(task, steps)
      const RUN = `bf_${crypto.randomBytes(16).toString('hex')}`,
        PLAN = `sha256:${'f'.repeat(64)}`
      let open = false,
        permits = 0,
        presses = 0,
        approvals = 0
      const api = {
        async runStart() {
          return ok({
            runId: `bo_${crypto.randomBytes(16).toString('hex')}`,
            leaseMs: 120_000,
            budget: task.kind === 'browse' ? 'standard' : open ? 'skill' : 'skill_preview',
          })
        },
        async runContinue() {
          return ok({})
        },
        async runFinish() {
          return ok({})
        },
        async frameEnd() {
          return ok({})
        },
        async frameReport() {
          return ok({})
        },
        async frameStart() {
          return ok({
            runId: RUN,
            state: 'waiting',
            endReason: null,
            host: 'op.test',
            source: 'skill',
            skill: '.claude/skills/meter',
            planHash: PLAN,
            needsApproval: true,
            approval: null,
            createdAt: '',
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            endedAt: null,
            frames: [task.frame],
            writes: [],
            approvalToken: 'a'.repeat(64),
            afterRead: [],
            neverRead: [],
            steps: {
              state: 'sealed',
              hash: `sha256:${crypto
                .createHash('sha256')
                .update(task.steps ?? '', 'utf8')
                .digest('hex')}`,
            },
          })
        },
        async frameApprove() {
          open = true
          return ok({})
        },
        async framePromise() {
          return ok({ made: true })
        },
        async framePromiseAdd() {
          return ok({ added: 1 })
        },
        async framePressRegister() {
          return ok({ press: 3, pressToken: 'e'.repeat(64), expiresAt: new Date(Date.now() + 600_000).toISOString() })
        },
        async framePress(_c: string, _r: string, press: number) {
          return ok({ press, expiresAt: '' })
        },
        async framePermit(_c: string, _r: string, b: { frame: number }) {
          permits++
          return ok({ write: permits, frame: b.frame, permittedAt: new Date().toISOString(), validMs: 5000 })
        },
        async frameGet() {
          return { kind: 'no-answer' } as BrowserLinesAnswer
        },
      }
      const base = {
        aiSwitch: () => true,
        userId: () => 'u-1',
        context: createBrowserContext({ userId: () => 'u-1', aiSwitch: () => true }),
        stopped: () => false,
        window: () => win.browse ?? null,
        registered: () => true,
        api: api as never,
        operator: () => operator,
        cliPath: () => process.env.METER_CLI || '/bin/true',
        parentEnv: () => process.env,
        log: { info() {}, warn() {} },
      }
      const started = Date.now()
      let words = '',
        card = ''
      const asks: string[] = [],
        questions = createOperatorQuestions({ userId: () => 'u-1' }),
        asked: string[] = []
      if (task.kind === 'browse') {
        const b = wireBrowserBrowse(base)
        const r = await b.browse({
          companyId: 'company-1',
          conversationId: null,
          site: 'op.test',
          task: task.task,
          items: task.items ?? [],
          signal: new AbortController().signal,
        })
        words = r.words
        if (r.kind === 'card') card = JSON.stringify(b.card('u-1', 'company-1', r.runId)?.card ?? '')
      } else {
        const works = wireBrowserWork({
          ...base,
          ...(task.reply ? { questions } : {}),
          reader: () => ({
            async read() {
              return { status: 404, body: '' }
            },
            closed: () => false,
          }),
          skillSteps: async () => ({ kind: 'text', text: task.steps ?? '' }),
          attachments: () =>
            createRunAttachments({
              companyRoot: path.join(dir, 'company'),
              tempRoot: path.join(dir, 'stand-ins'),
              readers: async () => [],
            }),
        })
        let over = false
        const working = works
          .work({
            companyId: 'company-1',
            conversationId: task.reply ? 'conv-1' : null,
            companyRoot: path.join(dir, 'company'),
            site: 'op.test',
            task: task.task,
            skill: 'meter',
            items: task.items ?? [],
            said: [],
            values: task.values ?? [],
            files: task.files ?? [],
            signal: new AbortController().signal,
            onCard: () => {},
          })
          .finally(() => {
            over = true
          })
        // The person: ［任せる］ on the plan, the one press before the send; any other question is counted and answered yes.
        while (!over) {
          const c = works.card('company-1', RUN)
          if (c?.ok && c.view.phase === 'ready' && c.view.contentHash) {
            approvals++
            await works.approve('company-1', RUN, PLAN)
          }
          const p = c?.ok ? c.view.press : undefined
          if (p) {
            presses++
            await works.press('company-1', RUN, p.seq, true)
          }
          if (c?.ok && c.view.ask) {
            asks.push(`${c.view.ask.address} ${c.view.ask.does}`)
            works.allow('company-1', RUN, c.view.ask.seq, true)
          }
          const q = questions.shown('company-1', 'conv-1')
          if (q) {
            asked.push(q.question)
            questions.reply('company-1', 'conv-1', q.id, task.reply)
          }
          await wait(50)
        }
        words = (await working).words
        const c = works.card('company-1', RUN)
        if (c?.ok) card = JSON.stringify(c.view)
      }
      await wait(300)
      const seen = task.kind === 'browse' ? card : words
      fs.appendFileSync(
        OUT,
        `${JSON.stringify({ at: new Date().toISOString(), mode: MODE, model: operator.model, task: task.id, label: task.label, n, ok: task.ok(sites, seen), ms: Date.now() - started, words, approvals, presses, asks: asks.length, questions: asked, writes: sites.writes.length, steps, ...(KEEP ? { card, got: sites.writes } : {}) })}\n`,
      )
      win.close()
      await wait(200)
    }
  sites.close()
}
app.on('window-all-closed', () => {})
void app
  .whenReady()
  .then(main)
  .then(
    () => app.exit(0),
    e => {
      fs.appendFileSync(OUT, `${JSON.stringify({ error: e instanceof Error ? e.stack : String(e) })}\n`)
      app.exit(1)
    },
  )
