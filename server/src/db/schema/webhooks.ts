/**
 * Webhooks (`.claude/rules/webhooks.md`, PR 1). Part of the one schema run by db/index.ts
 * initDatabase. Additive only: two new tables. Behind the company handle (`ports/webhooks.ts`).
 *
 * Kept small on purpose (hard to undo once released): **no body, subject or address** is ever stored — an event
 * keeps only its declared fields (pointers and short values); `state` has no CHECK (SQLite cannot change one
 * without rebuilding the table): the code checks it.
 */
export const webhookSchema = `
    -- A mouth an outside service sends its events to: one per company and connector plugin. The id is in the URL
    -- (not a secret); the signing secret is sealed by the key broker's vault, bound to the company and this row.
    -- connection_id: the connector's connection (outside account) the secret was made for; another connection takes
    -- nothing until an owner / admin makes a new secret (which binds the endpoint to the connection of that moment).
    CREATE TABLE IF NOT EXISTS webhook_endpoints (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      plugin_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      secret_sealed TEXT NOT NULL,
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
    -- whichever way it came (an endpoint now, the server's polling later: endpoint_id NULL).
    CREATE TABLE IF NOT EXISTS outside_events (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      plugin_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      endpoint_id TEXT,
      external_id TEXT NOT NULL,
      type TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      received_at TEXT NOT NULL,
      fields TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'received',
      UNIQUE (company_id, plugin_id, connection_id, external_id)
    );
    CREATE INDEX IF NOT EXISTS idx_outside_events_received ON outside_events(company_id, received_at);
    CREATE INDEX IF NOT EXISTS idx_outside_events_endpoint ON outside_events(company_id, endpoint_id, received_at);

    -- No row moves to another company; an event names an endpoint of its own company only.
    CREATE TRIGGER IF NOT EXISTS webhook_endpoints_company_fixed BEFORE UPDATE OF company_id ON webhook_endpoints
    BEGIN SELECT RAISE(ABORT, 'an webhook endpoint never moves to another company'); END;
    CREATE TRIGGER IF NOT EXISTS outside_events_company_fixed BEFORE UPDATE OF company_id, endpoint_id ON outside_events
    BEGIN SELECT RAISE(ABORT, 'an outside event never moves to another company or endpoint'); END;
    CREATE TRIGGER IF NOT EXISTS outside_events_endpoint_company BEFORE INSERT ON outside_events
    WHEN NEW.endpoint_id IS NOT NULL AND (SELECT company_id FROM webhook_endpoints WHERE id = NEW.endpoint_id) IS NOT NEW.company_id
    BEGIN SELECT RAISE(ABORT, 'an outside event must come through an endpoint of its own company'); END;
`
