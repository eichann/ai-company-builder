/**
 * Matching people and companies (名寄せ, `.claude/rules/identity.md`,
 * shared/core/identity.ts). Part of the one schema run by db/index.ts
 * initDatabase (tables before every migration). Behind the company handle
 * (ports/identities.ts). Record ids and matching keys only — never a title.
 */
export const identitySchema = `
    -- An identity (背番号): the 相手 records that are one company or person.
    CREATE TABLE IF NOT EXISTS identities (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      kind TEXT CHECK (kind IS NULL OR kind IN ('company', 'person')),
      created_at TEXT NOT NULL,
      PRIMARY KEY (company_id, id)
    );

    -- A 相手 record's membership: at most one identity per record, with the keys it was matched by.
    CREATE TABLE IF NOT EXISTS identity_members (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      record_id TEXT NOT NULL,
      identity_id TEXT NOT NULL,
      kind TEXT CHECK (kind IS NULL OR kind IN ('company', 'person')),
      email TEXT,
      domain TEXT,
      held INTEGER NOT NULL DEFAULT 0 CHECK (held IN (0, 1)),
      how TEXT NOT NULL CHECK (how IN ('new', 'email', 'domain', 'approved', 'split')),
      joined_at TEXT NOT NULL,
      joined_by TEXT,
      PRIMARY KEY (company_id, record_id)
    );
    CREATE INDEX IF NOT EXISTS idx_identity_members_identity ON identity_members(company_id, identity_id);
    CREATE INDEX IF NOT EXISTS idx_identity_members_email ON identity_members(company_id, email);
    CREATE INDEX IF NOT EXISTS idx_identity_members_domain ON identity_members(company_id, domain);

    -- "These two are the same?": from the AI (or a person), decided by a person.
    CREATE TABLE IF NOT EXISTS identity_proposals (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      a_record TEXT NOT NULL,
      b_record TEXT NOT NULL,
      reason TEXT NOT NULL,
      confidence REAL,
      proposed_by_kind TEXT NOT NULL CHECK (proposed_by_kind IN ('human', 'ai')),
      proposed_by TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
      created_at TEXT NOT NULL,
      decided_by TEXT,
      decided_at TEXT,
      PRIMARY KEY (company_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_identity_proposals_status ON identity_proposals(company_id, status);

    -- Append-only history: who joined which identity, how, and who decided.
    CREATE TABLE IF NOT EXISTS identity_history (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      identity_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('joined', 'proposed', 'approved', 'rejected', 'split')),
      how TEXT,
      proposal_id TEXT,
      actor_kind TEXT NOT NULL CHECK (actor_kind IN ('auto', 'human', 'ai')),
      actor_id TEXT,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_identity_history_record ON identity_history(company_id, record_id);
`

/**
 * `identity_proposals.members_seen` (2026-12-12, identity.md "Approving"): the two groups as they
 * were when proposed, so an approval after they changed goes back to review. Additive and nullable:
 * an older build ignores it; a proposal without it (made before) is reviewed again at its approval.
 * Only this ALTER adds it (a new database too), so new and upgraded databases have one shape.
 */
/**
 * `identity_members.marked` (2026-12-14, design §9-5, identity.md "The mark"): whether the member was matched
 * automatically — 0 when it joined while its type carried no mark 「自動でまとめる」, so it is matched once its type does.
 * Additive and nullable: NULL (every member from before) reads as matched — every 相手 was then — and an older build
 * ignores the column.
 */
export function migrateIdentityMemberMarked(conn: import('better-sqlite3').Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(identity_members)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('marked')) conn.exec('ALTER TABLE identity_members ADD COLUMN marked INTEGER CHECK (marked IS NULL OR marked IN (0, 1))')
}

export function migrateIdentityProposalMembersSeen(conn: import('better-sqlite3').Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(identity_proposals)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('members_seen')) conn.exec('ALTER TABLE identity_proposals ADD COLUMN members_seen TEXT')
}
