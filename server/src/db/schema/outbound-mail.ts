import type Database from 'better-sqlite3'

/**
 * Outbound mail: drafts, recipients per version, typed recipients, send attempts (outbound-mail.md).
 * Part of the one schema run by db/index.ts initDatabase (tables before every migration).
 */
export const outboundMailSchema = `
    -- Outbound mail (milestone 4 G8, .claude/rules/outbound-mail.md), behind the
    -- company handle (ports/outbound-mail.ts). The content per version (canonical
    -- text + hash) is in fixed_payloads; the state in the company map.
    -- One draft = one outbound_message record.
    CREATE TABLE IF NOT EXISTS outbound_mails (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      message_id TEXT NOT NULL,
      author_id TEXT NOT NULL,
      from_email TEXT NOT NULL,
      minutes_id TEXT,
      deal_id TEXT,
      created_at TEXT NOT NULL,
      finished_at TEXT,
      body_deleted_at TEXT,
      PRIMARY KEY (company_id, message_id)
    );

    -- The verified recipients (ref, address, name, source) of each content version.
    CREATE TABLE IF NOT EXISTS outbound_mail_versions (
      company_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      to_json TEXT NOT NULL,
      cc_json TEXT NOT NULL,
      actor_kind TEXT NOT NULL CHECK (actor_kind IN ('human', 'ai')),
      created_at TEXT NOT NULL,
      PRIMARY KEY (company_id, message_id, version),
      FOREIGN KEY (company_id, message_id) REFERENCES outbound_mails(company_id, message_id) ON DELETE CASCADE
    );

    -- Addresses a person typed on the screen for one draft (「あなたが入力」).
    CREATE TABLE IF NOT EXISTS outbound_typed_recipients (
      company_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      ref TEXT NOT NULL,
      email TEXT NOT NULL,
      name TEXT,
      added_by TEXT NOT NULL,
      added_at TEXT NOT NULL,
      PRIMARY KEY (company_id, message_id, ref),
      FOREIGN KEY (company_id, message_id) REFERENCES outbound_mails(company_id, message_id) ON DELETE CASCADE
    );

    -- Every send attempt, written before Gmail is called; never re-sent.
    CREATE TABLE IF NOT EXISTS outbound_sends (
      company_id TEXT NOT NULL,
      id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      hash TEXT NOT NULL,
      by_user TEXT NOT NULL,
      started_at TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('sending', 'sent', 'unknown', 'not-sent', 'refused')),
      reason TEXT,
      provider_message_id TEXT,
      finished_at TEXT,
      PRIMARY KEY (company_id, id),
      FOREIGN KEY (company_id, message_id) REFERENCES outbound_mails(company_id, message_id) ON DELETE CASCADE
    );

    -- The PDFs attached to a draft (plan §14-1, outbound-mail.md "Attachments"): one row per
    -- distinct file of a draft, by its sha256; a version names its files (attachments_json of
    -- outbound_mail_versions). The bytes go with the body (retention) or once no version of a
    -- discarded draft names them; the name, size and sha256 stay.
    CREATE TABLE IF NOT EXISTS outbound_mail_attachments (
      company_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
      name TEXT NOT NULL,
      size INTEGER NOT NULL CHECK (size > 0),
      content_type TEXT NOT NULL CHECK (content_type = 'application/pdf'),
      bytes BLOB,
      added_by TEXT NOT NULL,
      added_at TEXT NOT NULL,
      bytes_deleted_at TEXT,
      PRIMARY KEY (company_id, message_id, sha256),
      FOREIGN KEY (company_id, message_id) REFERENCES outbound_mails(company_id, message_id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_outbound_sends_message ON outbound_sends(company_id, message_id, started_at);
    -- the daily send limit's count (outbound-mail.md "Daily send limit")
    CREATE INDEX IF NOT EXISTS idx_outbound_sends_user_day ON outbound_sends(company_id, by_user, started_at);
    CREATE INDEX IF NOT EXISTS idx_outbound_mails_finished ON outbound_mails(company_id, finished_at);
`

/**
 * Attachments per version (outbound-mail.md "Attachments"): a nullable JSON list of
 * `{ name, size, sha256 }` on each version row; null (every version made before) = none.
 * Additive: an older build ignores the column.
 */
export function migrateOutboundAttachments(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(outbound_mail_versions)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('attachments_json')) conn.exec('ALTER TABLE outbound_mail_versions ADD COLUMN attachments_json TEXT')
}

/**
 * What the AI looked up for a draft (「返事の下調べ」, owner decision 2026-12-18): a nullable JSON on each version row
 * (`StoredDraftBasis`: the sources' ids and kinds, what it could not confirm, what it left out) — never sent, cleared
 * with the body by retention. Additive: an older build ignores the column (its versions keep none).
 */
export function migrateOutboundBasis(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(outbound_mail_versions)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('basis_json')) conn.exec('ALTER TABLE outbound_mail_versions ADD COLUMN basis_json TEXT')
}

/**
 * A first chat message's colleague (`outbound_mails.to_member`: a member's id, never an address or an account of the chat
 * service), kept after the body is erased: what tells that this やること was already written about to them. Nullable and
 * additive: rows from before have none, and an older build ignores the column.
 */
export function migrateOutboundToMember(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(outbound_mails)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('to_member')) conn.exec('ALTER TABLE outbound_mails ADD COLUMN to_member TEXT')
}

/**
 * One send per source (outbound-mail.md "One send per source", owner decision 2026-11-06): each
 * send row keeps the draft's source at the send (`source_key`) and, when an earlier send on it was
 * shown, the person's reason (`resend_reason`). Nullable and additive: rows from before have no
 * source, and an older build ignores both columns.
 */
export function migrateOutboundSendSources(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(outbound_sends)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('source_key')) conn.exec('ALTER TABLE outbound_sends ADD COLUMN source_key TEXT')
  if (!cols.has('resend_reason')) conn.exec('ALTER TABLE outbound_sends ADD COLUMN resend_reason TEXT')
  conn.exec('CREATE INDEX IF NOT EXISTS idx_outbound_sends_source ON outbound_sends(company_id, source_key)')
}

/**
 * The number (Message-ID) a sent mail really has, read from its copy after the send (services/mail/sent-numbers.ts): null =
 * not read yet, '' = the copy is gone or has none. Nullable and additive: an older build ignores the column.
 */
export function migrateOutboundSentNumber(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(outbound_sends)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('sent_number')) conn.exec('ALTER TABLE outbound_sends ADD COLUMN sent_number TEXT')
  conn.exec('CREATE INDEX IF NOT EXISTS idx_outbound_sends_number ON outbound_sends(company_id, sent_number)')
}

/**
 * Who reads a sent mail (outbound-mail.md "Who reads a sent mail", owner decision 2026-12-13): the company's setting
 * (`mail_visibility_settings`, no row = the default 当事者だけ（送ったことだけ）) and, per mail, the 「やりとり」 its send
 * made (`outbound_mails.receipt_id`): that record says what was sent, so it is read by the mail's rule. Additive: an
 * older build ignores both (and writes no `receipt_id`: a receipt made by it is read at its place, as before).
 *
 * A sent mail without its receipt tied (made before the column, by an older build, or — before the tie shared the
 * receipt's transaction — left by a crash between the two) is found again at every startup: the company's
 * `interaction` with channel email, not already another mail's receipt, whose `source_ref` is `gmail:<the id Gmail gave
 * one of the mail's sends>`, or — a send settled 「送られていた」 has no id — none and `occurred_at` equal to the mail's
 * `sent_at` (both are written from the same instant). Returns how many were tied (tests; the startup log).
 */
export function migrateMailVisibility(conn: Database.Database): number {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS mail_visibility_settings (
      company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
      level TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL
    );
  `)
  return conn.transaction(() => {
    const cols = new Set((conn.prepare('PRAGMA table_info(outbound_mails)').all() as Array<{ name: string }>).map(c => c.name))
    if (!cols.has('receipt_id')) conn.exec('ALTER TABLE outbound_mails ADD COLUMN receipt_id TEXT')
    conn.exec('CREATE INDEX IF NOT EXISTS idx_outbound_mails_receipt ON outbound_mails(company_id, receipt_id)')
    const tied = () => (conn.prepare('SELECT COUNT(*) AS n FROM outbound_mails WHERE receipt_id IS NOT NULL').get() as { n: number }).n
    const before = tied()
    conn.prepare(`
      UPDATE outbound_mails SET receipt_id = (
        SELECT r.id FROM records r JOIN record_state st ON st.company_id = r.company_id AND st.record_id = r.id
        WHERE r.company_id = outbound_mails.company_id AND r.type = 'interaction' AND json_valid(st.fields)
          AND json_extract(st.fields, '$.channel') = 'email'
          AND r.id NOT IN (SELECT o.receipt_id FROM outbound_mails o WHERE o.company_id = outbound_mails.company_id AND o.receipt_id IS NOT NULL)
          AND (
            json_extract(st.fields, '$.source_ref') IN (
              SELECT 'gmail:' || s.provider_message_id FROM outbound_sends s
              WHERE s.company_id = outbound_mails.company_id AND s.message_id = outbound_mails.message_id AND s.provider_message_id IS NOT NULL)
            OR (json_extract(st.fields, '$.source_ref') IS NULL AND json_extract(st.fields, '$.occurred_at') = (
              SELECT json_extract(ms.fields, '$.sent_at') FROM record_state ms
              WHERE ms.company_id = outbound_mails.company_id AND ms.record_id = outbound_mails.message_id AND json_valid(ms.fields)))
          )
        ORDER BY r.created_at, r.id LIMIT 1)
      WHERE receipt_id IS NULL
        AND EXISTS (SELECT 1 FROM outbound_sends s WHERE s.company_id = outbound_mails.company_id AND s.message_id = outbound_mails.message_id AND s.outcome = 'sent')
    `).run()
    // A mail with nothing to find stays NULL (the UPDATE touched it, but tied nothing).
    return tied() - before
  })()
}
