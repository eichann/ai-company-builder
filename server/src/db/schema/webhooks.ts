/**
 * Webhooks (`.claude/rules/webhooks.md`, PR 1). Part of the one schema run by db/index.ts initDatabase. Additive
 * only: two new tables. Behind the company handle (`ports/webhooks.ts`).
 *
 * Kept small on purpose (hard to undo once released). An event keeps only its declared fields, each of a declared
 * shape (an outside id, a code of a fixed list, a number, a truth value, a date: no free text), and records which
 * envelope version and which package (version + fingerprint) it was received under. `state` has no CHECK (SQLite
 * cannot change one without rebuilding the table): the code checks it, and later PRs treat an unknown state as stopped.
 */
export const webhookSchema = `
    -- A mouth an outside service sends its events to: one per company and connector plugin. The id (wh_ + 256 random
    -- bits) is the whole address and not a secret. The signing secret is sealed by the key broker's vault, bound to the
    -- company and this row; during a normal rotation the previous one stays valid until previous_valid_until.
    -- ignored_*: signed events of a type the declaration does not name — how many, the last type name and when; nothing else.
    -- secret_version: + 1 at each rotation or revocation (a rotation names the version it replaces: a stale one is refused).
    -- connection_id: the connector's connection (outside account) the secret was made for; another connection takes
    -- nothing until an owner / admin makes a new secret (which binds the endpoint to the connection of that moment).
    CREATE TABLE IF NOT EXISTS webhook_endpoints (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      plugin_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      secret_sealed TEXT NOT NULL,
      secret_version INTEGER NOT NULL DEFAULT 1,
      previous_secret_sealed TEXT,
      previous_valid_until TEXT,
      ignored_count INTEGER NOT NULL DEFAULT 0,
      ignored_last_type TEXT,
      ignored_last_at TEXT,
      secret_set_at TEXT NOT NULL,
      secret_set_by TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      UNIQUE (company_id, plugin_id)
    );

    -- What arrived. One row per outside event: the same event (same plugin, connection and outside id) is kept once,
    -- whichever way it came (an endpoint now, the server's polling later: endpoint_id NULL). This is the receipt
    -- only: work made from an event will be its own rows (later PRs), and the retention here must never remove an
    -- event whose work is not settled.
    CREATE TABLE IF NOT EXISTS outside_events (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      plugin_id TEXT NOT NULL,
      plugin_version TEXT NOT NULL,
      plugin_fingerprint TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      endpoint_id TEXT,
      external_id TEXT NOT NULL,
      envelope_version INTEGER NOT NULL,
      type TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      received_at TEXT NOT NULL,
      fields TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'received',
      UNIQUE (company_id, plugin_id, connection_id, external_id)
    );
    CREATE INDEX IF NOT EXISTS idx_outside_events_received ON outside_events(company_id, received_at);
    CREATE INDEX IF NOT EXISTS idx_outside_events_endpoint ON outside_events(company_id, endpoint_id, received_at);
    CREATE INDEX IF NOT EXISTS idx_outside_events_external ON outside_events(company_id, external_id);

    -- Where the server's own reading of a connector's events list (a declared poll) is: the cursor of the next page,
    -- per company, connector, connection and poll. Moved only after the page's events were saved.
    CREATE TABLE IF NOT EXISTS outside_poll_cursors (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      plugin_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      poll TEXT NOT NULL,
      cursor TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (company_id, plugin_id, connection_id, poll)
    );

    -- The last run of a declared poll, whatever its end (outside-works.md "Reading the events list"): the server clock
    -- counts the next one from it, and an admin sees a failure until a run ends well. Not the cursor (which moves
    -- only when a page was saved).
    CREATE TABLE IF NOT EXISTS outside_poll_runs (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      plugin_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      poll TEXT NOT NULL,
      polled_at TEXT NOT NULL,
      ended TEXT NOT NULL,
      PRIMARY KEY (company_id, plugin_id, connection_id, poll)
    );

    -- No row moves to another company; an event names an endpoint of its own company only.
    CREATE TRIGGER IF NOT EXISTS webhook_endpoints_company_fixed BEFORE UPDATE OF company_id ON webhook_endpoints
    BEGIN SELECT RAISE(ABORT, 'a webhook endpoint never moves to another company'); END;
    CREATE TRIGGER IF NOT EXISTS outside_events_company_fixed BEFORE UPDATE OF company_id, endpoint_id ON outside_events
    BEGIN SELECT RAISE(ABORT, 'an outside event never moves to another company or endpoint'); END;
    CREATE TRIGGER IF NOT EXISTS outside_events_endpoint_company BEFORE INSERT ON outside_events
    WHEN NEW.endpoint_id IS NOT NULL AND (SELECT company_id FROM webhook_endpoints WHERE id = NEW.endpoint_id) IS NOT NEW.company_id
    BEGIN SELECT RAISE(ABORT, 'an outside event must come through an endpoint of its own company'); END;
`
