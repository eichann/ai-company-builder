---
paths:
  - "client/src/features/chat/**"
  - "client/electron/chat-history-store.ts"
  - "client/electron/chat-history-archive.ts"
  - "client/tests/chat-history-archive.test.ts"
  - "client/tests/auto-archive.test.ts"
  - "client/electron/features/tomari/archive-use.ts"
  - "client/electron/features/chat-history/**"
  - "client/electron/ui-stream-limits.ts"
  - "client/shared/chat-history*.ts"
  - "client/tests/chat-history-store.test.ts"
  - "client/src/features/chat/chat-rendering.test.ts"
  - "client/tests/chat-header-ui.*"
  - "client/tests/chat-reply-cleaning-ui.*"
  - "client/tests/chat-rich-reply-ui.*"
  - "client/tests/ui/fixtures/reply-html-traps.ts"
  - "client/tests/ui-stream-limits.test.ts"
  - "client/shared/chat-server-api.ts"
  - "client/electron/chat-server.ts"
  - "client/src/features/chat/chat-server-client.test.ts"
  - "client/tests/chat-panel-helpers.test.ts"
  - "client/tests/ui/chat-*.spec.ts"
  - "client/src/app/ChatWindowApp.tsx"
  - "client/shared/chat-windows.ts"
  - "client/electron/features/chat-windows/**"
  - "client/tests/chat-window*"
  - "client/tests/ipc-chat-windows.test.ts"
  - "client/shared/tool-display.ts"
  - "client/electron/tool-display-stream.ts"
  - "client/tests/tool-display.test.ts"
  - "client/tests/tool-rows-real-path.test.ts"
  - "client/shared/acb-tool-displays.ts"
  - "client/electron/records/tool-providers.ts"
  - "client/shared/record-drop.ts"
  - "client/tests/record-drop.test.ts"
  - "client/shared/record-mentions.ts"
  - "client/tests/record-mentions*"
  - "client/tests/ui/record-mentions.spec.ts"
---

# Chat panel, chat history store and chat rendering

Long conversations froze the app before (a subagent's 277 MB of image reads flowed into UI
messages; one history save blocked the main process for 124 ms). These rules keep a 564-message,
~8 MB history responsive; `client/tests/perf/` holds the numbers (`testing.md`). Agent behaviour
is in `chat-and-agents.md`. Full text: `docs/architecture/chat-and-agents.md`, `chat-panel.md`
(internal).

## Chat panel layout (R6)

`src/features/chat/components/`: `ChatPanel.tsx` (tabs, sidebar, settings overlay) → `ChatConversation.tsx`
(one tab, `ChatPanelChat`, memo: hooks + composition) → `ChatHeader.tsx` (the list toggle, the
consultation's name, its state while a turn runs, stop, ＋ and 「…」 — nothing else; 「…」 holds
引き継ぎメモ, the Markdown display, 「別ウィンドウで開く」 and the settings; the name truncates first, so
the buttons stay inside the pane down to 280 px), `ModelMenu.tsx` (the one switch of the model,
「考える強さ」 and 「返事の形」 (ふつう／リッチ, per consultation; a new one starts リッチ, "Diagrams in a reply"), per agent, beside the input; never clipped), the usage meter (in the input's row; its details on `document.body`, fixed, kept in the window: `src/shared/ui/HoverTooltip.tsx`, `tests/ui/chat-usage-popover.spec.ts`), `ChatMessageList.tsx`
(`MessageList`, `MessageItem`, `UserMessageBubble`), `ChatComposer.tsx` (`ChatInput`: voice input,
dropped files and images in `ComposerAttachments.tsx`, and the text input
`CodeMirrorChatInput.tsx` — its editor setup in `chatInputEditor.ts` — or the debug
`LegacyTextareaChatInput.tsx`), `ToolApprovalBanner.tsx`, `QueuedSendChips.tsx`,
`ChatAuthGate.tsx`, `ChatAuthSettings.tsx`. Per-agent UI (sign-in cards, model pickers) is the
one place an added agent brings its own controls; everything else asks the registry (`agentCan`).

- **Only what needs the member stands out** (chat UI memo 2026-12-16, owner decisions: items 1–7, no flag; item 8
  「明日の朝まで隠す」 was taken out after the demo). **Each item is removable on its own** (owner: "if something feels
  awkward I want to delete just that part"): its own module and test file, one thin hook or prop where it meets the
  conversation:
  - **A finished reply's work is one line** (`turnSummary.ts`, `MessageParts` `foldWork`): once a reply has ended, its
    tool rows, 「考えたこと」 and work notes fold into 「記録を 3 件読み、メールの下書きを 1 件作りました（開く）」 (rows counted
    per `many`, in the AI's order, three kinds then 「ほか N 件」; only work that was done is named as done, and every
    call that did not work — a subagent's own failure included — or never finished is said apart); the answer, cards and questions always
    show. The last reply while its turn runs or failed stays whole. A kept conversation keeps its own 作業メモ fold.
    「作業の見え方：まとめだけ（既定）／全部見る」 in the header's 「…」 (`appStore.chatWorkView`, localStorage, this PC).
  - **「考えたこと」 starts closed**, in muted tokens.
  - **Sending while the AI works is just sending** (owner FB on the demo: no choice before sending): the send button
    and ⇧⌘Enter make the message a small chip above the input, 「終わってから送る」 (`QueuedSendChips`,
    `useQueuedSendChips`); **⌘Enter** tells it to the running work (`useSteering.sendWhileRunning(item, 'now' |
    'after')`; the composer's `onSend(…, now)`), else it waits as a chip all the same. The placeholder says it in one
    line (「作業が終わったら送ります（⌘Enter で今すぐ伝える）」). Pointed at or focused, a chip shows ［今の作業に伝える］
    (only where the agent steers and the chip is words only and not taken already: `steerable`; it stays in its place,
    「今の作業に伝えています…」, until the answer is back; delivered, it leaves the chips and shows in the reply as
    「作業中に追加した指示」, never editable; not delivered, it waits like the others), ［直す］ (inline, several lines; words
    only, images kept, the own-words mark dropped: `editedQueue`) and ［消す］ (back into the input, never lost; a steer
    part the AI took but did not read leaves the reply too); a drag or Alt+↑/↓ moves it (`movedQueue`). **Every chip
    action names the message by its id** (`QueuedSend.id`), never its place. **Nothing goes out while a chip is held**
    (`hold`: being told to the work, or open in 直す; `queueHeld`): a turn ending meanwhile waits for the answer or for
    決める／やめる, and a message sent meanwhile waits with them (`ChatConversation`'s send treats a held queue as a
    running turn), so a late answer never lands in another turn and an edit is never sent unsaved. One 直す at a time.
    Focus stays on the chip after 直す, a move or 今の作業に伝える (on the one in its place when it went); a steer part
    taken out by 消す is kept out until the turn ends (a streamed chunk rebuilds the reply).
  - **⌘F 「この相談の中を探す」** (`ConversationSearchBar`, `conversationSearch.ts`): every message's readable words
    (never an app instruction or an automatic start) — **as drawn** (audit 12-17 H13): the member's words as typed; the AI's
    as Markdown (or as typed with 「マークダウンで表示」 off): a record it named is its words on screen (`recordMentionWords`:
    the title while the resolver's answer is fresh, 「見られない記録」, else 「記録」 — never asked by the search, so an older
    message not drawn yet is 「記録」; in a reply drawn as a rich frame always 「記録」), a fenced block as written, never the
    AI's bracket words or `acb-record:`; a record address in any other shape — encoded included — leaves that part out of
    the search (fail closed); the hits are read again with each title answer (`useRecordMentionAnswers`) and the hit shown
    is kept by message; an instruction added while the AI worked and a relayed message are searched as drawn
    (`steerShownText`, `relayPartsOf`: never the frame), newest first, NFKC + case folded; a hit in a message not drawn yet
    is reached through `MessageList` `reveal`; the words are marked with the CSS Custom Highlight API
    (`::highlight(chat-search)`), at the characters the folded match came from (`matchRanges`, a character with its
    joining marks — ｶﾞ — folded as one); closing calls off a
    highlight still waiting for its frame. Known gap: a hit in a folded work note is found but not opened.
  - **「この相談は長くなっています。引き継ぎメモを作って新しくしますか」** (`consultationLength.ts`: 120 messages or 150,000
    characters, judged between turns), only for an agent that keeps a hand-off memo (`handoff`): ［引き継ぎメモを見る］
    ［新しい相談で続ける］ (only where the agent reads other consultations, `references`: a new tab, its input given the line
    that asks the AI to read the old one's memo, naming it by title and id) ［今はこのまま］ (for this tab).
  - **The Mac notification and the badge** (`client/shared/chat-attention.ts`, main `features/chat-attention/ipc.ts`,
    renderer `useChatAttentionReport`): the main window's chat reports conversation ids that wait for the member
    (needs-you, failed) or whose reply came unseen, and the one on screen in the focused window. No content (how many
    and where), at most 5 a day per company on this PC, one per consultation while it keeps wanting the member (seen on
    screen counts as told), the Dock badge = how many want the member now; written before shown. A clock gone back keeps
    the later day and its count (going forward again starts no new day); a store that cannot be read (not missing:
    unreadable, not JSON, or not the shape written) gives the badge only — no notice, the file untouched. Known gaps: "on screen" is the tab
    shown in the focused window (a folded chat pane or the settings over it still counts as on screen), and restored
    tabs report one by one as they load.
  Tests: `src/features/chat/turnSummary.test.ts`, `queuedSends.test.ts`, `conversationSearch.test.ts`,
  `consultationLength.test.ts`, `client/tests/chat-attention.test.ts`, `tests/ui/chat-panel.spec.ts` (the folded line;
  the chips: button waits, ⌘Enter steers, 今の作業に伝える, 直す, Alt+↑ and a drag, a late answer and an open edit hold
  the queue, 消す takes an unread steer out of the reply; ⌘F into an undrawn message; the long line). Demo:
  `client/tests/chat-ideal-demo-ui.html`.
- **A quiet screen** (owner FB 2026-11-27, like the Claude and ChatGPT apps): the list of
  consultations starts closed where no frame gives `consultationList` (`ChatPanel` `listOpenAtStart`, only preview pages pass it; opened
  with the header's toggle, it sits beside the conversation, or over it in a pane under 680 px); in the destination
  frame the frame gives `consultationList` (placement `beside` | `over` and the open state it keeps,
  renderer-structure.md "The consultation list in the destination frame"): entering `beside` opens the list, entering
  `over` folds it, and within one placement only the member's toggle opens or closes it (no effect); the conversation
  always stays;
  the header shows only the above; the input's frame holds one bottom row (`ComposerRow.tsx`: voice
  input on the left, the usage meter, `ModelMenu` and send on the right; it wraps instead of
  clipping); how to send is said once, in the placeholder (the row shows the suggestion's keys only
  while one is offered); the voice input's explanation is its button's tooltip, and what needs the
  member's eyes (recording, the level, the microphone settings, a problem) opens above the input
  (`VoiceInputControl` `panelHost`); 「引き継ぎメモ：…」 shows under the header only once a memo
  exists or is being made (`HandoffControl`, opened from 「…」 otherwise); the AI's reply is plain
  text (no bubble), the member's own words a `surface-sunken` bubble; tool rows are drawn at full
  strength (no fade) in `text` / `text-muted`. `useAgentModelSelection` returns one object while
  nothing changes, so the composer's switch (memoised in `ChatPanelChat`) does not re-render
  `ChatInput` per streamed chunk. Tests: `tests/ui/chat-screen.spec.ts` (list closed at the start,
  the header's contents and fit at 280–720 px with a running turn, the switch whole and working
  for both agents, the memo line, one line about sending, no bubble, tool rows' contrast);
  `chat-header-ui.html?list=open` opens the list for the specs that test it, `?handoff=saved` gives
  a memo, `?voice=1` a working microphone.

- **A pinned, kept conversation** (とまり's, `chat-and-agents.md` "とまり's conversation"; composed by AppShell from
  `features/tomari`, the chat imports none of it): `ChatPanel`'s `pinned` draws its row first in the list (`ChatSidebar`
  `top`) and keeps it mounted as a layer of its own, not one of the tabs (never remembered, closed, discarded when blank,
  or moved to a window of its own); showing it hides the active tab, and any tab shown or opened takes its place again.
  Its row stays at the top of the list while the list scrolls (owner FB 2026-12-01 #56; `ChatSidebar` `top(stuck)`: a 1px
  edge above it, watched by `useInView`, says when it is stuck), drawn as one line then (`row({ compact })`), with the group
  headings sticking under it (their `top` is its measured height). Test: `tests/ui/chat-automatic-consultations.spec.ts`.
  Besides its own `request` (とまり's box: `pressedSend`; ［まとめを聞く］: `appSend` — the app's words with the id the app
  chose, `appSent`, never a mark, once per id) it takes `insertText` / `focusInput` only (and no record dropped on its input) — a new consultation or 「AI に直してもらう」 goes to the
  tabs. `ChatPanelChat`'s `kept`: its own store (`KeptConversationStore`: `useChatHistory` reads, saves and flushes
  through it, never the history; `startNewChat` refuses), its answerer's name and face (`MessageList` `assistant`), a
  strip under the header, a panel over the messages, thin lines after messages (`linesAfter`), its empty hint and
  placeholder; no hand-off memo; and 止まりました ［続ける］ when its turn failed or was cut off (`beforeContinue`, then the
  last words again). App lines (`metadata.appLine`, history `appLine`) are drawn as 「アプリより」, for any
  conversation; a kept conversation may draw something under each by the line's id (`kept.appLineExtra` →
  `AppLineExtraContext`, `src/features/chat/app-line-extra.ts`: とまり's rows read now; under a finishing's line
  `tf-<group>-…`, `TomariFinishLine` with the member's own words and ［仕上げる］／［ある分で仕上げる］／［やめる］ while main's
  view still offers them) — the line's words stay the app's.
  Test: `tests/ui/tomari-conversation.spec.ts`, `tests/ui/tomari-asked.spec.ts` 「under とまり's line…」.
- State lives in `hooks/`, one concern each: `useConversation`, `useChatDraft`,
  `useChatRequestContext` + `useChatTransport`, `useMessageAttachments` +
  `useAttachToLatestUserMessage`, `useChatHistory`, `useTitleGeneration`, `useAgentInteractions`
  + `useToolApprovals`, `useSteering` + `useQueuedSendFlush`, `usePromptSuggestion`,
  `useStreamingChat` + `useRateLimitsRefresh`, `useChatAutoScroll`, `useConsultationStatus`, `useAgentModelSelection`,
  `useChatTabs`, `useAgentAuth`, `useChatServer`; the composer's `useComposerAttachments` and
  `useSlashCommands`.
- The composer fills `apiRef` (`ChatInputApi` in `useChatDraft.ts`, through
  `useImperativeHandle` in `ChatComposer.tsx`: the text input's own `ChatTextInputApi` plus the
  attachments, `getAttachments` / `setAttachments`); the conversation writes drafts, voice text and
  `chat.insertText` (`replaceText`) through it. The CodeMirror editor is made once and reads props through
  `useLatestRef` (`src/shared/hooks/`); only editability, placeholder and suggestion are pushed in.
  `useComposerAttachments` reports the attachment count when it changes (`onAttachmentsChange`,
  read when the member leaves a tab). Tests: `tests/ui/chat-composer.spec.ts`.
- **A message that did not go out comes back whole** (text, images, file references): 消す on
  a waiting message, a stop or an error with messages waiting (`useSteering` `returnToInput`), and
  a send cut short because a new conversation started in the tab while its images were read. The
  rule is `queuedSends.ts` `returnedToInput`: what the composer holds first, then each message in
  order, every image kept (past the 4-image drop limit: it was accepted once), file references once
  each. The drop limit counts only what is dropped now (`useComposerAttachments`: the room left,
  the rest refused with 「画像は最大4枚までです」) and never removes an attached image; a send takes
  all attached images (no count limit after the composer). Tests: `tests/chat-panel-helpers.test.ts`,
  `tests/ui/chat-panel.spec.ts` 「a waiting message comes back whole…」, 「images returned past the
  drop limit…」.
- Other features reach the chat only through commands: `chat.newConsultation` (a skill's 実行)
  and `chat.insertText`, handled per pane in `ChatPanel.tsx` and passed to the shown tab as
  `inputRequest` (`commands.md`), which `ChatPanelChat` carries out; there is no store field for
  chat input. The requests a tab takes while not shown are `aiTurn` (the automatic 「AI の番」
  in a fresh background tab, `ai-turns.md`), `hiddenStart` (a consultation main starts there — とまり's hand-offs —,
  `chat-and-agents.md` "とまり hands work to a consultation"; each background tab has its own request,
  `useBehindRequests`) and `relay`: 「伝える」's words for a consultation the main pane opened
  behind the shown one for them (`chat-and-agents.md` "Passing words to another consultation"). `chat.askToFix` (「AI に直してもらう」, `chat-and-agents.md` "In-place
  fixes") is the request `inlineFix`: the shown tab sends it into **its current consultation** (not a new one) unless
  anything of the tab runs or waits (`tabBusy`; then answered `busy`), waits for the turn that carried it to end
  (`inlineFixRef`, settled in `onFinish` with `inlineFixTurnAnswer`) and answers the command with the reply; a send that
  never went out (its save failed) is answered `failed`, and the member's draft in the composer is neither cleared nor
  replaced by it (`besideComposer`). Any request that replaces one still waiting for the tab answers that one `busy`.
- **Several chat panes** (refactor 5-7, preparing D8's split screen; one pane today). Nothing
  assumes one chat on screen:
  - `isShown` (was `isActive`): the tab its pane shows. Scrolling to new messages, the save on
    leaving a tab, 「新着」 (a turn that ends while not shown) and blank-tab discarding go by it;
    two panes each show one tab.
  - The input in use is the chat pane the member used last (the command registry's active
    target, fed by focus): `chat.*` commands without `pane` and the voice key
    (`chat.toggleVoiceInput`, caught once per page by `hooks/useVoiceShortcut.ts`) go there.
    Esc and leaving the window cancel only a recording in progress.
  - A consultation is open in one pane at most (`chatPanes.ts`; panes publish their open
    consultations): opening one another pane has shows it there. Test: `chatPanes.test.ts`.
  - Tabs are remembered per pane: `chatTabs:<company>` for `chat` (unchanged),
    `chatTabs:<company>:<pane>` for another (`chatTabsStorageId`).
  - The consultation windows close when the last chat pane goes (`useChatWindows`).
  UI tests: `tests/ui/chat-panel.spec.ts` 「two chat panes」 (`chat-header-ui.html?panes=2`),
  `tests/ui/voice-input.spec.ts` (`voice-input-ui.html?panes=2`).
- Order inside `ChatPanelChat` matters: `useConversation`, `useChatDraft`,
  `useChatRequestContext`, `useMessageAttachments`, `useChatTransport`, `usePromptSuggestion`
  and `useSteering` run before `useChat` (the transport and onFinish read their refs or report
  the turn to them); `useChatHistory` / `useTitleGeneration` after it; `useQueuedSendFlush` after
  the send function. Keep that order when moving code.
- The transport is created once (`useChat` keeps its first one), so anything a request needs must
  be a ref the request body reads (`chatRequestBody.ts`), never a value captured at creation.
  Save bookkeeping and the draft stay in refs so timers and typing do not re-render the chat.
- Transient data parts (`data-rate-limits`, `data-agent-progress`) are handled in
  `useStreamingChat`'s `handleTransientDataPart` (`agentStatusStore`), never stored in history.
- The conversation list (`ChatSidebar.tsx`, 「AIへの相談」) shows each open tab's live status.
  `useConsultationStatus` (after the send function) derives it with the pure
  `src/features/chat/consultationStatus.ts` — needs-you (pending approval or agent question, which wins over
  working; or, once the turn has ended, a 「確認をお願いします」 request in the latest reply — kind
  `review`, eye icon, see `chat-and-agents.md`), working (with a plain-Japanese line for the running tool or the subagent progress
  line; never the command text or message bodies), failed, unseen (a turn ended while the tab was
  not active; cleared when the member leaves the tab after looking, which clears the 新着 mark) or idle — and publishes it to
  `consultationStatusStore` (keyed by tab id) only when it changes, so streaming does not
  re-render the list per chunk. `groupConversationRows` orders the groups あなたの番 › ピン留め ›
  止まりました (a failure, red) › AIが作業中 › 開いている相談 (idle open tabs: new ones, unread replies first with a
  「新着」 mark — the primary dot named 新着, design-system.md P2b —, and ones read and possibly continued) › 終わったもの (closed conversations only — closing ends one; a
  conversation closed with nothing sent and no draft is deleted, and such leftovers are not listed);
  a pinned conversation leaves ピン留め only for あなたの番. An automatic 「AI の番」 consultation closes
  by itself when its run ends well, when the member ends its record, or when its record is settled however it was
  settled, unless it holds anything of the member's (`ai-turns.md` "Closing the consultation").
  **「AI が自動で進めた相談」** (owner FB 2026-12-01 #54: 744 consultations, 212 open, most 来た連絡「…」の判断): an open,
  idle or unread consultation the app started and the member never wrote in (the summary's `aiOnly`,
  `client/shared/chat-history-summary.ts`: every user message is the app's automatic start, `client/shared/automatic-start.ts`,
  nothing steered, no draft) is grouped there, after 開いている相談 and not counted in it; the group is folded until the
  member opens it (`FOLDED_AT_FIRST`, stored as `automatic:open` once opened, so a value an earlier version stored folds
  it too). One that needs the member, failed, works or is pinned stays in its own group. Never deleted.
  **The app's automatic first message** (owner FB #55) is its instructions to the AI (tool names, versions): the
  transcript draws one quiet line 「アプリが自動で始めた相談です」 in its place (`isAutomaticStartMessage`, `ChatMessageList`),
  no bubble, no 編集; the list's preview skips it. Only how it is shown changes: the AI still receives it whole. Tests:
  `client/tests/automatic-start.test.ts`, `src/features/chat/consultation-status.test.ts`,
  `src/features/chat/conversationGroups.test.ts`, `tests/ui/chat-automatic-consultations.spec.ts`
  (`chat-header-ui.html?history=automatic`). Tests:
  `client/src/features/chat/consultation-status.test.ts`, `tests/ui/chat-panel.spec.ts`.
- A row's second line while no turn runs (`conversationLine`, `conversationRows.ts`): the draft
  (「下書き：…」), else the last words (`sessionPreview`: a reply's answer — `client/shared/reply-answer.ts`, the words
  after its last tool call, what it said once its work was done, not the notes it wrote to itself on the way, often
  English (staging 2026-11-29) —; a reply with no answer — only tool work, words only before its last call, or an answer
  without any Japanese (orchestrator design 2026-12-04 D-O4b) — is skipped for the words before it), as plain words (`plainPreviewText`, `client/shared/chat-history-summary.ts`, staging
  2026-11-29: no Markdown emphasis, heading / list marks, link targets, backticks or HTML tags, and a fenced block — a
  rich reply's slide or diagram — dropped whole; applied to a summary stored before too, display only);
  「（まだ何も書いていません）」 only while the member has sent nothing; a consultation already had with no
  words to show (one the app started) has no line — never an invitation to start. A new consultation is
  titled 「新しい相談」 (`chat.newChat`; saved titles stay). Test: `src/features/chat/conversation-line.test.ts`.
- **Empty words** (owner decision 2026-11-28, 20番-8): the line under the search box is 「N件の相談」, 「N件」 while
  searching, and nothing for an empty list, which 「まだ相談はありません。」 already says (`listCountText`,
  `conversationRows.ts`). 「N件の相談」 leaves out a blank new consultation (`isEmptyConversation`: nothing sent, no
  draft, not renamed or pinned), so a member's first day shows no count rather than 「1件の相談」; each group heading
  counts the same way (`consultationCount`; a search counts the rows it shows) and shows no count at 0. A conversation the member has not written in yet shows one line under the greeting
  (`EMPTY_CONVERSATION_HINT`, `ChatMessageList.tsx`, the consultation named by `THING_NAMES`): where to write, and that
  it stays in the list; it goes with the first message. Tests: `src/features/chat/conversation-rows.test.ts`,
  `tests/ui/chat-panel.spec.ts` 「a first day…」.
- Each group heading except あなたの番 folds its rows (owner, 2026-10-30): a button with
  `aria-expanded` and a chevron, the count (if any) still shown. あなたの番 never folds, so what the AI waits
  for cannot be folded away; a folded group with an unread reply shows 新着 on its heading.
  Folded groups are remembered per company in localStorage (`chatCollapsedGroups:<companyId>`,
  `src/features/chat/hooks/useCollapsedGroups.ts`; unreadable → all open); while the search box
  has text every group is open (`features/chat/conversationGroups.ts`), so a match is never
  hidden. Folding only hides rows: pagination counts all rows, and 「続きを読み込む」 hides while
  終わったもの is folded. Tests: `src/features/chat/conversationGroups.test.ts`,
  `tests/ui/chat-panel.spec.ts`.
- **「この件の相談」: the record open in the middle** (owner 2026-11-26, replacing the narrowed list of
  2026-11-02 and its 「表示中の相談（このことについての相談ではありません）」 box: the whole list disappearing read as odd).
  Opening a record (AppShell's `activeRecordId`, given as `focus`) never hides the list and never switches the
  consultation on screen. Above the full list, a small section 「この件の相談（N）」 lists the consultations linked to
  that record itself — as their main topic (`topicRecordId`) or by another link (`links`, UX stage 5 S6, decision 7):
  main-topic ones first — never those of the things inside it (a 案件's やること's
  consultations show when that やること is open) — from all rows, not only the loaded page (`rowsAboutRecord` in
  `conversationRows.ts`; one line each: state, title, date; pressing it opens it like its row). The full list below is
  unchanged; the same rows carry a small 「この件」 mark (`StatusBadge` `selected`). None → one quiet line
  「この件の相談はまだありません」 (no box); no record open, or text in the search box → no section.
  **A new consultation started while a record is open** (「AIに相談する」 or the header's ＋; `ChatPanel` `startNew`)
  takes that record as its topic from the start (`initialTopicRecordId` → `useChatHistory`'s `setTopic`, the same
  `topicRecordId` the first save stores, as 「相談する」 does: with M1 the store makes it the one main link). **It is linked
  when the first message is sent** (UX stage 5 S7, decision 8 of 2026-11-28): a draft saved before that carries no topic
  (`startTopicWaitsRef`), so no row is marked for words not sent, and the history answering without it (a pin or a
  rename of the saved draft) is not a take-off — the chip stays. **The waiting topic is saved with the draft**
  (`startTopicRecordId`, an optional field added in this version: not a topic, not a link, never in a summary, so the
  row is not marked and `isEmptyConversation` is unchanged; the store keeps it only on a draft with no sent message, no
  topic and not `topicDetached`, and drops it once a message is sent or a topic is set or taken off), so after a restart the
  restored draft has the chip by the input again (`restoredStartTopic`) and its first message still links it. A draft an
  earlier app saved has none and stays a plain draft; an earlier app's save drops it. Its title is read like any chip's
  (`recordViews:topics`; not readable → no chip). Tests:
  `tests/ui/chat-panel.spec.ts` 「「AIに相談する」 while a record is open…」, 「a saved draft of a new consultation about a record
  keeps its starting topic when pinned…」, 「a new consultation's draft about a record, restored after a restart…」,
  `client/tests/chat-history-store.test.ts` 「startTopicRecordId: …」. Until the member's first message this starting topic's
  chip sits above the input (a dropped record's stays under the header) (`TopicChip place="composer"`: 「このやること：<title>」, on by default); its × takes it off
  (`setTopic(null)`, plus `patch { topicRecordId: null }` if a copy is stored), so the consultation is not linked. After
  the first message the chip is the header's as for any topic. Each chat pane does this with its own `focus` and tabs,
  so stacked panes (later) each get their own chip. Tests: `src/features/chat/conversation-rows.test.ts`,
  `tests/ui/chat-panel.spec.ts` (「a record open in the middle…」, 「a record with no consultation…」, 「「AIに相談する」
  while a record is open…」; preview `chat-header-ui.html?history=record&focus=task-0000aa|task-0000cc`,
  `SCREENSHOTS=<dir>` shoots the five states).
- **Link marks and 「いま見ているものの相談だけ」** (UX stage 5 S6, decisions 8・9・12・13 of 2026-11-28). The list stays
  ChatSidebar; it only adds:
  - **A row's mark**: the first linked record the member may read — the main topic when readable — (link mark,
    `ThingIcon`, title) and 「ほか N 件」 for the other readable links (`linkedRecordIds` → `linkMarkOf`,
    `moreLinksText`). Every linked id is asked through `recordViews:topics` as before; a record answered null (not
    readable) or not answered yet is neither shown nor counted, so the count never tells of a record the member cannot
    see. The search still matches the shown record's title. The topic chip in the header adds the same 「ほか N 件」
    (`TopicChip` `otherLinkIds`, from `useChatHistory`'s `otherLinkIds`: the stored links at restore and on this
    conversation's patches); the composer chip does not.
  - **The switch 「いま見ているものの相談だけ」** (shared `Switch`, under the search box): narrows the list to
    consultations linked to what is viewed now by any link (`rowsLinkedTo`; counts follow). "Viewed now" is the same
    `focus` prop as 「この件の相談」 (AppShell's `activeRecordId`): no new channel, no feature import. Its words are a
    `<label for>` of the switch, so pressing them toggles it too (staging 2026-11-29). In memory only, not
    remembered, no setting; held by `ChatPanel` (not the list), so folding and opening the list, its placement changing
    and a frame switch keep it while the same record is viewed (`frame-parity.spec.ts`, Codex review of stage 5). Nothing viewed → off, disabled, with 「やることや案件を開くと、その相談だけに絞れます」 as its
    description; closing the record turns it off (so a later record never narrows by itself); moving to another record
    keeps it on. Nothing linked → 「いま見ているものの相談はありません。」. Hiding rows never switches the conversation; a
    blank new consultation shows once stored (its first words), like 「この件の相談」.
  - **A record's 「つながっているもの」** (`recordConsultationsStore` `consultationsByRecord`) lists the consultations linking
    it otherwise too, after the main-topic ones; only a main one (`LinkedConsultation.main`) offers
    「このやることから外す」 (it takes the topic off; another link is not that card's topic). 「相談する」 continues the one whose
    main topic it is, else one linking it otherwise (`consultationAbout`, S7 below), else the 件's ("One consultation per 件").
- **One consultation per 件** (memo 62, owner decision 2026-12-02). ［この件を相談する］ (`chat.openAbout`) and 「相談する」
  (`chat.consultAbout`, not `fresh`, not a `purpose`) open the existing consultation of the record's 件 before making one:
  the record's own (main topic, then another link), else the most recent whose **main topic** is a record of its origin
  lineage (`consultationAbout`'s `sameMatter`). The lineage is `client/shared/record-lineage.ts` `originLineage`: links the
  server marks `origin` only (もとの連絡・もとの会議・AI が用意したもの・もとのタスク), up to what it came from and down to what
  came from it, never sideways (two やること of one meeting are not each other's), down only through a record exactly one
  record came from (a meeting with two or more やること opens only its own consultation, never one of theirs: independent
  review of #1080), never a まとまり / 相手 / file link, the
  member's reads only, bounded (`LINEAGE_LIMITS`: depth 3 each way, 12 reads, 16 ids). Main reads it with the session
  (`recordViews:lineage`, plain reads), and only when the record has no consultation of its own (that one opens at once);
  the chat asks it through `readSameMatter` (`features/chat/api.ts`, 3 s; offline, an
  older server or app → the record alone, as before). A lineage record counts only as a main topic, so a sibling's
  consultation that also links the shared origin is never taken; an origin's own consultation (the 連絡's, the meeting's)
  is (owner: 来た連絡 → やること, 議事録の案 → やること). A second ［この件を相談する］ before the member sent anything shows the
  tab the first opened (the pane's start topics; presses run one at a time per pane); a draft restored after a restart
  is not looked for (known gap). Nothing stored changes. Tests: `client/tests/record-lineage.test.ts`,
  `tests/ui/chat-panel.spec.ts` 「［この件を相談する］ twice opens the same consultation…」 (also: no lineage asked for a record
  with its own consultation) (both mutation-checked).
  - **Linking later** (UX stage 5 S7, decisions 1・4・13): a stored consultation's row has 「…」 (「つながりの操作」,
    `features/chat/viewedLink.ts` `viewedLinkMenu`) with 「いま見ているものにもつなぐ」 (`patch { addLink }`: never the main topic,
    never a switch of the conversation on screen) — disabled, its hint saying why, when nothing is viewed, the viewed
    record is the main topic, it is linked already, or 20 links are listed (the store refuses the 21st anyway) — and,
    while the viewed record is linked besides the topic, 「いま見ているものとのつながりを外す」 (`patch { removeLink,
    ifTopicRecordId: <topic the row showed> }`: a link that became the topic meanwhile is not taken off; the list says
    「この相談の主な話題が変わったため、外していません。…」). "Viewed" is the `focus` prop (no new channel, no feature import);
    only the viewed record is named, so nothing unreadable is. A consultation dropped on a record's 「つながっているもの」
    adds a link the same way when it already has a topic (`tasks-ui.md` "Dropping links"). The AI's topic and its
    automatic file links stay on the main link only (`server-config.ts` unchanged). `isEmptyConversation` still does not
    look at links (decision of S7): an unsent consultation with only a link is blank as before — the start topic is not
    stored until the first message, and a link alone is no words of the member's to keep.
  Tests: `src/features/chat/conversation-rows.test.ts` (mark and ほか N 件 readable only, filter by any link, main first),
  `src/features/chat/viewedLink.test.ts` (what the menu offers and why not), `tests/ui/chat-panel.spec.ts` 「a row's 「…」
  links it to what is viewed now…」,
  `src/features/chat/recordConsultations.test.ts`, `src/shared/ui/consultationLinks.test.ts` (no detach for a non-main
  link), `tests/ui/chat-panel.spec.ts` 「links besides the main topic…」, 「「いま見ているものの相談だけ」…」 (preview
  `chat-header-ui.html?history=record&links=1&focus=<id>`).
- **A record dropped on the input** (owner, 2026-11-03 「使い心地のメモ」 #5). A record drag (a task row,
  a 探す row, a record tab in the middle; `tasks-ui.md` "Drag sources") onto the composer:
  - **The drop frame says what will happen** (`features/chat/recordDrop.ts` `composerDragOf` /
    `dropFrameText`, read from the drag types only): a file (the tree, a file tab, a found file, an
    image) 「ここに落とすと、AI が読みます」 — the reference behaviour is unchanged —, a record
    「ここに落とすと、この<やること／案件／会議の記録…>の相談になります」. A consultation drag is not taken.
  - **The topic**: none → the record becomes it (`setTopic`, plus `patchChatSession { topicRecordId }`
    when the conversation is already stored — this clears `topicDetached`, the member chose it; an
    unsaved one takes it with its first save). The same record → nothing to change. Another →
    asked inline above the input (`TopicSwitchAsk.tsx`): 「『A』の相談を『B』の相談に切り替えますか？」
    ［切り替える］［このまま］. The chip names the topic's kind (`TopicChip.tsx`).
  - **Read once, with the next message** (chosen over an immediate one-off turn: no AI turn the
    member did not ask for, and the member says what they want to know): the record waits as a chip
    in the composer (「やること『…』を AI に渡します」, × takes it off; ≤ 5, once each) — whichever
    way the topic question went —; the next send puts the ids in the request (`droppedRecordIds`,
    consumed once by `chatRequestBody.ts`) and in the message's metadata (`droppedRecords`, stored
    with the message, the bubble's 「…を AI に渡しました」). An edit, an app instruction or a send
    while the AI works (steering) does not take them; they wait for the next real request.
  - **Main** (`chat-server.ts`, not in an unattended step, only with record tools — Claude Code and
    Codex, Codex's read token included) reads each with the turn's token
    (`RecordTools.readDroppedRecord`: `GET /item/:id`, so only what the member may read, `people`
    for names) and builds the summary (`client/shared/record-drop.ts` `droppedRecordSummary`: kind,
    title, id, state, whose turn for a やること, the card's fields, summary, linked files with
    folder / broken marks, まとまり, 相手, other linked records, this PC's consultations about it
    (`consultationsAbout`)). `droppedRecordsContext` wraps it (「このとき1回だけ読んだ要約」: answer from it
    without tools when it is enough; it is not given again; use records_get / records_history for
    more) and it goes first in **the latest user message only** (`withTextBeforeLatestUserMessage`),
    so it stays in the agent's own session and is never re-sent. Unreadable or no record tools →
    nothing is added. Every turn of a consultation about a record that is not a やること gets only
    one line naming it (`recordTopicInstructions`); a task's is `taskTopicInstructions`.
  Tests: `src/features/chat/recordDrop.test.ts` (frame words per drag, topic decision, waiting list),
  `tests/record-drop.test.ts` (summary contents, once-only wrapper, latest message only, id filter),
  `tests/chat-panel-helpers.test.ts` (request body consumes them once; `droppedRecords` round trip),
  `tests/ui/chat-record-drop.spec.ts` (real drags from the middle's tabs, `chat-header-ui.html?tabs=1`:
  record → topic + one request only; switching asks; file tab → read, no topic; `SCREENSHOTS=<dir>`).
- **Searching the list** (owner, 2026-11-03). The box at the top of 「AIへの相談」 narrows as the
  member types (no Enter; 200 ms after the last key; an IME's unconfirmed text never narrows,
  confirming does; Esc or × empties it, and empty is the normal list, 「この件の相談」 included). It matches the consultation's title, its draft, its body (main's
  `searchChatSessions`) and the title of the record it is about: its own やること (the topic
  record), else its 案件 (the topic when that is a 案件) — `consultationLinkedRecord` in
  `client/shared/consultation-topics.ts`, the same rule 探す uses; a task consultation is not found
  by its task's 案件. Each row shows that record under its title (link mark, `ThingIcon`, title),
  with the matched part marked (`markMatches`, NFKC + case-folded as the search), and 「N件」 under
  the box. Records come from the company server through main (`recordViews:topics`: one plain
  `POST /records/topics { ids }` for all of them — up to 200, each answered as `GET /records/item/:id`
  answers it (records.md "The app's views"); an older server, known by its answer — any 4xx but
  records off and 401 — gets the old one `GET /records/item/:id` per topic id, 6 at a time; never the card's
  「開いた」 signal; not found / not allowed → null, never shown or matched; unreachable → left out
  and asked again. Before 2026-12-04 the per-record reads were the only path: 34 round trips for 200
  ids, ~30 s at a 0.7.8 startup), cached per company in
  `features/chat/consultationTopicsStore.ts` (all asked again when the list shows after a minute).
  Order and states stay as without a search. Tests: `src/features/chat/conversation-rows.test.ts`,
  `tests/consultation-topics.test.ts`, `tests/ui/chat-panel.spec.ts` 「the search box finds …」.
- Group headings are sticky within their section (owner, 2026-10-30): while a group's rows scroll,
  its heading stays at the top of the list until the next group's heading takes over. The sticky
  wrapper has the sidebar's opaque background so rows never show through. Test: the
  `history=many` preview in `tests/ui/chat-panel.spec.ts`.
- Empty conversations are deleted in two cases, by one rule (`isEmptyConversation`: never sent,
  no draft, not renamed, not pinned): closing one (`closeConversation` in `ChatSidebar.tsx`), and
  leaving one for another conversation (owner, 2026-10-30: a blank new one left behind is in the
  way). The second is `src/features/chat/hooks/useDiscardBlankOnLeave.ts`, called in
  `ChatPanelChat` after `useChatHistory` (its synchronous save on leaving lands first): when a
  mounted tab stops being the active one — which only a switch to another conversation does
  (a row, 「AIに相談する」, opening a conversation); quitting, other panels and company switches
  unmount it or keep it active — and the tab's live state is blank (`features/chat/model.ts`
  `discardWhenLeft`: history restored, no message besides the greeting, no draft text, no
  attached images or files, no running turn, send still reading its images, waiting send, approval,
  question or hand-off request — `tabBusy` in `ChatConversation.tsx`, the same rule that keeps an
  automatic run's tab open) and its stored summary is empty, its tab closes and its stored copy is deleted. It
  re-checks after reading the summaries (the member may have come back), never deletes the last
  tab (`closeTab`), and fails silently like closing. Tests: `src/features/chat/model.test.ts`,
  `tests/ui/chat-panel.spec.ts`.
- Pure helpers with tests (`client/tests/chat-panel-helpers.test.ts`): `chatSessionMessages.ts`
  (UIMessage ↔ history, conversion cache, title transcript), `chatRequestBody.ts` (the
  `/api/chat` body: same fields and order, pending attachments consumed once),
  `chatTabsStorage.ts` (remembered tabs), `queuedSends.ts` (merging waiting messages).
- A send with images reads them before anything is staged (`readImages`, then `stageImages`):
  if the tab closed meanwhile nothing more is done; if a new conversation started in the tab
  (`chat.newConsultation`; the conversation id is compared) the message is not sent into it,
  nothing stays staged for its requests, and the words and images go back into the input with
  「画像の準備中に新しい相談を始めたため、…」. Tests: `tests/ui/chat-panel.spec.ts` 「a first message
  with an image still goes out…」, 「a new consultation started in the tab while an image is read…」.
- Editing a message and resending goes through the normal send path (`sendTurn` in
  `ChatConversation.tsx`): a synchronous save of the conversation cut before the edited message +
  the new one, then send. The edited message's file references are sent again; images are not
  (history keeps thumbnails only).

## 「別ウィンドウで開く」: a consultation in a window of its own (owner, 2026-10-30)

One consultation per window still holds: a member can show 2–3 consultations side by side (two
monitors) by opening each in its own window. Pure parts: `client/shared/chat-windows.ts` (the
request / status shapes and their checks, `closeStopsTheAI`), the window registry
`electron/features/chat-windows/registry.ts`, renderer `src/features/chat/chatWindows.ts`.

- Entry points: 「別ウィンドウで開く」 on each row of 「AIへの相談」 (next to pin / rename /
  delete), the same item in the chat header's 「…」, and the command `chat.openInWindow { sessionId }`
  (`commands.md`). All run `useMoveToWindow` (`features/chat/hooks/`), handled in `ChatPanel.tsx`.
- **Never in two places.** Main keeps which window shows which conversation
  (`createChatWindowRegistry`: `claim` refuses a second window); opening one already shown
  focuses that window. In the main window: a consultation shown here leaves first (`detachSession`
  in `useChatTabs`, inside `flushSync`, so its unmount saves synchronously before the window reads
  it; the next tab shows, or a new one when it was the last); its row stays listed as open with
  「別ウィンドウで表示中」 (`windowTabs`: stand-in tabs `window:<id>`, never mounted), and clicking
  it, opening it from history or a consultation reference focuses that window instead. Tests:
  `client/tests/chat-windows.test.ts` (registry, mutation-checked), `tests/ui/chat-panel.spec.ts`
  「a consultation in its own window」.
- **Statuses cross windows.** The window publishes its tab's status as usual and reports it to
  main (`chatWindow:reportStatus`, `features/chat/hooks/useReportWindowStatus.ts`); main broadcasts `chatWindow:changed`
  to the main window, whose list groups the row by that status (あなたの番, AIが作業中, 新着 count as
  for a tab; `statusOfTab`). Test: `src/features/chat/chatWindows.test.ts`.
- **Moving needs a quiet consultation.** Turns are driven by the page (its `/api/chat` request;
  history is saved by the page), so a consultation whose AI works or waits for an approval or an
  answer cannot move (buttons disabled, `canMoveToWindow`), and **closing a window mid-turn asks**
  「AIが作業中です。閉じると止まります」 (閉じる / キャンセル, `electron-adapter.ts`): closing stops
  the AI there; what was said so far is saved on unload. A 「確認をお願いします」 wait does not ask.
  Keeping the turn alive after its page goes would need main-side turns (not built).
- A closed window's consultation returns to the main window as an open tab, not shown in front
  (`onReturned` in `useChatWindows`). Company switch, sign-out (main's `onSignedOut` too) and the
  main window closing close every window without asking; quitting closes all.
- The window (`src/app/ChatWindowApp.tsx`, `?window=chat` in `src/main.tsx`) shows only that
  consultation's chat (`ChatPanelChat` with `standalone`: no new-chat or list buttons): header,
  messages, composer, voice input, cards, review requests. Company, department and slash commands come from main (`chatWindow:getContext`,
  what the main window had when it opened); the title follows the consultation; a deleted
  conversation closes the window. Preview `client/tests/chat-window-ui.html`, spec
  `tests/ui/chat-window.spec.ts`.
- **File links open in the main window** (owner decision 3 of 「別ウィンドウで開く」). The window
  has no editor, so its own `file.open` handler (`features/chat/hooks/useOpenFileInMainWindow.ts`)
  asks main (`chatWindow:openFile`, a file-open-only channel, no generic command relay); main
  accepts it only from a registered consultation window and only for a file of that window's
  company folder (allowed roots by real location, no `..`, not in a folder left out on this
  computer, present on disk: a private folder the member cannot read is not, and no refusal names
  the path), brings the main window to the front and sends it `chatWindow:fileRequested`, which
  the main window runs as `file.open` (`useFilesFromChatWindows`, in `AppShell.tsx`). A refusal
  shows in the window for a few seconds. Tests: `tests/chat-windows.test.ts`,
  `tests/ipc-chat-windows.test.ts`, `tests/ui/chat-window.spec.ts`, `tests/ui/skill-layout.spec.ts`.

## Talking to the chat server

- The embedded chat server's HTTP contract is `client/shared/chat-server-api.ts`
  (`CHAT_SERVER_PATHS` + request/response types); `electron/chat-server.ts` parses and answers
  with it.
- It listens on `127.0.0.1`, the first port of 3300–3399 that binds: binding is the check (a
  probe-then-listen let a parallel process take the port in between, and requests reached that
  one). Tests pass `listenPort: 0` (any free port) so parallel runs never share one.
- The renderer talks to it only through `src/features/chat/chatServerClient.ts`
  (`useChatServer()` returns one client per address, memoised by port + token). Build
  `http://127.0.0.1:<port>` URLs and the bearer header only there: add a method and its test in
  `src/features/chat/chat-server-client.test.ts`. Each method keeps its caller's error behaviour
  (steer → `unavailable`, forget never throws, suggestion / title → `null` on an error status).
  `fetch` is looked up per call (preview pages swap `window.fetch`).
- Everything else the chat asks the main process goes through `src/features/chat/api.ts` too:
  `AgentSetupReads` / `AgentSetupWrites` (chosen AI, permission mode), `ApiKeyWrites` (the
  API key, a secret, on a port of its own), `CodexStatusOutbound` (the check starts Codex,
  which asks the ChatGPT account), `AgentQuestionReads` / `AgentAnswers` (choice prompts and
  approvals; an answer lets the AI go on), `ChatServerReads` (address and token) and
  `ChatOutbound` (opening a URL in the browser).

## History store (`client/electron/chat-history-store.ts`, main process)

- **Each account's own** (security review 2026-12-13 #4): everything below — consultations, the ones put away, the
  hand-off memos and the AI's resume ids — lives under `<userData>/chat-history/accounts/<owner>/` and
  `<userData>/chat-handoffs/accounts/<owner>/` (`owner` = `ownerFolderName`, a digest of server × account,
  `electron/account-scope.ts`). `features/chat-history/wire.ts` keeps one store per account and hands out forwarders
  (`forwardToCurrent`) that reach the account signed in last (`signedIn`, from `onSignedIn`); before anyone signed in a
  call fails. Putting away by itself runs for the current account only. History an older app wrote by company alone stays
  where it lies, read by nobody, until the signed-in account opens that company's folder — any way in:
  `fs:openCompanyFolder`, `git:setupCompanyRemote` (the selector), `companySetup:openWorkingFolder` (`main.ts`
  `beforeOpening` → `legacyFound`, before the folder is reachable or its identity rewritten): it moves into that account's folder when the folder's git identity is the account's email
  (`legacyOwnerIsMe`, `electron/account-scope.ts`; owner decision 2026-12-13: an update must not empty the one person's
  list) — or, for a folder without git, when the account is the first one signed in after the update
  (`services/account-folders.ts` `usedBeforeUpdate`; Codex review 2026-12-13 round 2 #4); offline setup of a clone runs it
  too and the account has none of that company yet (`handOverUnowned`); otherwise it is moved, untouched, to
  `<userData>/chat-history-unowned/<time>/` (`setAsideUnowned`) — never handed to someone else. Every `chatHistory:*` /
  `handoff:*` handler naming a company checks it is one of the signed-in account's (`mayOpen`: `GET /api/companies` once
  per sign-in, `createMyCompanies`; not known offline = allowed); the synchronous unload save asks the answer already
  there (`mayOpenNow`, `knownNow`). A save, unload save or patch of a consultation last seen under another account that
  the current one does not have is refused (`mayWrite`, 「この相談は前にログインしていた人のものなので、保存しませんでした。」): a
  turn that outlived a switch writes nowhere. Tests: `ipc-app.test.ts` 「chat history is the account's own…」, 「history
  from before the update…」, 「a write for A's consultation after B signed in…」, `chat-history-owners.test.ts`.
- One JSON file per company (in the account's folder above): `<…>/<companyId>.json`, format
  `{ sessions, deletedSessionIds }` (written compact). Unknown top-level keys are kept, so older
  app versions still read it.
- Reads come from an in-memory copy, loaded once and reloaded only when the file's identity
  (inode, size, mtime) changes while nothing is pending. Sessions are replaced, never edited in
  place, because callers may hold them.
- Writes are coalesced (250 ms) and asynchronous: write + fsync a temporary file off the main
  thread, then on the main thread hard-link the current file to `.bak` (copy where links fail)
  and rename the temporary file over it. A deletion writes at once and also replaces `.bak`, so
  deleted conversations never linger. A failed write retries every 5 s; the next save/patch
  retries synchronously and reports the error. `flushSync()` runs on `will-quit`. A save is
  acknowledged before it is on disk; the file on disk is always a complete version.
- IPC: `chatHistory:getSummaries` (no message bodies; 8.1 MB → 31 KB), `chatHistory:search`
  (body search in main, NFKC), `getSession`; save/flush return a `ChatSaveReceipt` (status +
  revision), not the conversation. `chatHistory:changed` carries `{ sessionId, kind: save |
  patch | delete }`; a tab re-reads only a `patch` of its own conversation.
- **One summaries reader per window** (`src/features/chat/chatSummariesStore.ts`, owner's startup of 0.7.8 on
  2026-12-04: 450 reads of ~400 KB): 「AIへの相談」's list, a record's 「つながっているもの」 and each open tab read the
  summaries through it (so does the periodic check that closes settled automatic consultations) — the list once on
  mount and once per change notice, one request in flight per company, every notice and ask meanwhile sharing ONE
  follow-up request (`chatSummariesStore.test.ts`, `tests/ui/chat-panel.spec.ts`
  "read once on mount"). A tab whose own conversation was patched elsewhere asks `readFresh` (a request started after the
  notice). One-shot reads that must see their own write at once (discarding a blank conversation, 「相談する」's 件,
  link drops, an AI turn's retitle) still ask main directly.
- **A restored conversation is not saved back unchanged**: the restore seeds the autosave's fingerprint
  (`saveFingerprint`, `chatSessionMessages.ts`) from what was read, so the first tick skips the save; before, every
  open tab rewrote its whole conversation at each start (a save, a change notice and a summaries read per tab). A
  conversation whose stored shape converts differently is saved as before. Until the panel's state holds the restored
  images and file references, a save uses the restored ones (the first tick used to save the conversation without them).
- The renderer reaches the history and the hand-off memo only through
  `src/features/chat/api.ts`: `ChatHistoryReads` / `ChatHistoryWrites`, `HandoffReads`, and
  `HandoffOutbound` (`handoff:update` / `handoff:complete` start or schedule the member's AI
  on the conversation, so they are not a plain write).
- **The topic is metadata** (`topicRecordId`, `topicDetached`; `consultation-task.ts`): a save
  keeps what `patch` set — main's topic (the task the AI made) survives a save that lacks it, and
  once the member took it off (`patch { topicRecordId: null }` → `topicDetached: true`) no save
  brings it back and no task becomes the topic again. The renderer's first save still brings the
  topic of 「相談する」. A tab re-reads it on a `patch` of its own conversation (`useChatHistory`
  `topicRecordId` state) for the topic chip (`TopicChip.tsx`; `tasks-ui.md` "Consultations centre
  on the task"). A reply's linked files are stored as `linkedFiles` (`data-file-linked`). Test:
  `client/tests/consultation-task.test.ts`. The line 「この回は、会社の記録…の道具なしで答えています」
  (`data-record-tools-missing`, `records.md` "When the record tools are missing") is live only: never stored.
- **Links (つながり) are metadata too** (UX stage 5 M1, owner 2026-11-29: one consultation links to many
  things; S6 shows them in the list — "Link marks" above —, S7 adds them: 「いま見ているものにもつなぐ」 and a drop on a record). `links` holds every link, the main topic included as the
  one `main` link; `topicRecordId` stays its copy for older apps and wins when the two disagree. One place
  keeps them right: the store, with the rules as pure functions in `client/shared/consultation-links.ts`.
  - Only `patch` changes them: `addLink` / `removeLink` (`{ kind: 'record', id }`, on `chatHistory:patchSession`;
    no new channel, an older renderer's patches work as before). A save never takes `links` from what it is
    given and keeps the stored ones; a first save carrying 「相談する」's topic gets it as the main link. A
    topic change (`topicRecordId`) replaces the main link and keeps the others.
  - Read-time repair for a file an older app wrote (`reconcileLinks`, at load in memory, written only with
    the next change; summaries ask `linksOf` too): a topic missing from `links` → added as main; a `main`
    link that is not the topic → dropped (that app changed or took off the topic).
  - Taking the main link off is `topicRecordId: null` (`topicDetached`); no other link becomes the topic by
    itself. Adding never makes the main topic.
  - **Each link's `at` is when it was linked last**: `addLink` of a record linked already (not the main topic) stamps it
    again, and every patch's stamp is later than the one before (`lastPatchMs`, even within a millisecond or with the
    clock gone back). `removeLink { …, at }` (a drop's 取り消す) takes the link off only while its `at` is still that;
    linked again since (another window, after taking it off or while it was there) or not linked → nothing written, the
    stored conversation comes back unchanged and the drop's notice says 「取り消せませんでした。ほかの画面でもう一度つながれたためです。」.
    Whoever linked it last owns its 取り消す. Test: `chat-history-store.test.ts` 「removeLink with at…」 (mutation-checked).
  - Only kind `record` with a `TOPIC_RECORD_RE` id is accepted, once per id, at most 20
    (`MAX_CONSULTATION_LINKS`; the 21st is refused with 「つなげられるのは 20 件までです。」, the whole patch
    unapplied); a topic itself is never refused for the limit. An entry of an unknown kind, or a record
    link whose id this version does not read (a newer app's), is kept as stored and left out of summaries;
    a record link keeps fields a newer app added. A save that brings a topic that is not a record id keeps
    no topic, so the topic and its main link never differ.
  - Summaries carry `links` without their times (known kinds only). `isEmptyConversation` does not look at
    links (decided in S7, "Linking later" above).
  - **Compare-and-change** (S7): `ifTopicRecordId` (a record id, or null = no topic) makes a patch apply only while the
    topic is still that; otherwise nothing is written and the stored conversation comes back unchanged (the caller says
    so). Used by a card's 「外す」, a row's 「つながりを外す」 and the drop on a record.
  - An app older than this one drops `links` on its own save (the main topic survives through
    `topicRecordId`); hence stage 5's screens ship only after this store has been released once.
  Tests: `client/tests/consultation-links.test.ts`, `client/tests/chat-history-store.test.ts` 「links…」
  (mutation-checked).
- **「とまりが伝えました」** (`relay`, とまり T6, `chat-and-agents.md` "Passing words to another consultation"): a user
  message another consultation's 「伝える」 put here stores `relay: { id, from }` (`metadata.relay` live) and carries the
  same mark in its id, `relay-<from>-<id>` (`relayMessageId`). An older app rebuilds a message from its id and the fields
  it knows, so its re-save drops the field but keeps the id: `relayMarkOf` reads the field only when it agrees with the
  id, else the id alone (and the restored message is `appSent` again); the history store drops a field the id
  contradicts on save. Test: `client/tests/relay.test.ts` 「the history keeps the mark…」 (mutation-checked). Whose
  words they are is read from the frame the app put on the text (`relayPartsOf`, the text every version keeps):
  「とまりが伝えました（あなたの頼み）」 for the member's own words, 「とまりが伝えました（とまりの言葉）」 with 「元になったあなたの
  言葉」 and the quoted text apart for とまり's wording (D-O8); an older app shows the latter's whole framed text under its
  own label. Test: `tests/ui/tomari-relay-card.spec.ts` 「とまり's own wording arrives as…」.
  A relay main pushed into a running turn (`chat-and-agents.md` "Into a running turn only when the person asked") is
  stored as a `steerInstructions` record whose id is the relay's message id: drawn 「とまりから（あなたの頼み）」 in a frame of
  its own (`SteerInstruction.tsx`, `data-steered-relay`), never the person's bubble.
- A message stores its tool calls only as `[Tool: name]` text (plus `toolLines`, see 「Tool rows」); what must survive a restart is a
  record next to `content`: `choicePrompts`, `steerInstructions` (both with `at`),
  `consultationReferences`, `droppedRecords` (records dropped on the input that went with it,
  kept in the user message's metadata), `reviewRequests` (restored as `data-review-request` parts after the
  text), `pluginOperations` (an outside system's write and its 「変更前の値を書き戻す」, restored as
  `data-plugin-operation` parts; `plugins.md` "The app"), `secondOpinions` (the other AI's answer,
「Codex の答えを全部見る」, `chat-and-agents.md`), `minutesDealChoices`
  (「どの案件の議事録ですか？」, `minutes.md` "The app"), `mailDrafts` (the mail card, `data-mail-draft`,
  `outbound-mail.md`), `shareProposals` (「部署に出す案」, `data-share-proposal`, a reference only: the press reads the task
  again, `records.md` "Owner-only records"), `settleProposals` (「まとめて片づける案」, `data-settle-proposal`, record ids,
  actions and versions only: the card reads the titles again, `chat-and-agents.md` "Narrowed turns"), `askProposals` (「頼む案」, `data-ask-proposal`: title, member id, due, place and the source record's version — the
  name is read when shown, the press reads again: `chat-and-agents.md` 「「頼む案」 and the consultations とまり handed work to」),
  `nudgeTexts` (「ひとこと（あなたが貼る）」, `data-nudge-text`, the draft the member copies), `nudgeProposals` (「知らせる案」, `data-nudge-proposal`: record id, its title as read and the member id), `browserPlans` (a 「ブラウザ操作」 plan's card, `data-browser-plan`, a reference only:
  the card reads the server, `agent-browser.md`), `browserInspections` (a 「ブラウザ操作」 inspection's card,
  `data-browser-inspection`, a reference only: main holds the card in memory, so after a restart it says the result is
  gone, `agent-browser.md` "The inspection in the chat"); these fields are one per kind of the app's cards
(`client/shared/app-card-kinds.ts`, `chat-and-agents.md` "The app's cards"). The app's cards come back after the text in
  the order the tools produced them (`cardOrder`: their part ids, stored when a reply has two or
  more; `inCardOrder` in `chatSessionMessages.ts`). A conversation started from minutes keeps
  `minutesId` (and its title, not generated). One started by 「相談する」 keeps `topicRecordId`
  (its main topic, 主な話題), also in its summary, so the next 「相談する」 finds it
  (`tasks-ui.md` "Consulting about a task"). A message the app wrote for the AI keeps
  `appInstruction` (`client/shared/app-instruction.ts`): restored as `metadata.appInstruction`,
  never drawn as a bubble, previewed or searched (`tasks-ui.md`). A message the app sent in the member's place to start a
  consultation (`chat.newConsultation`'s first message, an automatic 「AI の番」's) or into it (`chat.askToFix`'s request:
  the in-place fix stays in the consultation's history, followed by the AI's reply) keeps `appSent` (`metadata.appSent`,
  `appSentOf`): drawn as a bubble as before, but never the member's own request (`records.md` "The AI at the member's
  request").
- **`updatedAt` is when the conversation changed** (staging 2026-11-02: every conversation showed the
  time a new app version first opened, and the list lost its order): `save()` keeps the stored time
  unless a message (id, role, words) or the draft differs — a save of the same words with other fields
  (a newer app's, a restore) never moves it (`sameConversation`). Times an earlier version stamped that
  way are put back once at load: no draft and saved more than 15 minutes after the last message → the
  last message's time (`repairedUpdateTimes`), written with the next save. Tests:
  `client/tests/chat-history-store.test.ts` (「a save of the same words in another shape…」, 「times an
  earlier version stamped…」).
- **The archive (「しまう」, stage A of the archive memo 2026-12-04)**: a consultation put away leaves the live file and
  lives in `<userData>/chat-history/<companyId>/archive/` (`electron/chat-history-archive.ts` knows the shapes on disk;
  the store alone moves things, in **one queue per company**: put away, bring back, a deletion's sanitising and the check
  after startup never overlap). One body per consultation `sessions/<id>.json` = `{v:1, gen, archivedAt, session}`,
  written once; `index.jsonl` (append-only summaries, `in` / `out` by generation) and `text/<YYYY-MM>.jsonl` (the
  normalised search text, `["id","gen","text"]`) are derived and rebuilt from the bodies. **The live file keeps its exact
  shape** (nothing added): an older app reads it as before, sees only the live ones and loses none (it may drop an
  archived one's hand-off file; that is rebuilt). `displaced/` keeps an archived copy that differed from the live one.
  - **I1/I2**: a consultation is always whole in the live file or the archive. Moving: the body is written and flushed
    as a temporary file of that operation, then — synchronously, only while the live list still holds **the very
    session object** checked (any save or patch replaces it; `patch` does not bump `revision`) and it may be put away
    (not pinned, no draft, `mayArchive`: no AI turn of this app runs in it) — renamed into place (directory fsynced)
    and taken out of the live list, written once. In both after a crash → the live one counts (the check after
    startup removes the same archived copy, keeps a different one in `displaced/`).
  - **I8**: `get()` reads an archived body read-only (the last 20 kept); `open()` (what `chatHistory:getSession` runs:
    a page reads to open) brings it back — owner decision 1, opening restores; any changing save or patch brings it
    back first (a save equal in everything but revision / `updatedAt` leaves it put away). The archived copy is removed
    only after a live write with it committed (`whenCommitted`).
  - **I6 (deletion)**: the tombstone first (every reader checks it before anything else), then — once the tombstone is
    on disk — the body, displaced copies, text lines of every generation and the index lines (rewritten without it).
    Safe to run again; the check after startup finishes one a crash cut short. `.bak` sanitising survives a
    synchronous flush overtaking the deletion's write (`deletions` / `sanitizedThrough`).
  - **I4**: the startup path (`load`, summaries, the first list) never touches `archive/`. The check after startup
    (`reconcileArchive`, a minute after start, `features/chat-history/wire.ts`) and then `HandoffStore.cleanupDeleted`
    run off it; the latter removes hand-off files of **tombstoned** ids only (put away ≠ deleted).
  - Search (`searchArchived`, `chatHistory:searchArchived`): the index's titles, then the month files newest first, as
    bytes (read in 4 MB steps, never decoded to search), the needle looked up as JSON writes it, a hit counting only
    inside the line's text field and on a whole JSON character (a hit just after a backslash is checked on the parsed
    line) — the live search's rule (`sessionSearchText`); only lines of the index's current generation count; the main
    thread is given back every 8 ms; one search per page at a time (a newer one calls off the older); text kept 2 min
    (≤ 64 MB, not kept when a deletion rewrote it meanwhile). The renderer never shows an answer from before an
    archive change (`useArchivedConsultations.ts`, rounds). Numbers: `tests/perf/chat-history-archive.perf.test.ts`.
  - The check after startup removes an archived copy only once the live file holds the live one (one opened a moment
    ago may not be written yet); a deletion's sanitising waits for the tombstone's successful write (retries
    included), then also removes a crashed put-away's temporary body.
  - Callers: finding a record's consultation merges live and archived first, then today's order (`withArchived` +
    `consultationAbout`; renderer ［この件を相談する］ / 「相談する」, the list's 「この件の相談」, とまり's
    `tomari_consultations_about` and hand-off check — the index is read before the no-await step —, the AI's
    `consultationsAbout`); when the archive cannot be read, nothing new is started (「いまは調べられません」).
    `search_consultations` includes archived ones by title only; 「伝える」 targets the live list only (`list()`),
    its delivered check reads the archive (`get()`); titles go through `titleOf` (the index, no body read).
  - The list: ［しまう］ on a row that is not open and not pinned; a search shows 「しまったもの（N）」 under the live
    matches (opening one brings it back).
  - **Putting away by itself (stage B)**: `electron/features/chat-history/auto-archive.ts` is **the one decision**
    (`keptBecause`; the store asks it again right before each move through `mayArchive(companyId, session)`, for
    ［しまう］ too). Kept live: pinned or a draft (`keepsItselfLive`, chat-history-archive.ts), held by a tab of the main
    window (each pane reports its tabs on `chatHistory:holding` with a page id — a reload's old panes hold nothing; a
    destroyed sender holds nothing), shown in a consultation window (the window registry), an AI turn / run in it
    (`aiTurnClaims`), a chat request preparing or running (`chatTurns.isBusy`), とまり's hand-off to it queued / working /
    needs-you (`features/tomari/archive-use.ts`; unreadable or put back from its backup → kept), 「伝える」's words waiting for it
    (`relayMouth.waitsFor`). Until main has wired these, everything counts as in use. When: an **app-started** one
    (`isAppStarted` in `chat-history-summary.ts` — every user message `appSent`, the first the app's automatic start,
    no steer, no draft — or one とまり handed; unsure → the member's rule) **10 s after no tab holds it**; the member's
    (a Skill's ［実行］ included, owner decision 2) **14 days after `updatedAt`** (owner decision 6; a time in the
    future never counts). One the member **brought back** (［戻す］, or opened from the archive: `broughtBack`) follows
    the member's rule for 14 days from then, whoever started it (kept in memory: after a restart the usual rules apply,
    and opening it brings it back again). The **sweep** runs a minute after start and every 6 hours, only for companies a pane has
    reported on (what their tabs hold is known), 200 at a time with 5 s between, waiting while a turn runs; stopping
    anywhere loses nothing (each move is whole) and the next sweep goes on. **One `chatHistory:changed { kind:
    'archive' }` per batch** (the list re-reads once: chatSummariesStore), never one per consultation.
  - **「しまったもの（N件）」** at the bottom of the list (`chatHistory:archivedList`, asked 1.5 s after the list shows,
    never on the startup path) opens `components/ArchivedConsultations.tsx` in the list's place: the search box first
    (focused), the newest 50 and 「もっと見る」, ［戻す］ (`chatHistory:restore`, not opened), a row opens it (and it comes
    back), and 「前の版」 — copies kept aside in `displaced/` (`chatHistory:previousVersions`): pressing one brings it
    back as **a consultation of its own** (new id, 「…（前の版）」, no topic, links or AI session — its turns never continue
    the live one's — the live one keeps the 件; the bottom row shows while only 前の版 are there too;
    `chatHistory:restorePrevious`, the kept copy removed once the live write is on disk). The last sweep's one line
    「終わった相談 N 件をしまいました（検索で出ます）」 shows under the count until closed (remembered per company in
    localStorage). A record's 「つながっているもの」 lists the archived ones linked to it too (`archivedList { linked }`,
    5 s after mount; 「しまったもの・<date>」; a deleted one leaves at once).
  - **A blank tab left behind** (`useDiscardBlankOnLeave`) asks main `chatHistory:deleteIfBlank`: main deletes only a
    blank **live** copy (`isEmptyConversation`, now in `chat-history-summary.ts`); one put away is never deleted
    there (memo P5).
  Tests: `client/tests/auto-archive.test.ts` (each exclusion, the 14-day boundary, 10 s, reload, recheck at the move,
  sweep twice / cut off / quiet, notices per batch, ［戻す］, 前の版, deleteIfBlank; mutation-checked),
  `tests/perf/auto-archive.perf.test.ts` (905 consultations), `tests/ui/chat-archive.spec.ts`.
  Tests: `client/tests/chat-history-archive.test.ts` (mutation-checked), `tests/consultation-reference.test.ts`
  「a consultation put away…」, `tests/tomari-consultations.test.ts` 「consultations put away…」.
- Autosave every 4 s (unload and leaving a tab still flush synchronously); it skips building the
  session when nothing changed; converted messages are cached per UIMessage object.
- Attached images: the AI gets the full image; bubble and history keep a ≤ 320 px WebP thumbnail
  (`features/chat/historyThumbnail.ts`). Old full-size data URLs still load. An image that
  cannot be read stops the send: the typed text goes back into the composer with
  「添付した画像を読み込めなかったため、送信しませんでした。…」 (`useMessageAttachments.ts`
  rejects; `tests/ui/chat-panel.spec.ts` 「an attached image that cannot be read…」).
- Tests: `client/tests/chat-history-store.test.ts`.

## Rendering (`client/src/features/chat/`)

- `MessageList` renders the latest 50 messages (`messageWindow.ts`, anchored by message id so
  streaming messages append); 「以前のメッセージを表示」 adds 50 and keeps the scroll position.
  Messages older than the latest 20 use `content-visibility: auto`; hidden tabs use
  `content-visibility: hidden`; `ChatPanelChat` (`ChatConversation.tsx`), `MessageList`,
  `MessageItem` and `ChatInput` are memoised with stable props.
- While a reply streams, the list follows the bottom unless the member scrolled up to read:
  only a move up that leaves the view more than 120 px from the bottom stops following
  (`hooks/useChatAutoScroll.ts`). The browser's scroll anchoring also moves the view (down) when
  the reply grows; counting that as reading stopped the follow under load. Content that grows after its
  render (a rich reply's frame taking its height) asks the same rule through `ChatFollowContext`
  (`chatFollow.ts`, `followIfFollowing`), never a rule of its own. Test:
  `tests/ui/chat-panel.spec.ts` 「a streaming reply follows the bottom …」, `tests/ui/chat-rich-reply.spec.ts`.
- The scrolling list (`MessageList`) is `relative`, the containing block of anything absolutely
  positioned inside it (Tailwind `sr-only`, overlays). Without it a card's `sr-only` text was
  laid out against the page ~10 000 px down and the whole window painted shifted (staging,
  milestone 3). Test: `tests/ui/chat-panel.spec.ts` 「a card with screen-reader-only text …」.
- Markdown renders per top-level block (`markdownBlocks.ts`: split only at blank lines outside
  fences before a non-indented, non-list line; a reply with link/footnote definitions stays one
  block), so streaming re-parses only the last block; an unclosed fence shows plain until it
  closes. The stream throttle is 150 ms once a reply passes 8,000 characters.
- **The Markdown pipeline** is `chatMarkdownSafety.ts`, shared by `MarkdownMessage`, a rich reply's Markdown parts
  (`richReplyMarkdown.tsx`) and the tests: remark-gfm, then `remark-cjk-friendly/parseOnly` (owner screenshots
  2026-12-06: `**用紙（型）**を` and `**「…」という空気**が` stayed literal — CommonMark's flanking rule refuses `**`
  between a Japanese bracket and a letter; the plugin relaxes only that for CJK, parse only, no HTML), raw HTML
  skipped, images as placeholders. The editor's `MarkdownPreview` uses the same two remark plugins (members' Japanese
  documents, often written by the AI). GFM's `~~` keeps CommonMark's rule (the plugin's strikethrough companion is not
  added). Tests: `chat-rendering.test.ts` 「bold next to Japanese brackets…」 (mutation-checked) and 「ordinary emphasis
  and literal asterisks are unchanged」.
- Syntax highlighting is PrismLight with a curated language set (`codeHighlighter.tsx`:
  ts/tsx/js/jsx, python, bash/sh/zsh, json, yaml, markdown, html/xml, css/scss, sql, diff, go,
  rust, java, kotlin, swift, c/cpp/csharp, ruby, php, powershell, toml, ini, docker, graphql);
  others render plain. This keeps the renderer bundle under its budget (2.48 MB → 1.97 MB).
- A finished reply is searched once (not per streamed chunk) for the key broker's "no key" marker
  (`features/chat/relayNeeds.ts`); each service found gets a 「<サービス> の鍵がありません」
  card after the parts (`features/chat/components/BrokerKeyNeededCard.tsx`, `key-broker.md`
  「自分の鍵」 is the one place for keys), and each Google relay service whose permission of the member's own is
  missing a 「Google の…許可が要ります」 card (`GoogleGrantNeededCard.tsx`, `google-connector.md` B3). Tool outputs are not stored in history, so a restored
  conversation shows the card only when the AI's text kept the marker.
- **Tool rows** are plain Japanese for non-engineers (owner, 2026-11-02): never a raw tool id
  (`mcp__acb_records__…`), not even in brackets. `client/shared/tool-display.ts` (pure):
  `ToolDisplay` = `label` (finished, 「決めたことを残しました」), `running` (「…しています」), `many`
  (`{n}`, 「決めたことを {n} 件残しました」) and an optional `describe(input)` detail.
- **The renderer names every ACB tool by its name alone** (`client/shared/acb-tool-displays.ts`),
  in every kind of consultation — normal, a person-started step, an unattended 「AI の番」, restored
  history — without depending on a line from main (staging, 2026-11-02: every row of a minutes
  reading read 「道具を使いました（acb_records・minutes_read）」). Fixed tools are listed in
  `ACB_TOOL_DISPLAYS`, and their definitions take `display` from there (`recordToolDisplay`,
  `fixedToolDisplay`; `RecordToolDescriptor.display` is required, so a provider's new tool in
  `records/tool-providers.ts` needs an entry). A record type's action (`<type>__<action>`) reads
  its Japanese action label in the past tense (`actionToolDisplay`: 「議事録を読み終える」 →
  「議事録を読み終えました」; core types in the renderer, the company's definition in main); a
  plugin operation reads `pluginOperationDisplay` (main) or a sentence from its name. Built-in
  agent tools are in `tool-display.ts`. Anything else reads 「ほかの道具を使いました」, muted; its
  server and tool show only in the expanded row (「道具の名前：…」). `tests/tool-display.test.ts`
  fails when a tool a turn can get has no Japanese name in the renderer.
- A detail is a title, a count or a company-relative path (outside the company folder: the file
  name only), ≤ 40 characters with key/token-looking strings masked (`shortText`): never command
  text (Bash shows Claude's own `description` only), mail addresses or subjects, URL paths.
- Main adds what only it knows (`electron/tool-display-stream.ts`, after the payload limits): the
  company's own type / plugin labels and the detail with the company folder, on the part as
  `callProviderMetadata.acb.display` (never for an unknown tool). Consecutive finished, successful
  calls of one tool become one expandable row (`SameItem`). A failed call reads
  「できませんでした：<reason>」 where the reason is only the app's own Japanese refusal (`{ error }`
  answer, `failureOf`), never raw English. History keeps calls as `\n[Tool: name]` markers (the
  hand-off compares that text; `recovery-context.ts` reads restored calls as the same markers) plus
  `toolLines` (label and `many` of a company's own type / plugin tools, never a detail);
  restoring turns each marker into a `data-tool-call` part drawn as a row. The rows are
  `components/ToolRows.tsx`. A finished write of an HTML file in the company folder carries
  ［見る］ (`documentLink.ts`, `editor.viewDocument`; doc-frame.md "The chat's ［見る］ (A3)"): the
  viewer never opens by itself. Tests: `tests/tool-rows-real-path.test.ts` (the real main → renderer
  path of an AI turn, with and without main's lines, restored), `tests/tool-display.test.ts`,
  `src/features/chat/tool-rows.test.ts`, `tests/chat-panel-helpers.test.ts`.
- **The approval banner** (`ToolApprovalBanner.tsx`, owner 2026-11-23: members never see developer
  words) is titled 「AI がこの操作をしてよいか確認しています」 and says what will happen in plain Japanese
  (`client/shared/tool-approval-words.ts` `approvalWordsOf`): a command the hook asks about by its
  entry in `client/shared/dangerous-commands.ts` (the list `agents/claude.ts` asks with, so the two never
  drift: 「ファイルを消すコマンドを実行します」), any other command 「コマンドを実行します」, another tool its row label
  as 「…します」, an unknown one 「ほかの道具を使います」. Under it, Claude's own one-line `description` of the
  command (the hook passes it in the request's `toolInput` for display only), masked by `shortText`.
  The tool's name and the exact command / path stay behind 「くわしく」 (`<details>`). The list's
  「許可を待っています：…」 uses the same words. Presentation only: what is asked and what 許可 allows are
  unchanged. Tests: `src/features/chat/tool-approval.test.ts`, `tests/dangerous-command-hook.test.ts`
  (one example per entry through the real hook asks; the list's length pinned at 20; the description).
- Per-turn tool payload cap (`electron/ui-stream-limits.ts` `turnBudget`): after 2 MB of tool
  inputs/outputs/error texts in one turn (api-key mode 8 MB), later payloads are cut to 1 KB and input deltas
  stop; rows, states, answer text and data parts are untouched.
- **A long string keeps its head and its end** (staging 2026-12-03: a script's traceback ended with the Google relay's
  `[ACB_GOOGLE_GRANT:sheets]`, the end was cut and 「Google の許可が要ります」 never showed; the key broker's
  `[ACB_NO_KEY:…]` likewise): `clip` keeps about 2/3 of the string's allowance from the head and 1/3 from the end, with
  `…[truncated N chars]…` between, never splitting a surrogate pair at either cut. The allowance (`maxString`, the
  marker on top as before), `maxTotal` and the turn budget are unchanged; inputs are clipped the same way (one rule; what
  reads an input — `toolLineOf`, `documentLink` — reads short fields that are never clipped). `ui-stream-limits` knows no
  marker or service. Only a single string's end is kept: an array's or object's later items past the budget still go
  whole. Two cuts before it: ai-sdk-provider-claude-code keeps only the head of a result past `maxToolResultSize`, set to
  32,000 for chat turns (`agents/claude.ts` `CLAUDE_TOOL_RESULT_CHARS`, the CLI's 30,000 for a command's output; not more,
  the AI SDK holds a turn's results until it ends); and a **failed call** (a command that exited with an error) reached
  the renderer as the chat server's connection words — `streamText`'s `experimental_transform: toolFailuresAsText` now
  marks a provider-executed failure whose error is plain text (`ToolFailureText`), `limitedUIMessageStreamResponse` shows
  that text and `limitToolPayloads` bounds `errorText` like an output; every other error (a broken connection, an
  object such as Codex's failed item) keeps the caller's words. Tests: `tests/ui-stream-limits.test.ts`,
  `tests/tool-failure-text.test.ts` (the real chat server: the failed command's marker reaches `relayNeeds`; a broken
  connection still shows only its words), `tests/agent-connection.test.ts` — mutation-checked.
- **Diagrams in a reply** (owner decision 2026-11-28, step ① of 「図とページで返す」; ② is "Page cards in a reply"
  below). A closed ```` ```mermaid ```` block, or a ```` ```svg ```` / ```` ```xml ```` / unlabelled block that is one
  whole `<svg>` (`diagrams.ts` `diagramOf`; ```` ```html ```` stays code; over 60,000 characters — mermaid 20,000 — stays code), is drawn as a
  picture (`components/ChatDiagram.tsx`) with 「図のもとの書き方」 folded under it; while drawing, 「図を描いています…」; a block
  that cannot be drawn (or takes over 15 s) is the code it was. **Nothing in a diagram runs or reaches the network** (the text is the AI's,
  which may have read a planted instruction; `diagramRenderer.ts`): **mermaid runs in a hidden same-origin frame whose
  own CSP allows scripts from the app's files and images from `data:` only** (review of this change: mermaid draws in a
  live document before anything is sanitised, and a node's `img:` runs `new Image()`, a sequence actor's icon inserts an
  `<image>` — the app page's CSP still lets some image hosts in), with `securityLevel: 'strict'`, no HTML
  labels, its `%%{init}%%` directives and front matter removed (`mermaidWithoutConfig`) and its settings `secure`; every
  SVG — mermaid's and the AI's — keeps only drawing elements (no script, foreignObject, image, a — unwrapped to a group —,
  animate / set, feImage), no `on*`, no reference but `#id`, no outside `url()`, no CSS with `@import`, fonts or
  escapes (`svgCleaning.ts` `sanitizeSvg`, on the walk shared with a rich reply's HTML, "Cleaning the AI's markup"
  below); and the result is an `<img src="data:image/svg+xml">`,
  so even what a sanitiser missed cannot run or load. Diagrams are drawn whatever 「返事の形」 (it only says whether the
  AI is told they are welcome: `client/shared/reply-style.ts`; `chat-and-agents.md` "What ACB tells the AI"). Each
  picture is drawn once per text and theme and kept (`watchDiagram`, ≤ 100 unwatched kept), one mermaid at a time.
  **mermaid is not in the renderer bundle**: `@mermaid-js/tiny` (~2.8 MB, one file) goes to `dist/vendor/` (`vite.config.ts`
  `assetFileNames`) and is loaded (into that frame) only when the first mermaid diagram is drawn; `scripts/check-bundle-size.mjs`
  measures it against its own budget and fails on any other file there (`testing.md` "Performance baselines").
  「返事の形」 is stored with the consultation (`replyStyle: 'rich'`, absent = ふつう; a new consultation starts リッチ, `NEW_CONSULTATION_REPLY_STYLE`; saved by the renderer with the
  draft, `useChatHistory`; とまり's conversation keeps the opposite, `plainReplies` in its conversation.json, so its file from
  before — which kept no choice — reads as リッチ: `tests/tomari-session.test.ts` 「返事の形」), read by each request through a ref (`chatRequestBody.ts`), offered only to an agent with
  `capabilities.richReplies` (Claude Code, Codex), and may change while a turn runs (it is for the next message).
  Tests: `src/features/chat/diagrams.test.ts` (which blocks are diagrams; directives removed),
  `tests/ui/chat-diagrams.spec.ts` (drawn as pictures and mermaid loaded only then; a planted SVG and mermaid run nothing,
  make no outside request — a mermaid image node and actor icon included —, and leave no script, handler, link,
  foreignObject or outside reference in the picture — mutation-checked with the sanitiser off, with the frame's CSP off
  and with mermaid's directives honoured; an undrawable block stays code; the
  switch and the request; `SCREENSHOTS=<dir>`), `tests/chat-panel-helpers.test.ts` (the request reads it per request),
  `tests/chat-standing-instructions.test.ts` (the one line with the turn, only for リッチ and an agent that takes it).
- **Cleaning the AI's markup** (one walk, two allowlists; owner 2026-11-28: the rule lives in one place).
  `markupCleaning.ts` holds what every cleaner of the AI's markup shares: the text is parsed in an inert DOMParser
  document (`parseInert`: nothing runs or loads while it is cut); `cleanTree` walks it once, removes comments and
  processing instructions and every `on*` attribute whatever the allowlist says, and asks the allowlist's
  `CleaningRules` only what to keep (an element kept, unwrapped — its words stay —, removed with its contents, or
  replaced; an attribute's kept value or none; a last check once its inside is clean); `cssLoadsOrRuns` is the one
  list of CSS that loads or runs something (an outside `url()`, `@import`, `@font-face`, `image-set` / `image()`,
  `expression()`, `javascript:`, any escape). The two allowlists: a diagram's picture (`svgCleaning.ts`
  `sanitizeSvg`, "Diagrams in a reply" — unchanged by the move, except that comments inside a picture now go too,
  which draws the same) and a rich reply's HTML (`replyHtmlCleaning.ts` `sanitizeReplyHtml`, below). A gap found in
  the walk is fixed there, for both.
- **Rich replies: the cleaning of the AI's HTML** (owner decisions 2026-11-28, 「リッチな返信」; PR1 of 4: the
  function and its tests; PR2 draws it in the reply's closed frame, below; PR3 the AI's line; PR4 the buttons, below).
  `sanitizeReplyHtml(markup) → { html, css }`, the first of the two guards (the second is the closed frame, PR2): what
  it returns runs nothing, loads nothing, sends nothing, cannot leave the reply's box and does not move for ever,
  **even drawn in a frame that would allow it** (the spec checks exactly that). Kept: text, headings, lists, tables,
  emphasis, quotes, `details` / `summary`, sections, `class` / `style` / `title` / `lang` / `dir` / `role` /
  `aria-label` / `aria-hidden` and a few per-element attributes (`colspan`, `open`, …). **Newly allowed** (owner):
  `input` of type `radio` / `checkbox` only (`type`, `name`, `id`, `checked`, `value`) and `label` (`for`) — tabs and
  toggles through `:checked`; every other input type, `form`, `button`, `select`, `textarea`, … go with their
  contents, so nothing can be typed or sent —; `a` with an `http(s)` address only, with no user name or password
  (`https://app.acb@evil.example/` reads as one place and goes to another; written back as the browser reads it; any
  other link — `javascript:`, `data:`, `file:`, no scheme — keeps its words, not itself; `ping`, `target`, `download`
  go); CSS `animation-*` / `transition-*` and `@keyframes`, cleaned like any declaration, **at most 3 animations on an
  element, each at most 10 runs of at most 10 s, starting at most 10 s late** (`infinite`, longer, later and more are
  dropped: no endless motion, not even a chain of delayed runs — independent review), never `!important` (dropped:
  the frame's still drawing must win), played only by the frame that moves once (below: none while written or on a
  later drawing). Pictures:
  a raster `data:image/(png|jpeg|gif|webp);base64` only; an inline `<svg>` or an SVG `data:` image goes through
  `sanitizeSvg` with its CSS animation and transition taken out first (a reply's picture does not move: an SVG image
  runs its own CSS motion, past the limits above — Codex review; the diagrams are not touched), must be well-formed
  XML, and becomes `<img src="data:image/svg+xml;charset=utf-8,…">` in one spelling. Removed with contents: script, noscript, template, style (its CSS is read separately), link, meta, base,
  title, head, xmp, noembed, noframes, iframe / frame / frameset, object, embed, portal, fencedframe, media, picture, canvas, map, dialog,
  MathML; any other element (marquee, a custom element) is unwrapped. **CSS** (`<style>` text and `style`
  attributes) is read by the browser's own parser (a constructed `CSSStyleSheet`, which loads nothing; escapes are
  undone, custom properties keep theirs and are refused by `cssLoadsOrRuns`) and written back as listed properties
  (or their longhands) — **a custom property only with a plain name (`--[A-Za-z0-9_-]{1,64}`) and a plain value
  (colours, numbers, `var()`, `calc()`: no quotes, braces or semicolons)**, since the parser hands its name back with
  escapes undone (independent review: an escaped name spelled `}` or `</style>` and ended the rule or the element) —
  with values that hold no `url()` at all, `cross-fade`, `element()`, `paint()`, `src()`,
  `attr()`, escapes or `<` (so the CSS can never end the `<style>` it is put in), no viewport units, `position` only
  `static` / `relative` / `absolute`, `content` only a plain string, no viewport or container units (`vh`, `dvw`,
  `cqw`, …); only style rules (their nested rules dropped),
  `@media` / `@supports` around them and `@keyframes` stay — `@import`, `@font-face`, `@layer` and every other
  at-rule go —, and no selector naming the document (`:root`, `:scope`, a top-level `&`, `:host`, `html`, `body`,
  `::backdrop`, …; `*` and the like still match the frame's root, which the closed frame keeps apart — the frame
  puts its own CSS in a `<style>` before the reply's and clips what it shows to its box). **What is kept must read back
  the same**: the sheet and each `style` are parsed again and must clean to themselves, and the sheet holds no `<`;
  otherwise it is dropped whole (so nothing is left open to swallow the CSS that follows). Raster pictures may be
  animated (GIF, APNG, WebP): the motion limits are CSS's only.
  **A piece still being written** is cleaned the same way: the parsers close what is open, a tag cut inside an
  attribute is no element. Anything that throws gives `{ html: '', css: '' }` (nothing rather than half cleaned).
  Tests: `tests/ui/chat-reply-cleaning.spec.ts` (preview `chat-reply-cleaning-ui.html`, which exposes the function;
  traps in `tests/ui/fixtures/reply-html-traps.ts` — both demo versions' and the parsers' corners): a reply as the AI
  writes it keeps its look and scriptless parts; an independent audit of the allowlist finds nothing in the cleaned
  traps and the result reads the same when cleaned again (no markup that changes on a second reading); the cleaned
  traps drawn in an unsandboxed frame, pressed, hovered, checked and tabbed through run nothing, make no outside
  request, stay in the frame, fix nothing over the app and run no endless animation — and the same frame with the
  traps as written does all four (the checks can fail); every piece cut every 3 characters is as clean; CSS put after
  the reply's (a sentinel rule, a sentinel declaration) still reads as its own.
  Mutation-checked guard by guard (the PR lists them).
- **Rich replies: the reply's closed frame** (PR2 of 「リッチな返信」, owner decisions 2026-11-28 「シームレス版」).
  A text part with a ```` ```acb-html ```` (an explanation) or ```` ```acb-slide ```` (one 1280×720 page) block
  (`richReply.ts` `hasRichBlock` / `richPiecesOf`: the fence at a line's start, its info exactly that, case-insensitive,
  not inside another fence; ```` ```html ```` and every other fence stay code) is drawn **whole — its Markdown too — in
  one frame with no line or background of its own** (`components/ChatRichReply.tsx`), whatever 「返事の形」; with the
  Markdown display off it stays plain text. Tool rows and cards stay outside: each such text part is its own frame.
  - **Two guards, each enough alone.** (1) Every piece — the AI's blocks and the chat's own Markdown (drawn the
    chat's way into static HTML, `richReplyMarkdown.tsx`: raw HTML skipped, pictures as words, code by the chat's
    highlighter) — goes through `sanitizeReplyHtml`, each on its own, and the pieces are joined as one tree
    (`richReplyFrame.ts` `frameContentOf`: a block cannot close the frame's wrappers; the CSS is refused if it holds
    `<`); a block still being written is cut back to its last whole tag, outside an open `<style>` or table row
    (`writtenSoFar`), and cleaned like the rest. (2) **The frame the member sees has `sandbox="allow-popups"` only — no
    `allow-scripts`, no `allow-same-origin` (an opaque origin: the chat cannot reach into it, it cannot reach the
    chat) — and its document starts with its own policy** `FRAME_CSP` (`default-src 'none'; img-src data:;
    style-src 'unsafe-inline'; font-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'`) and
    `x-dns-prefetch-control: off`, before anything of the reply. Neither is to be widened for a convenience (no script for the height, no same origin for
    the links): this is the owner's line.
  - **Links**: the frame's `<base target="_blank">` makes a pressed web link (only `http(s)` survive the cleaning)
    ask for a new window — the one thing `allow-popups` permits —, which the app's window-open handler opens in the
    member's browser (`electron-adapter.ts` `keepAppPageInWindow`, `webLinkForBrowser`: the path of every chat link).
    The frame itself never navigates (no `target` is kept, `_top` is refused by the sandbox), and **main refuses it
    too**: `keepAppPageInWindow`'s `will-frame-navigate` lets a frame showing a srcdoc (also after an in-page jump,
    `about:srcdoc#…`), a frame inside one and a navigation one starts go only to a srcdoc again
    (`client/shared/srcdoc-frames.ts`; `ipc-and-main-process.md` "Windows"; `tests/reply-frame-electron.test.ts`).
  - **Height** (no scroll inside): nothing can leave the shown frame to say how tall it is, so the chat lays the same
    document out in **one hidden copy** (`measureReply`, one per window, one reply at a time): `sandbox="allow-same-origin"`
    (still no script), the same policy, `inert`, `aria-hidden`, off screen and invisible — never pressed, hovered or
    focused —, reads its height there (pictures decoded first) and is emptied again. **The box is as tall as the reply
    can become** (Codex review: the shown frame cannot say it grew): once written, the copy is also laid out with
    every `<details>` open, check boxes both ways and each radio choice (`tallestState`, at most 24 inputs: the
    layouts run on the app's thread), so a step opened or a tab switched is never cut off — a reply that can be
    opened keeps that room below it while closed. Heights are kept per width, theme and text, only once written
    (`knownHeights`, ≤ 200). The copy is made again if it left the page; an unmeasured reply keeps the ordinary
    rendering. **Owner condition for the copy (2026-11-28): no frame of the app is ever sandboxed with both
    `allow-scripts` and `allow-same-origin`** — `tests/frame-sandbox.test.ts` reads every string of the app's code
    (renderer, main, shared; comments left out) and fails on a file holding both, and pins the two sandboxes here
    exactly; the spec checks every frame on the chat page. Over **20,000 px** as written (`RICH_MAX_HEIGHT`) the frame stops there and 「この返事は長いため、
    途中までを表示しています。続きは［大きく見る］で見られます。」 follows, with a ［大きく見る］ button when the conversation can keep pages (`onOpenLarge`, below).
  - **Being written**: drawn again at most every 80 ms (`RICH_UPDATE_MS`), one drawing at a time. The shown frame is
    never rewritten: the next one loads out of sight and takes the old one's place once drawn (two animation frames
    after its `load`), so there is no empty moment; until the first frame has drawn, the chat's ordinary rendering
    holds the place. A new height makes the list follow the bottom only when it was following (`ChatFollowContext`).
  - **Moves once** (owner, 2026-12-06): a new frame starts every animation again (the `acb-bar` grew on every
    drawing), so a frame is drawn **still** (`frameDocument` `still`: `STILL_CSS`, every animation and transition
    `0s` long with no delay, `!important` — each ends at once, as it would end, so what a `forwards` fade-in leaves
    stays shown, which `animation: none` would hide; Codex review) while the reply is being written (`writing`,
    MessageParts' `showCursor` through ChatRichReplyView) and after the reply has been shown moving once. The reply's
    own motion cannot outrank it: the cleaning drops `!important` from animation and transition declarations (an
    inline `!important` would beat any sheet — Codex review). The writing ending draws again (`writing` is in the
    drawing's dependencies: the words may not change then), and that frame plays its animations once; later drawings
    by the same mounted reply (theme, width, back near the screen) are still. A reply from history moves on its first
    drawing only. The hidden copy is drawn still too: a reply is measured as its animations end, as a still frame
    shows it (a `forwards` animation that makes a box taller is never cut off; Codex review). Test:
    `tests/ui/chat-rich-reply.spec.ts` 「a reply being written is drawn still; written, it moves once…」
    (mutation-checked: never still, no `moved`, `writing` left out of the dependencies, motion's `!important` kept by
    the cleaning, `animation: none` instead of ending at once, the hidden copy not still).
  - **The look is the chat's**: the app's tokens (`:root` / `.dark` custom properties) and its Markdown typography
    (the `prose` rules, `CHAT_MARKDOWN_CLASS` shared with `MarkdownMessage`) are read from the app's own style sheets
    into the frame, then a few resets and the ready-made boxes (`acb-key`, `acb-note`, `acb-warn`, `acb-ok`,
    `acb-steps`, `acb-compare`, `acb-tabs`, `acb-tip`, `acb-bar`, `acb-muted`: tokens only). **The AI is told about
    them** (PR3) only with 「返事の形：リッチ」 (`reply-style.ts` `RICH_HTML_INSTRUCTION`, its markup in `RICH_HTML_PIECES`,
    `chat-and-agents.md` "What ACB tells the AI"): an answer with a shape is told to carry such a block (memo 63), with
    a rule that each piece adds something the words do not say (no row of boxes repeating headings, nothing shown twice:
    owner 2026-12-06) and two small examples (`RICH_HTML_EXAMPLES`: a comparison and its conclusion, bars under their
    stated maximum; a flow of boxes was taken out, the AI copied it as a box row that meant nothing); ふつう and the API key
    add nothing, and such a block is drawn either way. Nothing was added to the cleaning for them: `class` is kept on any element, and only the frame's own
    CSS gives these names a look. Test: `tests/ui/chat-rich-reply.spec.ts` 「the ready-made pieces the AI is told
    about…」 (every piece kept by the cleaning, each class has a frame rule, the boxes have their own background, and
    boxes and marks reach a contrast of 4.5 in light and dark), 「the examples the AI is told to follow are drawn in
    their shape」 (never wider than the reply at 1200 and 420 px, the bars in proportion and each its share of the
    stated maximum, the scale's line, the recommended column and the conclusion),
    `tests/chat-standing-instructions.test.ts`. The reply's CSS sits in a
    `<style>` of its own after the frame's. **Light / dark** follows the app, not the computer: the frame's `<html>`
    gets `dark`, and the reply's own `prefers-color-scheme` queries are rewritten to always / never hold
    (`cssForTheme`); a switch loads the next frame the same way (no empty moment). A slide is scaled to the reply's
    width by CSS alone (`container-type` + `calc(100cqw / 1280px)`).
  - **Long conversations**: a frame is drawn only within 600 px of the list's view (one IntersectionObserver per
    list, disconnected with its last reply) and taken down farther away, its box keeping its height; on top of
    `MessageList`'s latest-50 window.
  - Selection and copy across the reply's words, tables and boxes work inside the one frame. A ```` ```mermaid ````
    block or a page card inside such a reply stays code / a plain link (the frame draws neither).
  Tests: `src/features/chat/richReply.test.ts` (which replies and pieces, cut-off pieces, the theme rewrite),
  `tests/ui/chat-rich-reply.spec.ts` (real chat `chat-header-ui.html?turn=manual`, and the frame alone on
  `chat-rich-reply-ui.html`): the sandbox, policy and hidden copy as above, words and HTML in one frame, selection,
  ```` ```html ```` stays code; the demo's traps streamed 400 characters at a time then pressed, hovered, checked and
  tabbed: nothing ran, no request and no window left, nothing fixed, no endless motion; the uncleaned traps and raw CSS
  measured in the hidden copy run and load nothing and are not left there; a web link leaves only as one
  new window to its address; every piece cleaned and kept in its place; height = content, the 20,000 px stop; a step
  opened, a tab switched and a taller dark layout never cut off; no empty
  moment and at most about one frame per 80 ms while written; following / not moving the reader; light / dark with the
  reply's own dark colours; a slide scaled whole; `?history=long&rich=1` keeps ≤ 8 frames live while scrolling and the
  list's height unchanged; **the frame alone with uncleaned traps** runs and loads nothing, shares no origin and cannot
  move the app — and with its policy off the traps load, with its sandbox off a link moves the app (the checks can
  fail). The policy is pinned whole. Mutation-checked: the sandbox, the policy, following, the double frame,
  near-screen drawing, the height, the tallest state, heights per theme and the theme rewrite each fail a test when
  taken out. `SCREENSHOTS=<dir>` shoots a reply light and dark.
- **Rich replies: ［大きく見る］［ページとして残す］［コードとして見る］** (PR4 of 「リッチな返信」, owner decisions 2026-11-28 ①④).
  `components/ChatRichReplyView.tsx` wraps every rich reply: three small icon buttons at its top right (a `toolbar`
  「この返事の表示」), transparent until the pointer is over the reply or one of them has the keyboard's focus (always in
  the tab order, after the reply; placed after the frame in the page's order, so drawn over it without a z-index).
  - **［大きく見る］** keeps the reply as a page and runs `editor.viewDocument` on it (in a consultation's own window
    `file.open`, as the page cards): the HTML viewer opens it (doc-frame.md: its own view, no network, an opaque origin,
    that folder only). **［ページとして残す］** keeps the same page and shows it under the reply as a page card
    (「ページとして残しました」, 「ページ・あなただけに見えます・<name>」), which opens it the same way. The same reply in the
    same conversation keeps one file (remembered per conversation and text, ≤ 100) while it is still there (`fs:exists`;
    moved or deleted → kept again under a free name); a refusal shows as an alert line. **Every way to keep the page — the
    two buttons and the long reply's line 「続きは［大きく見る］で」 — goes through one entry**, `replyPages.ts`
    `keepReplyPage`: nothing is kept while the reply is still being written, and one keep runs at a time per reply (a
    press meanwhile, from any button or view of it, keeps nothing more), so a half-written page or a second copy is never
    made; all three buttons are disabled meanwhile (Codex review of 段4).
  - **The page is the AI's HTML as written** (owner ④): `richReplyPage.ts` `replyPageDocument` — the reply's Markdown as
    the chat draws it, each ```` ```acb-html ```` / ```` ```acb-slide ```` block uncleaned, the app's tokens, typography and
    ready-made boxes (`appCss`, `FRAME_CSS`); a small script of its own sets `.dark` from the computer's setting (the
    reply's own `prefers-color-scheme` follows the computer there too). Only the viewer may hold it: the chat's frame
    still draws the cleaned reply.
  - **Main writes it** (`electron/features/reply-pages/ipc.ts`, `replyPage:save(rootPath, todayFolder, consultation,
    html)`; `files-and-editor.md`): the renderer hands the company folder (checked by the allowed roots), the today
    folder the chat requests already carry, which consultation (company and conversation id) and the page — never a
    file path. Main builds `<root>/<today folder>/ページ/<name>.html` with `replyPageFolderOf` (only a today folder of the
    app's shape: never the top level, never another place), refuses a department not on this computer, a folder not
    downloaded and a reserved name (the folder's and the file's), checks the folder by real location before and after
    making it and refuses a link anywhere from the department down to `ページ/` (Codex review: a link to a shared folder
    inside the company folder passes the root check, and the page would be synced), names the page after
    the consultation's stored title (`client/shared/reply-pages.ts` `replyPageBaseName`: path, Windows, control,
    invisible and direction characters out, ≤ 40 characters, else 「AI の返事」) and creates it with `wx`, trying
    「名前 (2).html」… up to 50: nothing is ever replaced. The buttons that keep a page show only where the conversation has
    a today folder (`ReplyPagesContext`, given by `ChatConversation`): not in a consultation's own window.
  - **［コードとして見る］** shows the reply as the chat's ordinary Markdown (its blocks as code, no frame); pressed again
    (「整えた表示に戻す」, `aria-pressed`) the frame comes back.
  Tests: `tests/ipc-reply-pages.test.ts` (the page in ページ/ named after the consultation, as written; a taken name gets
  (2), (3) and the member's file is untouched; another root, a climb, a folder outside a department's `.personal/`, the
  top level, a department not here, a link out of the company folder and a link to a shared folder inside it (before
  the folder is made, and one put in place of ページ/ while it is made) are refused with nothing written there; not a
  page refused; the name rule; mutation-checked: `wx`, the folder rule, the real-location check, both link checks), `tests/ipc-path-guard.test.ts` (`rootPath`
  GUARDED), `tests/ui/chat-rich-reply.spec.ts` 「the reply's buttons」 (`chat-header-ui.html?pages=1`: hidden until
  hover or focus, three buttons only with a today folder; disabled while written; the line's ［大きく見る］ disabled while
  written and one page however many presses of all of them; ［大きく見る］ asks main once with the
  uncleaned block and opens the viewer, the chat's frame still without the script, and a deleted page is kept again; ［ページとして残す］'s card and a refusal; ［コードとして見る］;
  the 20,000 px line's button; mutation-checked: the focus rule, the one file per reply), `src/features/chat/replyPages.test.ts`
  (`keepReplyPage`: never while written, a press while one keeps keeps nothing, the same file after, a deleted page kept
  again, a refusal then a retry; mutation-checked: the written check, the one-at-a-time check).
- **Page cards in a reply** (step ② of 「図とページで返す」, 2026-11-28). A link in a reply to one `.html` / `.htm` file of the
  company folder (`pageCards.ts` `pageCardOf`: an absolute path under the company root or a path relative to it, below a
  folder — never the top level —, no `.` / `..` / empty segment, no scheme, query or fragment, no control, invisible or direction character (a shown name cannot lie), not hidden) is drawn as a
  card (`components/ChatPageCard.tsx`: the link's words, 「ページ・あなただけに見えます」 for a page in a `.personal/`
  folder, the file name, 「見る」), a `<button>` inside the paragraph. Pressing it runs `editor.viewDocument` (in a
  consultation's own window `file.open`, which asks the main window; there `useFilesFromChatWindows` runs an `.html`
  file as `editor.viewDocument`, so a tab showing 中身 comes back as 見る — Codex review): the page opens in **the HTML viewer as it is**
  (doc-frame.md: its own view, no network, nothing of the app) — no new viewer; the card reads nothing of the page and
  draws no frame. Every other link stays a link. Cards are drawn whatever 「返事の形」, like diagrams. **Where the AI puts a
  page**: リッチ adds one sentence (`reply-style.ts` `replyPageInstruction`) naming
  `<company root>/<今日のフォルダ>/ページ/` (`REPLY_PAGE_FOLDER`) — the member's own, never synced
  (`[PERSONAL_PATH]`), so what the AI makes is first the member's alone; a folder of its own so a page's scripts (which may
  read their folder, doc-frame.md) reach only other pages. Only a today folder of the app's shape (`isTodayFolderPath`)
  gives the line; none (a consultation's own window, no department here) → no page line. The write guard treats
  `.personal/` as never shared (`chat-write-guard.md`). Tests: `src/features/chat/pageCards.test.ts` (which links are
  cards), `tests/ui/chat-page-cards.spec.ts` (`editor-tabs-ui.html?view=html`: two cards among planted links, a press
  opens exactly that page's tab as 見る — also from 中身 —, no frame, the page's script never runs in the app, no outside
  request), `tests/ui/skill-layout.spec.ts` 「an HTML page asked for from a consultation's own window…」,
  `tests/chat-standing-instructions.test.ts` (the page line names the today folder, also in the member's own shape;
  none outside a department's `.personal/`, through a link (to the day or as ページ/), no folder, ふつう or the API key), `tests/doc-frame-electron.test.ts` 「a page the AI made in the 今日のフォルダ…」 (real
  Electron: a planted page there loads its own folder's image but not the day's files, other personal files, the
  company's, a key file by `file:` / `local-file:`, the app, storage or the web).
- **Records named in a reply** (owner decision 2026-12-17). The AI — とまり and every consultation with the record tools —
  names a record as a Markdown link with its own scheme, `[件名](acb-record:<id>)`: the notation, its parser
  (`recordMentionOf`: a `RECORD_ID_RE` id, else a mention of nothing) and the one sentence that teaches it
  (`RECORD_MENTION_INSTRUCTIONS`, appended once to `recordsInstructions`, `client/electron/records/tools.ts`) are
  `client/shared/record-mentions.ts` (the scheme in any case: `ACB-RECORD:` would otherwise be a stripped link showing
  the AI's words like a mention). `MarkdownMessage` keeps such an address through react-markdown's URL check
  (`keepRecordMentions`: `href` only, every other address still `defaultUrlTransform`) and draws the link as
  `components/RecordMention.tsx` (loaded lazily with the first such reply: the startup bundle's budget). **The words in the brackets are never shown**: the one resolver
  (`features/chat/recordMentions.ts`) asks the server through the existing permission-checked batch read
  (`getConsultationTopics` → `recordViews:topics` → `POST /records/topics`, answered as `GET /records/item/:id`; no new
  IPC or route) and shows the record's **title now** as a button that runs `record.open` (the viewer every 「見る」 opens;
  keyboard: Tab, Enter / Space). Null from the server — another company's record, someone's 「持ち主だけ」, a list the
  member is not on, a deleted or invented id — and an address with no record id are one answer: muted 「見られない記録」,
  no title, not pressable, nothing that tells them apart; not answered yet (or offline) a muted 「記録」. Every mention drawn
  in one pass is asked in one request (a microtask gathers them, ≤ `MAX_TOPIC_IDS` each); an answer is kept per member
  and company (another member signed in on this PC never sees the first one's titles) and asked again only when a mention is drawn anew after `FRESH_MS` (60 s), never per re-render. Past replies are the
  same renderer. Where nothing opens a record (a consultation's own window) the title is plain text. **A rich reply's
  frame** (`richReplyMarkdown.tsx`, also its kept page) is static HTML that cannot ask the server: a mention there is a
  muted 「記録」 (never the AI's words); ［コードとして見る］ shows the reply through `MarkdownMessage`, with the links.
  Removing the feature: the shared file, the resolver, the component, the hooks in `MarkdownMessage` and
  `richReplyMarkdown.tsx` and the one line in `tools.ts`. Tests: `client/tests/record-mentions.test.ts`
  (the parser, the URL check through react-markdown, the instruction once, null → 「見られない記録」 through main's real
  `recordViews:topics`, one request, the cache), `tests/ui/record-mentions.spec.ts` (`record-mentions-ui.html`: the
  server's title not the AI's, the four unreadable cases alike, a past reply, click and Enter open the viewer, one
  request; a rich reply's frame shows 「記録」) — mutation-checked (id check, null → unseen, batching, cache, the URL check,
  the press, the rich frame's hook).
- Preview `client/tests/chat-header-ui.html?history=long` (a restored 240-message conversation);
  tests `src/features/chat/chat-rendering.test.ts`. UI specs drive replies through `window.__acbChat`
  (`chat-header-ui.html?turn=manual`; see `testing.md`).
