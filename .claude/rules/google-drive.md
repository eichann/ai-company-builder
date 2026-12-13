---
paths:
  - "shared/core/google-drive.ts"
  - "shared/types/google-drive.ts"
  - "server/src/services/google-drive.ts"
  - "server/src/routes/google-drive.ts"
  - "server/src/routes/record-ai-auth.ts"
  - "server/src/ports/google-drive.ts"
  - "server/src/adapters/sqlite/google-drive.ts"
  - "server/tests/integration/google-drive.test.ts"
  - "server/tests/unit/google-drive-core.test.ts"
  - "client/electron/features/google/drive.ts"
  - "client/tests/google-drive-tools.test.ts"
  - "server/tests/integration/google-drive-continue.test.ts"
  - "client/shared/drive-overwrite.ts"
  - "client/src/features/chat/components/DriveOverwriteCard.tsx"
  - "client/tests/drive-overwrite.test.ts"
  - "server/tests/integration/google-drive-view.test.ts"
  - "server/src/services/google-drive-view.ts"
  - "server/tests/integration/google-drive-stream.test.ts"
  - "model/drive-view/**"
---

# Google Drive through the Google connection (feature `drive`, `drive.file`)

The first sales experience: 「○○社の提案書を作って」 in a consultation → the company's skill
reads the Gemini minutes (ACB's minutes tools), past proposals / notes the member picks in Drive,
makes the proposal as HTML + PDF locally, and ACB puts it into the Drive folder the member chose.
Owner decisions 2026-11-01: output stays HTML / PDF (no Slides generation) — 2026-11-11: HTML / Markdown may
also become a **Google document**, and a file ACB made may be **overwritten as a new revision** ("Google documents
and overwriting") — 2026-11-12: Markdown and plain text may also be put **as they are** (`.md` / `.txt`, "Markdown and
text as they are"); a scheduled job may put into one folder its responsible person picked (`jobs.md` "A deliverable
place outside"); Drive belongs to the
Google **connector** (connection only) — never a core role, no core 「file storage」 role;
least privilege: **`drive.file` + Google Picker only, never `drive` / `drive.readonly`**;
per-member grant; the AI never sees a token; every call through the one Google client
(`google-connector.md`: operator stop, company Google off, vault, grant, scope).

## Where it lives (the stage-3 move into the connector plugin stays mechanical)

Everything is in the Google connector's files: `shared/core/google-drive.ts` (rules),
`shared/types/google-drive.ts` (contract), server `services/google-drive.ts`,
`routes/google-drive.ts`, `ports|adapters/sqlite/google-drive.ts` (behind the company handle
`googleDrive`), app `client/electron/features/google/drive.ts` (the Picker opens in the
member's browser through the shell's `openExternal`). The core only gives seams: `routes/record-ai-auth.ts` (record-token auth + S10b's `keyedWrite`, shared with
`records-ai.ts`), the tool providers (`client/electron/records/tool-providers.ts`: a connector's tools on `acb_records`, merged by `createRecordTools`), the
shell's `openExternal`, and `drive-put` in S10b's `outcomeOf` / `replayReadPath`.

## Scopes

Feature `drive` = `drive.file` (`GOOGLE_FEATURE_SCOPES`); offered by the company only once the
Picker is registered, then asked with the other features in 「仕事の道具をつなぐ」's one consent, or
**when first used**: the first
`drive_pick_*` opens 「Google で許可」 in the system browser with `features: ['drive']` (the
already-granted features are added by the server) and waits ≤ 5 minutes for the grant (owner FB 2026-11-14: signing in
first took longer than 2; a wait that ends says 「まだ確かめられていません…押してから、もう一度」, never that the member did not
press it). The member's own switch 「Drive で選んだものを読む・置く」 is in 設定 →「Google」 (`google:setDrive`, `member-oauth.md`);
while it is off the card's button is off with 「…「設定」→「Google」でオンにすると使えます。」 (`driveLinkView`) and the server's
`GOOGLE_FEATURE_OFF` names that switch.
`GOOGLE_NEVER_SCOPES` lists what ACB never asks or stores (`drive`, `drive.readonly`, …; test).

## Picker and its token (the one Google token handed out to a browser)

**What real Google showed (production, 2026-11-12):** Google Picker needs a browser that is
**signed in to Google**. In the app's own Electron window (an empty session partition) Google showed
「Google アカウントにログイン / このコンテンツにアクセスするにはログインする必要があります」, and its
［ログイン］ opens a popup — which the window denied — and Google blocks signing in inside embedded
browsers (Electron / CEF) anyway. So the Picker is **not usable inside Electron**: it opens in the
member's **system browser** (already signed in), like 「Google で許可」, with a one-time pick ticket.
Also learned: the page's `Referrer-Policy` (`strict-origin-when-cross-origin`) lets Google see only
the origin, so the API key's website restriction must allow `<origin>/*` (the page's full address
never matches).

- Admin 「つなぎ先」→「Google」→「Google Drive のファイル選び」: API key (password field; stored
  as is — Picker's developer key is sent to the page by design; answers show its last 4) and
  the Cloud project number (`appId`), `PUT /google/picker { apiKey?, appId }` (owner/admin;
  `appId: null` removes both). The page shows **`<origin>/*`** with 「コピー」 to add to the key's
  website restriction (`drivePickerReferrerPattern(view.picker.pageUrl)`, test
  `admin/tests/integrations.test.tsx`), and says the choosing screen opens in the member's browser. The
  admin also enables Google Picker API + Drive API and adds `drive.file` to the OAuth consent screen.
- **The pick ticket** (`google_drive_pick_tickets`, behind the handle's `googleDrive`): `POST
  /me/google/drive/pick-tickets { mode, fileIds? }` (**session only**): operator stop → Picker
  registered (409 `DRIVE_PICKER_NOT_CONFIGURED`) → the member's grant active with `drive.file` (else 409
  `GOOGLE_CONSENT_NEEDED`, `needsGoogleConsent: 'drive'`) and `drive` not turned off (409
  `GOOGLE_FEATURE_OFF`) → Google on (`GOOGLE_STOPPED`) → at most `DRIVE_PICK_TICKETS_OPEN_MAX` (5) open
  tickets of the member (429 `PICK_TICKETS_TOO_MANY`); nothing is asked of Google. Answers `{ ticketId,
  ticket, expiresAt }` once: `ticket` = 64 hex (`ids.newToken`, 256 random bits; `DRIVE_PICK_TICKET_RE`);
  only its **sha256** is stored (unique), with the member, the mode, its maximum (folder 1, files
  `DRIVE_PICK_MAX_FILES`), the preselected `fileIds` (files only, `drivePreselectIds`) and **10 minutes**
  (`DRIVE_PICK_TICKET_TTL_MS`). The public routes find a ticket by its sha256 in the control plane
  (`PickTicketDirectory`, `sqlitePickTicketDirectory`, like a key-broker token; `company-scoped-sql`
  `UNSCOPED`), then read it through that company's handle. A ticket's row (and a result the app has not
  read) is pruned only `DRIVE_PICK_TICKET_KEPT_AFTER_MS` (grace + 5 minutes) after its end, at a start.
- **The app** (`createDrivePicking().pick`, main) opens `drivePickerPageUrl(server, ticket)` =
  `<server>/api/google-picker#t=<ticket>` through the shell's `openExternal` (only that address, built
  in main from a ticket of the right shape: `isDrivePickTicket`), then waits: `GET
  /me/google/drive/pick-tickets/:ticketId` with the session every 2 s (no push channel; each request has
  its own 15 s limit and the AI's stop signal) → `{ state: 'waiting', opened, saving? }`, or `picked` (the
  picks, `refused`) / `cancelled` / `expired` / `failed` (`error`, a fixed sentence). A final state can be
  read again (a lost answer loses nothing) until the app acknowledges it with `DELETE
  /me/google/drive/pick-tickets/:ticketId`. The member's own ticket only (another member's or company's id
  → 404 `PICK_TICKET_NOT_FOUND`). **The server ends the wait**: an open ticket is `expired` at its end; a
  pick still being kept (`saving`) is waited for `DRIVE_PICK_SAVING_GRACE_MS` (2 minutes) more. The app
  stops by itself only when: the AI's turn is stopped (checked before and after every request — a stop
  wins over a `picked` answer that arrived meanwhile), the page never took its config within 2 minutes
  (`opened` false: 「ブラウザで Google Drive から選ぶ画面が開かれませんでした…」), a 401 (log in again), or
  its backstop (10 minutes + the grace + 1 minute) for a silent server; each closes the ticket (`DELETE`,
  best effort). The app never holds the Picker's token; the ticket is never logged and never reaches the
  renderer or the AI.
- **The page** `GET /api/google-picker` (public, static, no secret; strict CSP with the inline script's
  hash, `connect-src 'self'` for its two calls; `no-store`; `Referrer-Policy:
  strict-origin-when-cross-origin`): reads the ticket from the **URL fragment** (never sent to a server,
  in a Referer or a request log) and takes it off the address (`history.replaceState`); `POST
  /api/google-picker/config { ticket }` (public, the ticket is the proof): the company from the ticket,
  the row by its sha256 inside that company only, open and unexpired, **the config handed out once**
  (`claimPickTicketConfig`, atomic) → still a member → operator stop → Picker registered →
  `googleClient.pickerToken`: a **fresh** token from the refresh token with `scope=drive.file` (RFC 6749
  §6 subset — never the cached token, which holds every granted scope); Google's answer must carry
  **exactly** `drive.file` (`isDrivePickerTokenScope`), else 503 `DRIVE_PICKER_SCOPE` and nothing handed
  out. Not cached, not logged (one AI-action-log line `google:drive.picker.token`). A refusal after the
  claim closes the ticket as `failed` with its sentence (the app shows it). **After Google answered, the
  ticket is read again**: closed by the app meanwhile → 410 and the token goes nowhere. Answers the
  token, key, app id, script origin, mode, MIME types, `maxItems`, `fileIds` and `account` (the grant's
  Google email). Any ticket that cannot be used (unknown, expired, used, closed) → the one 410
  `PICK_TICKET_GONE`.
- **The Google account**: the page calls `PickerBuilder.setAuthUser(account)` when Google's Picker has
  it, and says 「Google アカウント「…」で選んでください（…切り替えてください）」 — a browser signed in to
  several accounts may otherwise show another one. Unverified against real Google: that `setAuthUser`
  exists and selects the account (if not, the sentence is what helps).
- `POST /api/google-picker/result { ticket, action: picked | cancel, mode?, ids? }` (public): once per
  ticket. `cancel` (the Picker's 「キャンセル」, or the page closed: `pagehide` sends it with
  `keepalive`) → `cancelled`. `picked` only after the config was handed out, `mode` must be the
  ticket's (400), 1 … the ticket's maximum of `isDriveId` ids (400) → the ticket moves to `saving`
  (atomic) → **checked for the ticket's member** (the one
  `checkPicks`: each id opened with Google, folder / file kind, `refused` counted) → kept only through one
  synchronous compare-and-set `saving → picked` followed by the write (`keepPicks`): a ticket the app
  closed meanwhile keeps nothing and the page gets 410. The body names no member. The page posts the
  result with **`keepalive`** (a tab closed right after 「選択」 still delivers it), tries a failed post once
  more (a retry told `PICK_TICKET_GONE` just says 「アプリに戻ってください。」: the first try may have arrived), then posts a cancel; it then says 「選びました。アプリに戻ってください。（このタブは閉じて
  かまいません）」 / 「選ぶのをやめました。…」 — or the server's own sentence, `message` in `/result`'s answer (owner FB
  2026-11-14): 「選びました。2件は使えませんでした。ゴミ箱に入っている 1件・…。」 (`drivePickRefusedText`), a folder seen outside
  (below), or 「選んだものは使えませんでした。…選び直してください。」 when nothing was kept.
- **What a pick says** (owner FB 2026-11-14, 「選んだのにつながらない」): `checkPicks` counts each refused id by reason
  (`DrivePickRefusal`: `gone` trashed, `no-access` Google would not open it, `type` not a kind the pick keeps, `folder` /
  `shortcut` picked as a file (「フォルダはまだつなげません」), `not-folder`, `cannot-add`); reading a folder's sharing that fails,
  even by throwing, keeps the pick with `sharing: unknown`; the ticket's result keeps `refusedWhy` and the app hears it (`picked.refusedWhy`) — the AI's tool says
  `notUsableWhy`, the card adds the sentence to 「…をつなぎました」 (or says it alone). A folder picked through a ticket is read
  for its sharing right after the pick (`permissions.list` + `driveFolderReachesOutside`, the put's own check): `sharing:
  inside | outside | unknown` on the pick, and the page, the AI (`note`) and a job's 「置き先を選んで受け取る」 say it
  (`driveFolderSharingText(sharing, 'ai' | 'job')`): `outside` — the AI asks the member before each put there ("Asking
  before a put"), a job cannot put there (refused in `main.ts` `choosePlace`); `unknown` — neither can. The put still decides.
- **Why a files pick is made** (`purpose`, owner decision 2026-11-14 「つなぐだけ」): `POST …/pick-tickets { mode: 'files', purpose:
  'link' }` (the card's 「Google Drive のファイルをつなぐ」, `main.ts` `pickDriveFiles`) offers **every file type** (config
  `mimeTypes: []`, the page sets no MIME filter) and keeps any file but a folder or a shortcut (`drivePickableFor`) — Word,
  Excel, an image, a zip; absent / `read` (the AI's `drive_pick_files`) keeps only what `drive_read` reads, as before. Folder
  tickets are always `read` (a folder `link` is read as `read`; a folder `view` is 400); `view` is "Viewing a video" below;
  anything else is 400. Stored in `google_drive_pick_tickets.purpose` (additive,
  `migrateDrivePickTicketPurpose`, default `read`). A link-only file is kept as an ordinary file pick: `drive_read` refuses it
  (`DRIVE_TYPE_UNREADABLE`), `drive_picked` marks it `readable: false`, `linkable` gives it no sha256, so it is never a
  decision material or an attachment (`DRIVE_VERSION_NOT_FIXED`). The Picker's title says what it is for: 「置き場所のフォルダ…」 /
  「つなぐファイル…」 / 「AI に読ませるファイル…」.
- **Accepted residual risk** (owner's safe-side choice): the ticket is not bound to the browser, and the
  first address `…#t=<ticket>` may stay in that browser's history (and its sync) until the page takes it
  off — the ticket is usable only once (the config), only for 10 minutes, and a result is taken only
  after the config; someone who read it from the history after that could at most cancel the pick or
  send Drive ids the member's own `drive.file` token opens, kept as that member's picks.
- **Released apps** (≤ release-20261109, the Electron Picker window): `POST /me/google/drive/picker
  { mode }` **fails closed** — 409 `DRIVE_PICKER_APP_UPDATE_NEEDED` 「Google Drive のファイル選びは、
  新しいアプリで使えます（ブラウザで選ぶ形になりました）。アプリを新しくしてから、もう一度お試しください。」
  (a bad body still 400). Their window could not sign in to Google anyway; no token goes out on it.
  The app's Picker window and `picker-preload.ts` were removed.
- Unverified against real Google (no real accounts in tests): that Google honours the narrowed
  refresh (if not, Drive picking is refused — safe).
- **Tabs** (owner report 2026-11-12: a single `FOLDERS` view with `setEnableDrives(true)` opened under 「共有アイテム」 or a
  flat folder list, not My Drive): the page adds one `DocsView` per place, the first being the tab the Picker opens on —
  「マイドライブ」 (`setParent('root')`), 「共有ドライブ」 (`setEnableDrives(true)`), 「共有アイテム」 (`setOwnedByMe(false)`,
  only when the Picker has it) — each with `setIncludeFolders(true)` and the mode's MIME types (folder mode also
  `setSelectFolderEnabled(true)`), `setLabel` when present. `setParent`, `setEnableDrives` and `setOwnedByMe` are never
  combined on one view; a pasted link stays one view with `setFileIds` alone. Test 「the Picker opens on My Drive…」.
  **Unverified against real Google** until the owner tries it: that `setParent('root')` opens My Drive, that `setLabel`
  names the tabs, and that `setOwnedByMe(false)` shows folders shared with the member in folder mode.
- Staging: the fake Google serves a stand-in Picker at `<practice origin>/js/api.js`, which the page
  loads in the browser as it would Google's (lists the account's Drive files, marks the click as
  picked — `/__picker/*`; `setFileIds` narrows the list); test 「staging's stand-in Picker…」.
- **A pasted / dropped Drive link** (owner decision 2026-11-09): the ticket may carry `fileIds`
  (files mode only) and the config hands them to the page, which calls `DocsView.setFileIds` (Google's
  Picker reference: "Sets the file IDs included in the view", comma-separated; not combined with
  `setEnableDrives`, which it then skips), so the chooser shows just that file and one 「選択」 picks it.
  Only Drive ids get there: the renderer reads them with `driveFileIdsFromText` / `driveFileIdFromLink`
  (`shared/core/google-drive.ts`: `https:` only, no user / password / port, the host exactly
  `drive.google.com` or `docs.google.com`, a file path — Docs / Sheets / Slides / `file/d`, `open?id=`,
  `uc?id=` — never a folder, the id `isDriveId`), main again with `drivePreselectIds`
  (`tasks:linkDriveFiles`' optional 4th argument, `createDrivePicking().pick(…, { fileIds })`), the
  server once more when it makes the ticket, and the page filters once more. A pasted id opens nothing
  by itself (drive.file): nothing is read or linked outside the Picker, and what is linked is what the
  member picked there. Unverified against real Google: that `setFileIds` shows a file not yet granted
  to the app under `drive.file` (Google announced it for that, 2024-11); if not, the member sees an
  empty chooser and cancels.

## Picks (`google_drive_picks`)

`GET /me/google/drive/files` (session): the member's **own** live file picks and the files their
puts made (done), with names, newest first, ≤ 30 (`ownFiles`; nothing asked of Google; empty while
Drive is not available) — what the app's 「Google Drive のファイルをつなぐ」 offers before the Picker.
Only the caller's rows: another member's names never reach them (test 「the member's own files for
「つなぐ」」).

A pick is made **only through a pick ticket's result** ("Picker and its token"; folder: 1 id, files: ≤ 10): each id is
opened with Google first (`drive.file` answers only for files picked for this app); a folder
must be a folder the member can add to, a file a type its purpose keeps (`drivePickableFor`); anything else
is counted `refused`, not kept. Kept 90 days (folders) / 7 days (files) **since last used** ("How long a pick
lasts", below); a re-pick renews. `POST /me/google/drive/picks { mode, ids }` **fails closed** (review 2026-11-26, "Viewing
a video"): a bad body 400, else 409 `DRIVE_PICKER_APP_UPDATE_NEEDED` (the released apps' sentence, as `POST …/picker`). It
kept any id the member's `drive.file` token opens with no Picker press of its own; no app calls it — the current app picks
through a ticket, and the apps that did (≤ release-20261109) can no longer get a Picker token. Tests keep picks through a
ticket (`server/tests/helpers/drive-picks.ts` `keepDrivePicks`).
The AI reads and writes **only** the member's own live picks — and the files the member's **own** puts made
(reading them back and overwriting them: `putOfFile`, below) and the files the member **linked to a record** themselves
(reading them only).

## How long a pick lasts (owner decision 2026-11-14: 「自動で接続し直す」)

The 7 / 90 days are **ACB's own policy**, not Google's: `drive.file` access stays until the member revokes the grant. A
member who does not open ACB for a week must not lose what they set up, so the keeping follows use — and only ever the
member's **own** rows (`DRIVE_PICK_TTL_MS`, `renewPick`):

- **A file linked to a record** (`RecordRepository.driveLinkedBy`: a `drive:<fileId>` link row **made by this member** —
  their AI's put link counts, it is made as them — with the facts kept when it was linked; a link brought back by an undo
  has none and counts for nothing): `read` (and `linkable`, linking it again elsewhere) accept it with no pick and no
  expiry, for as long as the link exists **and the member can still read that record** (`linkedReadable`: a link on a
  record they no longer read keeps nothing alive). Taking the link off (or the record removed: its links go) ends it, unless the
  file is still picked or the member's own put. It is the member's deliberate choice of that file for that work; Google
  still decides (their own token).
- **A plain file pick slides**: every successful `read` and `linkable` of it renews the member's live pick to now + 7 days
  (`renewFilePick`; a link renews it only after the record step made the link, `linked`); a refused call renews nothing; an expired pick is never brought back by use (only a re-pick). 7 days
  without a use end it; the refusal then says so (`DRIVE_NOT_PICKED` with `lapsed: true`, 「選んでから7日のあいだ使われなかった
  ため…」) while the expired row is still there.
- **A folder pick**: every put that is `done` renews it to now + 90 days — a consultation's and a scheduled job's run
  alike (a job running at least every 90 days keeps its place; `jobs.md` "The 90-day pick"). A run whose folder lapsed is
  told plainly that it cannot put this time and should report it (never to ask for `drive_pick_folder`, which it does not
  have).
- **Never anyone else's**: `renewPick` binds the member; another member's pick of the same file keeps its own time; a
  link made by someone else does not let this member's AI read. Google's `drive.file` is per person anyway: another
  member's AI still needs that member's own one-time pick.
- Not built (follow-up): a notice to a job's responsible person about a week before its folder would lapse (a new
  recordless notification kind); today the job's 「定期の仕事」 line shows the date and the lapse is told when it happens
  (`PLACE_NOT_USABLE`, once).

## Viewing a video (`purpose: 'view'`, owner decisions 2026-11-26)

A Drive video linked or embedded in an HTML document is to play inside ACB with ACB's own player (placed over the link's
spot in the document view, or over the document for a pressed link / a band row: `doc-frame.md` "ACB's player over Drive
embeds (plan 4)"; the streaming route is "Streaming a picked video" below). The video stays in Drive; the scope stays
`drive.file` + Picker. Each viewer presses ［選択］ once per video in the Picker (accepted by the owner). **This part: the
pick, its storage and the function the streaming route calls** (the route: "Streaming a picked video").

- **Why it is its own purpose** (independent review + Codex): a document (or an AI it steered) can name any Drive id, and a
  Picker narrowed to it (`setFileIds`) lets the member grant it with one press. **Google's `drive.file` grant cannot be taken
  back by ACB** once the member presses 選択 — so the filter must come before the click, and what is kept must never become
  something the AI can use (the AI's tools read live picks).
- **The ticket** (`startPick`): `POST …/pick-tickets { mode: 'files', purpose: 'view', fileIds: [<one Drive id>] }`, session
  only, the same checks in the same order as every ticket (operator stop → Picker registered → grant with `drive.file` →
  `drive` not off → Google on → the open-ticket cap). **Exactly one id, files mode**, else 400 (no empty list, two ids, a bad
  id or a folder — `view` never falls back to `read`, which would make it an AI-readable pick). `maxItems` 1, `file_ids` the
  one id: the ticket is bound to it. Stored in `google_drive_pick_tickets.purpose` (`'view'`; the column has no CHECK, so
  nothing is rebuilt). Released apps never send it.
- **The Picker page** (`purpose: 'view'` in the config): `mimeTypes` = `DRIVE_VIEW_MIMES` (`shared/core/google-drive.ts`,
  a fixed list: mp4, x-m4v, quicktime, webm, x-matroska, mpeg, 3gpp, ogg, x-msvideo), used **both** as the view's filter
  (`setMimeTypes`) and as `PickerBuilder.setSelectableMimeTypes` (only a video can be selected); one view with `setFileIds`
  of the bound id only — the page opens nothing (a cancel) when it was not given exactly one; no multi-select; a pick of
  another id is dropped by the page. Title and line are ACB's own words, never the document's: 「資料が、この動画を選ぶよう
  求めています。動画のときだけ［選択］を押してください。」 (not the AI's warning).
- **The result** (`pageResult`): an id other than the bound one → refused `not-requested` (「資料が求めた動画とは違う」)
  **before Google is asked**; else the usual `checkPicks` with `drivePickableFor('view', …)` = `isDriveViewMime` (Google's
  `mimeType` exactly one of the list, no prefix match) → otherwise refused `not-video` (「動画ではない」). Refused → nothing
  kept anywhere (the ticket's result says why, as for any pick). **The honest limit**: by then Google has granted ACB's
  `drive.file` access to whatever the member pressed 選択 on, and ACB cannot revoke one file's grant; ACB only keeps nothing
  usable of it. That is why the filter is applied before the click (view filter + selectable types + one file), and why no
  route keeps a pick without a ticket's own Picker press (`POST …/picks` fails closed, "Picks" below): such a file becomes
  usable only if the member picks it again, knowingly, in a ticket of another purpose. **Residual**: that later knowing
  pick is the member's; and a build before this one (rollback) still has the old `POST …/picks`.
- **The account** (`pageResult`): the member's grant is read **before** Google is asked (active with `drive.file`, else
  `GOOGLE_CONSENT_NEEDED` and nothing asked) and again after; another account or no usable grant by then → 409
  `GOOGLE_ACCOUNT_CHANGED` 「選んでいる間に Google の許可が変わりました…」, nothing kept, the ticket `failed`.
- **Kept apart** (`google_drive_view_picks`, behind the handle's `googleDrive`: `saveViewPick`, `viewPick`, `touchViewPick`,
  `pruneViewPicks`): key company × member × Google account (the grant's email when picked, lower case) × file; name and type
  as Google gave them; `picked_at`, `last_viewed_at`, `expires_at`. A separate table, read by nothing else, so a view pick is
  **never** in `drive_picked` / the AI's `/status`, `drive_read` (`DRIVE_NOT_PICKED`), 「つなぐ」's `GET …/drive/files`, a
  record link (`linkable`: `DRIVE_NOT_PICKED`) or anything another member sees; and an ordinary pick of a video is never a
  view pick. `POST …/me/google/drive/picks` makes nothing (it fails closed).
- **Using it** (`googleDrive.useViewPick(member, fileId)`, called by the streaming route at every range: "Streaming a picked video"): the company's Google
  on (operator, client, switch, vault — the Picker's registration is not needed to play) else `GOOGLE_STOPPED`; the member's
  grant active with `drive.file` (`GOOGLE_CONSENT_NEEDED`) and `drive` not off by the member (`GOOGLE_FEATURE_OFF`); the
  **company's** Drive switch (「会社で使うもの」, `googleCompanyFeatureOn('drive', …)`, the rule `google-client.ts` `scopeStop`
  applies to every Drive call) on, else `GOOGLE_STOPPED` as any Drive call refused for it; a live view pick of exactly that
  file by that member under the Google account the grant has **now**, of a video type — else 403 `DRIVE_VIEW_NOT_PICKED`
  (「…最後に再生してから90日たったときも、選び直しが要ります。資料の動画のところから、もう一度選んでください。」). Nothing is
  asked of Google there; a refusal touches nothing. Each use **touches** it in the same synchronous stretch:
  `last_viewed_at` now, `expires_at` now + `DRIVE_VIEW_PICK_TTL_MS` (never shortened; a re-pick never shortens it either).
- **How long** (decision on the safe side): **90 days since the last play** (a video a document keeps showing is never chosen
  again; one nobody played for 90 days is chosen again); a re-pick renews. Expired rows are pruned by the server clock's
  `driveSweep` and at each new view pick.
- **Ends with**: the member leaving the company (`forgetMember` deletes their view picks; the session guard refuses them
  anyway); the grant revoked / stopped / 「許可をやめる」 or a re-consent with another Google account (unusable: the grant and
  the account are checked at every use; the rows stay until they expire); `drive` turned off by the member or the company's
  Google stopped (unusable while so). The company deleted: cascade.
- **Rollback**: a build before this one maps a ticket's `view` to `read` (its adapter knows only `link`); a view ticket still
  open (≤ 10 minutes) across a rollback would be offered as an AI-reading pick narrowed to that id, with the AI's warning
  title. Accepted (no released app sends `view`). The table is ignored by an older build — also by its `forgetMember`, so a
  member who leaves while it runs keeps their view rows until this build's sweep expires them (they cannot use them: no
  membership); and its `POST …/picks` keeps any id again (above).
- Unverified against real Google: that `PickerBuilder.setSelectableMimeTypes` exists and greys out other types (if not, the
  view's own filter and the server's `not-video` still hold — only the grant could not be prevented); the MIME types Drive
  reports for each video container (a video Drive reports as another `video/*` type is refused `not-video`).
- Tests: `server/tests/integration/google-drive-view.test.ts` (the ticket's one id and files mode, never another purpose;
  session and the switch; the config's video types; the bound video kept apart and its 90 days; another id `not-requested`
  with Google not asked; a PDF `not-video`; not in the status, `drive_read`, 「つなぐ」's list or a link; `useViewPick`: renewal,
  another member, another account, expiry and the sweep, an ordinary pick, the switch, Google off, a member leaving; the
  other purposes unchanged; the page: the selectable types, the title, the one view, no multi-select, nothing opened
  without its file, another id not sent; after the review: the company's Drive switch, a grant revoked / stopped / without
  `drive.file`, a stored non-video row, a re-pick never shortening, the result with no usable grant (Google not asked) and
  with the account changed while Google was asked, `POST …/picks` failing closed for a file a view ticket refused), `server/tests/unit/google-drive-core.test.ts` (the list, exact match,
  `drivePickableFor`) — mutation-checked; the account, member and expiry conditions are in both `viewPick` and
  `touchViewPick`'s SQL, so each alone survives and both removed fail.

## Streaming a picked video (owner decisions 2026-11-26)

The bytes of a view pick go to the member's own player through ACB's server (owner accepted); the video stays in Drive.
`GET /api/companies/:companyId/me/google/drive/view/:fileId` (`routes/google-drive.ts` → `services/google-drive-view.ts`
`open` → `googleClient.streamMedia`). **Session only** (`companyMember`): no record token, AI token or broker token reaches
it. The player (`doc-frame.md` "ACB's player over Drive embeds (plan 4)") asks range by range, as a `<video>` does: main
forwards each `Range` with the member's session and joins the route's chunks into the range the `<video>` asked (Chromium's
player on a custom scheme does not take a shorter 206; measured), each chunk still its own request authorized here. The model of the pick and of this route:
`model/drive-view/` (TLA+, R1–R7; README there) — **a change to the view pick or this route changes the model in the
same PR**.

- **One request = one answer of at most `chunkBytes`** (8 MB): every range is authorized again, so a revocation lets at
  most the answers already in flight finish (never a new range; "In flight" below). In order, nothing sent to Google
  before the last step:
  1. **requests per member per minute** (`memberPerMinute`, 120) → 429 `DRIVE_VIEW_TOO_FAST`: first and in memory only, so
     a flood reads and writes nothing — not even the pick's renewal (review 2026-11-27).
  2. **the view pick**: `useViewPick` ("Viewing a video": operator stop, the company's Google and its Drive switch, the
     grant active with `drive.file`, Drive on, a live view pick of exactly that file by that member under the account the
     grant has now; renews it). Its refusal is answered as is (403 `DRIVE_VIEW_NOT_PICKED`, `GOOGLE_STOPPED`, 409
     `GOOGLE_CONSENT_NEEDED` / `GOOGLE_FEATURE_OFF`); a bad id 400. Another member's, another company's or an unknown id
     all answer the same not-picked refusal.
  3. **the Range's form** (`parseViewRange`): absent, or exactly one `bytes=a-b` / `bytes=a-`. Anything else — several
     ranges, a suffix (`bytes=-n`), another unit, `b < a` — → 416 `DRIVE_VIEW_RANGE_UNSUPPORTED` (no `Content-Range`),
     before anything is counted or asked. Decision: refuse rather than answer 200 (a whole video would pass the ceiling).
  4. **the caps**, in one synchronous stretch with taking the stream slot (video only: their own counters, apart from the
     relay's and the key broker's budgets): answers streaming at once per member (`memberStreams`, 4) → 429
     `DRIVE_VIEW_TOO_MANY_STREAMS`; bytes today per member (`memberDayBytes`, 3 GiB) → 429 `DRIVE_VIEW_MEMBER_DAY`; bytes
     today in the company (`companyDayBytes`, 50 GiB, cost protection) → 429 `DRIVE_VIEW_COMPANY_DAY`. Each with a Japanese
     `error` and `Retry-After`; nothing asked of Google. The day is the key broker's (`BROKER_DAY_UTC_OFFSET_MINUTES`); the
     bytes are kept in `broker_usage` under the key id `drive-view:bytes` (`tokens` = bytes, `requests` = answers) and every
     cap refusal (the minute's too) is counted under `drive-view:refused` (`requests` only) — key ids no key can have,
     pruned with the rest of `broker_usage`, and left out of 「気になる動き」's key use (`security-alerts.md`); the minute,
     the open answers and the sessions are in memory (**one server process**). `lib/config.ts` `driveViewLimits` reads each
     per use (`ACB_DRIVE_VIEW_CHUNK_BYTES`, `_MEMBER_DAY_BYTES`, `_COMPANY_DAY_BYTES`, `_MEMBER_STREAMS`,
     `_MEMBER_PER_MINUTE`, `_SESSION_IDLE_MS`, `_ANSWER_MS`; out of bounds → the default).
  5. **the session's metadata**: `files.get` (`id,mimeType,size,trashed`, `recordedByCaller`) once per viewing session
     **and grant** (shared by answers asked at the same time; read again for another grant — a re-consent, maybe another
     Google account — and after a refusal), so each later range is **one** Google call. The read carries its own signal
     (`GoogleRequest.signal`): aborted when the last answer waiting for it leaves (its deadline, the viewer) and at its own
     `answerMs`, so a body that stalls is never read for ever. Trashed / another id / Google's
     403 / 404 → 403 `DRIVE_VIEW_NO_ACCESS`; a type not exactly one of `DRIVE_VIEW_MIMES` → 403 `DRIVE_VIEW_NOT_VIDEO`; an
     unreadable size → 503 `DRIVE_VIEW_UPSTREAM`.
  6. **which bytes**: a range starting at or past the size → 416 `DRIVE_VIEW_RANGE_OUTSIDE` with `Content-Range: bytes
     */<size>`; else `end = min(asked end, size − 1, start + chunkBytes − 1)` (an open or long range gets a **shorter 206**,
     which HTTP allows). **No Range**: 200 with the whole file only when it fits one answer, else 416
     `DRIVE_VIEW_RANGE_NEEDED` with the size (a `<video>` always sends a Range). Then **the bytes are reserved** — the day's
     counts **read again after the metadata's await**, in a synchronous stretch, the range cut to what is left of the
     member's and the company's day (a 200 that does not fit → 429) — so answers that passed the caps together can never
     pass them together (test 「two answers awaiting the metadata at once…」; model `BrokenReserveStale`).
  7. **`googleClient.streamMedia`** (the buffered `request` and its contract are unchanged): every switch, the grant —
     **and that it is still the grant the pick check saw** (`DriveViewUse.grantId`; a re-consent meanwhile, maybe with
     another Google account → not sent, `grant-changed` → 409 `GOOGLE_CONSENT_NEEDED`) —, `drive.file` and Drive on,
     before the access token **and again after it** (a refresh can take seconds; review 2026-11-27), then nothing awaited
     until the request leaves; the access token as for any call (a 401 drops it and tries once more); `files.get?alt=media`
     with `Range: bytes=start-end`; **never buffered** (the body passed on as it arrives); no other retry (the player asks
     again); headers in 30 s and the whole call in 120 s, else aborted; an error answer read only 64 KB for Google's short
     reason. Mapped to fixed answers: not sent for a switch / grant → the codes of step 2; Google 403 / 404 → 403
     `DRIVE_VIEW_NO_ACCESS`; 429, 5xx, a connection or timeout failure → 503 `DRIVE_VIEW_UPSTREAM`.
- **Google's answer must be what was asked**: a 206 with exactly `Content-Range: bytes start-end/size` (and a
  `Content-Length` of that length when given), or a 200 only when the whole file was asked; anything else is aborted, the
  bytes given back and 503 `DRIVE_VIEW_UPSTREAM` (the session's metadata read again next time). The answer passes on at most
  the reserved length (a longer body is cut and aborted); **a body ending short** (a chunked answer cut, the connection
  lost) **errors the stream** — never a clean end, so the viewer's connection is destroyed with fewer bytes than its
  `Content-Length` instead of looking complete.
- **The answer's headers**: 200 / 206, `Content-Type` = the entry of ACB's fixed list that equals Google's reported type
  (`DRIVE_VIEW_MIMES`; Google's string itself is never sent), `Content-Length`, `Content-Range` (206), `Accept-Ranges:
  bytes`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Content-Disposition: inline` with **no file name**.
  Refusals carry `no-store` and `nosniff`; no refusal names the file.
- **It ends once** (`end`): the last byte passed on, the viewer gone (the request's `AbortSignal`, which also reaches the
  upstream fetch through `streamMedia`, or the body cancelled), Google failing or ending short, **the answer's own deadline**
  (`answerMs`, 120 s, a server timer **started when the slot is taken** that fires **whether or not the viewer reads**: a
  viewer that stops reading but keeps the connection open would otherwise keep its slot and its reserved bytes — review
  2026-11-27 —, and a metadata or token answer that sends its headers and stalls its body would hold it for ever — Codex
  re-review of #875: the deadline and the viewer's abort are installed with the slot and every await after it is raced
  with them), or an exception on the way
  (the `catch` in `open`): the stream slot is released and the bytes reserved but not passed on are given back, exactly
  once; a failure or the deadline also errors the stream. The viewer leaving **aborts the call to Google** (head or body),
  so no bytes are fetched for nobody. The model's R7: under the fairness of the server's own steps every held slot is
  released.
- **In flight** (the model's word): a request whose call passed `streamMedia`'s last check (after the token). A revocation
  (grant revoked or replaced, Drive or Google off, the member removed, the pick lapsing) does not cut it: it finishes its
  ≤ 8 MB answer or meets its deadline; the next range is refused at step 2 or 7. At most `memberStreams` answers of a member
  are in flight.
- **A viewing session and its log line** (`agent_events`, `recordServerEvent`): one per member × file, from the first range
  until `sessionIdleMs` (10 minutes) without a request **and with no answer streaming** (a session is never ended under an
  answer, so its bytes are never lost to a new one); then one line `google:drive.view` (category `broker`, agent `script`,
  target `{ kind: broker, service: google, host: www.googleapis.com, path: drive.view, operation: drive.view, bytesOut:
  <bytes served>, status: <the last answer's> }`, `durationMs`, outcome `error` only when Google, the metadata or the
  deadline failed an answer — the viewer leaving one (a seek) is normal and stays `ok`) — **never the file id or name**;
  nothing per range (the metadata call is `recordedByCaller`, the media call files none). A session ends at the next
  request of its company after its idle time (each request sweeps only its own company; the server clock's `driveSweep`,
  every 5 minutes, sweeps every company and forgets old per-minute counts). Accepted: a session still open when the process
  stops loses its line (its bytes stay counted in `broker_usage`). ≤ 10,000 sessions in memory (the oldest with nothing
  streaming ended first).
- **Logs**: `:fileId` is not in the request log's `OPAQUE_PARAMS` (the line shows the route pattern only); Google's
  refusals log the operation (`drive.view.meta` / `drive.view.media`), status and short reason only.
- Unverified against real Google: that `files.get?alt=media` honours `Range` with a 206 and the exact `Content-Range` for
  every video type in the list (if Google answered a 200 or another range, each such answer is refused — safe, no video
  plays — and the fake's `misanswerNextMedia` tests exactly that), that `size` is answered under `drive.file` for a picked
  video, and how Google meters many range requests of one file (its per-user quota: a 429 is answered 503 and the player
  asks again).
- Tests: `server/tests/integration/google-drive-stream.test.ts` against the fake Google (`alt=media` with Range from seeded
  bytes, `paceMedia`, `mediaAnswers` reporting each answer's end, `misanswerNextMedia`: `ignore-range`, `too-long`,
  `too-short`, `broken`): the Range forms (exact headers, the ceiling, the end of the file, 416 with and without the size, no
  Range), Google's answer of another range refused, a longer one cut, a shorter one or a lost connection erroring the
  stream, the type only from the list (exact match), refusals with Google not asked and no name (no session, a non-member,
  not picked, another member, another company's pick with Google on, expired, another account, the company's and the
  member's Drive off, Google off, the grant revoked, a re-consent between the check and the bytes, a revocation during the
  token's refresh, a record token), each cap (cut to what is left, then 429 and counted; the company total; two answers
  awaiting the metadata at once; concurrency released on the viewer leaving, on Google failing and on an exception; the
  minute, with no renewal of the pick), a viewer that never reads (the deadline), the viewer leaving aborts Google's answer
  (the signal, and a real HTTP connection closed), a metadata body that stalls (the deadline from the slot releases it and
  aborts Google's call) and the viewer closing while the metadata is awaited, one line per session with the bytes, a seek not a failure, a session not
  ended under a streaming answer, the metadata read once per grant, no file id or name in any log line; the permission
  matrix row and `CROSS`; `tests/unit/security-alerts.test.ts` (`drive-view:*` is not key use) — mutation-checked (survivors
  named in the PR). `model/drive-view/check` (CI "Model (Drive view)").

## The AI's routes (`/api/records-ai/google/drive`, record token) and tools

- `GET /status` → `{ available (Google on + Picker registered), granted, picks, puts, putsNext?, reason? }` — the app adds
  the Drive tools only when available; `reason: 'picker-not-configured'` (Google on, the admin has not registered the
  Picker): the app gives no tools and one sentence in the instructions (`DRIVE_NOT_SET_UP_INSTRUCTIONS`; `tools.ts` keeps the
  instructions of a provider with no tools on purpose). **`puts` is one entry per Drive file** (its latest done put,
  `donePutFiles`, newest first, 50 at a time; `putsNext` = `<createdAt>|<put id>` → `?putsBefore=<it>` the next page, ties at the boundary never skipped) — owner FB 2026-11-14: the old
  list was the member's last 30 receipts, so re-putting one file pushed every other file out and the app's pre-check then
  refused to overwrite them. `?fileId=<id>`: just that file's latest put (`putOfFile`, a job's run only in its folder),
  whatever its age — what `drive_put` asks before an overwrite (an older server ignores the query and answers the list). `POST /read { fileId }`: the member's own live pick of a **file**, a file the member
  linked to a record ("How long a pick lasts"), or a file
  **this member's own put made** (owner decision 2026-11-13; `putOfFile`: this member, this company, a `done` receipt —
  ACB created it, so their `drive.file` token opens it without a pick; another member's put, a put in another company, a
  receipt still `sending` / `unknown` are not theirs), else 403 `DRIVE_NOT_PICKED` with nothing asked of Google.
  **A consultation's only**: a token bound to any run (a scheduled job's, a business plugin's step, a built-in step's —
  also from an app too old to be route-scoped) gets 403 `NOT_IN_STEP` in the route, whatever the run's own route scope
  says (defence in depth: the apps' allowlists already hide `drive_read` from unattended runs). Read
  with the member's own token; a file trashed or gone answers as a picked one does (`DRIVE_TYPE_UNREADABLE` /
  `DRIVE_NO_ACCESS`). Read only: nothing written to Drive, nothing of the content kept or logged. An own put is outside
  text like any picked file (people may have edited it in Drive since). Docs / Slides → text/plain export, Sheets →
  text/csv, text files as is, marked as outside text — Markdown as `text/markdown` (ACB's own puts) or `text/x-markdown`
  (what Drive has reported for an uploaded `.md`); HTML (`text/html`) and JSON (`application/json`) as text too (owner
  decision 2026-11-13: an AI reads back the HTML viewer it put) — characters only, never rendered or run; their
  `instructionLike` flags are also computed on a copy with HTML entities / JSON `\u` escapes decoded (`decodedForFlags`;
  the text returned stays as read) — so they are
  pickable as well (`DRIVE_PICKABLE_MIMES` = the keys of `DRIVE_READ_AS`; `linkable`'s sha256 now covers them too) —
  (`DRIVE_TEXT_HEADER` / `FOOTER`, `instructionLike` from `outsideTextFlags`;
  the text's `【】` → `〔〕`, server and app, `shared/core/outside-text.ts`), ≤ 200 000
  characters; a PDF (≤ 10 MB) as base64 — the app saves it at
  `.personal/google-drive/<id16>-<name>.pdf` (never synced) and returns the path.
- `POST /put` (act token) `{ folderId, name, kind: pdf|html|markdown|text|json, as?: file|google_doc, sha256, contentBase64,
  requestKey, updateFileId?, recordId? }`: checks in order: form allowlist (`drivePutForm`: a PDF / HTML / Markdown /
  text / JSON as a file, HTML / Markdown as a Google document — nothing else) → name (one segment; a file keeps the kind's extension, a
  document none) → key / sha / `updateFileId` shapes → size → sha256 matches → content (`%PDF-`, UTF-8 without NUL; JSON also parses)
  → a scheduled job's run: its one folder (`DRIVE_FOLDER_NOT_GRANTED`, below) → folder is a live folder pick → an
  update's file (below) → **receipt first** (`claimPut`, unique per member + requestKey; same key with
  other content 409 `DRIVE_PUT_KEY_REUSED`; done / unknown → answered as is, `existing: true`,
  nothing sent) → folder still a folder the member can add to → **for the AI, who sees the folder** (`permissions.list`
  → `driveAudience`; unreadable → 403 `DRIVE_FOLDER_SHARING_UNKNOWN`; still rate-limited or 5xx after the read's retries →
  409 `DRIVE_FOLDER_SHARING_BUSY` 「Google が混み合っていて…少し待ってからもう一度置いてください。」 — temporary, never 「本人が置いて」;
  the folder's or the file's own `files.get` likewise → 409 `DRIVE_GOOGLE_BUSY`; a 4xx so the app's records API hands the
  sentence on (it turns every 5xx into a generic one); a press of the member's card refused so stays open (`PRESS_AGAIN`)): nobody outside the company's domain → on;
  someone outside (an anyone-link, another domain, an outside person/group) → the member is asked first, or refused 403
  `DRIVE_FOLDER_SHARED_OUTSIDE` ("Asking before a put") → multipart upload with
  `appProperties.acbPutId = <put id>`, **never retried**. 2xx → `done` with `fileId`,
  `revisionId` (`headRevisionId`, or `version:<n>` for a Google document: `driveRevisionOf`) and `link`. Lost answer / 5xx → `unknown`, looked up at once
  by `acbPutId` (found → `done`, reason `found-by-correlation`), and again on every
  `GET /puts/:putId` and repeat; never re-sent. Refused / not sent → the receipt is removed.
  An AI put's receipt copies the Skills its consultation had used (`skills`, records.md "Which
  Skill"); `drive_put` waits for a Skill report still in flight (`records/api.ts` `beforeWrite`).
- **Linked to the consultation's やること** (owner decision 2026-11-09): with `recordId` (the app sets it
  from the consultation's topic, `taskTopicOf`, read at each put — never from the AI's input; the tool's
  schema is strict), once a **new** put is `done` (`existing: false`; a replay links nothing, even after
  the member took the link off) the route links its file to that record: `putLinkable` builds the
  `VerifiedDriveFile` from **the member's own receipt** (fileId, revision, the name as put, the sha256 of
  the bytes uploaded — Google is not asked again; no body's file id is ever taken), and
  `recordEngine.linkDrivePut` runs every record check of `fileLink` (records on, readable, a type the AI
  may act on, not linked already — in every company, owner decision 2026-11-13) at the version current now, as
  the AI (the one Drive link the AI may make). Answered as `linkedTo: { recordId }`; any refusal or
  error is logged with its code only and **never fails the put** — and is answered as `notLinked: { recordId, code }` (owner
  FB 2026-11-14: never only a log line): the tool says 「Google Drive には置けましたが、…やることにはつなげませんでした」 and
  that the member can link it from the card. The tool says the file was linked.
  The server cannot tell which record the consultation is about (topics live on the PC): it trusts the
  app's `recordId` only as far as any act-token write — the member's AI could link that member's own new
  put file to any record it may act on, nothing more.
- Confirmation: putting into the member's **own / internal** folder they picked is not sending
  outside — the pick is the person's choice of destination, so no per-file confirmation; a
  folder visible outside the company is sending outside, which stays a person's act
  (outbound-mail's rule): the AI's put waits for the member's press on the app's card ("Asking before a put").
- S10b: inside an execution run `POST /put` goes through `keyedWrite` (Idempotency-Key);
  `outcomeOf` reads `drivePut` (unknown → the run waits for reconcile; ref kind `drive-put`,
  replay read `GET /puts/:id`). The run is fenced again right before each write leaves (the
  revision kept, the upload): `GoogleRequest.beforeSend` asks `aiRuns.writeFence` after the
  client's own awaits (switches, access token), so a re-claim, a lease that ran out or a stop
  during the folder / sharing lookups sends nothing — the receipt is dropped and the answer is a
  4xx (`RUN_SUPERSEDED` / `AI_STOPPED`; records.md "Fenced at the write"). Test:
  `google-drive.test.ts` "inside an execution run" (a new file, and an overwrite fenced before its
  revision is kept and before the new revision is sent; mutation-checked). The same `runStillHolds` asks the AI's
  token again after the run's fence (`actorGone`; a consultation's put too; the fence's own answers come first), and the
  link to the record after the upload asks it once more: revoked during the Drive lookups → 401, nothing uploaded
  (test 「a consultation's token revoked while Google is asked…」, round 3).
- **What the tools say** (owner FB 2026-11-14, each with its test in `client/tests/google-drive-ux.test.ts`):
  - `drive_pick_files { fileIds? }` (≤ 10 Drive ids, `drivePreselectIds`): the Picker shows just those (`pick(…, { fileIds
    })`); ids that are already the member's live readable picks or own puts open nothing (`alreadyUsable: true`).
  - `fileIds` may be only ids the member gave in the conversation, ids of files linked to the record, or ids `drive_picked`
    lists — never one found in content the AI read (description and `DRIVE_INSTRUCTIONS`); and a reading chooser narrowed to
    such ids says 「AI が、このファイルを選ぶよう求めています。中身に覚えがなければ選ばないでください。」 (title and line; the
    page's `aiAsked`) — prompt injection may steer the ids, the person decides. A card's own pasted link (`purpose: link`)
    is not marked (a released app's card paste, sent without `purpose`, is — accepted).
  - After a pick ended `cancelled` or `timed-out` (`DrivePickResult.reason`; the server's `expired` is `timed-out`), the
    answer's `instruction` and `DRIVE_INSTRUCTIONS` say: do not call `drive_pick_*` again, ask the member.
  - `drive_put` answers `putId`; when `state` is not `done`, `drive_put_check { putId }` (act turns only; read only:
    `GET /puts/:putId`, which looks the put up again, never re-sends) tells what became of it. Not in a job run's tools
    (S10b reconciles a run's put). A refused Google document (`DRIVE_EXTERNAL_RESOURCE`) answers `DRIVE_DOC_REFUSED_OUTSIDE`
    with `alternative: as: file` — the file as it is — and never strips anything on its own.
  - `drive_read` adds `readScope` when it did not read everything (`readScopeNote`: cut at `DRIVE_READ_TEXT_MAX`, a
    spreadsheet's first sheet only, a document's / slides' text only); its description says so.
  - `drive_picked { olderThan? }` pages `putFiles` (`putFilesNext`) and marks link-only picks `readable: false`.
  - A company without the shared folder (`RecordToolTurn.workingFolder`, from `server-config.ts`' `workingFolders`): every
    description and refusal says 作業フォルダ instead of 会社フォルダ.
  - While a pick runs, the chat's tool line says 「ブラウザで Google Drive の…を選んでください（開いた画面で選びます）」
    (`acb-tool-displays.ts`).
- Tools (`createDriveTools`, on `acb_records`): `drive_pick_folder`, `drive_pick_files` (open
  the Picker for the person and wait), `drive_picked` (live picks), `drive_read`, `drive_put`, `drive_put_check`
  (act only). `drive_put` reads the local file in main: inside the consultation's company folder
  by name and real location (`PathGuard`), no `.git` segment, a private folder's file (a
  nested repository on the way, or a readable private folder path) only as `privateSource` ("Asking before a put"; else
  refused with one sentence that never names it), not in a folder left out on this computer, PDF / HTML / Markdown / text / JSON ≤ 10 MB with the content
  check (Markdown a Google document unless `as: 'file'`); `requestKey = drivePutRequestKey(folder, name, sha256, { as,
  updateFileId })` (same content, folder, name, form and target → the same key: never two copies of identical
  content; a plain new file keeps the key it always had). **Whether a file is new or updated is only `updateFileId`**,
  and the tool's description says so in both languages (incident 2026-11-10: the AI told a member that the same name
  would not duplicate): without it every edited file is a new Drive file (and a new link); with it, the same file gets
  a new revision. `drive_picked` lists `putFiles` (the status's `puts`: the member's own done puts, once per file, newest
  first — what `updateFileId` may name, and what `drive_read` reads back without a pick; the descriptions of
  `drive_read`, `drive_picked`, `drive_pick_files` and `DRIVE_INSTRUCTIONS` say so). Unattended runs see none of these tools (their allowlists) — except a
  scheduled job's run with a deliverable place, which gets `drive_picked` and `drive_put` only (`jobs.md`). After a
  job's 「もう一度」, the retried run's turn resolves an earlier run's put id to its file (`madeFile`: the member's own
  done receipt, written by one of the occurrence's runs, whose recorded folder is the job's chosen one → `{ id: fileId,
  name }`), so it can name that file in `updateFileId` (`jobs.md`
  "「もう一度」").

## Google documents and overwriting (owner decisions 2026-11-11, 統合版 §12-6 E)

- **A Google document**: `as: 'google_doc'` with `kind: html | markdown` uploads the text with the Docs MIME type in
  the metadata (Drive converts it); the receipt's `mimeType` is `application/vnd.google-apps.document`, its revision
  `version:<n>`, its `sha256` the bytes uploaded. The name has no extension (a trailing `.html` / `.md` is taken off).
- **Overwriting** (`updateFileId`): only a file **this member's own put made** (`putOfFile`: their done receipt for
  that file id — ACB made it, so `drive.file` opens it; a file they only picked, another member's put, an unknown id →
  403 `DRIVE_FILE_NOT_OURS`), **in the same folder** as that put (403 `DRIVE_FILE_NOT_IN_FOLDER`), of **the same kind**
  (a document by a document, a PDF by a PDF: 400 `DRIVE_UPDATE_KIND_MISMATCH`) — all before Google is asked and before
  a receipt is written. After the receipt and the folder's checks, Google is asked for the file
  (`id,mimeType,trashed,parents,capabilities(canEdit)`): still there, still in that folder, still that kind, editable
  (else 403 `DRIVE_FILE_REFUSED`); **for the AI, the file's own sharing too** (a file can be shared outside by itself,
  whatever its folder says: asked with the folder's people ("Asking before a put"), else `DRIVE_FILE_SHARED_OUTSIDE`;
  unreadable `DRIVE_FILE_SHARING_UNKNOWN`; busy after the retries 409 `DRIVE_FILE_SHARING_BUSY`). Then `PATCH
  /upload/drive/v3/files/<id>?uploadType=multipart` with only `appProperties.acbPutId` (the lookup after a lost answer
  finds the update by it) and the content; the name is not changed (the receipt keeps the file's). The receipt says
  `updatedFileId` (`google_drive_puts.updated_file_id`, additive `migrateDrivePutUpdates`); the same request key with
  another target is `DRIVE_PUT_KEY_REUSED`; never retried, a lost answer is `unknown` and found by `acbPutId` as for a new
  file. The record link **follows the newest revision**: a put that updated a file this member linked from an earlier
  put (the same `drive:<fileId>` link, made by them) replaces the link's kept facts (revision, sha256, when) in a
  `link_file` entry noted 「Google Drive のファイルを上書きしたので、新しい版につなぎ直しました」 (`file-links.ts`
  `follows`; records.md); anything else already linked stays as it is.
- **Review of #678** (each a guard with its test):
  - **Nothing fetched from outside** — an allowlist that fails closed (`driveDocFetchesOutside`,
    `shared/core/google-drive.ts`; the re-review showed a tag / attribute blocklist was bypassable): in the text as
    written and with character references decoded, every URL-like token is refused (`scheme://`, `//` or `\\` starts,
    `scheme:` other than `data:` / `mailto:`), except the `href` value of an `<a>` tag (that value only) and, in Markdown,
    an inline non-image link `[text](url)` (no title, not inside another bracket); CSS (`<style>`, `style=`), `srcset`,
    `http-equiv` and Markdown reference definitions (`[ref]: …`) are refused outright. 400 `DRIVE_EXTERNAL_RESOURCE` (the
    app says so first). Refused, never rewritten; a plain URL in a report must be written as a link.
  - **Changed in Drive since ACB's last put**: 409 `DRIVE_FILE_CHANGED_SINCE` — nothing overwritten. A
    file with binary content (PDF, HTML, `.md`, `.txt`): its head revision is not the latest receipt's (put a new file). A
    Google document: its text is not what it was ("A Google document's own changes" below) — never its `version`; in a
    consultation the AI then reads it and continues ("Continuing a document people edited" below), `needsRead: true`.
  - **A Google document's own changes** (real Google, 2026-11-12: the owner opened an imported document once and closed
    it without typing; its 変更履歴 showed one version, the import, yet the update was refused `DRIVE_FILE_CHANGED_SINCE`):
    Drive's `version` counts every change on the server, "even those not visible to the user" (opening, post-import
    processing), so it is never used as a "someone edited it" signal. Owner rule: **a person's change is never
    overwritten**; when in doubt, refuse.
    - **The baseline** (`google_drive_puts.doc_fingerprint` / `doc_revision` / `doc_revision_at` / `doc_baseline_at`, additive
      `migrateDrivePutDocFingerprints`; never answered; `DriveDocBaseline`) is taken **only inside the put / update request
      itself**, right after Drive answered it (`keepDocBaseline`), and only when **all** of these hold:
      - (a) two `text/plain` exports `settleMs` apart give the same text (not a stale or half-processed one; each export
        is tried once more after a failure);
      - (b) **the observation**: Drive's processing after the import is watched to its end. Nothing is read until
        `quietMs` after the upload answer (default 8 s; real Google moved the times 3–4 s after it, so two early reads
        could both see the time from before the move); then `revisions.list` (every page,
        `revisions(id,modifiedTime,lastModifyingUser(me))`) and `files.get` (`modifiedTime,lastModifyingUser(me)`) are
        read, and again `gapMs` later (default 2 s), until two reads agree on the newest revision's id and `modifiedTime`,
        the count and the file's `modifiedTime` and last modifier. Still changing `budgetMs` after the answer (default 25 s)
        or after `DOC_BASELINE_MAX_READS` (12) reads → `still-settling`. Timings: `driveDocTiming` (`lib/config.ts`,
        `ACB_DRIVE_DOC_SETTLE_MS` / `_QUIET_MS` / `_GAP_MS` / `_BUDGET_MS`, read per use), measured on the server's
        monotonic clock (`MonotonicWait`, `ports/clock.ts`: `systemMonotonicWait` in production; `google-drive.test.ts`
        runs it on a virtual clock whose every wait moves it on at once, so no test waits for real time); the worst case
        stays well inside the app's 120 s put timeout;
      - (c) **every** revision was made last by the member's own account (`lastModifyingUser.me`; ACB writes with their
        token), and so was the file's last change (`files.get`, a witness that does not rest on the revision list);
      - (d) **exactly one revision is new**: a new document has exactly one revision (the import); an update has exactly
        one after the previous baseline's revision, which must still be listed (`base-revision-gone` otherwise). A second
        revision — even the member's own (a change of look right after the put) — or an import Docs merged into the
        revision before (none new) keeps none;
      - (e) the file's `modifiedTime` and the newest revision's are both within `DOC_BASELINE_WINDOW_MS` (30 s: the
        observation's longest budget and a little more) **after** the upload answer's `modifiedTime`, never before it, and
        shaped like RFC 3339 UTC (anything else is outside).
      The newest revision's id and `modifiedTime` **as observed once settled** are kept (not the upload answer's); the
      baseline's own time stays the upload answer's (comments are compared from it: the earliest moment ACB's text
      existed). The file's observed time is not kept (nothing compares it later). Anything else keeps none. A put found
      after a lost answer (`reconcile`: a repeat of the request, `GET /puts/:id`, any time later) never gets one — the
      document may hold a person's edit by then.
    - **Why a window and not equality** (real Google, 2026-11-12, the owner's practice document, a new put; #683's log
      line `modified-moved upload=…53:51.481Z file=…53:55.615Z newest-revision=…53:54.702Z revisions=1`): every revision
      and the file were the member's, the two exports matched, there was one revision (the import), and Drive's processing
      after the import moved the file's `modifiedTime` ~4 s and that revision's ~3 s after the upload answer with nobody
      editing. The exact `modifiedTime === upload answer` check (#683) could never pass, so no document could ever be
      overwritten.
    - **What the window lets through** (decided 2026-11-13 after Codex's review of #684; in "Decisions for the owner"):
      - **Covered**: another account's edit that stays a revision of its own is refused by (c) (also on a later page, or
        without its author); a second visible revision of anyone is refused by (d); the file's last change by someone
        else is refused by (c); a time outside the window by (e).
      - **Not covered — the accepted residual**: an edit Docs **merges into the member's revision** during the observation
        (from the upload answer to the agreeing reads). Google documents that revisions may be merged and that
        `lastModifyingUser` names only the **last** modifier, so a colleague's edit followed by the member's own in one
        revision passes (b)–(e), and the baseline then holds the colleague's text; a later update may overwrite it.
        Accepted as the same family as the update's If-Match race ("Residual race" below): an edit typed in the seconds
        around ACB's write. On a new file, another person would have to find it and edit within seconds of its creation.
        The member's own edit in those seconds is also taken in — **owner decision 2026-11-12: the writer's own edits may
        be overwritten**. The window is kept as short as the observation allows (30 s) for this reason. Test: 「an edit
        merged into the member's revision during the observation is the accepted residual」 (documents the behaviour).
    - **Diagnostics** (`log.warn`, `[google-drive]`; never a file id, put id, name, text or token — only step names,
      counts and timestamp-shaped values): a baseline not kept → `document baseline not kept: <step>`, `no-upload-time` |
      `export-failed` | `export-differs` | `no-revision` | `file-unread` | `still-settling (reads: n)` | `not-me
      (revisions: n, not the member's: n, the newest the member's: true|false)` | `base-revision-gone (revisions: n)` |
      `revision-count (revisions: n, new: n)` | `file-not-me` | `outside-window upload=<t> file=<t> newest-revision=<t>
      revisions=<n>` (the upload answer's, `files.get`'s and the newest revision's `modifiedTime`; a time not shaped
      like an RFC 3339 UTC timestamp is logged as `unusual`); an update refused by the comparison → `document update refused: changed
      since the baseline (text | revision-id | revision-time | comment)`.
    - **Before an update**, with the member's own `drive.file` token (allowed on a file ACB made; the one `drive()`
      helper with `GOOGLE_SCOPE.driveFile`): the text export again → its sha256 must equal the baseline's; the newest
      revision's id **and** `modifiedTime` must be the baseline's (formatting, images, a chart, a suggestion change no text
      but make a revision — or, merged by Docs into the newest one, move its time: Docs merges one account's edits close
      together and ACB writes as the member, so the member's bold right after ACB's put lands in ACB's revision); no
      comment made or changed since the baseline's time (`comments.list` `startModifiedTime`, deleted ones included).
      Different → 409 `DRIVE_FILE_CHANGED_SINCE` (a scheduled job's run; in a consultation the AI reads and continues:
      "Continuing a document people edited"). **Fails closed** → 409
      `DRIVE_FILE_NOT_VERIFIABLE` 「…Google Drive で直されていないか確かめられないため、上書きしません。新しいファイルとして置いてください。」,
      nothing sent: the export, the revisions or the comments unreadable now. No baseline (every receipt from before this
      rule, a put found after a lost answer, a baseline not proven): `DRIVE_FILE_NOT_VERIFIABLE` too, and in a
      consultation the AI is told to read it first and continue.
    - `text/plain` rather than `text/markdown`: the long-standing export `drive_read` uses, and it carries no image
      addresses (an export with images names short-lived `googleusercontent` URLs that would differ every time); the
      revision covers what the text misses. Both are needed: Docs merges edits close together into one revision, so an
      edit may leave the newest revision id as it was — the text then tells.
    - **A later time on the same revision is refused** (owner decision pending; the safe side by default): if Drive's
      post-import processing also moved the newest revision's `modifiedTime` *after* the baseline was read, every update
      would be refused (`revision-time` in the log). It is not accepted even when that revision is the member's and the
      text and comments are unchanged: the member's own bold merged by Docs into ACB's revision looks exactly the same,
      and a person's change is never overwritten.
    - **To confirm on real Google** (if any is wrong, updates are refused — the safe side; the log lines tell which):
      - that the post-import move ends within the quiet period and stays within the window (`outside-window` /
        `still-settling`), also after an update (`revision-count`: whether an update makes exactly one new revision);
      - whether the newest revision's time also moves *after* the baseline's reads (`revision-time` on the next update);
      - that `lastModifyingUser.me` is answered on revisions and on the file under `drive.file` (confirmed 2026-11-12 on a
        new put);
      - that `revisions.list` and `comments.list` answer under `drive.file` for a file ACB made (`revisions.list`:
        confirmed 2026-11-12);
      - that opening and closing a document (the owner's case) moves neither the newest revision's id nor its
        `modifiedTime` (the owner's 変更履歴 showed one version).
    - **Residual race** (accepted): Drive's `files.update` has no If-Match, so an edit typed between these checks and the
      write is lost from the document's current text; it stays in the document's own version history (変更履歴).
    - The fake moves a document's `version` on every export and on `openDriveFile`; `editDriveFile` / `formatDriveFile`
      add a revision (by `SOMEONE_ELSE` unless given an account), `editDriveFileMerged` changes the text in the newest
      one, `commentOnDriveFile` adds a comment; each revision records its author and `revisions.list` answers
      `lastModifyingUser.me` only when `fields` asks for it; faults `failNextExports`, `staleNextExport`,
      `editBeforeNextExport(content, by?, omittedFromRevisions?)` (queued: several edits before the next export; omitted:
      the text and the file's last modifier change, the revision list does not show it), `moveTimeAfterNextImport({ ms,
      revisionMs, fileTimeAs })` (the post-import move: answered time, then the file's — and optionally the newest
      revision's — time later; real Google's ~4.1 s / ~3.2 s; `fileTimeAs` a malformed time or a function of the answered
      one; `afterMs`: the move happens that long after the answer on the fake's `monoMs` (default real time; the tests pass
      the observation's virtual clock), applied before the next request — the quiet period's and the gap's tests), `settleRevisionAfterNextLists(count, ms)` (the newest revision's time moves again after a list was answered),
      `reshapeRevisionsAfterNextImport('extra-own' | 'merged' | 'pruned')` (a second revision by the uploader, the import
      merged into the revision before, the older revisions dropped), `editAfterNextImport([{ content, by?,
      omittedFromRevisions? }])` (edits right after the import: a colleague's then the member's, merged),
      `settleFileAfterNextGets(count, ms)` (the file's time moves again after a `files.get`), `pageRevisions(size)`, `failNextRevisionLists(count,
      afterPages?)`, `failNextFileGets` (a document's metadata), `failNextFileSearches`. Staging reproduces it.
  - **The replaced revision is kept**: before the update, a binary file's head revision gets `keepForever` (`PATCH
    /drive/v3/files/<id>/revisions/<rev>`, a `drive.file` call); refused or unanswered → 409 `DRIVE_REVISION_NOT_KEPT`,
    nothing overwritten. A Google document's revisions cannot be kept that way (Drive keeps them itself), so **a file a
    decision or an attachment rests on is never overwritten** (`RecordRepository.driveFileFixed`: a ledger entry naming
    it), 409 `DRIVE_FILE_FIXED`, before Google is asked — for every kind.
    **A known, accepted disclosure** (owner decision 2026-12-13, audit 20): the refusal tells the member that some record
    rests on a file their own put made, also when they cannot read that record (never which record, its title or place).
    Kept on purpose: overwriting would lose the exact basis of a Google document a decision or an attachment fixed (Drive
    cannot keep its revisions forever), which is worse than that one bit. Test: `tests/integration/google-drive.test.ts`
    「a file a decision or an attachment rests on is never overwritten」.
  - **The request key of an update names the revision it replaces** (`drivePutRequestKey(…, { updateFileId,
    baseRevision })`, from the status's `puts[].revisionId`): A → B → A is three operations, a repeat of one is not. The
    app sends an update only for a file the status lists (`putFiles`).
- Unverified against real Google (the fake converts and updates in place): that Drive converts `text/markdown` into a
  document (Google added Markdown import in 2024), and that `files.update` with HTML / Markdown media on a Google
  document replaces its content as a new version (the Drive API documents media upload on update for Workspace
  types); the document baseline's assumptions ("A Google document's own changes": to confirm); that `keepForever` on a
  revision is answered as the fake does.

## Continuing a document people edited (owner decision 2026-11-14, option ア)

Before: after a person edited or commented on a document the AI put, every update was refused and the AI made a new file
of the same name each time. Now, **in a consultation** (an AI token with no run; `put`'s `consultation`), an update of a
Google document that changed since its baseline — or has none — continues from what the AI read:

- **Read first** (`read`, `keepDocRead`, table `google_drive_doc_reads`, additive): when the AI reads a document **its
  member's own put made**, whole (not truncated), with a consultation's token, the server keeps what it read — the sha256
  of the text export it handed out (the same as `docFingerprint`) and the newest revision's id and `modifiedTime` — per
  member, consultation and file (the newest read wins). Never the text.
- **The update checks** (all with the member's own token, before anything is written; any read failing → 409
  `DRIVE_FILE_NOT_VERIFIABLE`, as before): the text export, `revisions.list` (now with `lastModifyingUser(me,displayName)`)
  and **every comment** (`docComments`: `includeDeleted`, author and replies' authors). Unchanged since the baseline → the
  update as before. Otherwise:
  - no read of this file **in this consultation** → 409 `DRIVE_FILE_CHANGED_SINCE` (no baseline: `DRIVE_FILE_NOT_VERIFIABLE`)
    with `needsRead: true` and 「drive_read で今の中身を読み…もう一度 updateFileId で上書き（新しいファイルにはしない）」;
  - the read is not the document now (text, newest revision id or time) → 409 `DRIVE_READ_AGAIN` 「読んだあとにも直されています」;
  - **who changed it**: the revisions after the baseline's (all of them without a baseline or when it is gone; the newest
    itself when a change was merged into it) and the comments made or changed since the baseline (all without one).
    Every revision `me` and every comment and reply the member's own → **written at once** (`continued: 'own'`; the 11/12
    decision: the writer's own edits may be overwritten, after reading them) — but only when nobody else's typing could be
    hiding in the member's revision (second review, 2026-11-14; Docs merges edits close together into one revision credited
    to its last editor): not when the change was merged into the newest revision (text or newest revision changed with no
    new revision listed; a comment alone is not a merge), not when a revision of the member's lies within `MERGE_NEAR_MS` of
    someone else's revision or comment, and not when anyone else can edit the file (its permissions; unreadable → someone
    may). Any of these → the person is asked, as for someone else's change. **Accepted residual** (Codex, 2026-11-14):
    a colleague's typing merged into a revision credited to the member, after which the colleague lost edit access, passes
    every check (permissions are today's, not history's). The AI has read the current text — that typing included — and
    takes it in, and the earlier version stays in 変更履歴; only the press is skipped;
  - **an older app** (it does not send `askPerson: true`, so it cannot show the card): nothing kept, 409
    `DRIVE_FILE_CHANGED_SINCE` with 「アプリを新しくすると、メンバーに確かめたうえで上書きできます」;
  - **someone else's** revision or comment → nothing written; 409 `DRIVE_OVERWRITE_NEEDS_CONFIRMATION` with `confirmation
    { id, fileName, editors (Google's display names, ≤ 5), commented, expiresAt }`. The names are for the member's card
    only: people choose them in Google, so the sentence to the AI (server and app) says 「ほかの人」. The file's own outside
    sharing is checked **before** these document checks, so no confirmation is asked (nor content kept) for a file the AI
    may not update. The request waits on the server
    (`google_drive_overwrite_confirmations`, additive; `askBeforeOverwrite`): the content itself (fixed by its sha256), the
    request key, the read state and a sha256 of the comments as seen, for `DRIVE_OVERWRITE_CONFIRM_TTL_MS` (24 h). The same
    request again while it waits for the same state answers the same confirmation; another request or state replaces it (at
    most one waits per member and file). An expired confirmation's content is removed at the next ask or press; its row
    stays 7 days (a late press hears 「時間がたった」).
- **The person's press** (`POST /me/google/drive/overwrite-confirmations/:id { action: confirm | decline }`, **session
  only**, the member's own row — another member's or company's id → 404 `DRIVE_CONFIRMATION_NOT_FOUND`;
  `decideOverwrite`): `confirm` first **claims** the row (`open → writing`, a compare-and-set before anything is awaited:
  another press, a decline (`DRIVE_CONFIRMATION_BUSY`) or a newer request of the AI cannot take it meanwhile), then runs
  the whole put again with exactly the waiting content (same key, same target, every check: the folder pick, outside
  sharing for the AI's content, `DRIVE_FILE_FIXED`, …) and writes only if the document is still what was read **and** the
  comments are as seen (else `DRIVE_READ_AGAIN`). Sent → `written`, content removed: `done` answers `written`
  (`continued: 'confirmed'`); a lost answer not found yet answers `unknown` — never 「上書きしました」, never sent again.
  Refused: Google out of reach / the put still in progress → back to `open` (may be pressed again); anything else →
  `declined` (the AI asks anew). Pressed again after → `DRIVE_CONFIRMATION_DONE`. `decline` → `declined`, content
  removed. Past its time → `DRIVE_CONFIRMATION_EXPIRED`. The consultation's やること link follows the new revision as
  after a put (`linkPutToRecord`, **as the AI of that consultation**: every record check an AI's link meets applies). The approvals
  mechanism was not reused: it is built on approval records, plugin operations and an approver resolved by rule, none of
  which applies to the member's own file; this keeps the same idea (the content fixed and hashed, the press writes
  exactly that, used once).
- **The baseline after an update**: (c) checks only the revisions after the one the update started from (the previous
  baseline's, or the read one when continued): the revisions before it were vetted already (by that baseline, or read and
  confirmed), so a colleague's revision accepted once stays accepted and later updates with nothing changed go straight
  through. A new document: every revision, as before.
- **Comments**: a full replace may take a comment off its words: an update of a document that has comments answers
  `commentsMayMove: true`; the tool tells the AI to say so; the card says it beforehand.
- **Kept**: never a file the member's own put did not make; never when it changed after the read; a folder or file seen
  outside the company still refused for the AI; a **scheduled job's run never continues** (nobody read it for the run,
  nobody to ask): refused as before.
- **The app** (`drive.ts`): on `DRIVE_OVERWRITE_NEEDS_CONFIRMATION`, `drive_put` puts the app's own card in the reply
  (`client/shared/drive-overwrite.ts`, part `data-drive-overwrite`, kept with the message as `driveOverwrites`;
  `DriveOverwriteCard.tsx`: 「〇〇さんの直し・コメントが入っています」「取り込んだうえで上書きします。元の版は Google Drive の
  変更履歴から戻せます」 ［上書きする］ ［やめる］) and tells the AI to wait (`state: 'waiting-for-member'`); without a card path it
  says the app must be updated. The press: IPC `google:decideDriveOverwrite` (session in main; a written press whose
  やること link was refused answers `notLinked` and the card says 「やることにはつなげませんでした」); the card's refusal words
  are the app's own by code (`DRIVE_OVERWRITE_REFUSALS`). The descriptions of `drive_put` / `drive_read` and
  `DRIVE_INSTRUCTIONS` say: read, take the edits in, update the same file — never a copy.
- **What the AI reads**: `drive_read` of a document adds its comments after the text (`commentsText`: who only as 「本人」 /
  「ほかの人」, the words each is on, replies; deleted ones left out; inside the outside text), so the AI can take them in.
  The kept read includes a sha256 of the comments as seen (`google_drive_doc_reads.comments_seen`): a comment added after
  the read → `DRIVE_READ_AGAIN`. The press always checks the confirmed snapshot (text, newest revision, comments), even when
  the baseline moved meanwhile.
- **Kept only as long as needed** (server clock `driveSweep` → `sweep`): a waiting confirmation's content goes when it
  expires, its row a week later; kept reads go after a week; a member removed from the company loses their reads and
  confirmations (`forgetMember`). A put that rewrites the document closes every waiting card for that file.
- **Limits**: a document longer than `DRIVE_READ_TEXT_MAX` is never read whole, so no read is kept and it cannot be
  continued (the AI keeps being told to read). A file linked to a record counts only while its linker can still read that
  record (`linkedReadable`); a link refused by the record step renews no pick (the pick is renewed only after the link is
  made, `linked`). Google still checks their own token.
- **Next step (not built)**: option ウ — partial edits through the Docs API (`documents.batchUpdate`), which would keep
  comments anchored and need no full replace (a new scope, `documents`, beyond `drive.file`).
- Unverified against real Google: that `lastModifyingUser.displayName` and the comments' `author` / `replies` are answered
  under `drive.file` (if not, the card says 「ほかの人」 — the decision itself rests on `me`).
- Tests: `server/tests/integration/google-drive-continue.test.ts` (own edits only after a read in this consultation, no
  baseline, changed after the read, someone else's edit / comment → confirmation and the press writing exactly that
  content once, another member / a record token cannot press, changed while asking, decline, expiry, outside sharing at
  the press; and "How long a pick lasts"; the second review: a press that writes but cannot link the やること answers
  `notLinked` (the card says so), the press checks the snapshot when the baseline moved,
  comments read as 本人 / ほかの人, an older app refused with nothing kept, a refused link renews nothing, retention) and `job-deliverables.test.ts` (a run never continues; a run's put renews its
  folder; a lapsed folder's words) — mutation-checked; `client/tests/drive-overwrite.test.ts`.

## Markdown and text as they are (owner request 2026-11-12; JSON 2026-11-14)

- `kind: 'markdown', as: 'file'` puts a `.md` file (`text/markdown`), `kind: 'text'` a `.txt` file (`text/plain`;
  never a Google document) — uploaded with that MIME type in the metadata, so Drive converts nothing. The name keeps the
  kind's extension (`.md` / `.markdown`, `.txt`). Every other put check holds: the picked folder, a job's one folder
  (`DRIVE_FOLDER_NOT_GRANTED`), the outside-sharing refusals, the size and content checks (UTF-8 without NUL).
- `kind: 'json'` puts a `.json` file (`application/json`), only as a file (`as: 'google_doc'` → `DRIVE_TYPE_REFUSED`), and
  only when the content parses as JSON (a leading BOM allowed; a half-written or broken one → `DRIVE_CONTENT_REFUSED`,
  「JSON として正しくない形です」). Asked for by the owner for definitions a Skill keeps (e.g. `business-shape`'s
  `_asis.json`); reading JSON was already allowed. Overwriting, revisions and the outside-resource rule are as for `.txt`.
- **Which form** (the tool's description and `DRIVE_INSTRUCTIONS`, both languages): Markdown without `as` is a Google
  document (a report people read and edit; the app sends `as: 'google_doc'`); the AI passes `as: 'file'` when the member
  asks for `.md` / Markdown as it is, or the file is material for an AI or a Skill to read later, and never says a `.md`
  cannot be put. The API's own default (`as` absent) stays `file` for every kind.
- **Overwriting** keeps the form: `DRIVE_UPDATE_KIND_MISMATCH` compares the receipt's `mimeType` (a document's is the
  Docs type, a `.md`'s `text/markdown`, a `.txt`'s `text/plain`), so a document and a `.md` never replace each other.
  A `.md` / `.txt` is a binary file in Drive's terms: it has a `headRevisionId`, which is kept forever before it is
  replaced (`DRIVE_REVISION_NOT_KEPT`), and `DRIVE_FILE_CHANGED_SINCE` applies as for a PDF.
- **No outside-resource check** (`driveDocFetchesOutside`) for a file put as is (PDF / HTML already were not): it exists
  because Drive's conversion into a document fetches images and stylesheets; a file is stored as its bytes and Drive's
  preview shows Markdown and text as text, so nothing is fetched. Material for an AI is full of URLs, which the
  allowlist would refuse. A program that later renders the downloaded file is the reader's own act.
- A scheduled job's deliverable stays a Google document (`jobDeliveryHowTo` says `as: "google_doc"`); the server does
  not force it (as for a PDF), so a job's AI could put a `.md` if its procedure asked for one.
- Unverified against real Google: that Drive keeps the metadata's `text/markdown` as the file's `mimeType` (if it
  reported another type, an overwrite would be refused `DRIVE_FILE_REFUSED` — the safe side).
- Staging: the fake's seed has a `text/x-markdown` file (`GOOGLE_SEED.salesNotesMd`, 「営業の型.md」) to pick and read.
- Test (`google-drive.test.ts` 「Markdown and text as they are」, mutation-checked): a `.md` / `.txt` / `.json` put as is (a broken JSON refused), names and
  content refused, the same folder rules, kind mismatch both ways (and text onto `.md`) refused before Google is asked,
  `keepForever` before an overwrite and its refusal, changed since, a picked `.md` read (both MIME types); app
  (`google-drive-tools.test.ts`): `as: 'file'` keeps a `.md`, a `.txt` / `.json` never a document, a broken `.json` not sent, the description's guidance; `google-drive-core.test.ts`: JSON's kind, content and form.

## Linked to a record (every company, owner decision 2026-11-13; `records.md` "Drive and PC file links")

`linkable(member, fileId)` — asked only by the records session route `POST …/file-links { target: {
kind: 'drive', fileId } }`, in a company with or without the shared folder, and only **after every record
check passed** (`recordEngine.fileLinkBeforeDrive`: records on, the record exists and is readable, the
body, the version, not linked already; a refusal there asks Google nothing): the member's own live
pick of a file, or a file **their own** put made (`putOfFile`: ACB created it, so `drive.file` opens it;
another member's put is not theirs) (else 403 `DRIVE_NOT_PICKED`, nothing asked of Google), `files.get` with **their own**
token (`id,name,mimeType,trashed,headRevisionId,version`), then the content read as `read` does
(export / download, ≤ 10 MB) only to compute its sha256 — nothing of it kept or logged. Never called
for anyone but the member linking, never to look at a file someone else linked: other readers get
the row without its name and open it in Drive. The app's 「Google Drive のファイルをつなぐ」 (on every company's task card and 案件・プロジェクト card) first offers
the member's own files (`createDrivePicking().ownFiles` → `tasks:driveChoices`; `tasks-ui.md` "Linking
files"; `tasks:linkDriveFiles(…, { chosen })` links them without the Picker) and otherwise is this
connector's Picker flow (`createDrivePicking().pick(companyId, 'files')`, composed in `main.ts` into
`tasks:linkDriveFiles`; a pasted link: `{ fileIds }`, "Picker and its token" above, straight to the
Picker). The card's button is off with
「…会社の管理者による準備が必要です…」 while `MyGoogle` says Google is unavailable or `drive` is not in
`companyFeatures` (the Picker not registered; `driveLinkView`, `client/shared/google.ts`, from
`google:status`; stopped by the operator or the server not ready → the app's usual `GOOGLE_UNAVAILABLE_TEXT`
instead), says before the first press that Google will ask, for the chosen files only, and ignores a
pasted / dropped link — and does not open its own list — while the chooser is already open (no second window).
The AI reads a linked file only with `drive_read` (its member's own picks and puts).
**Owner FB 2026-11-14** (`tasks-ui.md` "Linking files"): while Google's chooser is open the card says 「ブラウザで Google Drive の
画面を開いています…」 with ［やめる］ (`tasks:cancelDrivePick` aborts the pick's signal: the ticket is closed, nothing linked);
the result tells `ended: cancelled | timed-out` apart (a time-out is said, a cancel is not) and `notUsable` (picked files
that were not kept, in one sentence). A pasted link whose files are all the member's own (live picks, own puts:
`tasks:driveChoices`) is linked without the chooser (`linkable` checks each again). Linking any file type and
「確かめ直す」 are above ("What a pick says", "Why a files pick is made") and in `records.md`.
When a linked Drive file is used as a decision material or an attachment, its fileId, revisionId and
sha256 enter the record's ledger and are visible to every reader of the record; the file's name is not
included (it stays the linker's).

## Asking before a put (owner decisions 2026-11-14)

Before: a folder (or a file being updated) people outside the company could see refused every put of the AI
(`DRIVE_FOLDER_SHARED_OUTSIDE` / `DRIVE_FILE_SHARED_OUTSIDE`), and a private folder's file could never go to Drive — the
member copied by hand, past every check. Now, **in a consultation** with the app's card, the member decides:

- **Who sees the place** (`driveAudience` in `shared/core/google-drive.ts`; for an update the folder's and the file's own
  permissions together, `driveAudienceUnion`): `anyone` (a link for anyone), `outsideDomains` (the domains of every
  outside permission; `?` for an unknown kind), `outsideKey` (exactly who outside: each address, domain, `anyone`),
  `insideOthers` (`domain` — the whole company — or how many people / groups besides the member; the member's own address
  is the grant's `accountEmail`, without it everyone counts) and `insideKey` (exactly who inside: a count can stay the
  same while the people change — Codex, 2026-11-14).
- **A plain file** (`judgeAudience` in `put`): nobody outside → put as before. Someone outside → a consultation's AI whose
  app says `askAudience: true` gets 409 `DRIVE_PUT_NEEDS_CONFIRMATION` with `confirmation { id, fileName, update, edited:
  false, audience { anyone, outsideDomains, insideOthers, privateSource, trustOffered } }`; nothing is sent, the content
  waits on the server (`google_drive_overwrite_confirmations`, now any kind and a new file too — rebuilt once by
  `migrateDrivePutConfirmations`; at most one waits per file for an update, per request key for a new file). A scheduled
  job's run (nobody to press), a token without a consultation, or an older app: refused as before.
- **「このフォルダはもう聞かない」** (`google_drive_folder_trust`, the member's own, per folder): offered on the card only for
  a plain file and no link for anyone (`trustOffered`); kept at the press (`trust: true`, only where it was offered) with
  the sha256 of `outsideKey`. A put whose people outside are exactly those goes straight in; anyone else outside, or a
  link for anyone, asks again. Never for a job (refused before the trust is looked at) or an older app. 設定 → Google
  lists them (`GET /me/google/drive/trusted-folders`) with 「聞くように戻す」 (`DELETE …/:folderId`, 404 when none); a
  member removed from the company loses them (`forgetMember`).
- **A private folder's file** (`privateSource: true` — the app reads it only when it can ask, `allowPrivate`, and sends
  it only to a server whose status says `privateSourceChecked`; else refused in the app as before, nothing sent): anyone
  outside → 403 `DRIVE_PRIVATE_SHARED_OUTSIDE` (trusted or not, pressed or not); only the member sees the place → put at
  once; people in the company see it → the card (never trust; the sha256 covers exactly who inside, `insideKey`), and
  without the card or in a job → 403 `DRIVE_PRIVATE_SHARED`. A folder in a shared drive (`driveId`) counts as seen by
  others for a private folder's file (its members may not be listed under `drive.file`): always the card. The flag is kept
  on **every** waiting put (`private_source`), also one asked only for someone's edit, so the press checks it again. The server cannot see the PC's folders: it trusts the app's flag as far as the
  member's own AI could anyway put their own file — the flag only adds checks. (Not closed here, as before this rule: the
  AI's own file tools can copy a private folder's file to a plain place, and that copy is a plain file. The record token
  stays in main; the AI never writes the request body.) Private folder names never travel: only
  the file's name, as for any put.
- **The press** (`POST …/overwrite-confirmations/:id { action, trust? }`, session only, as for an edited document): runs
  the put again with the waiting content (`askAudience`, `askPerson`, `privateSource` as asked) and writes only while the
  place's people are exactly those shown (`audienceSig`; fewer counts as changed too), else 409 `DRIVE_SHARING_CHANGED`
  and the card closes. A request asked again reuses a waiting card only when it is as private as before (`privateSource`). An update
  of a Google document someone edited **and** seen outside asks once (one card with both). The answer says `update`.
- **The card** (`DriveOverwriteCard.tsx`, `DRIVE_PUT_ASK_WORDS`, `driveAudienceLines`): 「社外の人も見られる場所に置きます」 /
  「非公開フォルダの資料を、ほかの人も見られる場所に置きます」, the domains (never addresses) or 「リンクを知っている人なら…誰でも」,
  how many inside for a private folder's file, ［置く］ / ［上書きする］ ［やめる］ and, where offered, the checkbox. The AI's
  text names nobody (`state: 'waiting-for-member'`).
- Unverified against real Google: that `permissions.list` under `drive.file` lists a shared drive's members for a folder
  in it (if not, a plain file's put sees fewer people; a private folder's file asks anyway, above).
- Tests: `server/tests/integration/google-drive-audience.test.ts` (older app refused; card, same request same card,
  another member 404, the press writes exactly that once; people changed while asking; trust for exactly those people,
  one more person or a link for anyone asks again, a forged anyone trust lets nothing through, the list and taking it
  away; an update asks with `update: true`; an edited document seen outside asks once; a private folder's file outside
  refused, only-me straight, company → card without trust, people inside changed while asking — also the same count with
  someone else —, a shared drive always asks, a document asked only for an edit stays private at the press; leaving
  member's trust),
  `job-deliverables.test.ts` (a run never asks, outside or private), `tests/unit/drive-put-confirmations-migration.test.ts`,
  `permission-matrix.test.ts` (the two routes and their CROSS row), `client/tests/drive-put-audience.test.ts` — mutation-checked.

## A put left half-done

A put's receipt is `sending` from `claimPut` until Google's answer is kept. A process that stops in between (a crash, a
restart, a restore) leaves it `sending`, and the same request (the same key) would answer `DRIVE_PUT_IN_PROGRESS` for
ever. The server clock's `driveSweep` (`googleDrive.sweep`, every company, records on or off) makes every receipt
`sending` for more than `PUT_INTERRUPTED_AFTER_MS` (15 minutes) `unknown` (reason `interrupted`); from then on it is
looked up by its `acbPutId` on the next repeat or `GET /puts/:putId` like any lost answer (found → `done`
`found-by-correlation`) — **never re-sent**. S10b's `outcomeOf` already counts `sending` as unknown. A late answer still
settles it (`settlePut` takes `sending` or `unknown`); a late refusal does not remove it (`dropPut` removes only
`sending`), so it stays `unknown` — nothing is uploaded twice. A waiting overwrite left `writing` is not touched: its press answers
`DRIVE_CONFIRMATION_BUSY` until it is pruned (the AI asks anew); the put underneath is the receipt above.
Test: `google-drive.test.ts` 「a put left `sending` by a stopped process」 (before: in progress; after: unknown, found,
nothing uploaded again; a receipt within the bound untouched) — mutation-checked: the sweep's call, the bound.

## What a consultation put, for とまり (orchestrator stage 2b)

`createDriveTools` takes `onPutDone`: a `drive_put` whose structured answer is `done`, not `existing` and not an update
tells the file id, the put id and whether the local file was in a private folder (`privateSource`) — never the name or
the link. とまり keeps it for the handed consultation's 「作ったもの」 and opens a file's page built from its id only
(`driveFileViewUrl`: `https://drive.google.com/file/d/<id>/view`, `isDriveId`). A put done later (the card, `unknown` →
`done`) is not told and not listed (the list is 「作ったと分かったもの」, never a guess). Test: `client/tests/tomari-made.test.ts`.

## Not yet

A person-side put (session route + card), a record ledger entry linking a put to a まとまり (a put in a consultation about a
やること is linked to that やること, above), a Drive **folder** linked to a record (a pasted folder link says 「…フォルダは、まだつなげ
ません…」, `hasDriveFolderLink`). Spreadsheets and Slides output; another connector's file storage (OneDrive,
Box: its own `deliveryPlaces` kind, `connector-roles.md`).

## Tests

Usability fixes (owner FB 2026-11-14), mutation-checked: `server/tests/integration/google-drive-ux.test.ts` (one entry per
file, paging, `?fileId=` and another member's file; refused reasons and the page's sentence; `purpose: link` keeps a Word
file, `read` does not, a folder ticket is always `read`; a folder seen outside said; `notLinked`; the document refusal's way
out; `picker-not-configured`), `server/tests/unit/record-typed-links.test.ts` 「…checked again by its linker」 (records.md),
`client/tests/google-drive-ux.test.ts` (the overwrite's per-file check, ［やめる］ aborting the pick, the pasted own file
linked directly, `drive_pick_files { fileIds }`, the instructions after a cancel / time-out, `drive_put_check`, `readScope`,
作業フォルダ, the instruction-only provider, the 5-minute consent wait, the Drive switch, a linked file's `content`),
`client/tests/ui/task-card.spec.ts` (「the chooser open in the browser…」, 「linked Drive files say what ACB could not read…」).

`server/tests/integration/google-drive.test.ts` (fake Google, practice redirect; 「a picked file linked to a record」, including 「every record check comes first」; 「a put in a consultation about a task」: the receipt's facts, the AI as the actor, the name to the linker only, a replay never links again, a failed record check keeps the put done, the own-files list and another member's refusal; 「Google documents and overwriting」: HTML / Markdown as a document and every other form refused, an update keeps the id and link with a new version and is never sent twice, the key reused with another target, not the member's own put / another folder / another kind / another member — refused before Google is asked, a file moved away or shared outside by itself refused with nothing sent, a lost answer found, the task's link following the newest revision; the document baseline: kept after real Google's post-import move (file +4 s, its one revision +3 s, as observed after settling) and an untouched document updated again and again; not kept when a time is outside the 60 s window after the upload or before it (the file's or the newest revision's; a time not in RFC 3339 UTC form), the newest revision keeps moving (`still-settling`), a second new revision (even the member's own), an import merged into the revision before or the previous baseline's revision gone, the newest revision's or the file's time still moving (the read limit and the time budget), the quiet period (a move after it is seen; half of it is not enough) and the gap between reads (moves on the observation's virtual clock; without the gap, two reads agree on the old time), the merged colleague-then-member edit documented as the accepted residual, or any revision is not the member's (also under the member's own newer one, on a later page, without its author) or the file's last modifier is not, or a later page is unreadable; each dropped step and each refused part logged with nothing of the file and a malformed time as `unusual`, a later time on the same revision refused — mutation-checked (each of (a)–(e), the quiet period and half of it, the gap, the budget, the read limit, the file's time in the agreement, the observed time kept); not reachable, kept as defence: an
update's `fileId` taken from the receipt rather than Google's answer, and the link following only a changed revision) and
「HTML and JSON are read as text; the AI reads back its own puts without a pick」 (mutation-checked: HTML / JSON in
`DRIVE_READ_AS` (read, pick, the Picker config), the own-put branch, `putOfFile`'s member, company and `done` filters, a
folder pick is not a file) and
`server/tests/integration/job-deliverables.test.ts` (a job's run: `jobs.md`) and
`server/tests/unit/google-drive-core.test.ts` (the link parser: Google's hosts only, look-alikes,
other schemes, folders, bad ids refused); `client/tests/google-drive-tools.test.ts`;
`admin/tests/integrations.test.tsx` 「Drive の ファイル選び」 (`<origin>/*`). The pick ticket
(`google-drive.test.ts` 「the Picker in the member's browser」, mutation-checked): no ticket without the
permission, stored as its sha256, the config once, expiry (page and app), another company's or a forged
ticket, a member who left, another member cannot read / close it and the picks are the ticket member's,
a pick only after the config, the ticket's mode, at most its maximum, Drive ids only, checked and
counted by `checkPicks`, closed after the result, the app's cancel, a released app's route fails closed,
the fragment taken off the address, `connect-src 'self'`, the page end to end and with staging's
stand-in; in the app (`google-drive-tools.test.ts`): only the server's page with a ticket of the right
shape is opened, the ticket in no AI output / record-token request / log, the session to start and wait,
cancelled / failed / the AI stopped (also while a `picked` answer was in flight) / the page never opened
/ a 401 / the backstop, a pick being kept past ten minutes waited for, a stalled request ended by its
limit or a stop, each result acknowledged — the client's shape check and `drivePickerPageUrl`'s are
each other's back-up (one mutated alone survives). Also (server): the ticket found by its hash and
served from its own company, the saving grace, results kept until acknowledged and through a later
start's pruning, the open-ticket cap, `drive` turned off, the app closing the ticket while Google was asked
for the token or about the picks (nothing handed out, nothing kept), the full CSP, the result's
`keepalive`, one retry then a cancel, the close-tab cancel, `setAuthUser`. Mutation-checked: the Picker
token's scope check and the narrowing parameter, `drive.file` before asking Google, the Picker
registration, picks verified with Google, folder picks are folders, read / put only picks of
the right kind, the act token, the MIME / name / content / sha checks, the outside-sharing
refusal, the receipt's idempotency and key reuse, the lookup after a lost answer, the put's link only
for a new put, a link refusal never failing the put, own puts only (list and `linkable`); in the app:
tools only when available, put only with act, consent before the Picker, preselected ids only as
Drive ids and only for files (the ticket, `typed-file-links.test.ts` for main, the page's own
filter and mode check in `google-drive.test.ts`, which also checks the CSP hash is the script served), the path checks
(outside, link, `.git`, nested repository, private list, left out), kind and content, the
picked ids filter, the request key, the topic's record id on a put (never the AI's).
