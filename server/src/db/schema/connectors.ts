import type Database from 'better-sqlite3'

/**
 * The Google connection and member-level OAuth grants (google-connector.md, member-oauth.md).
 * Part of the one schema run by db/index.ts initDatabase (tables before every migration).
 */
export const connectorSchema = `
    -- The Google connection (milestone 4 G3, .claude/rules/google-connector.md).
    -- Behind the company handle (ports/connectors.ts). Secrets are only ever
    -- stored sealed by the key broker's vault (envelope encryption, each bound
    -- to its company and row): *_sealed holds the JSON envelope, never a value.
    -- One OAuth client (Google Cloud "internal" web app) per company.
    CREATE TABLE IF NOT EXISTS google_oauth_clients (
      company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
      client_id TEXT NOT NULL,
      secret_last4 TEXT NOT NULL,
      client_secret_sealed TEXT NOT NULL,
      domain TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL
    );

    -- A member's permission at an outside provider (member-oauth.md): the
    -- refresh token sealed; NULL once revoked or stopped (it is never used again).
    -- features_off: the provider's features the member turned off (JSON list).
    -- The provider list is repeated in migrateConnectorProviders and ports/connectors.ts.
    CREATE TABLE IF NOT EXISTS connector_grants (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      provider TEXT NOT NULL CHECK (provider IN ('google', 'slack')),
      grant_id TEXT NOT NULL,
      account_email TEXT NOT NULL,
      scopes TEXT NOT NULL,
      features_off TEXT NOT NULL DEFAULT '[]',
      refresh_token_sealed TEXT,
      status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'stopped')),
      status_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_used_at TEXT,
      PRIMARY KEY (company_id, user_id, provider),
      CHECK (status = 'active' OR refresh_token_sealed IS NULL)
    );

    -- A started 「… で許可」: only the sha256 of the state, the PKCE
    -- verifier sealed; single use, 10 minutes.
    CREATE TABLE IF NOT EXISTS oauth_pending (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      state_hash TEXT NOT NULL,
      provider TEXT NOT NULL CHECK (provider IN ('google', 'slack')),
      user_id TEXT NOT NULL,
      scopes TEXT NOT NULL,
      verifier_sealed TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      PRIMARY KEY (company_id, state_hash)
    );

    -- Every change of the client, the switch and the grants (JSON without any secret).
    CREATE TABLE IF NOT EXISTS connector_history (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      action TEXT NOT NULL,
      user_id TEXT,
      at TEXT NOT NULL,
      by_user TEXT NOT NULL,
      change TEXT NOT NULL
    );

    -- Google Drive (google-drive.md): what a person picked with Google Picker
    -- (only these may be read or written into by ACB; drive.file holds Google to
    -- the same) — Google's ids, the name and type Google gave; expires.
    CREATE TABLE IF NOT EXISTS google_drive_picks (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      file_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('folder', 'file')),
      name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      picked_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      PRIMARY KEY (company_id, user_id, file_id)
    );

    -- A Drive video a member chose to play in ACB's own player (google-drive.md "Viewing a video"): kept apart
    -- from google_drive_picks on purpose — nothing that lists or reads picks (the AI's tools, 「つなぐ」, links)
    -- reads this table. One row per company, member, Google account (the grant's email when picked) and file;
    -- a video type only; renewed at every view (last_viewed_at, expires_at), unused for 90 days it ends.
    CREATE TABLE IF NOT EXISTS google_drive_view_picks (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      account_email TEXT NOT NULL,
      file_id TEXT NOT NULL,
      name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      picked_at TEXT NOT NULL,
      last_viewed_at TEXT,
      expires_at TEXT NOT NULL,
      PRIMARY KEY (company_id, user_id, account_email, file_id)
    );

    -- Google Drive puts (操作の控え): written before the upload; one per member
    -- and request key (the same put is never sent twice). Never content or a
    -- local path. state: sending → done | unknown (a lost answer; found later
    -- by the put's id in appProperties, never re-sent). A refused put is removed.
    CREATE TABLE IF NOT EXISTS google_drive_puts (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      request_key TEXT NOT NULL,
      actor_kind TEXT NOT NULL CHECK (actor_kind IN ('ai', 'person')),
      conversation_id TEXT,
      run_id TEXT,
      folder_id TEXT NOT NULL,
      folder_name TEXT NOT NULL,
      name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('sending', 'done', 'unknown')),
      file_id TEXT,
      revision_id TEXT,
      link TEXT,
      reason TEXT,
      created_at TEXT NOT NULL,
      finished_at TEXT,
      UNIQUE (company_id, user_id, request_key)
    );

    -- Google Picker in the member's browser (google-drive.md "Picker and its token"): a one-time
    -- pick ticket the member's app asked for with its session. Only the sha256 of the ticket is
    -- kept; 10 minutes; the Picker's config is handed out once (config_handed_at); the result is
    -- the picks the server checked and kept (JSON of the answer, never a token), removed once the
    -- app read it. state: open → saving → picked | failed, or open → cancelled.
    CREATE TABLE IF NOT EXISTS google_drive_pick_tickets (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      ticket_hash TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('folder', 'files')),
      max_items INTEGER NOT NULL,
      file_ids TEXT NOT NULL DEFAULT '[]',
      state TEXT NOT NULL CHECK (state IN ('open', 'saving', 'picked', 'cancelled', 'failed')),
      config_handed_at TEXT,
      result TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      finished_at TEXT,
      UNIQUE (ticket_hash)
    );

    -- What the member's AI read of a Google document in a consultation (google-drive.md "Continuing a
    -- document people edited"): the sha256 of the text export it was given and the newest revision then.
    -- Never the text. The newest read per consultation and file.
    CREATE TABLE IF NOT EXISTS google_drive_doc_reads (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      file_id TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      revision TEXT NOT NULL,
      revision_at TEXT NOT NULL,
      comments_seen TEXT NOT NULL,
      read_at TEXT NOT NULL,
      PRIMARY KEY (company_id, user_id, conversation_id, file_id)
    );

    -- A put waiting for the member's press (google-drive.md "Continuing a document people edited", "Asking before a
    -- put"): someone else edited the Google document, and / or people outside the company (or, for a private folder's
    -- file, other people) can see where it goes. The AI's content (fixed by its sha256) waits here until the member
    -- presses, declines or it expires; the content is removed once decided. state: open → writing (a press being
    -- written; nothing else may take it) → written | open again (refused, may be pressed again) | declined; open → declined.
    -- The document's state (fingerprint … comments_seen) only when an edit is asked about; audience only when who sees
    -- it is (the card's view as JSON, and audience_sig: the sha256 the press compares). file_id: an update's file.
    CREATE TABLE IF NOT EXISTS google_drive_overwrite_confirmations (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      request_key TEXT NOT NULL,
      folder_id TEXT NOT NULL,
      file_id TEXT,
      name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('pdf', 'html', 'markdown', 'text', 'json')),
      as_form TEXT NOT NULL DEFAULT 'google_doc' CHECK (as_form IN ('file', 'google_doc')),
      sha256 TEXT NOT NULL,
      content BLOB,
      record_id TEXT,
      fingerprint TEXT,
      revision TEXT,
      revision_at TEXT,
      comments_seen TEXT,
      editors TEXT NOT NULL DEFAULT '[]',
      commented INTEGER NOT NULL DEFAULT 0,
      audience TEXT,
      audience_sig TEXT,
      private_source INTEGER NOT NULL DEFAULT 0,
      trust_offered INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL CHECK (state IN ('open', 'writing', 'written', 'declined')),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    -- 「このフォルダはもう聞かない」 (google-drive.md "Asking before a put"): the member's own, per folder, for exactly the
    -- people outside who could see it then (audience_sig); anyone else seeing it asks again. Never for a link for anyone,
    -- a private folder's file or a scheduled job. folder_name: as Drive named it when trusted (for the settings list).
    CREATE TABLE IF NOT EXISTS google_drive_folder_trust (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      folder_id TEXT NOT NULL,
      folder_name TEXT NOT NULL,
      audience_sig TEXT NOT NULL,
      outside_domains TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      PRIMARY KEY (company_id, user_id, folder_id)
    );

    -- Which core connector serves a role when two could (connector-roles.md; the
    -- admin chooses once). The history is in connector_history (provider 'roles').
    CREATE TABLE IF NOT EXISTS connector_role_choices (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      connector_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      PRIMARY KEY (company_id, role)
    );

    -- 「仕事の道具をつなぐ」 (google-connector.md): which of a provider's features the
    -- app already showed the member (connected, declined on the provider's page or
    -- 「あとで」), so the screen comes back only for features the company adds later.
    CREATE TABLE IF NOT EXISTS connector_setup_seen (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      seen TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (company_id, user_id, provider)
    );

    CREATE INDEX IF NOT EXISTS idx_connector_history_company ON connector_history(company_id, at);
    CREATE INDEX IF NOT EXISTS idx_oauth_pending_expires ON oauth_pending(company_id, expires_at);
`

/**
 * Google Picker's registration on the company's Google client (google-drive.md),
 * added after the table shipped. The API key is the Picker's developer key: it
 * is sent to the Picker page by design (Google protects it with the key's
 * website restriction), so it is stored as is; answers show its last 4 only.
 */
export function migrateGooglePicker(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(google_oauth_clients)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('picker_api_key')) conn.exec('ALTER TABLE google_oauth_clients ADD COLUMN picker_api_key TEXT')
  if (!cols.has('picker_app_id')) conn.exec('ALTER TABLE google_oauth_clients ADD COLUMN picker_app_id TEXT')
}

/**
 * The admin's company-level Google switches (JSON lists; owner decisions
 * 2026-11-02, `GOOGLE_COMPANY_DEFAULT_OFF`): `features_off` = features on by
 * default the admin turned off, `features_on` = features off by default
 * (受信を読む) the admin turned on. Off: never asked of members, refused from
 * the next call. Added after the table shipped; `[]` = every default holds,
 * so a company that never chose has 受信を読む off.
 */
/**
 * A Drive put that updated a file an earlier put of the member made (google-drive.md "Overwriting"): the
 * Drive file it gave a new revision (`updated_file_id`; NULL = it made a new file). Additive: an older
 * build neither reads nor writes it (its puts all make new files). Every startup, idempotent.
 */
export function migrateDrivePutUpdates(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(google_drive_puts)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('updated_file_id')) conn.exec('ALTER TABLE google_drive_puts ADD COLUMN updated_file_id TEXT')
}

/**
 * Whether a put's file came from a private folder (1) or not (0); NULL for every earlier receipt (not known). A copy for a
 * browser write says so on the member's card (design 「ブラウザの添付」 D2). Additive: an older build ignores it. Runs after
 * the other put columns, so an upgraded and a new database list the columns in one order. Every startup, idempotent.
 */
export function migrateDrivePutPrivateSource(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(google_drive_puts)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('private_source')) conn.exec('ALTER TABLE google_drive_puts ADD COLUMN private_source INTEGER')
}

/**
 * A Google document's baseline (google-drive.md "A Google document's own changes"): right after ACB's put, the sha256 of
 * its exported text, its newest revision's id and `modifiedTime`, and the upload's `modifiedTime` — what an overwrite compares with (a
 * document's `version` moves without an edit). NULL for every earlier receipt, so their documents are never
 * overwritten. Additive: an older build ignores them. Every startup, idempotent.
 */
export function migrateDrivePutDocFingerprints(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(google_drive_puts)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('doc_fingerprint')) conn.exec('ALTER TABLE google_drive_puts ADD COLUMN doc_fingerprint TEXT')
  if (!cols.has('doc_revision')) conn.exec('ALTER TABLE google_drive_puts ADD COLUMN doc_revision TEXT')
  if (!cols.has('doc_revision_at')) conn.exec('ALTER TABLE google_drive_puts ADD COLUMN doc_revision_at TEXT')
  if (!cols.has('doc_baseline_at')) conn.exec('ALTER TABLE google_drive_puts ADD COLUMN doc_baseline_at TEXT')
}

/**
 * The waiting-put table of #689 held only a Google document's overwrite (file_id, the document's state NOT NULL, kind
 * html / markdown). Asking before a put into a place others see (google-drive.md "Asking before a put") also waits for a
 * new file and any kind: rebuilt once with those nullable, the kinds and the audience columns. Every startup, idempotent.
 */
export function migrateDrivePutConfirmations(conn: Database.Database): void {
  const sql = (conn.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'google_drive_overwrite_confirmations'").get() as { sql: string } | undefined)?.sql
  if (!sql || !sql.includes('file_id TEXT NOT NULL')) return
  conn.transaction(() => {
    conn.exec(`
      CREATE TABLE google_drive_overwrite_confirmations_rebuilt (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        request_key TEXT NOT NULL,
        folder_id TEXT NOT NULL,
        file_id TEXT,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('pdf', 'html', 'markdown', 'text', 'json')),
        as_form TEXT NOT NULL DEFAULT 'google_doc' CHECK (as_form IN ('file', 'google_doc')),
        sha256 TEXT NOT NULL,
        content BLOB,
        record_id TEXT,
        fingerprint TEXT,
        revision TEXT,
        revision_at TEXT,
        comments_seen TEXT,
        editors TEXT NOT NULL DEFAULT '[]',
        commented INTEGER NOT NULL DEFAULT 0,
        audience TEXT,
        audience_sig TEXT,
        private_source INTEGER NOT NULL DEFAULT 0,
        trust_offered INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL CHECK (state IN ('open', 'writing', 'written', 'declined')),
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      INSERT INTO google_drive_overwrite_confirmations_rebuilt (id, company_id, user_id, conversation_id, request_key, folder_id, file_id, name, kind,
        sha256, content, record_id, fingerprint, revision, revision_at, comments_seen, editors, commented, state, created_at, expires_at)
        SELECT id, company_id, user_id, conversation_id, request_key, folder_id, file_id, name, kind,
          sha256, content, record_id, fingerprint, revision, revision_at, comments_seen, editors, commented, state, created_at, expires_at
        FROM google_drive_overwrite_confirmations;
      DROP TABLE google_drive_overwrite_confirmations;
      ALTER TABLE google_drive_overwrite_confirmations_rebuilt RENAME TO google_drive_overwrite_confirmations;
    `)
  })()
}

/**
 * Why a files pick ticket was made (google-drive.md "Linking any file", owner decision 2026-11-14): `read` (for the AI:
 * the readable types only — every ticket before this column) or `link` (a person links it to a record: every file
 * type); since 2026-11-26 also `view` (one video to play; "Viewing a video" — no CHECK, so no rebuild). Additive: an
 * older build ignores it. Every startup, idempotent.
 */
export function migrateDrivePickTicketPurpose(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(google_drive_pick_tickets)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('purpose')) conn.exec("ALTER TABLE google_drive_pick_tickets ADD COLUMN purpose TEXT NOT NULL DEFAULT 'read'")
}

export function migrateGoogleCompanyFeatures(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(google_oauth_clients)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('features_off')) conn.exec("ALTER TABLE google_oauth_clients ADD COLUMN features_off TEXT NOT NULL DEFAULT '[]'")
  if (!cols.has('features_on')) conn.exec("ALTER TABLE google_oauth_clients ADD COLUMN features_on TEXT NOT NULL DEFAULT '[]'")
}

/**
 * The Google relay's settings on the company's Google client (google-connector.md "The relay",
 * owner decision 2026-11-04): JSON `{ capPerMemberPerDay?, stopped?, stoppedUserIds? }`, `{}` =
 * the defaults (500 a day, not stopped). Added after the table shipped. Which relay services are
 * on is the company feature switch (`features_on`), not this column.
 */
export function migrateGoogleRelay(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(google_oauth_clients)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('relay')) conn.exec("ALTER TABLE google_oauth_clients ADD COLUMN relay TEXT NOT NULL DEFAULT '{}'")
}

/**
 * connector_grants / oauth_pending for every member-level OAuth provider
 * (member-oauth.md): the provider CHECK lists slack too, and a grant carries
 * features_off. SQLite cannot change a CHECK, so a table made before is
 * rebuilt once with its rows (nothing references either table). Idempotent.
 */
export function migrateConnectorProviders(conn: Database.Database): void {
  const sqlOf = (t: string) => (conn.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t) as { sql: string } | undefined)?.sql
  const grants = sqlOf('connector_grants')
  if (grants && !grants.includes("'slack'")) {
    conn.transaction(() => {
      conn.exec(`
        CREATE TABLE connector_grants_rebuilt (
          company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          provider TEXT NOT NULL CHECK (provider IN ('google', 'slack')),
          grant_id TEXT NOT NULL,
          account_email TEXT NOT NULL,
          scopes TEXT NOT NULL,
          features_off TEXT NOT NULL DEFAULT '[]',
          refresh_token_sealed TEXT,
          status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'stopped')),
          status_reason TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          last_used_at TEXT,
          PRIMARY KEY (company_id, user_id, provider),
          CHECK (status = 'active' OR refresh_token_sealed IS NULL)
        );
        INSERT INTO connector_grants_rebuilt (company_id, user_id, provider, grant_id, account_email, scopes, refresh_token_sealed, status, status_reason,
          created_at, updated_at, last_used_at)
          SELECT company_id, user_id, provider, grant_id, account_email, scopes, refresh_token_sealed, status, status_reason,
            created_at, updated_at, last_used_at FROM connector_grants;
        DROP TABLE connector_grants;
        ALTER TABLE connector_grants_rebuilt RENAME TO connector_grants;
      `)
    })()
  }
  const pending = sqlOf('oauth_pending')
  if (pending && !pending.includes("'slack'")) {
    conn.transaction(() => {
      conn.exec(`
        CREATE TABLE oauth_pending_rebuilt (
          company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
          state_hash TEXT NOT NULL,
          provider TEXT NOT NULL CHECK (provider IN ('google', 'slack')),
          user_id TEXT NOT NULL,
          scopes TEXT NOT NULL,
          verifier_sealed TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          PRIMARY KEY (company_id, state_hash)
        );
        INSERT INTO oauth_pending_rebuilt (company_id, state_hash, provider, user_id, scopes, verifier_sealed, created_at, expires_at)
          SELECT company_id, state_hash, provider, user_id, scopes, verifier_sealed, created_at, expires_at FROM oauth_pending;
        DROP TABLE oauth_pending;
        ALTER TABLE oauth_pending_rebuilt RENAME TO oauth_pending;
        CREATE INDEX IF NOT EXISTS idx_oauth_pending_expires ON oauth_pending(company_id, expires_at);
      `)
    })()
  }
}
