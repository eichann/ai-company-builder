/**
 * Erase content of the content store (中身の箱) — the operator's procedure,
 * outside the product (owner decision 2026-11-01; runbook:
 * `.claude/rules/records.md` "The content store").
 *
 *   node --import tsx src/cli/erase-content.ts list    <companyId> <recordId>
 *   node --import tsx src/cli/erase-content.ts record  <companyId> <recordId> <reason>
 *   node --import tsx src/cli/erase-content.ts content <companyId> <reason> <contentId>...
 *   node --import tsx src/cli/erase-content.ts findings <companyId> <meetingId>            (「会議で分かったこと」 of a meeting: numbers only)
 *   node --import tsx src/cli/erase-content.ts finding <companyId> <findingId> <reason>   (one of them, and the approvals holding its words)
 *   node --import tsx src/cli/erase-content.ts approval <companyId> <approvalId>           (what it asked approval for; its record stays)
 *   node --import tsx src/cli/erase-content.ts story   <companyId> <storyId>                (the versions and drafts of a 「仕事の説明」; its record stays)
 *   node --import tsx src/cli/erase-content.ts expired
 *   node --import tsx src/cli/erase-content.ts holding <companyId> <itemId> <reason>   (a held item: contents and names)
 *
 * Uses DATA_DIR as the server does. `reason` is a short word (`request`,
 * `ticket-123`): never the person's name — the request itself belongs in the
 * erasure log kept outside the product. Every erased id is printed as
 * `erased <companyId> <contentId>`: keep these lines in that log, because a
 * restore from a backup brings the text back and the same ids must be erased
 * again (`content <companyId> restore-reapply <ids…>`). Lines `cleared approval …`
 * are kept there too: after a restore run `approval <companyId> <approvalId>` for
 * each, and for `cleared story …` run `story <companyId> <storyId>`. `check approval …` names one that may hold the words and was left alone: look at
 * it, and clear it the same way if it does.
 * Nothing here prints a text.
 */
async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv
  const { db, initDatabase } = await import('../db')
  initDatabase(db)
  const { sqliteCompanyData } = await import('../adapters/sqlite/company-data')
  const { sqliteCompanyRepository } = await import('../adapters/sqlite/companies')
  const { sqliteRecordContentEraser } = await import('../adapters/sqlite/record-contents')
  const { sqliteTransactions } = await import('../adapters/sqlite/transactions')
  const { sqliteMembershipRepository } = await import('../adapters/sqlite/memberships')
  const { createServiceRecordWriter } = await import('../services/record-engine')
  const { randomIds: ids } = await import('../adapters/system')
  const { systemClock } = await import('../adapters/system')
  const { createRecordContentErasure } = await import('../services/record-contents')
  const companies = sqliteCompanyRepository(db)
  const memberships = sqliteMembershipRepository(db)
  const shared = { companyData: sqliteCompanyData(db), transactions: sqliteTransactions(db), clock: systemClock }
  const erasure = createRecordContentErasure({
    ...shared, eraser: sqliteRecordContentEraser(db),
    // Only to close a request whose content is cleared: nobody is notified from here.
    writer: createServiceRecordWriter({
      ...shared, ids, isMember: (c, u) => memberships.roleOf(c, u) !== null, roleOf: (c, u) => memberships.roleOf(c, u), notify: () => {},
    }),
    companyIds: () => companies.allIds(),
  })
  const known = (companyId: string) => companies.allIds().includes(companyId)

  const copies = (companyId: string, r: { approvalsCleared: string[]; toCheck: string[] }) => {
    for (const id of r.approvalsCleared) console.log(`cleared approval ${companyId} ${id}`)
    for (const id of r.toCheck) console.log(`check approval ${companyId} ${id}`)
  }

  if (command === 'list' && args.length === 2 && known(args[0])) {
    for (const c of erasure.list(args[0], args[1])) {
      console.log(`${c.id} ${c.retention} created=${c.createdAt} expires=${c.expiresAt ?? '-'} erased=${c.erasedAt ?? '-'}${c.erasedReason ? ` (${c.erasedReason})` : ''}`)
    }
    return 0
  }
  if (command === 'record' && args.length === 3 && known(args[0])) {
    const r = erasure.eraseRecord(args[0], args[1], args[2])
    for (const id of r.erased) console.log(`erased ${args[0]} ${id}`)
    copies(args[0], r)
    if (r.storyTextsCleared > 0) console.log(`cleared story ${args[0]} ${args[1]}`)
    console.log(`Erased ${r.erased.length} content(s) of record ${args[1]}; cleared the text of ${r.fixedPayloadsCleared} fixed content version(s) and ${r.storyTextsCleared} of a 仕事の説明.`)
    return 0
  }
  if (command === 'content' && args.length >= 3 && known(args[0])) {
    const ids = args.slice(2)
    if (!ids.every(id => /^[0-9a-f]{32}$/.test(id))) { console.error('A content id is 32 hex characters.'); return 2 }
    const r = erasure.eraseContents(args[0], ids, args[1])
    for (const id of r.erased) console.log(`erased ${args[0]} ${id}`)
    console.log(`Erased ${r.erased.length} of ${ids.length} (the rest were already erased or are not this company's).`)
    return 0
  }
  if (command === 'findings' && args.length === 2 && known(args[0])) {
    for (const f of erasure.findings(args[0], args[1])) console.log(`${f.id} ${f.position}${f.erased ? ' erased' : ''}`)
    return 0
  }
  if (command === 'finding' && args.length === 3 && known(args[0])) {
    const r = erasure.eraseFinding(args[0], args[1], args[2])
    if (!r) { console.error('No such finding in this company.'); return 1 }
    for (const id of r.erased) console.log(`erased ${args[0]} ${id}`)
    copies(args[0], r)
    console.log(`Erased ${r.erased.length} content(s) of finding ${args[1]}; cleared ${r.approvalsCleared.length} approval(s) holding its words. Tasks and decisions citing the same words are erased by their own record.`)
    return 0
  }
  if (command === 'approval' && args.length === 2 && known(args[0])) {
    const n = erasure.eraseApproval(args[0], args[1])
    if (n > 0) console.log(`cleared approval ${args[0]} ${args[1]}`)
    console.log(`Cleared ${n} fixed content version(s) (0: already cleared, or no such approval).`)
    return 0
  }
  if (command === 'story' && args.length === 2 && known(args[0])) {
    const n = erasure.eraseStory(args[0], args[1])
    if (n > 0) console.log(`cleared story ${args[0]} ${args[1]}`)
    console.log(`Cleared ${n} text(s) of a 仕事の説明 (0: already cleared, or no such one).`)
    return 0
  }
  if (command === 'expired' && args.length === 0) {
    const r = erasure.eraseExpired()
    for (const e of r.erased) console.log(`erased ${e.companyId} ${e.id}`)
    console.log(`Erased ${r.erased.length} expired content(s).`)
    return 0
  }
  if (command === 'holding' && args.length === 3 && known(args[0])) {
    // The holding place (private-folders.md "Holding: the member's upload"): one item's contents and names.
    const { HOLDING_DIR } = await import('../lib/config')
    const { diskHoldingBlobStore } = await import('../adapters/holding-blobs')
    const { sqliteHoldingTicketLookup } = await import('../adapters/sqlite/holding')
    const { randomIds } = await import('../adapters/system')
    const { createPrivateHoldingService } = await import('../services/private-holding')
    const holding = createPrivateHoldingService({
      companyData: sqliteCompanyData(db), ticketLookup: sqliteHoldingTicketLookup(db), blobs: diskHoldingBlobStore(HOLDING_DIR),
      transactions: sqliteTransactions(db), clock: systemClock, ids: randomIds,
    })
    const answer = await holding.erase(args[0], args[1], args[2])
    if (answer === 'unknown') { console.error('No such held item in this company.'); return 1 }
    if (answer === 'receiving') {
      // Owner decision L4 (2026-11-24): never under the member's app while it still uploads.
      console.error('Not erased: this item is still being received (the member\'s app is uploading). Try again after it has finished, or cancel the member\'s holding ticket first.')
      return 1
    }
    if (answer === 'taking') {
      console.error('Not erased: a reviewer is taking this item into its folder right now. Try again in a moment.')
      return 1
    }
    console.log(`erased ${args[0]} holding ${args[1]}`)
    return 0
  }
  console.error([
    'Usage:',
    '  erase-content.ts holding <companyId> <itemId> <reason>   (a held item of the holding place)',
    '  erase-content.ts list    <companyId> <recordId>',
    '  erase-content.ts record  <companyId> <recordId> <reason>',
    '  erase-content.ts content <companyId> <reason> <contentId>...',
    '  erase-content.ts findings <companyId> <meetingId>',
    '  erase-content.ts finding <companyId> <findingId> <reason>',
    '  erase-content.ts approval <companyId> <approvalId>',
    '  erase-content.ts expired',
    '(an unknown company id is refused with this text)',
  ].join('\n'))
  return 2
}

main(process.argv.slice(2)).then(code => { process.exitCode = code }, (err: unknown) => {
  console.error(`Failed: ${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
})
