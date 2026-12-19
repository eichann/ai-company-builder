// Gate files: the one place in the code that checks something that cannot be undone once it goes
// wrong (a private folder's words reaching a public place, a log line carrying what a member wrote,
// a call Google should not get, a real key reaching the practice copy). The list lives here alone;
// two checks read it (shared/guardrails/guardrails-checks.mjs, run by the "Lint (changed files)" job):
//
// 1. Every gate file starts with one line saying what breaks without it and which incident showed
//    it: `// これを外すと起きる事故：…（#1278）`. A later change that wants to loosen the file reads that
//    first. A file listed here without that line fails the check.
// 2. `types`: names of types that only this file may make (a "checked" value: a row someone may
//    read, a body that was checked as it is sent, …). Anywhere else, a cast into one of them — `as`,
//    `<T>x`, `x as any` handed where one is expected, an `any` value assigned to one, or `x!` that
//    yields one — is an ESLint error (shared/guardrails/eslint-rule.mjs, wired into the server's and
//    the app's eslint.config.mjs). A new checked type adds its name here, next to its gate file;
//    a name must be unique in the repository.
//
// Paths are from the repository root.
export const GATES = [
  { file: 'client/electron/private-read-guard.ts', types: [] },
  // Whether another consultation read a private folder (読んだ / 読んでいない / 分からない) and the one way its words move
  // into a conversation (#1271, #1285, audit F17).
  { file: 'client/electron/private-mark.ts', types: ['PrivateMark'] },
  { file: 'server/src/lib/error-log.ts', types: ['LogSafe', 'LogSafeText'] },
  { file: 'shared/core/mail-visibility.ts', types: [] },
  { file: 'server/src/services/google-client.ts', types: [] },
  { file: 'server/src/adapters/upstream-practice.ts', types: [] },
  // An opened key, and where it was put into a request (#1280).
  { file: 'server/src/ports/opened-secret.ts', types: ['OpenedSecret', 'SecretsPlaced'] },
  // A mail read: who may read a mail (the judgement), the checked rows a read returns, and where what the AI makes from
  // a received message goes (#1270 F01, F02).
  { file: 'server/src/services/mail-reading.ts', types: [] },
  { file: 'server/src/services/readable-row.ts', types: ['ReadableRow', 'WhoAndWhenOnlyRow', 'RowRead'] },
  { file: 'server/src/services/record-engine/ai-placement.ts', types: ['AiPlacementFromMessage'] },
  // The OK of 「見てもらう」: bound to the versions of the files handed over (design 12-18 §2-5).
  { file: 'server/src/services/record-engine/reviewed-files.ts', types: ['ReviewedAttachments'] },
  // What happened to something sent outside: 送れた / 送れていない / 分からない and who said so (#1279).
  { file: 'shared/core/send-outcome.ts', types: ['SendOutcome'] },
  // 「返事の下調べ」: what the AI reads before it drafts a reply — only rows the member reads in full (#1293's checked rows) —
  // and the texts a draft of it must not copy (the draft check's input, made only here).
  { file: 'server/src/services/reply-context.ts', types: ['ReplyContextChecked'] },
  // The emergency stop: which stop in force (the company's or one member's, the whole AI or one kind) stops which
  // server path. Every path asks it (server/tests/unit/ai-stop-paths.test.ts finds the paths).
  { file: 'shared/core/agent-stop.ts', types: [] },
  // What a person approved (the sender's 「確かめて送る」, an approver's 「承認」) and what leaves because of it: the senders'
  // ports take only a mail / reply built from approved content (design 「成果物の版と承認」 2026-12-18).
  { file: 'server/src/services/approved-content.ts', types: ['ApprovedContent', 'MailToSend', 'ChatReplyToSend'] },
]

/** Guarded type name → the gate file that alone may make it (the ESLint rule's option). */
export const GUARDED_TYPES = Object.fromEntries(GATES.flatMap(g => g.types.map(t => [t, g.file])))
