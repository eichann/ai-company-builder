/**
 * Google Drive through the Google connection (`.claude/rules/google-drive.md`).
 * The Google connector's own routes (stage 3 moves them into its plugin as a
 * whole): rules in services/google-drive.ts, shapes in shared/types/google-drive.ts.
 *
 * The member's app (session), mounted at /api/companies/:companyId:
 *   POST   /me/google/drive/picker                  { mode }  released apps' Picker window: fails closed (update the app)
 *   POST   /me/google/drive/pick-tickets            { mode, fileIds?, purpose? }  a one-time pick ticket for the page in the browser
 *   GET    /me/google/drive/pick-tickets/:ticketId  the member's own ticket: waiting (saving), or its result until acknowledged
 *   DELETE /me/google/drive/pick-tickets/:ticketId  the app read the result (acknowledged) or stopped waiting
 *   POST   /me/google/drive/picks                   { mode, ids }  fails closed: update the app (picks come only through a ticket)
 *   GET  /me/google/drive/files                   the member's own picked / put files, with names (「つなぐ」's list)
 *   POST   /me/google/drive/overwrite-confirmations/:id  { action: confirm | decline }  the member's press on the card that
 *                                                  asks before the AI's text replaces a Google document someone else edited,
 *                                                  or before a put where others see it (`trust`: 「このフォルダはもう聞かない」)
 *   GET    /me/google/drive/trusted-folders         the member's own 「このフォルダはもう聞かない」 folders
 *   DELETE /me/google/drive/trusted-folders/:folderId  asks again before every put there
 *   POST   /me/google/drive/attach-copy             { fileId }  a copy of the member's own picked file (or own put) for a
 *                                                  browser write they press for; a Google document as a PDF (session only)
 *   GET    /me/google/drive/view/:fileId           one range of a video the member picked to view (google-drive.md
 *                                                  "Streaming a picked video"): session only, Range in, the bytes streamed out
 *
 * The member's AI (record token), mounted at /api/records-ai/google/drive:
 *   GET  /status            whether the Drive tools work now, the member's live picks
 *   POST /read              { fileId } a picked file or an own put, as outside text (or a PDF's bytes); never a run's token (read)
 *   POST /put               a PDF / HTML into a picked folder, or HTML / Markdown as a Google document, or a new
 *                           revision of a file an earlier put made (`updateFileId`); Idempotency-Key in a run (S10b) (act);
 *                           with `recordId`, the new file is then linked to that record (never failing the put).
 *                           A scheduled job's run: only into the folder its responsible person chose (jobs.md)
 *   GET  /puts/:putId       the member's own put (an unknown one is looked up again)          (read)
 *   There is no route that gives the AI a Google token or picks for the person.
 *
 * Public, mounted at /api/google-picker (the member's own browser; the pick ticket is the proof):
 *   GET  /                  the Picker page (static; the ticket is in the URL fragment)
 *   POST /config            { ticket } the Picker's token (drive.file only), API key, app id — once per ticket
 *   POST /result            { ticket, action, mode?, ids? } the picked Drive ids (kept as /picks keeps them) or a cancel
 */
import { createHash } from 'crypto'
import { Hono } from 'hono'
import type { Context } from 'hono'
import { services } from '../composition'
import { logError, logCode, logWarn } from '../lib/error-log'
import type { DrivePutAnswer } from '../../shared/types/google-drive'
import type { Member } from '../services/access'
import { NOT_IN_STEP } from '../services/not-in-step'
import type { RecordTokenHolder } from '../services/record-ai-tokens'
import type { ActorInput } from '../services/record-engine/types'
import type { DriveJobScope } from '../services/google-drive'
import { aiActor, holderAgain, keyedWrite, noteEffect } from './record-ai-auth'
import { answerNoStore, refusal } from './respond'
import { aiActs, aiReads, companyMember, publicRoute, serviceBody, sessionMemberNow, stillStanding } from './guards'

const { googleDrive, googleDriveView, recordEngine, jobRuns } = services

// ---- the member's app (session) ----

export const googleDriveRoute = new Hono()

googleDriveRoute.post('/me/google/drive/picker', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await googleDrive.pickerSession(member, c.var.body))
})

googleDriveRoute.post('/me/google/drive/pick-tickets', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await googleDrive.startPick(member, c.var.body))
})

googleDriveRoute.get('/me/google/drive/pick-tickets/:ticketId', companyMember, (c) => {
  const member = c.var.member
  return answerNoStore(c, googleDrive.pickState(member, c.req.param('ticketId')))
})

googleDriveRoute.delete('/me/google/drive/pick-tickets/:ticketId', companyMember, (c) => {
  const member = c.var.member
  return answerNoStore(c, googleDrive.cancelPick(member, c.req.param('ticketId')))
})

// Fails closed (google-drive.md "Viewing a video"): a pick is made only through a ticket's Picker press.
googleDriveRoute.post('/me/google/drive/picks', companyMember, serviceBody, (c) => {
  const member = c.var.member
  return answerNoStore(c, googleDrive.savePicks(member, c.var.body))
})

googleDriveRoute.get('/me/google/drive/files', companyMember, async (c) => {
  const member = c.var.member
  return answerNoStore(c, await googleDrive.ownFiles(member))
})

// A copy for a browser write's file (design 「ブラウザの添付」 12-23): the member's app only (never a record token); the
// app's request going away stops the call to Google.
googleDriveRoute.post('/me/google/drive/attach-copy', companyMember, serviceBody, async (c) => {
  return answerNoStore(c, await googleDrive.attachCopy(c.var.member, c.var.body, c.req.raw.signal))
})

// 「このフォルダはもう聞かない」 (google-drive.md "Asking before a put"): the member's own list, and taking one away.
// A copy for a browser write's file (design 「ブラウザの添付」 12-23): the member's app only (never a record token).
googleDriveRoute.post('/me/google/drive/attach-copy', companyMember, serviceBody, async (c) => {
  return answerNoStore(c, await googleDrive.attachCopy(c.var.member, c.var.body))
})
googleDriveRoute.get('/me/google/drive/trusted-folders', companyMember, (c) => answerNoStore(c, googleDrive.trustedFolders(c.var.member)))
googleDriveRoute.delete('/me/google/drive/trusted-folders/:folderId', companyMember, (c) => answerNoStore(c, googleDrive.untrustFolder(c.var.member, c.req.param('folderId'))))

/**
 * A range of a picked Drive video for the member's own player (google-drive.md "Streaming a picked video"): the session
 * only — no record token, AI token or broker token reaches it (`companyMember`). The service checks the view pick, the
 * caps and Google; every refusal is a fixed sentence and code, never the file's name. The viewer's request signal goes
 * to the call to Google, so a closed player stops it. Nothing of the file is logged (`:fileId` is not in the request
 * log's OPAQUE_PARAMS).
 */
googleDriveRoute.get('/me/google/drive/view/:fileId', companyMember, async (c) => {
  const member = c.var.member
  const answer = await googleDriveView.open(member, c.req.param('fileId'), c.req.header('range'), c.req.raw.signal)
  if (answer.kind === 'stream') return new Response(answer.body, { status: answer.status, headers: answer.headers })
  c.header('Cache-Control', 'no-store')
  c.header('X-Content-Type-Options', 'nosniff')
  if (answer.kind === 'unsatisfiable') {
    if (answer.size !== null) c.header('Content-Range', `bytes */${answer.size}`)
    return c.json(answer.refusal.body, 416)
  }
  return refusal(c, answer.refusal)
})

/**
 * 「上書きする」 / 「やめる」 on the card (google-drive.md "Continuing a document people edited"): a person's press, with
 * the session only — no record token reaches it. A written update makes the consultation's やること's link follow the
 * new revision (as a put does), as the member on the AI's proposal; a refusal there never fails the write (`notLinked`).
 */
googleDriveRoute.post('/me/google/drive/overwrite-confirmations/:confirmationId', companyMember, serviceBody, async (c) => {
  const member = c.var.member
  const r = await googleDrive.decideOverwrite(member, c.req.param('confirmationId'), c.var.body, () => stillStanding(c))
  if (!r.ok) return answerNoStore(c, r)
  const { recordId, conversationId, ...decision } = r.value
  if (decision.state === 'written' && typeof recordId === 'string') {
    // As the AI of that consultation (it named the record): every record check an AI's link meets applies. A refusal
    // there is said on the card (`notLinked`), never only a log line.
    // The write was awaited: linked as the member is now (the session and the membership read again).
    const linked = linkPutToRecord(await sessionMemberNow(c, member), { kind: 'ai', conversationId: conversationId ?? null, runId: null }, recordId, { drivePut: decision.drivePut, existing: false })
    if (linked !== null && linked !== true) return answerNoStore(c, { ok: true, value: { ...decision, notLinked: { recordId, code: linked.code } } })
  }
  return answerNoStore(c, { ok: true, value: decision })
})

// ---- the member's AI (record token) ----

export const googleDriveAiRoute = new Hono()

/**
 * A token bound to an execution run reaches these routes only as a scheduled job's run with a deliverable place
 * (the record-token guard's route ceiling, `jobRunRouteAllowed`): its folder, asked again at every call (the run
 * still holds its occurrence, the job still runnable as pinned). `undefined`: no run (a consultation's token).
 */
function jobScope(c: Context, h: RecordTokenHolder): DriveJobScope | undefined | Response {
  if (!h.run) return undefined
  const runId = h.run.id
  const place = jobRuns.deliveryPlace(h.member, runId)
  if (!place || place.connector !== 'google' || place.kind !== 'drive_folder' || typeof place.ref !== 'string') {
    return c.json({ error: NOT_IN_STEP.error, code: NOT_IN_STEP.code }, 403)
  }
  return { folderId: place.ref, sameJob: other => jobRuns.sameJob(h.member, runId, other) }
}

googleDriveAiRoute.get('/status', aiReads, async (c) => {
  const h = c.var.holder
  const scope = jobScope(c, h)
  if (scope instanceof Response) return scope
  // `fileId`: one file's latest put, whatever its age (the app's check before an overwrite); `putsBefore`: the next page.
  return answerNoStore(c, await googleDrive.aiStatus(h.member, scope, { fileId: c.req.query('fileId'), putsBefore: c.req.query('putsBefore') }))
})

googleDriveAiRoute.post('/read', aiReads, serviceBody, async (c) => {
  const h = c.var.holder
  // Reading is a consultation's (google-drive.md "The AI's routes"): no token bound to a run reads — a scheduled job's,
  // a business plugin's step, a built-in step's (also from an app too old to be route-scoped). The apps' allowlists
  // already hide drive_read from unattended runs; this is the server's own refusal.
  if (h.run) return c.json({ error: NOT_IN_STEP.error, code: NOT_IN_STEP.code }, 403)
  return answerNoStore(c, await googleDrive.read(h.member, c.var.body, h.conversationId))
})

googleDriveAiRoute.post('/put', aiActs, serviceBody, async (c) => {
  const h = c.var.holder
  const body = c.var.body
  const scope = jobScope(c, h)
  if (scope instanceof Response) return scope
  return keyedWrite(c, h, 'drive-put', body, async (now) => {
    const actor = aiActor(c, now)
    const put = await googleDrive.put(now.member, { kind: 'ai', conversationId: actor.conversationId, runId: actor.runId, runGeneration: actor.runGeneration, held: actor.held }, body, scope)
    noteEffect(c, put)
    if (!put.ok) return answerNoStore(c, put)
    // A job's run links its puts to the やること its finish makes (jobs.md), never to a record its body names.
    const recordId = scope ? undefined : (body as { recordId?: unknown } | null)?.recordId
    // The upload was awaited: linked for the token's member as they are now (`holderAgain`, the one re-read), else not.
    const after = holderAgain(c, now)
    const linked = typeof recordId === 'string' ? linkPutToRecord(after instanceof Response ? null : after.member, actor, recordId, put.value) : null
    // Linked, or done in Drive but not linked (said plainly: the member can link it from the card), or nothing to say.
    const value = linked === null ? put.value
      : linked === true ? { ...put.value, linkedTo: { recordId: recordId as string } }
        : { ...put.value, notLinked: { recordId: recordId as string, code: linked.code } }
    return answerNoStore(c, { ok: true, value })
  })
})

/**
 * The file a put just made, linked to the consultation's record (google-drive.md "Linked to a
 * record"): only a new put (a replay links nothing), only once it is done in Drive, with the facts
 * of the member's own receipt (never a body's file id), through every record check of the engine.
 * Anything refused or thrown is logged with its code only; the put stays done and is answered with `notLinked`
 * (owner FB 2026-11-14: never only a log line — the AI tells the member, who can link it from the card).
 * null: nothing to say (a replay, not done, already linked).
 */
function linkPutToRecord(member: Member | null, actor: ActorInput, recordId: string, put: DrivePutAnswer): true | { code: string } | null {
  if (put.existing || put.drivePut.state !== 'done') return null
  // `member`: read again after the upload's await by the caller (null: the credential or the membership is gone).
  if (!member) return { code: 'UNAUTHORIZED' }
  try {
    const file = googleDrive.putLinkable(member, put.drivePut.id)
    if (!file) return { code: 'NOT_LINKABLE' }
    const r = recordEngine.linkDrivePut(member, actor, recordId, file)
    if (!r.ok) {
      const code = typeof r.body.code === 'string' && /^[A-Z_]{1,60}$/.test(r.body.code) ? r.body.code : r.kind.toUpperCase().replace(/[^A-Z_]/g, '_')
      logWarn('google-drive', 'the put\'s file was not linked to the record', { code: logCode(code) })
      return { code }
    }
    return r.value.changed ? true : null
  } catch (error) {
    logError('google-drive', 'linking the put\'s file to the record failed', error)
    return { code: 'LINK_FAILED' }
  }
}

googleDriveAiRoute.get('/puts/:putId', aiReads, async (c) => {
  const h = c.var.holder
  const scope = jobScope(c, h)
  if (scope instanceof Response) return scope
  return answerNoStore(c, await googleDrive.putState(h.member, c.req.param('putId'), scope))
})

// ---- the Picker page (public, static) and its two calls (the pick ticket is the proof) ----

/**
 * The page the app opens in the member's **own browser** (google-drive.md "Picker and its token"):
 * Google Picker needs a browser signed in to Google, and Google blocks signing in inside an embedded
 * browser, so it is not shown in a window of the app. The page holds no secret: it reads the one-time
 * pick ticket from the URL fragment (`#t=`; never sent to a server, a Referer or a log) and removes it
 * from the address, asks `config` for the token, the API key and the app id (once per ticket), runs
 * Google Picker, and posts only the picked ids — or a cancel, also when the page is closed — to `result`.
 * With `fileIds` (a Drive link the member pasted on a task card) the view shows just those files
 * (`DocsView.setFileIds`, which Google says not to combine with `setEnableDrives`); the member still
 * presses 「選択」 — that is the pick. A view pick (`purpose: 'view'`, one video a document asks for) shows just that file,
 * only the video types, and lets only a video be selected (`setSelectableMimeTypes`), under ACB's own title. Served from the server so the Picker's origin is the one the admin
 * allows on the API key (`<origin>/*`: with this Referrer-Policy Google sees the origin only).
 */
const PICKER_SCRIPT = `(function () {
  var msg = document.getElementById('msg')
  var say = function (t) { msg.textContent = t }
  var m = String(window.location.hash || '').match(/^#t=([0-9a-f]{64})$/)
  try { window.history.replaceState(null, '', window.location.pathname) } catch (e) { /* keep going */ }
  if (!m) { say('この画面は、アプリで「Google Drive から選ぶ」を始めたときに開きます。アプリに戻ってください。'); return }
  var ticket = m[1]
  var base = window.location.pathname.replace(/\\/+$/, '')
  var post = function (path, body, keepalive) {
    return window.fetch(base + path, {
      method: 'POST', credentials: 'omit', cache: 'no-store', keepalive: !!keepalive,
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    }).then(function (r) { return r.json().catch(function () { return {} }).then(function (j) { return { ok: r.ok, j: j } }) })
  }
  var problem = function (a, fallback) { return a && a.j && typeof a.j.error === 'string' ? a.j.error : fallback }
  var LOST = 'アプリに伝えられませんでした。アプリに戻って、もう一度お試しください。'
  var BACK_TO_APP = 'アプリに戻ってください。（このタブは閉じてかまいません）'
  var finished = false
  // keepalive: the answer still reaches the server when the tab is closed right after 「選択」.
  var finish = function (body, done) {
    if (finished) return
    finished = true
    say('アプリに伝えています…')
    var giveUp = function () { if (body.action !== 'cancel') post('/result', { ticket: ticket, action: 'cancel' }, true).then(null, function () {}); say(LOST) }
    var send = function (again) {
      post('/result', body, true).then(function (a) {
        // The server's own sentence when it has one (how many were not usable and why, a folder seen outside).
        if (a.ok) say(a.j && a.j.data && typeof a.j.data.message === 'string' ? a.j.data.message + BACK : done)
        // The first try may have reached the server: a retry told the ticket is used says nothing alarming.
        else if (!again && a.j && a.j.code === 'PICK_TICKET_GONE') say(BACK_TO_APP)
        else if (a.j && typeof a.j.error === 'string') say(a.j.error)
        else if (again) send(false)
        else giveUp()
      }, function () { if (again) send(false); else giveUp() })
    }
    send(true)
  }
  window.addEventListener('pagehide', function () {
    if (finished) return
    finished = true
    try { post('/result', { ticket: ticket, action: 'cancel' }, true) } catch (e) { /* the page is going */ }
  })
  var BACK = '（このタブは閉じてかまいません）'
  var AI_ASKED = 'AI が、このファイルを選ぶよう求めています。中身に覚えがなければ選ばないでください。'
  // A view pick (google-drive.md "Viewing a video"): ACB's own words, never the document's.
  var VIEW_ASKED = '資料が、この動画を選ぶよう求めています。動画のときだけ［選択］を押してください。'
  post('/config', { ticket: ticket }).then(function (a) {
    var cfg = a.ok && a.j && a.j.data
    if (!cfg) { finished = true; say(problem(a, 'Google Drive のファイル選びを始められませんでした。アプリに戻ってください。')); return }
    var s = document.createElement('script')
    s.src = cfg.scriptOrigin + '/js/api.js'
    s.onerror = function () { finish({ ticket: ticket, action: 'cancel' }, 'Google の画面を読み込めませんでした。アプリに戻ってください。' + BACK) }
    s.onload = function () {
      window.gapi.load('picker', { callback: function () {
        var P = window.google.picker
        var folder = cfg.mode === 'folder'
        var viewing = !folder && cfg.purpose === 'view'
        // Linking offers every type (no MIME filter); reading, the types the AI reads.
        var mimes = folder ? 'application/vnd.google-apps.folder' : (Array.isArray(cfg.mimeTypes) ? cfg.mimeTypes.join(',') : '')
        var typed = function (v) { return mimes ? v.setMimeTypes(mimes) : v }
        // One view per place, each with only the calls that go together (setParent, setEnableDrives and setOwnedByMe
        // are never combined on one view); the first is the tab the Picker opens on.
        function place(label) {
          var v = typed(new P.DocsView(folder ? P.ViewId.FOLDERS : P.ViewId.DOCS)).setIncludeFolders(true)
          if (folder) v = v.setSelectFolderEnabled(true)
          if (typeof v.setLabel === 'function') v = v.setLabel(label)
          return v
        }
        var views = []
        var only = cfg.mode === 'files' && Array.isArray(cfg.fileIds) ? cfg.fileIds.filter(function (id) { return typeof id === 'string' && /^[A-Za-z0-9_-]{10,200}$/.test(id) }).slice(0, 10) : []
        // A view pick shows only the one video it was made for, or nothing at all (never the whole Drive).
        if (viewing && only.length !== 1) { finish({ ticket: ticket, action: 'cancel' }, 'Google Drive から選ぶ画面を開けませんでした。アプリに戻ってください。' + BACK); return }
        if (only.length > 0) {
          // A pasted link: just those files (Google: setFileIds is not combined with setEnableDrives).
          var picked = typed(new P.DocsView(P.ViewId.DOCS))
          if (picked.setFileIds) picked.setFileIds(only.join(','))
          views.push(picked)
        } else {
          var mine = place('マイドライブ')
          if (typeof mine.setParent === 'function') mine = mine.setParent('root')
          views.push(mine)
          var drives = place('共有ドライブ')
          if (typeof drives.setEnableDrives === 'function') drives = drives.setEnableDrives(true)
          views.push(drives)
          var withMe = place('共有アイテム')
          if (typeof withMe.setOwnedByMe === 'function') { withMe = withMe.setOwnedByMe(false); views.push(withMe) }
        }
        // The AI narrowed the chooser to files it named (drive_pick_files' fileIds): the person decides, warned plainly
        // (an id may come from text the AI read — review of #690).
        var aiAsked = !folder && cfg.purpose !== 'link' && only.length > 0
        var b = new P.PickerBuilder()
        views.forEach(function (v) { b = b.addView(v) })
        b = b.setOAuthToken(cfg.accessToken).setDeveloperKey(cfg.apiKey).setAppId(cfg.appId)
          .setOrigin(window.location.origin).setLocale('ja').setTitle(folder ? '置き場所のフォルダを選んでください' : viewing ? VIEW_ASKED : cfg.purpose === 'link' ? 'つなぐファイルを選んでください' : aiAsked ? AI_ASKED : 'AI に読ませるファイルを選んでください')
          .setCallback(function (data) {
            if (data.action === P.Action.PICKED) {
              var ids = (data.docs || []).map(function (d) { return d && d.id }).filter(function (id) { return typeof id === 'string' && /^[A-Za-z0-9_-]{10,200}$/.test(id) && (!viewing || id === only[0]) }).slice(0, cfg.maxItems)
              if (ids.length === 0) finish({ ticket: ticket, action: 'cancel' }, '選べるものがありませんでした。アプリに戻ってください。' + BACK)
              else finish({ ticket: ticket, mode: cfg.mode, action: 'picked', ids: ids }, '選びました。アプリに戻ってください。' + BACK)
            } else if (data.action === P.Action.CANCEL) {
              finish({ ticket: ticket, action: 'cancel' }, '選ぶのをやめました。アプリに戻ってください。' + BACK)
            }
          })
        if (cfg.mode === 'files' && !viewing) b = b.enableFeature(P.Feature.MULTISELECT_ENABLED).setMaxItems(cfg.maxItems)
        // Only a video can be selected (Google's PickerBuilder.setSelectableMimeTypes), on top of the view's own filter.
        if (viewing && Array.isArray(cfg.mimeTypes) && cfg.mimeTypes.length > 0 && typeof b.setSelectableMimeTypes === 'function') b = b.setSelectableMimeTypes(cfg.mimeTypes.join(','))
        if (typeof cfg.account === 'string' && typeof b.setAuthUser === 'function') b = b.setAuthUser(cfg.account)
        b.build().setVisible(true)
        cfg.accessToken = ''
        say((viewing ? VIEW_ASKED + ' ' : aiAsked ? AI_ASKED + ' ' : '') + (typeof cfg.account === 'string' ? 'Google アカウント「' + cfg.account + '」で選んでください（ブラウザで別のアカウントになっているときは、このアカウントに切り替えてください）。' : ''))
      }, onerror: function () { finish({ ticket: ticket, action: 'cancel' }, 'Google の画面を読み込めませんでした。アプリに戻ってください。' + BACK) } })
    }
    document.head.appendChild(s)
  }, function () { finished = true; say('サーバーに接続できませんでした。アプリに戻ってください。') })
})()`

const PICKER_SCRIPT_HASH = createHash('sha256').update(PICKER_SCRIPT).digest('base64')

function pickerPage(): string {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Google Drive から選ぶ</title><style>body{font-family:system-ui,sans-serif;margin:0;padding:24px;color:#333;background:#fff}</style></head>
<body><p id="msg">Google Drive を開いています…</p><script>${PICKER_SCRIPT}</script></body></html>`
}

/** The page's own answers: never cached, never sent on as a Referer beyond the origin. */
function pickerHeaders(c: Context) {
  c.header('Cache-Control', 'no-store')
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin')
  c.header('X-Content-Type-Options', 'nosniff')
}

export const googlePickerPageRoute = new Hono()

googlePickerPageRoute.get('/', publicRoute('a static page holding no secret; the pick ticket reaches it only in the URL fragment, from the member\'s app'), (c) => {
  const extra = googleDrive.pickerScriptOrigin === 'https://apis.google.com' ? '' : ` ${googleDrive.pickerScriptOrigin}`
  pickerHeaders(c)
  c.header('Content-Security-Policy', [
    "default-src 'none'",
    `script-src 'sha256-${PICKER_SCRIPT_HASH}' https://apis.google.com https://www.gstatic.com https://*.google.com${extra}`,
    `style-src 'unsafe-inline' https://*.gstatic.com https://fonts.googleapis.com https://*.google.com${extra}`,
    'img-src https: data:',
    'font-src https://fonts.gstatic.com',
    `frame-src https://docs.google.com https://drive.google.com https://*.google.com${extra}`,
    `connect-src 'self' https://*.googleapis.com https://*.google.com${extra}`,
    "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join('; '))
  return c.html(pickerPage())
})

/** The Picker's config, once per pick ticket (the ticket is the proof; it holds the company and the member). */
googlePickerPageRoute.post('/config', publicRoute('the one-time pick ticket the member\'s app asked for with its session is the proof (found by its sha256; once; 10 minutes)'), serviceBody, async (c) => {
  pickerHeaders(c)
  return answerNoStore(c, await googleDrive.pageConfig(c.var.body))
})

/** The person's choice (Drive ids only) or a cancel, once per pick ticket; each id checked with Google before it is kept. */
googlePickerPageRoute.post('/result', publicRoute('the one-time pick ticket is the proof; only Drive ids, checked with Google for the ticket\'s member'), serviceBody, async (c) => {
  pickerHeaders(c)
  return answerNoStore(c, await googleDrive.pageResult(c.var.body))
})
