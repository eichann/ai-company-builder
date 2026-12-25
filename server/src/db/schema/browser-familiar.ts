/**
 * 慣れた仕事は、押さずに任せる, for a browser send (rules: shared/core/browser-familiar.ts, services/browser-familiar.ts). **New
 * tables only**; a send is named by its Skill's approval row and its place in it (`approval_seq`, `frame_idx`), as the marks for
 * pressing on a table are. No value and no text of a send is ever here. To throw the whole of it away: end the marks.
 *
 * - `browser_send_free_marks`: the company's word that this one send stays in-house and can be withdrawn on the site (where:
 *   `undo_words`), and which fields may change. Another approval of the Skill has none: it is never carried over.
 * - `browser_send_free_permissions`: the person's yes, under one mark, for one PC and one `same_mark`; or their 「今のままにする」
 *   (`declined`, over as soon as it is written). Only ever ended, once. **A send of theirs of that same shape that is refused, or
 *   not known to have arrived, ends it here, by trigger**: whatever path moves the write, and for good (an answer found later
 *   does not bring it back).
 * - `browser_send_wrongs`: that a send went in as something else, or should not have gone: once per send, whether its
 *   shape was kept or not, kept as said. It ends the permission of that shape, by trigger, and the count starts again after it.
 * - `browser_send_shapes`: per send, the keyed digests to compare the next one with (the key stays on the person's PC), and
 *   whether they pressed it on its own card or it left without the press. Written only beside its write while that is still
 *   `permitted`, by its run's own person, PC and approval; `free` only under a permission in force. One `free` per request, and one per run. A press
 *   that covered several (a list's) is `together`: it never counts, and is otherwise a send like any other.
 *
 * Names `browser_frame_runs`, `browser_frame_writes` and `browser_frame_presses` in its triggers: made after their rebuilds.
 */
import type Database from 'better-sqlite3'

const DIGEST = (c: string) => `CHECK (length(${c}) = 69 AND ${c} GLOB 'hmac:*' AND substr(${c}, 6) NOT GLOB '*[^0-9a-f]*')`
/** The permissions in force for the very shape of the send `NEW` names (`run_id`, `seq`). */
const SAME_SHAPE = `company_id = NEW.company_id AND ended_at IS NULL AND EXISTS (SELECT 1 FROM browser_send_shapes s
        WHERE s.company_id = NEW.company_id AND s.run_id = NEW.run_id AND s.seq = NEW.seq AND s.user_id = browser_send_free_permissions.user_id
          AND s.device_id = browser_send_free_permissions.device_id AND s.approval_seq = browser_send_free_permissions.approval_seq
          AND s.frame_idx = browser_send_free_permissions.frame_idx AND s.same_mark = browser_send_free_permissions.same_mark)`
/** The application the write `NEW` names is a page of (`a`), where `cond` holds. */
const APPLICATION = (cond: string) => `EXISTS (SELECT 1 FROM browser_request_writes q JOIN browser_requests a ON a.company_id = q.company_id AND a.id = q.request_id
          WHERE q.company_id = NEW.company_id AND q.run_id = NEW.run_id AND q.seq = NEW.seq AND (${cond}))`
/** A person pressed for that write: on its own card, or for the application it is a page of (then the card has no press of its own). */
const PRESSED = `(EXISTS (SELECT 1 FROM browser_frame_presses p WHERE p.company_id = NEW.company_id AND p.run_id = NEW.run_id AND p.used_write = NEW.seq)
          OR ${APPLICATION('a.press_batch IS NOT NULL')})`
/** The application's press covered several, or was on a list. */
const TOGETHER = APPLICATION(`(SELECT count(*) FROM browser_requests b WHERE b.company_id = a.company_id AND b.press_batch = a.press_batch) > 1
            OR EXISTS (SELECT 1 FROM browser_request_cards c WHERE c.company_id = a.company_id AND c.token_hash = a.press_token_hash AND c.list_approval_seq IS NOT NULL)`)

export function migrateBrowserFamiliar(conn: Database.Database): void {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS browser_send_free_marks (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      approval_seq INTEGER NOT NULL,
      frame_idx INTEGER NOT NULL CHECK (frame_idx >= 1),
      changing TEXT NOT NULL CHECK (json_valid(changing) AND json_type(changing) = 'array'),
      undo_words TEXT NOT NULL CHECK (length(undo_words) BETWEEN 1 AND 200),
      in_house INTEGER NOT NULL CHECK (in_house = 1),
      no_money INTEGER NOT NULL CHECK (no_money = 1),
      marked_by TEXT NOT NULL,
      marked_at TEXT NOT NULL,
      ended_by TEXT,
      ended_at TEXT,
      PRIMARY KEY (company_id, approval_seq, frame_idx, marked_at),
      CHECK ((ended_by IS NULL) = (ended_at IS NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_browser_send_free_marks_live ON browser_send_free_marks(company_id, approval_seq, frame_idx) WHERE ended_at IS NULL;
    CREATE TRIGGER IF NOT EXISTS browser_send_free_marks_only_end BEFORE UPDATE ON browser_send_free_marks
      WHEN OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL
        OR NEW.company_id IS NOT OLD.company_id OR NEW.approval_seq IS NOT OLD.approval_seq OR NEW.frame_idx IS NOT OLD.frame_idx OR NEW.changing IS NOT OLD.changing
        OR NEW.undo_words IS NOT OLD.undo_words OR NEW.in_house IS NOT OLD.in_house OR NEW.no_money IS NOT OLD.no_money OR NEW.marked_by IS NOT OLD.marked_by OR NEW.marked_at IS NOT OLD.marked_at
    BEGIN
      SELECT RAISE(ABORT, 'a send''s mark is only ended, once');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_send_free_marks_born_live BEFORE INSERT ON browser_send_free_marks WHEN NEW.ended_at IS NOT NULL
    BEGIN
      SELECT RAISE(ABORT, 'a send''s mark starts in force');
    END;

    CREATE TABLE IF NOT EXISTS browser_send_free_permissions (
      company_id TEXT NOT NULL,
      id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      approval_seq INTEGER NOT NULL,
      frame_idx INTEGER NOT NULL,
      marked_at TEXT NOT NULL,
      same_mark TEXT NOT NULL ${DIGEST('same_mark')},
      granted_at TEXT NOT NULL,
      ended_at TEXT,
      end_reason TEXT CHECK (end_reason IN ('declined', 'person', 'unused', 'wrong', 'differs', 'refused', 'unknown')),
      ended_run_id TEXT,
      ended_seq INTEGER,
      PRIMARY KEY (company_id, id),
      FOREIGN KEY (company_id, approval_seq, frame_idx, marked_at) REFERENCES browser_send_free_marks(company_id, approval_seq, frame_idx, marked_at) ON DELETE CASCADE,
      CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
      CHECK ((end_reason IS NOT NULL AND end_reason IN ('wrong', 'differs', 'refused', 'unknown')) = (ended_run_id IS NOT NULL) AND (ended_run_id IS NULL) = (ended_seq IS NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_browser_send_free_permissions_live
      ON browser_send_free_permissions(company_id, user_id, device_id, approval_seq, frame_idx, marked_at, same_mark) WHERE ended_at IS NULL;
    CREATE TRIGGER IF NOT EXISTS browser_send_free_permissions_only_end BEFORE UPDATE ON browser_send_free_permissions
      WHEN OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL OR NEW.end_reason IS 'declined'
        OR NEW.company_id IS NOT OLD.company_id OR NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id OR NEW.device_id IS NOT OLD.device_id
        OR NEW.approval_seq IS NOT OLD.approval_seq OR NEW.frame_idx IS NOT OLD.frame_idx OR NEW.marked_at IS NOT OLD.marked_at
        OR NEW.same_mark IS NOT OLD.same_mark OR NEW.granted_at IS NOT OLD.granted_at
    BEGIN
      SELECT RAISE(ABORT, 'a permission is only ended, once');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_send_free_permissions_born BEFORE INSERT ON browser_send_free_permissions
      WHEN (NEW.ended_at IS NOT NULL AND (NEW.end_reason IS NOT 'declined' OR NEW.ended_at IS NOT NEW.granted_at))
        OR NOT EXISTS (SELECT 1 FROM browser_send_free_marks m WHERE m.company_id = NEW.company_id AND m.approval_seq = NEW.approval_seq
          AND m.frame_idx = NEW.frame_idx AND m.marked_at = NEW.marked_at AND m.ended_at IS NULL)
    BEGIN
      SELECT RAISE(ABORT, 'a permission is given under a mark in force');
    END;

    CREATE TABLE IF NOT EXISTS browser_send_shapes (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      approval_seq INTEGER NOT NULL,
      frame_idx INTEGER NOT NULL,
      how TEXT NOT NULL CHECK (how IN ('pressed', 'together', 'free')),
      permission_id TEXT,
      ask_id TEXT CHECK (ask_id IS NULL OR (length(ask_id) BETWEEN 8 AND 64 AND ask_id NOT GLOB '*[^A-Za-z0-9_-]*')),
      same_mark TEXT NOT NULL ${DIGEST('same_mark')},
      whole_mark TEXT NOT NULL ${DIGEST('whole_mark')},
      recorded_at TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id, seq),
      FOREIGN KEY (company_id, run_id) REFERENCES browser_frame_runs(company_id, id) ON DELETE CASCADE,
      CHECK ((how = 'free') = (permission_id IS NOT NULL) AND (how = 'free') = (ask_id IS NOT NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_browser_send_shapes_ask ON browser_send_shapes(company_id, user_id, ask_id) WHERE how = 'free';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_browser_send_shapes_run ON browser_send_shapes(company_id, run_id) WHERE how = 'free';
    CREATE INDEX IF NOT EXISTS idx_browser_send_shapes_same ON browser_send_shapes(company_id, user_id, device_id, approval_seq, frame_idx, same_mark);
    CREATE TRIGGER IF NOT EXISTS browser_send_shapes_beside_write BEFORE INSERT ON browser_send_shapes
      WHEN NOT EXISTS (SELECT 1 FROM browser_frame_writes w JOIN browser_frame_runs r ON r.company_id = w.company_id AND r.id = w.run_id
          WHERE w.company_id = NEW.company_id AND w.run_id = NEW.run_id AND w.seq = NEW.seq AND w.frame_idx = NEW.frame_idx AND w.state = 'permitted'
            AND r.user_id = NEW.user_id AND r.device_id = NEW.device_id AND r.approval_seq = NEW.approval_seq)
        OR (NEW.how = 'pressed' AND NOT ${PRESSED}) OR (NEW.how = 'free' AND ${PRESSED})
        OR (NEW.how = 'together') IS NOT ${TOGETHER}
        OR (NEW.how = 'free' AND NOT EXISTS (SELECT 1 FROM browser_send_free_permissions f JOIN browser_send_free_marks m
            ON m.company_id = f.company_id AND m.approval_seq = f.approval_seq AND m.frame_idx = f.frame_idx AND m.marked_at = f.marked_at AND m.ended_at IS NULL
          WHERE f.company_id = NEW.company_id AND f.id = NEW.permission_id AND f.ended_at IS NULL AND f.user_id = NEW.user_id AND f.device_id = NEW.device_id
            AND f.approval_seq = NEW.approval_seq AND f.frame_idx = NEW.frame_idx AND f.same_mark = NEW.same_mark))
    BEGIN
      SELECT RAISE(ABORT, 'a send''s shape is kept only beside its permitted write, pressed or under a permission in force');
    END;

    CREATE TABLE IF NOT EXISTS browser_send_wrongs (
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      said TEXT NOT NULL CHECK (said IN ('differs', 'wrong')),
      said_by TEXT NOT NULL,
      said_at TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id, seq),
      FOREIGN KEY (company_id, run_id) REFERENCES browser_frame_runs(company_id, id) ON DELETE CASCADE
    );
    CREATE TRIGGER IF NOT EXISTS browser_send_wrongs_own BEFORE INSERT ON browser_send_wrongs
      WHEN NOT EXISTS (SELECT 1 FROM browser_frame_writes w JOIN browser_frame_runs r ON r.company_id = w.company_id AND r.id = w.run_id
        WHERE w.company_id = NEW.company_id AND w.run_id = NEW.run_id AND w.seq = NEW.seq AND r.user_id = NEW.said_by)
    BEGIN
      SELECT RAISE(ABORT, 'a send is said to be wrong by whose it is');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_send_wrongs_no_update BEFORE UPDATE ON browser_send_wrongs
    BEGIN
      SELECT RAISE(ABORT, 'what was said of a send is kept as said');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_send_wrongs_no_delete BEFORE DELETE ON browser_send_wrongs
      WHEN EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = OLD.company_id AND id = OLD.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'what was said of a send is kept as said');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_send_wrongs_end AFTER INSERT ON browser_send_wrongs
    BEGIN
      UPDATE browser_send_free_permissions SET ended_at = NEW.said_at, end_reason = NEW.said, ended_run_id = NEW.run_id, ended_seq = NEW.seq
      WHERE ${SAME_SHAPE};
    END;
    CREATE TRIGGER IF NOT EXISTS browser_send_shapes_no_update BEFORE UPDATE ON browser_send_shapes
    BEGIN
      SELECT RAISE(ABORT, 'a send''s shape is kept as recorded');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_send_shapes_no_delete BEFORE DELETE ON browser_send_shapes
      WHEN EXISTS (SELECT 1 FROM browser_frame_runs WHERE company_id = OLD.company_id AND id = OLD.run_id)
    BEGIN
      SELECT RAISE(ABORT, 'a send''s shape is kept as recorded');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_send_free_permissions_end_on_bad AFTER UPDATE OF state ON browser_frame_writes
      WHEN NEW.state IN ('refused', 'unknown') AND NEW.state IS NOT OLD.state
    BEGIN
      UPDATE browser_send_free_permissions SET ended_at = COALESCE(NEW.settled_at, NEW.permitted_at), end_reason = NEW.state, ended_run_id = NEW.run_id, ended_seq = NEW.seq
      WHERE ${SAME_SHAPE};
    END;
  `)
}
