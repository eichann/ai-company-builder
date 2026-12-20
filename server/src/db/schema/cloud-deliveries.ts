/**
 * Cloud deliveries (クラウド実行 Level 1): the reservation that hands one occurrence of a job allowed to run in the cloud
 * (schema 6) to its responsible person's own cloud runner. Behind ports/cloud-runner.ts. **A new table only**: no column of
 * the jobs' or runs' tables changes, and an older build never reads it.
 *
 * What a row holds: which occurrence and which try (`attempt`), whose runner (`user_id`, `runner_id` once a runner took the
 * start), until when it must be claimed (`deadline_at`), the start's id on the runner's side (`external_start_id`), the
 * sha256 of the one-time pass the runner claims with (`pass_hash`) and of the run's own pass after the claim
 * (`run_token_hash`) — never a pass itself, never a login, never a meeting's text or a result. `outcome_code` is a short
 * code. `night` (company date the night began) and `minutes` (the approved minutes it counts) are what the night's caps
 * count.
 *
 * Invariants the database keeps: one open delivery per occurrence and one per member at a time (partial unique indexes:
 * two dispatchers, a second clock or a restart make no second one); the fixed columns never change; a closed delivery
 * (`ended`, `lapsed`, `refused`, `quota_wait`) never opens again (a new try is a new row with the next `attempt`).
 */
const OPEN = "('reserved', 'started', 'claimed')"

export const cloudDeliverySchema = `
    CREATE TABLE IF NOT EXISTS ai_cloud_deliveries (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      occurrence_id TEXT NOT NULL,
      attempt INTEGER NOT NULL CHECK (attempt >= 1),
      user_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('reserved', 'started', 'claimed', 'ended', 'lapsed', 'refused', 'quota_wait')),
      deadline_at TEXT NOT NULL,
      night TEXT NOT NULL,
      minutes INTEGER NOT NULL CHECK (minutes >= 1),
      runner_id TEXT,
      external_start_id TEXT,
      pass_hash TEXT,
      run_token_hash TEXT,
      run_id TEXT,
      outcome_code TEXT CHECK (outcome_code IS NULL OR (length(outcome_code) BETWEEN 1 AND 60 AND outcome_code NOT GLOB '*[^A-Z0-9_]*')),
      quota_until TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (company_id, id),
      UNIQUE (company_id, occurrence_id, attempt),
      CHECK ((state = 'quota_wait') = (quota_until IS NOT NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_deliveries_open_occurrence ON ai_cloud_deliveries(company_id, occurrence_id) WHERE state IN ${OPEN};
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_deliveries_open_member ON ai_cloud_deliveries(company_id, user_id) WHERE state IN ${OPEN};
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_deliveries_pass ON ai_cloud_deliveries(pass_hash) WHERE pass_hash IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cloud_deliveries_run_token ON ai_cloud_deliveries(run_token_hash) WHERE run_token_hash IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_cloud_deliveries_night ON ai_cloud_deliveries(company_id, user_id, night);
    CREATE TRIGGER IF NOT EXISTS ai_cloud_deliveries_fixed BEFORE UPDATE ON ai_cloud_deliveries
      WHEN NEW.company_id IS NOT OLD.company_id OR NEW.id IS NOT OLD.id OR NEW.occurrence_id IS NOT OLD.occurrence_id
        OR NEW.attempt IS NOT OLD.attempt OR NEW.user_id IS NOT OLD.user_id OR NEW.night IS NOT OLD.night OR NEW.minutes IS NOT OLD.minutes
        OR NEW.created_at IS NOT OLD.created_at
      BEGIN SELECT RAISE(ABORT, 'ai_cloud_deliveries: a fixed column changed'); END;
    CREATE TRIGGER IF NOT EXISTS ai_cloud_deliveries_closed BEFORE UPDATE ON ai_cloud_deliveries
      WHEN OLD.state NOT IN ${OPEN}
      BEGIN SELECT RAISE(ABORT, 'ai_cloud_deliveries: a closed delivery never changes'); END;

    -- A member's subscription waits for its quota until then (the runner said its limit was used up): no delivery of theirs
    -- is made before it, whichever delivery's answer told it (one that lapsed meanwhile included). Only moves later.
    CREATE TABLE IF NOT EXISTS ai_cloud_quota_waits (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      until TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (company_id, user_id)
    );
`
