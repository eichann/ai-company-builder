import type Database from 'better-sqlite3'
import { rebuildTableFor } from './table-rebuild'

/**
 * Writes within frames (redesign step ⑤a; agent-browser.md "Writes within frames"; `model/browser-plan/FramesLife.tla`):
 * a run's frames and the writes actually permitted. **New tables only** — separate from the opened lines'
 * (`browser_line_*`) and the old path's; nothing there changes. Behind the company handle (ports/browser-frames.ts); the
 * rules are services/browser-frames.ts (one owner of every state move).
 *
 * - `browser_frame_runs`: who, which registered domain, from which PC, where the frames came from (a Skill's approved
 *   declaration: its hash, folder version and the approval row it rested on; or the ad-hoc plan the person approves), the
 *   plan's hash the card shows, the sha256 of the card's one-time approval value, the state (`waiting` → `open` → `locked`
 *   → `ended`; `ended` is final) and its times. **At most one run not ended per company × domain** (partial unique index:
 *   design memo D10) and **at most one waiting run per member**. The trigger keeps the fixed columns and lets the state
 *   move only forward.
 *
 * `CREATE TRIGGER IF NOT EXISTS` never replaces a trigger already there: a changed trigger body needs an explicit
 * `DROP TRIGGER` + `CREATE TRIGGER` in a migration, or databases made before keep the old one.
 * - `browser_frames`: one row per write target of the run (method, path, fixed fields, `max`) and `used`, the units the
 *   permits took. **`used <= max` is a CHECK** and the trigger lets `used` only grow by one: a frame can never be exceeded,
 *   whatever the code does.
 * - `browser_frame_writes`: one row appended per permit, with the frame it used, its state and both clocks' readings.
 *   **At most one `permitted` write per run** (partial unique index: the second page write waits until the first's
 *   result is recorded). The trigger allows only the state table's moves: `permitted` → `done` / `verified` / `not_sent`
 *   / `unknown` / `refused` (the site answered that it did not take it: a 4xx; agent-browser.md "Recovering from a failed
 *   write"), `unknown` → `done` / `verified` / `refused` (a late sure answer); nothing else ever changes. `verified` is
 *   reserved for the safe patterns (nothing sets it yet). `refused` came later: `migrateBrowserFrameWriteRefused` rebuilds
 *   a table made before it (its CHECK cannot widen in place).
 * - `browser_frame_write_confirms`: the person's answer about a write in doubt (「済んでいた」 `done` /
 *   「されていなかった」 `not_done`), who and when; once per write (primary key), never changed or removed while its run
 *   exists. It never moves the write or the run (a locked run stays locked).
 * - `browser_frame_made` (agent-browser.md "Writes only to what this run made"): the id a `done` write's answer named, for a
 *   frame a later frame's `{made:<n>}` refers to — **the only value of a site's page the server keeps**, so a later permit
 *   can fit only that id. Once per write, only beside a `done` write of that same frame (trigger), never changed or
 *   removed while its run exists; a plain token of at most 64 characters (CHECK).
 * - `browser_write_ledger` (agent-browser.md "The write ledger across requests"): one row per permitted write, keyed
 *   company × registered domain × outside account × **target** (the sha256 of the write's method, `_method` and path —
 *   never the path as text), with its run and write. Written only in the permit's transaction, beside its `permitted`
 *   write and with its run's member and domain (trigger); never changed, never removed while its run exists. What became
 *   of each write is its row in `browser_frame_writes` and `browser_frame_write_confirms`: a target with a write still
 *   `permitted` / `unknown` and no answer is **in doubt** for every later run, with no time limit.
 * - `browser_frame_promises` / `browser_frame_promise_adds` (agent-browser.md "The run's promise"): the run's promise as the
 *   app sent it once before the first permit (digests only: never a value or a label), and each addition the person made
 *   on the card while the run wrote. Never changed, never removed while their run exists.
 * - `browser_frame_refusal_checks` (agent-browser.md "Sent is not done"): a `refused` write the app read again and found
 *   unchanged — only then is it known "not saved"; a refused write without one is in doubt for every later run.
 */

/** The writes table, its in-flight index and its moves: one text for a new database and the rebuild. */
const BROWSER_FRAME_WRITES_TABLE = `CREATE TABLE IF NOT EXISTS browser_frame_writes (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL CHECK (seq >= 1),
      frame_idx INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('permitted', 'done', 'verified', 'not_sent', 'unknown', 'refused')),
      reason TEXT,
      permitted_at TEXT NOT NULL,
      permitted_mono_ms REAL,
      permitted_boot TEXT,
      settled_at TEXT,
      PRIMARY KEY (company_id, run_id, seq),
      FOREIGN KEY (company_id, run_id, frame_idx) REFERENCES browser_frames(company_id, run_id, idx) ON DELETE CASCADE
    );`
const BROWSER_FRAME_WRITES_IN_FLIGHT = `CREATE UNIQUE INDEX IF NOT EXISTS idx_browser_frame_writes_in_flight ON browser_frame_writes(company_id, run_id) WHERE state = 'permitted'`
const BROWSER_FRAME_WRITES_MOVES = `CREATE TRIGGER IF NOT EXISTS browser_frame_writes_moves BEFORE UPDATE ON browser_frame_writes
      WHEN NEW.company_id IS NOT OLD.company_id OR NEW.run_id IS NOT OLD.run_id OR NEW.seq IS NOT OLD.seq OR NEW.frame_idx IS NOT OLD.frame_idx
        OR NEW.permitted_at IS NOT OLD.permitted_at OR NEW.permitted_mono_ms IS NOT OLD.permitted_mono_ms OR NEW.permitted_boot IS NOT OLD.permitted_boot
        OR NOT (
          (OLD.state = 'permitted' AND NEW.state IN ('done', 'verified', 'not_sent', 'unknown', 'refused'))
          OR (OLD.state = 'unknown' AND NEW.state IN ('done', 'verified', 'refused'))
        )
    BEGIN
      SELECT RAISE(ABORT, 'a frames write only moves as its state table allows');
    END`
/**
 * What a run made is kept only beside its done write. It names `browser_frame_writes`, so the rebuild of that table drops
 * it first and makes it again (SQLite would otherwise point it at the renamed old table, which is then dropped).
 */
const BROWSER_FRAME_MADE_DONE = `CREATE TRIGGER IF NOT EXISTS browser_frame_made_done BEFORE INSERT ON browser_frame_made
      WHEN NOT EXISTS (SELECT 1 FROM browser_frame_writes WHERE company_id = NEW.company_id AND run_id = NEW.run_id AND seq = NEW.seq
        AND frame_idx = NEW.frame_idx AND state = 'done')
    BEGIN
      SELECT RAISE(ABORT, 'what a run made is kept only beside its done write');
    END`
/**
 * A ledger row only beside its write while that write is `permitted` (the permit's own transaction), with its run's member
 * and domain. Names `browser_frame_writes`, so the writes table's rebuild drops it first and makes it again (as above).
 */
const BROWSER_WRITE_LEDGER_BESIDE_WRITE = `CREATE TRIGGER IF NOT EXISTS browser_write_ledger_beside_write BEFORE INSERT ON browser_write_ledger
      WHEN NOT EXISTS (SELECT 1 FROM browser_frame_writes WHERE company_id = NEW.company_id AND run_id = NEW.run_id AND seq = NEW.seq
        AND state = 'permitted')
        OR NOT EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = NEW.company_id AND id = NEW.run_id AND user_id = NEW.user_id AND host = NEW.host)
    BEGIN
      SELECT RAISE(ABORT, 'a ledger row is written only beside its permitted write, with its run''s member and domain');
    END`
/**
 * A refused write found unchanged is kept only beside its `refused` write. Names `browser_frame_writes`, so the writes table's
 * rebuild drops it first and makes it again (as the two above).
 */
const BROWSER_FRAME_REFUSAL_CHECK_BESIDE = `CREATE TRIGGER IF NOT EXISTS browser_frame_refusal_checks_beside BEFORE INSERT ON browser_frame_refusal_checks
      WHEN NOT EXISTS (SELECT 1 FROM browser_frame_writes WHERE company_id = NEW.company_id AND run_id = NEW.run_id AND seq = NEW.seq AND state = 'refused')
    BEGIN
      SELECT RAISE(ABORT, 'a refused write read again is kept only beside its refused write');
    END`
/** A run's promise only before its first permit. Names `browser_frame_writes`: the rebuild drops it and makes it again. */
const BROWSER_FRAME_PROMISES_BEFORE_WRITES = `CREATE TRIGGER IF NOT EXISTS browser_frame_promises_before_writes BEFORE INSERT ON browser_frame_promises
      WHEN EXISTS (SELECT 1 FROM browser_frame_writes WHERE company_id = NEW.company_id AND run_id = NEW.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a run''s promise is made before its first permit');
    END`
export const browserFrameSchema = `
    CREATE TABLE IF NOT EXISTS browser_frame_runs (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      host TEXT NOT NULL,
      device_id TEXT,
      conversation_id TEXT,
      source TEXT NOT NULL CHECK (source IN ('skill', 'adhoc')),
      skill TEXT,
      declaration_hash TEXT,
      files TEXT,
      approval_seq INTEGER,
      plan_hash TEXT NOT NULL CHECK (plan_hash GLOB 'sha256:*'),
      approval_token_hash TEXT,
      state TEXT NOT NULL CHECK (state IN ('waiting', 'open', 'locked', 'ended')),
      approval TEXT CHECK (approval IN ('card', 'pre_approved')),
      approved_at TEXT,
      end_reason TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      ended_at TEXT,
      PRIMARY KEY (company_id, id),
      CHECK ((source = 'skill') = (skill IS NOT NULL AND declaration_hash IS NOT NULL AND files IS NOT NULL AND approval_seq IS NOT NULL)),
      CHECK ((state = 'ended') = (ended_at IS NOT NULL)),
      CHECK (state = 'waiting' OR state = 'ended' OR approval IS NOT NULL)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_browser_frame_runs_domain ON browser_frame_runs(company_id, host) WHERE state <> 'ended';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_browser_frame_runs_waiting ON browser_frame_runs(company_id, user_id) WHERE state = 'waiting';
    CREATE INDEX IF NOT EXISTS idx_browser_frame_runs_user ON browser_frame_runs(company_id, user_id, state);
    CREATE TRIGGER IF NOT EXISTS browser_frame_runs_fixed BEFORE UPDATE ON browser_frame_runs
      WHEN NEW.company_id IS NOT OLD.company_id OR NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id OR NEW.host IS NOT OLD.host
        OR NEW.device_id IS NOT OLD.device_id OR NEW.conversation_id IS NOT OLD.conversation_id OR NEW.source IS NOT OLD.source
        OR NEW.skill IS NOT OLD.skill OR NEW.declaration_hash IS NOT OLD.declaration_hash OR NEW.files IS NOT OLD.files
        OR NEW.approval_seq IS NOT OLD.approval_seq
        OR NEW.plan_hash IS NOT OLD.plan_hash OR NEW.approval_token_hash IS NOT OLD.approval_token_hash OR NEW.created_at IS NOT OLD.created_at OR NEW.expires_at IS NOT OLD.expires_at
        OR (OLD.approval IS NOT NULL AND (NEW.approval IS NOT OLD.approval OR NEW.approved_at IS NOT OLD.approved_at))
        OR (OLD.state = 'ended' AND (NEW.state IS NOT OLD.state OR NEW.end_reason IS NOT OLD.end_reason OR NEW.ended_at IS NOT OLD.ended_at))
        OR (OLD.state = 'open' AND NEW.state = 'waiting')
        OR (OLD.state = 'locked' AND NEW.state IN ('waiting', 'open'))
    BEGIN
      SELECT RAISE(ABORT, 'a frames run only moves forward');
    END;

    CREATE TABLE IF NOT EXISTS browser_frames (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      idx INTEGER NOT NULL CHECK (idx >= 1),
      method TEXT NOT NULL CHECK (method IN ('POST', 'PUT', 'PATCH', 'DELETE')),
      path TEXT NOT NULL,
      fields TEXT NOT NULL,
      max INTEGER NOT NULL CHECK (max >= 1),
      used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0 AND used <= max),
      PRIMARY KEY (company_id, run_id, idx),
      FOREIGN KEY (company_id, run_id) REFERENCES browser_frame_runs(company_id, id) ON DELETE CASCADE
    );
    CREATE TRIGGER IF NOT EXISTS browser_frames_fixed BEFORE UPDATE ON browser_frames
      WHEN NEW.company_id IS NOT OLD.company_id OR NEW.run_id IS NOT OLD.run_id OR NEW.idx IS NOT OLD.idx OR NEW.method IS NOT OLD.method
        OR NEW.path IS NOT OLD.path OR NEW.fields IS NOT OLD.fields OR NEW.max IS NOT OLD.max OR NEW.used IS NOT OLD.used + 1
    BEGIN
      SELECT RAISE(ABORT, 'a frame only gives one more unit at a time');
    END;

    ${BROWSER_FRAME_WRITES_TABLE}
    ${BROWSER_FRAME_WRITES_IN_FLIGHT};
    ${BROWSER_FRAME_WRITES_MOVES};

    CREATE TABLE IF NOT EXISTS browser_frame_write_confirms (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      answer TEXT NOT NULL CHECK (answer IN ('done', 'not_done')),
      confirmed_by TEXT NOT NULL,
      confirmed_at TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id, seq),
      FOREIGN KEY (company_id, run_id) REFERENCES browser_frame_runs(company_id, id) ON DELETE CASCADE
    );
    CREATE TRIGGER IF NOT EXISTS browser_frame_write_confirms_no_update BEFORE UPDATE ON browser_frame_write_confirms
    BEGIN
      SELECT RAISE(ABORT, 'a person''s answer about a write is kept as given');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_write_confirms_no_delete BEFORE DELETE ON browser_frame_write_confirms
      WHEN EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = OLD.company_id AND id = OLD.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a person''s answer about a write is kept as given');
    END;

    CREATE TABLE IF NOT EXISTS browser_frame_made (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      frame_idx INTEGER NOT NULL,
      made TEXT NOT NULL CHECK (length(made) BETWEEN 1 AND 64 AND made NOT GLOB '*[^A-Za-z0-9_-]*'),
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id, seq),
      FOREIGN KEY (company_id, run_id) REFERENCES browser_frame_runs(company_id, id) ON DELETE CASCADE
    );
    ${BROWSER_FRAME_MADE_DONE};
    CREATE TRIGGER IF NOT EXISTS browser_frame_made_no_update BEFORE UPDATE ON browser_frame_made
    BEGIN
      SELECT RAISE(ABORT, 'what a run made is kept as reported');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_made_no_delete BEFORE DELETE ON browser_frame_made
      WHEN EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = OLD.company_id AND id = OLD.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'what a run made is kept as reported');
    END;

    CREATE TABLE IF NOT EXISTS browser_write_ledger (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      host TEXT NOT NULL,
      account TEXT NOT NULL,
      target TEXT NOT NULL CHECK (target GLOB 'sha256:*'),
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id, seq),
      FOREIGN KEY (company_id, run_id) REFERENCES browser_frame_runs(company_id, id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_browser_write_ledger_target ON browser_write_ledger(company_id, host, account, target);
    ${BROWSER_WRITE_LEDGER_BESIDE_WRITE};
    CREATE TRIGGER IF NOT EXISTS browser_write_ledger_no_update BEFORE UPDATE ON browser_write_ledger
    BEGIN
      SELECT RAISE(ABORT, 'the write ledger is kept as written');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_write_ledger_no_delete BEFORE DELETE ON browser_write_ledger
      WHEN EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = OLD.company_id AND id = OLD.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'the write ledger is kept as written');
    END;

    CREATE TABLE IF NOT EXISTS browser_frame_promises (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id),
      FOREIGN KEY (company_id, run_id) REFERENCES browser_frame_runs(company_id, id) ON DELETE CASCADE
    );
    CREATE TRIGGER IF NOT EXISTS browser_frame_promises_no_update BEFORE UPDATE ON browser_frame_promises
    BEGIN
      SELECT RAISE(ABORT, 'a run''s promise is kept as made');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_promises_no_delete BEFORE DELETE ON browser_frame_promises
      WHEN EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = OLD.company_id AND id = OLD.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a run''s promise is kept as made');
    END;
    ${BROWSER_FRAME_PROMISES_BEFORE_WRITES};

    CREATE TABLE IF NOT EXISTS browser_frame_promise_adds (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL CHECK (seq >= 1),
      content TEXT NOT NULL,
      added_by TEXT NOT NULL,
      added_at TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id, seq),
      FOREIGN KEY (company_id, run_id) REFERENCES browser_frame_promises(company_id, run_id) ON DELETE CASCADE
    );
    CREATE TRIGGER IF NOT EXISTS browser_frame_promise_adds_no_update BEFORE UPDATE ON browser_frame_promise_adds
    BEGIN
      SELECT RAISE(ABORT, 'what the person added to a promise is kept as given');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_promise_adds_no_delete BEFORE DELETE ON browser_frame_promise_adds
      WHEN EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = OLD.company_id AND id = OLD.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'what the person added to a promise is kept as given');
    END;

    CREATE TABLE IF NOT EXISTS browser_frame_refusal_checks (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      checked_at TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id, seq),
      FOREIGN KEY (company_id, run_id) REFERENCES browser_frame_runs(company_id, id) ON DELETE CASCADE
    );
    ${BROWSER_FRAME_REFUSAL_CHECK_BESIDE};
    CREATE TRIGGER IF NOT EXISTS browser_frame_refusal_checks_no_update BEFORE UPDATE ON browser_frame_refusal_checks
    BEGIN
      SELECT RAISE(ABORT, 'a refused write read again is kept as found');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_refusal_checks_no_delete BEFORE DELETE ON browser_frame_refusal_checks
      WHEN EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = OLD.company_id AND id = OLD.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a refused write read again is kept as found');
    END;
`

/**
 * A frame's exact query (agent-browser.md "A write with an exact query"): a nullable column added to `browser_frames` —
 * additive, so an older build still inserts without it and a row made before reads null = "the address carries no query",
 * exactly what it meant then. The CHECK repeats the query's alphabet (`browserSkillQueryProblem`: plain words, `=`, `&`;
 * no `%`, `+`, `;`, `#`, space) as a second layer; fixed like the rest of the frame by a trigger of its own (the first one
 * cannot be changed in place). Idempotent.
 */
export function migrateBrowserFrameQuery(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(browser_frames)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('query')) {
    conn.exec(`ALTER TABLE browser_frames ADD COLUMN query TEXT CHECK (query IS NULL OR (length(query) BETWEEN 1 AND 100 AND query NOT GLOB '*[^A-Za-z0-9._~=&-]*'))`)
  }
  conn.exec(`CREATE TRIGGER IF NOT EXISTS browser_frames_fixed_query BEFORE UPDATE ON browser_frames
    WHEN NEW.query IS NOT OLD.query
  BEGIN
    SELECT RAISE(ABORT, 'a frame''s query never changes');
  END`)
}

/**
 * A frame's promise fields (agent-browser.md "The run's promise"): the `body` and `bind` its Skill's `browser.yaml` declared,
 * as canonical JSON, or null (none declared; an ad-hoc plan; a row made before the column). Additive and nullable, fixed by
 * a trigger of its own like the query. Idempotent.
 */
export function migrateBrowserFramePromise(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(browser_frames)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('promise')) conn.exec('ALTER TABLE browser_frames ADD COLUMN promise TEXT')
  conn.exec(`CREATE TRIGGER IF NOT EXISTS browser_frames_fixed_promise BEFORE UPDATE ON browser_frames
    WHEN NEW.promise IS NOT OLD.promise
  BEGIN
    SELECT RAISE(ABORT, 'a frame''s promise fields never change');
  END`)
}

/**
 * The write state `refused` ("Recovering from a failed write"): a `browser_frame_writes` made before it is rebuilt once
 * with the wider CHECK and the trigger that allows `permitted` / `unknown` → `refused` (every row kept). Idempotent.
 */
export function migrateBrowserFrameWriteRefused(conn: Database.Database): boolean {
  return rebuildTableFor(conn, {
    table: 'browser_frame_writes',
    marker: "'refused'",
    create: BROWSER_FRAME_WRITES_TABLE,
    after: [BROWSER_FRAME_WRITES_IN_FLIGHT, BROWSER_FRAME_WRITES_MOVES, BROWSER_FRAME_MADE_DONE, BROWSER_WRITE_LEDGER_BESIDE_WRITE, BROWSER_FRAME_REFUSAL_CHECK_BESIDE, BROWSER_FRAME_PROMISES_BEFORE_WRITES],
    drop: ['DROP TRIGGER IF EXISTS browser_frame_writes_moves', 'DROP INDEX IF EXISTS idx_browser_frame_writes_in_flight', 'DROP TRIGGER IF EXISTS browser_frame_made_done',
      'DROP TRIGGER IF EXISTS browser_write_ledger_beside_write', 'DROP TRIGGER IF EXISTS browser_frame_refusal_checks_beside',
      'DROP TRIGGER IF EXISTS browser_frame_promises_before_writes',
      // 事前テスト's triggers name this table (migrateBrowserFrameTrials makes them again after this, on every start).
      'DROP TRIGGER IF EXISTS browser_frame_writes_not_in_trial', 'DROP TRIGGER IF EXISTS browser_frame_trials_at_start',
      'DROP TRIGGER IF EXISTS browser_frame_writes_not_from_draft', 'DROP TRIGGER IF EXISTS browser_frame_run_drafts_at_start'],
    columns: ['company_id', 'run_id', 'seq', 'frame_idx', 'state', 'reason', 'permitted_at', 'permitted_mono_ms', 'permitted_boot', 'settled_at'],
  })
}

/**
 * A write the person sends from ACB (browser design 12-22 §2; `confirm: person`; `model/browser-plan/PressLife.tla`): one
 * row per held write the app registered for the person's press — **a new table**, and a nullable `confirm` column on
 * `browser_frames` (which frame needs the press; old rows: none); nothing else changes. The run's
 * confirmations by `seq`, the confirm frame, the held write's fingerprint (a sha256: never a value), the sha256 of the
 * one-time press value answered to the registration only, the state (`waiting` → `pressed` → `used`; `waiting` /
 * `pressed` → `gone`: replaced, expired, the run over), when (the wall clock for the record; the monotonic clock and the
 * process's boot id for the 10 minutes), who pressed and when, and the write its permit made. The trigger keeps the fixed
 * columns and lets the state move only forward; a row is never removed while its run exists (it goes with the run, as
 * every frames table). Idempotent.
 */
export function migrateBrowserFramePresses(conn: Database.Database): void {
  // Which frame needs the press: a nullable column of `browser_frames` (old rows: none), fixed like the rest of the frame.
  const cols = new Set((conn.prepare('PRAGMA table_info(browser_frames)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('confirm')) conn.exec(`ALTER TABLE browser_frames ADD COLUMN confirm TEXT CHECK (confirm IS NULL OR confirm = 'person')`)
  conn.exec(`
    CREATE TRIGGER IF NOT EXISTS browser_frames_fixed_confirm BEFORE UPDATE ON browser_frames
      WHEN NEW.confirm IS NOT OLD.confirm
    BEGIN
      SELECT RAISE(ABORT, 'a frame''s confirm never changes');
    END;
    CREATE TABLE IF NOT EXISTS browser_frame_presses (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL CHECK (seq >= 1),
      frame_idx INTEGER NOT NULL CHECK (frame_idx >= 1),
      fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64 AND fingerprint NOT GLOB '*[^0-9a-f]*'),
      press_token_hash TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('waiting', 'pressed', 'used', 'gone')),
      registered_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      registered_mono_ms REAL NOT NULL,
      registered_boot TEXT NOT NULL,
      pressed_by TEXT,
      pressed_at TEXT,
      used_write INTEGER,
      PRIMARY KEY (company_id, run_id, seq),
      FOREIGN KEY (company_id, run_id, frame_idx) REFERENCES browser_frames(company_id, run_id, idx) ON DELETE CASCADE
    );
    CREATE TRIGGER IF NOT EXISTS browser_frame_presses_moves BEFORE UPDATE ON browser_frame_presses
      WHEN NEW.company_id IS NOT OLD.company_id OR NEW.run_id IS NOT OLD.run_id OR NEW.seq IS NOT OLD.seq OR NEW.frame_idx IS NOT OLD.frame_idx
        OR NEW.fingerprint IS NOT OLD.fingerprint OR NEW.press_token_hash IS NOT OLD.press_token_hash OR NEW.registered_at IS NOT OLD.registered_at
        OR NEW.expires_at IS NOT OLD.expires_at OR NEW.registered_mono_ms IS NOT OLD.registered_mono_ms OR NEW.registered_boot IS NOT OLD.registered_boot
        OR NOT ((OLD.state = 'waiting' AND NEW.state IN ('pressed', 'gone')) OR (OLD.state = 'pressed' AND NEW.state IN ('used', 'gone')))
        OR (NEW.state = 'pressed' AND (NEW.pressed_by IS NULL OR NEW.pressed_at IS NULL))
        OR (OLD.state = 'pressed' AND (NEW.pressed_by IS NOT OLD.pressed_by OR NEW.pressed_at IS NOT OLD.pressed_at))
        OR (NEW.state = 'used') IS NOT (NEW.used_write IS NOT NULL)
    BEGIN
      SELECT RAISE(ABORT, 'a press only moves forward');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_presses_born_waiting BEFORE INSERT ON browser_frame_presses
      WHEN NEW.state IS NOT 'waiting' OR NEW.pressed_by IS NOT NULL OR NEW.pressed_at IS NOT NULL OR NEW.used_write IS NOT NULL
    BEGIN
      SELECT RAISE(ABORT, 'a press starts waiting');
    END;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_browser_frame_presses_one_write ON browser_frame_presses(company_id, run_id, used_write) WHERE used_write IS NOT NULL;
    CREATE TRIGGER IF NOT EXISTS browser_frame_presses_no_delete BEFORE DELETE ON browser_frame_presses
      WHEN EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = OLD.company_id AND id = OLD.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a press is kept as made');
    END;
    -- A press that says 「もう一度送る」 (services/browser-frames.ts): the one destination it is for, and the latest send there had
    -- been when the person was told (its run and seq, not a time: a clock set back changes nothing). Kept as made.
    CREATE TABLE IF NOT EXISTS browser_frame_resend_presses (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      target TEXT NOT NULL,
      seen TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id, seq),
      FOREIGN KEY (company_id, run_id, seq) REFERENCES browser_frame_presses(company_id, run_id, seq) ON DELETE CASCADE
    );
    CREATE TRIGGER IF NOT EXISTS browser_frame_resend_presses_fixed BEFORE UPDATE ON browser_frame_resend_presses
    BEGIN
      SELECT RAISE(ABORT, 'a press is kept as made');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_resend_presses_no_delete BEFORE DELETE ON browser_frame_resend_presses
      WHEN EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = OLD.company_id AND id = OLD.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a press is kept as made');
    END;
  `)
}

/**
 * One application as one operation (shared/core/browser-request.ts; RequestLife.tla): the approved contents as digests
 * only (the payload's and each page's part, keyed by the app's run key — never a value), its version (a new version goes
 * back to `drafted`; the press of the old one no longer counts), the person's press (the one-time value's digest, the
 * version it was for, the server's monotonic time and boot id), the one admission (the frames run that sends it), each
 * page's state and the final page's read-back. One per origin (the step run or the consultation) × capability × item (the
 * application's key in that run: several applications of one run are several operations). One press may cover several
 * operations of the same person in the same run (`press_batch`, owner 12-23: 「1回の押しでまとめて」). An operation
 * outlives a frames run (plan A: contents made in one run, sent in another after the press), so it names its sending run
 * only once admitted.
 *
 * Held by the table (each mutation-tested in browser-requests-schema.test.ts): born drafted; fixed columns; the state moves
 * only forward (`BROWSER_REQUEST_MOVES`; unknown never back to sending; a press that lapsed goes back to drafted at the same
 * version with the press cleared, as the model's `Lapse`); a new version only before admission and one up; the contents
 * change only with it; a press only in `approved` and later, by the row's own person, fixed once made; the sending run only
 * from admission on; every page `none` until sending, then forward only (none → permitted → done | unknown), a page unknown
 * never with `sending`; the read-back once, only while sending, after every page before the last is done. Idempotent.
 */
export function migrateBrowserRequests(conn: Database.Database): void {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS browser_requests (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      origin TEXT NOT NULL,
      capability TEXT NOT NULL,
      item TEXT NOT NULL,
      host TEXT NOT NULL,
      pages INTEGER NOT NULL CHECK (pages BETWEEN 1 AND 8),
      version INTEGER NOT NULL CHECK (version >= 1),
      payload_digest TEXT NOT NULL CHECK (payload_digest GLOB 'hmac:*' AND length(payload_digest) = 69 AND substr(payload_digest, 6) NOT GLOB '*[^0-9a-f]*'),
      parts TEXT NOT NULL CHECK (json_valid(parts) AND json_type(parts) = 'array' AND json_array_length(parts) = pages),
      state TEXT NOT NULL CHECK (state IN ('drafted', 'approved', 'sending', 'done', 'not_sent', 'partial', 'unknown', 'handed', 'lapsed')),
      press_token_hash TEXT,
      pressed_version INTEGER,
      pressed_by TEXT,
      pressed_at TEXT,
      pressed_mono_ms REAL,
      pressed_boot TEXT,
      press_batch TEXT,
      sending_run_id TEXT,
      admitted_at TEXT,
      page_states TEXT NOT NULL CHECK (json_valid(page_states) AND json_type(page_states) = 'array' AND json_array_length(page_states) = pages),
      read_back TEXT NOT NULL DEFAULT 'none' CHECK (read_back IN ('none', 'same', 'differ')),
      end_reason TEXT CHECK (end_reason IS NULL OR (length(end_reason) BETWEEN 1 AND 40 AND end_reason NOT GLOB '*[^a-z-]*')),
      created_at TEXT NOT NULL,
      ended_at TEXT,
      PRIMARY KEY (company_id, id),
      -- The press: all of it or none of it; only in approved and later; by the row's own person (IS NOT NULL: a NULL
      -- comparison would pass a CHECK).
      CHECK ((pressed_version IS NULL) = (pressed_by IS NULL) AND (pressed_by IS NULL) = (pressed_at IS NULL)
        AND (pressed_at IS NULL) = (pressed_mono_ms IS NULL) AND (pressed_mono_ms IS NULL) = (pressed_boot IS NULL)),
      CHECK ((state IN ('drafted', 'lapsed')) = (pressed_version IS NULL) OR state = 'lapsed'),
      CHECK (pressed_by IS NULL OR pressed_by = user_id),
      CHECK (state <> 'approved' OR (pressed_version IS NOT NULL AND pressed_version = version)),
      CHECK (press_batch IS NULL OR pressed_version IS NOT NULL),
      -- Admitted once: the sending run exactly from sending on.
      CHECK ((state IN ('drafted', 'approved', 'lapsed')) = (sending_run_id IS NULL) AND (sending_run_id IS NULL) = (admitted_at IS NULL)),
      CHECK (read_back = 'none' OR state IN ('sending', 'handed', 'unknown', 'done', 'not_sent', 'partial')),
      CHECK ((state IN ('done', 'not_sent', 'partial', 'lapsed')) = (ended_at IS NOT NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_browser_requests_origin ON browser_requests(company_id, origin, capability, item);
    CREATE INDEX IF NOT EXISTS idx_browser_requests_batch ON browser_requests(company_id, press_batch) WHERE press_batch IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_browser_requests_user ON browser_requests(company_id, user_id, state);
    CREATE TRIGGER IF NOT EXISTS browser_requests_born_drafted BEFORE INSERT ON browser_requests
      WHEN NEW.state IS NOT 'drafted' OR NEW.version IS NOT 1 OR NEW.read_back IS NOT 'none' OR NEW.press_token_hash IS NOT NULL
        OR EXISTS (SELECT 1 FROM json_each(NEW.page_states) WHERE value IS NOT 'none')
    BEGIN
      SELECT RAISE(ABORT, 'an application starts drafted');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_requests_parts BEFORE INSERT ON browser_requests
      WHEN EXISTS (SELECT 1 FROM json_each(NEW.parts) WHERE type IS NOT 'text' OR value NOT GLOB 'hmac:*' OR length(value) <> 69 OR substr(value, 6) GLOB '*[^0-9a-f]*')
    BEGIN
      SELECT RAISE(ABORT, 'an application keeps digests only');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_requests_parts_update BEFORE UPDATE OF parts ON browser_requests
      WHEN EXISTS (SELECT 1 FROM json_each(NEW.parts) WHERE type IS NOT 'text' OR value NOT GLOB 'hmac:*' OR length(value) <> 69 OR substr(value, 6) GLOB '*[^0-9a-f]*')
    BEGIN
      SELECT RAISE(ABORT, 'an application keeps digests only');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_requests_moves BEFORE UPDATE ON browser_requests
      WHEN NEW.company_id IS NOT OLD.company_id OR NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id OR NEW.origin IS NOT OLD.origin
        OR NEW.capability IS NOT OLD.capability OR NEW.item IS NOT OLD.item OR NEW.host IS NOT OLD.host OR NEW.pages IS NOT OLD.pages
        OR NEW.created_at IS NOT OLD.created_at
        OR NOT (
          (OLD.state = NEW.state AND OLD.state NOT IN ('done', 'not_sent', 'partial', 'lapsed'))
          OR (OLD.state = 'drafted' AND NEW.state IN ('approved', 'lapsed'))
          OR (OLD.state = 'approved' AND NEW.state IN ('drafted', 'sending', 'lapsed'))
          OR (OLD.state = 'sending' AND NEW.state IN ('done', 'not_sent', 'partial', 'unknown', 'handed'))
          OR (OLD.state = 'unknown' AND NEW.state IN ('done', 'not_sent', 'partial'))
          OR (OLD.state = 'handed' AND NEW.state IN ('done', 'unknown', 'not_sent', 'partial')))
        -- A new version only before admission, one up, back to drafted; the contents change only with it.
        OR (NEW.version IS NOT OLD.version AND (NEW.version IS NOT OLD.version + 1 OR NEW.state IS NOT 'drafted' OR OLD.state NOT IN ('drafted', 'approved')))
        OR (NEW.version IS OLD.version AND (NEW.payload_digest IS NOT OLD.payload_digest OR NEW.parts IS NOT OLD.parts))
        -- The press is made once (drafted → approved) and then fixed; back to drafted (a lapse or a new version) clears it.
        OR (NEW.state = 'approved' AND OLD.state = 'drafted' AND (NEW.press_token_hash IS NULL OR NEW.press_token_hash IS NOT OLD.press_token_hash))
        OR (OLD.state NOT IN ('drafted') AND NEW.state NOT IN ('drafted', 'lapsed') AND (NEW.pressed_version IS NOT OLD.pressed_version OR NEW.pressed_by IS NOT OLD.pressed_by
          OR NEW.pressed_at IS NOT OLD.pressed_at OR NEW.pressed_mono_ms IS NOT OLD.pressed_mono_ms OR NEW.pressed_boot IS NOT OLD.pressed_boot
          OR NEW.press_token_hash IS NOT OLD.press_token_hash OR NEW.press_batch IS NOT OLD.press_batch))
        OR (NEW.state = 'drafted' AND (NEW.pressed_version IS NOT NULL OR NEW.press_batch IS NOT NULL OR (OLD.state = 'approved' AND NEW.press_token_hash IS NOT NULL)))
        -- A registration is for one version: a new version clears it (a value registered for the old one never presses the new).
        OR (NEW.version IS NOT OLD.version AND NEW.press_token_hash IS NOT NULL)
        -- Admitted once: the sending run and its time never change after.
        OR (OLD.sending_run_id IS NOT NULL AND (NEW.sending_run_id IS NOT OLD.sending_run_id OR NEW.admitted_at IS NOT OLD.admitted_at))
        -- The read-back: once, while sending, after every page before the last is done.
        OR (NEW.read_back IS NOT OLD.read_back AND (OLD.read_back IS NOT 'none' OR OLD.state IS NOT 'sending'
          OR EXISTS (SELECT 1 FROM json_each(OLD.page_states) WHERE key < OLD.pages - 1 AND value IS NOT 'done')))
    BEGIN
      SELECT RAISE(ABORT, 'an application only moves forward');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_requests_pages BEFORE UPDATE OF page_states, state ON browser_requests
      WHEN (NEW.state IN ('drafted', 'approved', 'lapsed') AND EXISTS (SELECT 1 FROM json_each(NEW.page_states) WHERE value IS NOT 'none'))
        OR EXISTS (SELECT 1 FROM json_each(NEW.page_states) WHERE type IS NOT 'text' OR value NOT IN ('none', 'permitted', 'done', 'unknown'))
        OR EXISTS (SELECT 1 FROM json_each(NEW.page_states) n JOIN json_each(OLD.page_states) o ON n.key = o.key
          WHERE NOT (n.value = o.value OR (o.value = 'none' AND n.value = 'permitted') OR (o.value = 'permitted' AND n.value IN ('done', 'unknown'))))
        OR (NEW.state = 'sending' AND EXISTS (SELECT 1 FROM json_each(NEW.page_states) WHERE value = 'unknown'))
    BEGIN
      SELECT RAISE(ABORT, 'a page only moves forward');
    END;
    -- A press card (one registration for 1 to 5 applications): its one-time value's digest, good for 10 minutes by the
    -- monotonic clock of the process that registered it (another start: gone). Kept as made.
    CREATE TABLE IF NOT EXISTS browser_request_cards (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      user_id TEXT NOT NULL,
      registered_mono_ms REAL NOT NULL,
      registered_boot TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (company_id, token_hash)
    );
    CREATE TRIGGER IF NOT EXISTS browser_request_cards_fixed BEFORE UPDATE ON browser_request_cards
    BEGIN
      SELECT RAISE(ABORT, 'a press card is kept as made');
    END;
    -- Which application's page a frames write was (one row per write, kept as made): the report of the write moves the page.
    CREATE TABLE IF NOT EXISTS browser_request_writes (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      request_id TEXT NOT NULL,
      page INTEGER NOT NULL CHECK (page BETWEEN 1 AND 8),
      PRIMARY KEY (company_id, run_id, seq),
      UNIQUE (company_id, request_id, page),
      FOREIGN KEY (company_id, request_id) REFERENCES browser_requests(company_id, id) ON DELETE CASCADE
    );
    CREATE TRIGGER IF NOT EXISTS browser_request_writes_fixed BEFORE UPDATE ON browser_request_writes
    BEGIN
      SELECT RAISE(ABORT, 'an application page write is kept as made');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_requests_no_delete BEFORE DELETE ON browser_requests
      WHEN EXISTS (SELECT 1 FROM companies WHERE id = OLD.company_id)
    BEGIN
      SELECT RAISE(ABORT, 'an application is kept as made');
    END;
  `)
  // A list's press card (owner decision 2026-12-24): the Skill approval whose runs alone it is good for; null on every card
  // of 1 to 5 applications, and on those made before. `browser_request_cards_fixed` holds it as made, so a card never
  // becomes a list's afterwards. An older server ignores it and applies the shorter limits.
  const cards = conn.prepare('PRAGMA table_info(browser_request_cards)').all() as Array<{ name: string }>
  if (!cards.some(c => c.name === 'list_approval_seq')) {
    conn.exec('ALTER TABLE browser_request_cards ADD COLUMN list_approval_seq INTEGER CHECK (list_approval_seq IS NULL OR list_approval_seq >= 1)')
  }
}

/**
 * 事前テスト (design memo 「段14 事前テスト」 12-23; shared/core/browser-trial.ts): a run under test and its one result.
 * New tables and triggers only; an older build never makes a run under test, so it never meets them.
 *
 * - `browser_frame_trials`: a Skill run marked "under test" — only in its start's transaction (the run not ended, no write,
 *   no press yet), never changed, never removed while its run exists.
 * - A run under test has **no write row and no press** (the triggers below): nothing it does can be permitted or sent,
 *   whatever the service does.
 * - `browser_frame_trial_results`: one result per run under test, kept as given (never changed; removed only with its
 *   company). It holds codes, numbers and the card's headings: never a value of the page.
 *
 * 送らない試し of a Skill **draft** (design 「送らない試しと何サイトもまたぐ」 12-23 §2): the same run under test, its frames
 * built by the server from the member's own draft (never a company Skill's, never the app's word).
 *
 * - `browser_frame_run_drafts`: which draft (and the version read) a run's frames came from — made only at the run's start
 *   (an `adhoc` run, not ended, no write, no press), before it is put under test, never changed, never removed while its
 *   run exists. A run from a draft is never anything but under test: it has no write row and no press either way (the
 *   triggers below), and `browser_frame_trials_at_start` takes an `adhoc` run only when it came from a draft.
 * - `browser_draft_trial_results`: one result per such run, of exactly the draft version it read, kept as given.
 *
 * `browser_frame_trials_at_start`'s body changed with drafts: it is dropped and made again on every start (an older body
 * would refuse a draft's run under test).
 *
 * Names `browser_frame_runs`, `browser_frame_writes` and `browser_frame_presses` inside its triggers: called after their
 * migrations. A rebuild of any of those tables (`rebuildTableFor`) must list in its `drop` the triggers here that name it —
 * `browser_frame_trials_at_start` names all three — else SQLite points them at the renamed old table and every later
 * rename fails; this call, run on every start after the rebuilds, makes them again.
 */
export function migrateBrowserFrameTrials(conn: Database.Database): void {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS browser_frame_trials (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id),
      FOREIGN KEY (company_id, run_id) REFERENCES browser_frame_runs(company_id, id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS browser_frame_run_drafts (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      draft_id TEXT NOT NULL CHECK (draft_id GLOB 'bd_*'),
      draft_version TEXT NOT NULL CHECK (draft_version GLOB 'sha256:*'),
      created_at TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id),
      FOREIGN KEY (company_id, run_id) REFERENCES browser_frame_runs(company_id, id) ON DELETE CASCADE
    );
    CREATE TRIGGER IF NOT EXISTS browser_frame_run_drafts_at_start BEFORE INSERT ON browser_frame_run_drafts
      WHEN NOT EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = NEW.company_id AND id = NEW.run_id AND source = 'adhoc' AND state = 'open')
        OR EXISTS (SELECT 1 FROM browser_frame_writes WHERE company_id = NEW.company_id AND run_id = NEW.run_id)
        OR EXISTS (SELECT 1 FROM browser_frame_presses WHERE company_id = NEW.company_id AND run_id = NEW.run_id)
        OR EXISTS (SELECT 1 FROM browser_frame_trials WHERE company_id = NEW.company_id AND run_id = NEW.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a run comes from a draft only from its start');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_run_drafts_no_update BEFORE UPDATE ON browser_frame_run_drafts
    BEGIN
      SELECT RAISE(ABORT, 'a run keeps the draft it came from');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_run_drafts_no_delete BEFORE DELETE ON browser_frame_run_drafts
      WHEN EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = OLD.company_id AND id = OLD.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a run keeps the draft it came from');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_writes_not_from_draft BEFORE INSERT ON browser_frame_writes
      WHEN EXISTS (SELECT 1 FROM browser_frame_run_drafts WHERE company_id = NEW.company_id AND run_id = NEW.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a run from a draft writes nothing');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_presses_not_from_draft BEFORE INSERT ON browser_frame_presses
      WHEN EXISTS (SELECT 1 FROM browser_frame_run_drafts WHERE company_id = NEW.company_id AND run_id = NEW.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a run from a draft has no press');
    END;
    DROP TRIGGER IF EXISTS browser_frame_trials_at_start;
    CREATE TRIGGER browser_frame_trials_at_start BEFORE INSERT ON browser_frame_trials
      WHEN NOT EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = NEW.company_id AND id = NEW.run_id AND state IN ('waiting', 'open')
          AND (source = 'skill' OR (source = 'adhoc' AND EXISTS (SELECT 1 FROM browser_frame_run_drafts WHERE company_id = NEW.company_id AND run_id = NEW.run_id))))
        OR EXISTS (SELECT 1 FROM browser_frame_writes WHERE company_id = NEW.company_id AND run_id = NEW.run_id)
        OR EXISTS (SELECT 1 FROM browser_frame_presses WHERE company_id = NEW.company_id AND run_id = NEW.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a run is put under test only at its start');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_trials_no_update BEFORE UPDATE ON browser_frame_trials
    BEGIN
      SELECT RAISE(ABORT, 'a run under test stays under test');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_trials_no_delete BEFORE DELETE ON browser_frame_trials
      WHEN EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = OLD.company_id AND id = OLD.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a run under test stays under test');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_writes_not_in_trial BEFORE INSERT ON browser_frame_writes
      WHEN EXISTS (SELECT 1 FROM browser_frame_trials WHERE company_id = NEW.company_id AND run_id = NEW.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a run under test writes nothing');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_presses_not_in_trial BEFORE INSERT ON browser_frame_presses
      WHEN EXISTS (SELECT 1 FROM browser_frame_trials WHERE company_id = NEW.company_id AND run_id = NEW.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a run under test has no press');
    END;
    CREATE TABLE IF NOT EXISTS browser_frame_trial_results (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      device_id TEXT,
      skill TEXT NOT NULL,
      declaration_hash TEXT NOT NULL,
      files TEXT NOT NULL,
      approval_seq INTEGER NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('would_permit', 'would_ask', 'refused', 'stopped', 'unknown')),
      code TEXT CHECK (code IS NULL OR (length(code) <= 64 AND code NOT GLOB '*[^A-Za-z0-9_-]*')),
      frame_idx INTEGER CHECK (frame_idx IS NULL OR frame_idx >= 1),
      card TEXT,
      at TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id),
      CHECK ((outcome = 'would_permit') = (code IS NULL))
    );
    CREATE INDEX IF NOT EXISTS idx_browser_frame_trial_results_skill ON browser_frame_trial_results(company_id, skill, at);
    CREATE TRIGGER IF NOT EXISTS browser_frame_trial_results_of_trial BEFORE INSERT ON browser_frame_trial_results
      WHEN NOT EXISTS (SELECT 1 FROM browser_frame_trials WHERE company_id = NEW.company_id AND run_id = NEW.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a result is kept only for a run under test');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_trial_results_no_update BEFORE UPDATE ON browser_frame_trial_results
    BEGIN
      SELECT RAISE(ABORT, 'a test''s result is kept as given');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_trial_results_no_delete BEFORE DELETE ON browser_frame_trial_results
      WHEN EXISTS (SELECT 1 FROM companies WHERE id = OLD.company_id)
    BEGIN
      SELECT RAISE(ABORT, 'a test''s result is kept as given');
    END;
    CREATE TABLE IF NOT EXISTS browser_draft_trial_results (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      device_id TEXT,
      draft_id TEXT NOT NULL,
      draft_version TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('would_permit', 'would_ask', 'refused', 'stopped', 'unknown')),
      code TEXT CHECK (code IS NULL OR (length(code) <= 64 AND code NOT GLOB '*[^A-Za-z0-9_-]*')),
      frame_idx INTEGER CHECK (frame_idx IS NULL OR frame_idx >= 1),
      card TEXT,
      at TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id),
      CHECK ((outcome = 'would_permit') = (code IS NULL))
    );
    CREATE INDEX IF NOT EXISTS idx_browser_draft_trial_results_draft ON browser_draft_trial_results(company_id, draft_id, at);
    CREATE TRIGGER IF NOT EXISTS browser_draft_trial_results_of_trial BEFORE INSERT ON browser_draft_trial_results
      WHEN NOT EXISTS (SELECT 1 FROM browser_frame_trials WHERE company_id = NEW.company_id AND run_id = NEW.run_id)
        OR NOT EXISTS (SELECT 1 FROM browser_frame_run_drafts WHERE company_id = NEW.company_id AND run_id = NEW.run_id
          AND draft_id = NEW.draft_id AND draft_version = NEW.draft_version)
    BEGIN
      SELECT RAISE(ABORT, 'a draft''s result is kept only for its run under test, of the version it read');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_draft_trial_results_no_update BEFORE UPDATE ON browser_draft_trial_results
    BEGIN
      SELECT RAISE(ABORT, 'a test''s result is kept as given');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_draft_trial_results_no_delete BEFORE DELETE ON browser_draft_trial_results
      WHEN EXISTS (SELECT 1 FROM companies WHERE id = OLD.company_id)
    BEGIN
      SELECT RAISE(ABORT, 'a test''s result is kept as given');
    END;
  `)
}

/**
 * A run of the member's own Skill **draft**, for real (owner decision 2026-12-23: after the example, the next run is a real
 * run with the person's ［任せる］ before anything is sent; the no-send trial of a draft is not used any more).
 *
 * - `browser_frame_draft_runs`: which draft (and the version read) a real run's frames came from. Made only at the run's
 *   start, in its transaction: an `adhoc` run still `waiting` for the person's card with no approval (a run from a draft
 *   is **never pre-approved**), never one under test or one named by the trial's own link (`browser_frame_run_drafts`).
 *   Never changed; never removed while its run exists. Its writes and presses are a run's like any other: the server
 *   reads the draft again at the approval and at every permit (services/browser-frames.ts `draftNow`).
 *
 * Its triggers name `browser_frame_runs`, `browser_frame_run_drafts` and `browser_frame_trials`, none of which is rebuilt,
 * and sit on its own table and `browser_frame_trials` only (a run's approval moves `waiting` → `open` only on the card:
 * `approve`, the one place that sets it, writes `card`).
 */
export function migrateBrowserFrameDraftRuns(conn: Database.Database): void {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS browser_frame_draft_runs (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      draft_id TEXT NOT NULL CHECK (draft_id GLOB 'bd_*'),
      draft_version TEXT NOT NULL CHECK (draft_version GLOB 'sha256:*'),
      created_at TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id),
      FOREIGN KEY (company_id, run_id) REFERENCES browser_frame_runs(company_id, id) ON DELETE CASCADE
    );
    CREATE TRIGGER IF NOT EXISTS browser_frame_draft_runs_at_start BEFORE INSERT ON browser_frame_draft_runs
      WHEN NOT EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = NEW.company_id AND id = NEW.run_id AND source = 'adhoc' AND state = 'waiting' AND approval IS NULL)
        OR EXISTS (SELECT 1 FROM browser_frame_run_drafts WHERE company_id = NEW.company_id AND run_id = NEW.run_id)
        OR EXISTS (SELECT 1 FROM browser_frame_trials WHERE company_id = NEW.company_id AND run_id = NEW.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a run comes from a draft only from its start, waiting for the card');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_draft_runs_no_update BEFORE UPDATE ON browser_frame_draft_runs
    BEGIN
      SELECT RAISE(ABORT, 'a run keeps the draft it came from');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_draft_runs_no_delete BEFORE DELETE ON browser_frame_draft_runs
      WHEN EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = OLD.company_id AND id = OLD.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a run keeps the draft it came from');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_draft_runs_never_trial BEFORE INSERT ON browser_frame_trials
      WHEN EXISTS (SELECT 1 FROM browser_frame_draft_runs WHERE company_id = NEW.company_id AND run_id = NEW.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a real run from a draft is never put under test');
    END;
  `)
}

/**
 * Which wait of a business record a run works for (`browser_frame_run_steps`; `on_result`, services/plugins/plugin-steps.ts):
 * one row per marked run — the record, the plugin's step, and the ledger version that brought the record to the step's state
 * (which time it waits there). Made only at the run's start, in its transaction, of a Skill's run; none: the run moves no
 * record. A row of a list names the list and the row, both or neither. `result`: how the app said it ended (its latest word,
 * shared/core/browser-result.ts), the only column that changes. Idempotent.
 */
export function migrateBrowserFrameRunSteps(conn: Database.Database): void {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS browser_frame_run_steps (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      plugin_id TEXT NOT NULL,
      step TEXT NOT NULL,
      arrival INTEGER NOT NULL CHECK (arrival >= 1),
      list_id TEXT,
      list_row INTEGER CHECK (list_row IS NULL OR list_row >= 0),
      result TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id),
      FOREIGN KEY (company_id, run_id) REFERENCES browser_frame_runs(company_id, id) ON DELETE CASCADE,
      CHECK ((list_id IS NULL) = (list_row IS NULL))
    );
    CREATE INDEX IF NOT EXISTS idx_browser_frame_run_steps_record ON browser_frame_run_steps(company_id, record_id);
    CREATE TRIGGER IF NOT EXISTS browser_frame_run_steps_at_start BEFORE INSERT ON browser_frame_run_steps
      WHEN NOT EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = NEW.company_id AND id = NEW.run_id AND source = 'skill' AND state IN ('waiting', 'open'))
        OR NEW.result IS NOT NULL
        OR EXISTS (SELECT 1 FROM browser_frame_trials WHERE company_id = NEW.company_id AND run_id = NEW.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a run is marked for a step only at its start');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_run_steps_fixed BEFORE UPDATE ON browser_frame_run_steps
      WHEN NEW.company_id IS NOT OLD.company_id OR NEW.run_id IS NOT OLD.run_id OR NEW.record_id IS NOT OLD.record_id OR NEW.plugin_id IS NOT OLD.plugin_id
        OR NEW.step IS NOT OLD.step OR NEW.arrival IS NOT OLD.arrival OR NEW.list_id IS NOT OLD.list_id OR NEW.list_row IS NOT OLD.list_row OR NEW.created_at IS NOT OLD.created_at
        OR NEW.result IS NULL
    BEGIN
      SELECT RAISE(ABORT, 'a run keeps the step it was marked for');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_frame_run_steps_no_delete BEFORE DELETE ON browser_frame_run_steps
      WHEN EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = OLD.company_id AND id = OLD.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a run keeps the step it was marked for');
    END;
  `)
}
