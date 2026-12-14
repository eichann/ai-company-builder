---
paths:
  - "shared/core/identity.ts"
  - "server/src/ports/identities.ts"
  - "server/src/adapters/sqlite/identities.ts"
  - "server/src/services/identities.ts"
  - "server/src/db/schema/identities.ts"
  - "server/src/routes/identities.ts"
  - "server/src/routes/records-ai-identities.ts"
  - "server/tests/unit/identit*.test.ts"
---

# Matching people and companies (名寄せ, stage 3, lane B: B1)

Tells which 相手 an incoming message is about (the inbox, B2), and later the minutes' candidates,
precedent search and the company map. This is the core's **cross-service** layer: one identity
(背番号) gathers the 相手 records — records whose type implements the `counterpart` interface
(`record-types.ts` `INTERFACES`; display name = title, `counterpart_kind`, `domain`, `email`) —
that are the same company or person. The other layer (an outside id ↔ an ACB record, e.g. HubSpot
company #12345 ↔ a 顧客 record) is the business plugin's mapping (`plugins.md`); plugins and
connectors only propose here. No screen until stage 5.

## Rules (`shared/core/identity.ts`, `services/identities.ts`)

- **Automatic, only when certain** (`autoMatch`): the same address (`normalizeEmail`) → the same
  identity; for companies, the same domain → the same company. A company's domain is its `domain`
  field (normalized: lower case, no `@` / `www.` / trailing dot), else its address's domain.
  **Free-mail and carrier domains** (`FREE_MAIL_DOMAINS`, subdomains included: gmail.com,
  yahoo.co.jp, docomo.ne.jp, …) are never a company domain. Persons are never matched by domain.
  Only the same kind (company / person / unstated) is matched. The oldest member wins a tie.
- **The mark 「自動でまとめる」, asked on both sides** (design 2026-12-13 §9-5): a type says
  `auto_match: true | false` (`record-types.ts`, only on an `actor`); absent, every `actor` type (either
  name) is marked (`autoMatchesIdentity`; owner decision 2026-12-14). Records are matched automatically
  **only when both types carry it now** (`identity.ts` `autoMatchAllowed`, the one rule; `autoMatch` asks it
  per candidate, `keysTie` too): an unmarked record — 受講生・保護者 who share a family address — is never
  joined to another nor joined by one, whichever is made first; it still gets an identity of its own (so it
  can be viewed, proposed and approved: candidates stay candidates) and looks nothing up.
  **The mark applies to every record of the type, past and future** (owner decision 2026-12-14): a member
  keeps whether automatic matching took it (`identity_members.marked`, additive, nullable; NULL — every
  member from before — reads as taken); **putting the mark on matches history**: catch-up matches every
  member that joined unmatched and is alone in its group (not held) by its keys as it joined — only to a
  group automatic matching made (a target is a member it took, `marked`, of a type marked now), quietly:
  no history entry, its `how` and `joinedAt` stay, so what a reader is told never changes with a record
  they cannot read — and marks one a person put with others as matched without moving it
  (`identities.unmatched`). **Taking it off**
  stops new automatic merges at once and **splits nothing**: members it took stay tied, for every reader
  and every address. Nothing depends on type versions, creation times or indexing order (no "before the
  mark" logic): a record whose type is not stored yet is not a 相手 and joins when it is.
  Every key lookup, group read and membership write is listed in
  `server/tests/unit/identity-match-paths.test.ts` (found in the syntax tree only); the automatic ones
  must call the rule.
- **Catch-up**: every call first lets live 相手 that are in no identity join one (record id order,
  one transaction; `identities.unjoined`: the records not yet members, oldest id first — never cut by
  how recently a record changed). A record keeps the keys it joined with.
- **Anything else is a proposal a person approves.** The AI proposes through its record token
  (`POST /api/records-ai/identities/proposals`, an act token; it can never approve), a person
  through the member route. Both records must be readable 相手 of the same kind, not already one
  identity. The same pending pair returns the existing proposal (`created: false`); a pair once
  rejected is refused (`IDENTITY_REJECTED_BEFORE`). Reason: one line, control characters out,
  ≤ `IDENTITY_REASON_MAX` (300). Approving merges b's identity into a's (every member); the two
  named records become `approved`.
- **Approving** (owner decision 2026-12-12; before it, anyone who read the two named records could
  approve, and every member of b's group moved, also records the approver could not read):
  - **Only someone who reads both groups whole** — every record of a's identity and of b's,
    removed ones included (they move too; read with `find`, judged by their place as when live) —
    may approve (`readsWhole`, `recordReader`; owners and
    admins only as far as they read: someone's owner-only record keeps them out). Anyone else who
    reads the two named records gets 403 `IDENTITY_NEEDS_WIDER_APPROVER` 「…どちらも全部見られる人に
    承認を頼んでください」, nothing changed, the proposal still pending. One sentence whatever is hidden,
    on which side and how much: never a record, a count or a place. The answer itself tells that
    something there is beyond the caller (inherent in refusing; accepted by the owner's decision).
    **Rejecting** moves nothing and stays with anyone who reads the two named records.
  - **The groups as proposed** (`identity_proposals.members_seen`, additive, nullable: both
    identity ids with every record id, sorted, as JSON; server only, never answered): an approval
    whose groups differ now — a record joined, split off, merged elsewhere — is sent back to review:
    409 `IDENTITY_PROPOSAL_STALE`, the proposal keeps pending and now holds the groups as they are
    (`restageProposal`), so the next approval, after the person looked again, goes through. A
    proposal made before the column (null) is reviewed once the same way. Checked after
    `IDENTITY_NEEDS_WIDER_APPROVER`, so only someone who reads everything learns that it changed.
- **Split** (undo a match): the record moves to a new identity of its own, `held` — automatic
  matching never takes a held record as a target, so it is not put back; new records with the
  same address join the original identity. Only an approved proposal brings it back. A split
  always makes a new identity, even when the record looks alone (the caller may not see every
  member — answering "already alone" would leak).
  **A split means "this record is not what its address (or domain) stands for"**, so an address
  lookup (`resolveAddress`) never starts from a held record either: it finds the identities of the
  records with that address / domain that are not held (and every member of those). A held record
  is reached only through such an identity — after an approved proposal brought it back, which
  clears held. When every record with the address is held, the address finds nobody (a shared
  address a person took apart says nothing certain). Before 2026-12-12 the lookup ignored held and
  returned the split record beside the identity it was split from.
- **History** (`identity_history`) is append-only: `joined` (auto, with `how` = new / email /
  domain), `proposed`, `approved`, `rejected`, `split`, with the actor (auto / human / ai).

## No leaks

- Readability is `services/record-access.ts` `recordReader` (folders, private folders, owner-only
  records — owners and admins included). A record the caller cannot read is left out of an
  identity's members, its history and pending proposals, and of address lookups; a proposal with
  one unreadable side does not exist for the caller.
- Naming such a record (view, split, propose) gets exactly the missing record answer (404
  `RECORD_NOT_FOUND`); such a proposal exactly the missing proposal answer (404
  `IDENTITY_PROPOSAL_NOT_FOUND`) — checked before "already decided" (409).
- Answers hold record ids, types and titles of readable records and opaque identity ids; never a
  folder or a private folder's name. Counts are not answered.
- **What a reader is told** (audit 9, 2026-12-13; agy 2026-12-14): **whatever a reader sees about
  identity is derivable from records they read** — connectivity within the readable subgraph
  (`identity.ts` `readableGroup`, server `groupOf`). Of a group, a reader is told of the members they
  read that are tied to the start **through readable members only**: by their keys as automatic
  matching tied them (`keysTie` over members it took — `marked`, whatever their type says now — same kind,
  same address or company domain) or by an
  approved proposal of two of them. A member the group holds only through a record they cannot read is
  not with them for that reader — in the identity view, address lookups (`resolveAddress`), 探す's
  相手 summary and similar records alike (`identities.sameActor`). Pre-existing on main before
  2026-12-14 (every readable member was shown); fixed here.
  How a member joined (`how`, in members and in `joined` history) says `email` / `domain` only when a
  member of that view **automatic matching took** (`marked`) **that joined before it** — its last `joined`
  entry in the append-only history's order, never `joinedAt`, which an approval rewrites (pre-existing
  leak, agy 2026-12-14) — has that key; else it
  reads `new`. History entries of a proposal with a side they cannot read are left out — and so is what
  such an approval made of a member they read: its `how` and `joinedAt` come from the last join entry
  the caller is shown. An address lookup starts only from 相手 the caller reads. The plugin's similar
  records start only from the meeting's 相手 the member reads and may follow (`linkAllowed`), and widen
  neither a held record nor to held members. Approving's `IDENTITY_NEEDS_WIDER_APPROVER` stays (above).
  The same rule names the group and orders it: the view's `identityId` is the caller's group's first record
  id (never the stored id two such records share); members come in history order (never `joinedAt`); an
  `approved` entry shows only when both its records are in the caller's group; a proposal between two
  records tied only through a hidden one is not refused as `IDENTITY_ALREADY_SAME`; 探す leaves an old
  connection's records out of the group (`sameActor(…, leaveOut)`), so they tie nothing.
  **Known, accepted** (Codex 2026-12-14): automatic matching takes the first match (address before
  domain), so a hidden record that took a readable one by address may leave two readable records of one
  domain as two groups — the reader then gets `candidates`; catch-up takes `CATCH_UP_LIMIT` records per
  call, so the first calls after a bulk import may answer before every record has joined; a domain is
  searched as stored (`www.X` and `x` are matched at join, not by similar records' current-domain search).
  Tests: `identities.test.ts` 「what a reader is told…」 and 「never tells a reader two records…」,
  `tests/integration/approvals.test.ts` 「名寄せ: a 相手 the member cannot read…」 and 「…only through a
  record they cannot read…」, `record-find.test.ts` 「never puts together…」.
- Company: behind the handle (`handle.identities`, four tables with `company_id`); another
  company's records and proposals are missing and unchanged. Records switched off → 404
  `RECORDS_DISABLED` as the records routes.

## API

Member session, `/api/companies/:companyId` (`routes/identities.ts`):
`GET /identities/records/:recordId` (identity view), `POST /identities/records/:recordId/split`,
`GET /identities/proposals` (pending, both sides readable), `POST /identities/proposals`
`{ a, b, reason, confidence? }`, `POST /identities/proposals/:proposalId/approve | reject`. No role
gate: any member who reads the two records may reject; approving also needs both groups readable
whole ("Approving").
AI, `/api/records-ai/identities` (`routes/records-ai-identities.ts`, record token):
`POST /proposals` (act), `GET /records/:recordId` (read).
Service only (for B2): `resolveAddress(member, address)` → `{ person, company }` record ids — the
person's identity by address, the company's by the address's domain (never free mail); never from
a held record ("Split"). **Kinds**: `person` holds only records of kind `person`, `company` only of
kind `company`; a 相手 of unstated kind (no `counterpart_kind`) is in neither — the inbox links
`person[0]` as "the one person" and minutes the company, and an unstated record may be either
(before 2026-12-12 `person` took every kind but company).
It starts from the readable, not held 相手 with that address (domain), and answers the caller's view of
each one's group (`groupOf`) **when that group holds a member automatic matching took** (`marked`): an
address shared only by unmarked records is a candidate, not who it is; one a person put with a matched
record is reached (agy 2026-12-14). **One group, else candidates**, per kind (person; company = by address
∪ by domain): `person` / `company` hold the one group or nothing; when the address reaches two or more
groups nobody put together (approved apart, or tied only through a record the caller cannot read), each
is offered in `candidates.person` / `candidates.company` (`AddressAnswer`, owner decision 2026-12-14) —
never linked or sent to automatically: the inbox and minutes read only `person` / `company`, and a person
chooses.

Similar records (`plugin-operation-similar.ts` `counterpartsOf`, plugins.md "Similar records") widen
a 相手 to its group as the member sees it (`identities.sameActor`, catch-up first) and to 相手 that
automatic matching would tie to it by its company domain as both read now (`keysTie`: both marked,
both company — a domain that came in after the record joined counts). A meeting's まとまり suggestions
by the attendees' domains (`minutes.ts` `bundleCandidates`) reach only 相手 of a type carrying the
mark (`autoMatchAllowed`, the attendee's address the marked side; simplest rule: the type's mark now).
`identity-match-paths.test.ts` lists every records filter that is or may be on `domain` / `email`.

探す's 相手 summary (`record-find.ts` `hubOf`, records.md "探す") spans the hub's group as the caller
sees it (`RecordFindDeps.sameActor` → `identities.sameActor`: catch-up first, tied through readable
records only), never a record left behind by an old connection.

## Tests

`server/tests/unit/identities.test.ts` (matching, free mail, kinds, proposals, rejection, split
and held — also in address lookups, unstated kinds there —, who may approve before and after
2026-12-12 and the answer naming nothing, groups changed since the proposal, history, no leaks through private folders and owner-only records, cross-company; the mark on both sides in both
orders, addresses, the mark taken off, put on and back, indexing order, readable subgraph);
`server/tests/unit/identity-match-paths.test.ts` (every merge, key lookup and group read listed from the
syntax tree; the automatic ones call the rule); `record-find.test.ts` 「a 相手 across its identity」;
`server/tests/unit/identity-core.test.ts` (free-mail domains however written, proposal bodies);
the permission matrix rows (lane B).

## Domain-only merges under the planned rule (a read, 2026-12-12)

Planned (ontology revision 2026-12-12 §3 A, not in force): a company domain alone makes a
candidate, not a merge. What that would change in stored identities is shown, never applied:
`rejudgeDomainOnlyMerges` (`shared/core/identity.ts`, pure: per identity, members stay together
when tied by the same address of the same kind or by a person's decision — every `new` and
`approved` member, judged by how each joined, never by `joinedAt` (an approval renews the named
members' time) —, and with no such member left (the first one split off) the oldest group tied by
address alone, not through a domain-only member; a `domain` member and what joined it by address
since fall out as a candidate; held skipped; only identities that would change, with `before` / `stays` /
`candidates`) and the operator's command
`cd server && node --import tsx src/cli/identity-domain-rejudge.ts [<companyId>]` (DATA_DIR as the
server; only its own read-only connection, read through the company handle (`sqliteCompanyData(conn).forCompany(id).identities`) — `db/index.ts` is never imported, so no
migration, no WAL switch, no database made where there is none; prints opaque identity / record ids and counts,
never a title, address or domain). The automatic rule itself is unchanged. Tests:
`identity-core.test.ts` 「re-judging domain-only merges」, `identity-domain-rejudge.test.ts` (the file
unchanged byte for byte and no file beside it, run as its own process; made-up data) — mutation-checked.

## Not yet

- A record whose `email` / `domain` changes after joining is not re-matched (keys are those it
  joined with); split and propose cover it until then.
- Outside ids without an ACB record, folders (e.g. 顧客/A社 — a private folder's name must never
  leak), and person ↔ company affiliation as stored links: later, with the inbox and plugins.
- Proposal reasons stay in `identity_proposals` (short); the content store and erasure come
  with the screen (stage 5).
