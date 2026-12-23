---- MODULE FramesLife ----
\* The life of one run of FREE OPERATION WITHIN FRAMES (redesign step ⑤a): the AI operates a registered domain's
\* page; each write the page makes is held, matched to a frame of the run (a write target × at most `max` uses), sent
\* once under a permit of the server, and reported. Unlike StepsLife, the writes are not known in advance: a run holds
\* only an upper bound per frame. agent-browser.md "Writes within frames" is the contract; each server action names its
\* function in server/src/services/browser-frames.ts (the server's state table, one owner). The app's half (holding the
\* page's write, sending it once through the core's own write connection) is step ⑤b and copies the App* actions:
\* client/electron/features/browser/frame-writes.ts (`createFrameWriter`: `decide`'s `ready` = AppAsks, `beforeSend` =
\* the last check of AppSends / AppStopsBeforeSend, the report after the send = AppAfterSend).
\* StepsLife.tla stays the model of the safe pattern (ordered writes known in advance); PlanLife.tla today's one write.
\*
\* No site is named. Two frames: "a" (at most 2 uses) and "b" (at most 1); at most N writes in all (a bound for the
\* checker; the frames bound them first). Page writes that come at the same time: the app's one worker (its queue of
\* held page writes) asks for the next one as soon as it sent the previous — before that one's result is recorded —, so
\* the server's one-in-flight rule is what makes the second wait. A second worker would also ask while a permit is
\* held and not yet used — the same rule refuses it — and needs over 4 GB of the checker (left out; the server tests
\* race two permits on the real code). Abstract time as in PlanLife: the 5 s permit = 1, the 30 s grace = 1.
\* A run either needs the person's approval of its plan first (an ad-hoc plan, a `per_run` Skill, a Skill whose text
\* changed) or starts open (a `pre_approved` Skill: an owner / admin approved that version before).
\* `gate`: "stopped" is the AI stop, which the app's window and the server both see (the app checks it right before the
\* request leaves); "closed" folds every cause only the server re-checks at each permit (the person lowered to 見るだけ,
\* the site removed or lowered, the Skill's approval revoked or its declaration changed, another PC, the run's hour).
\* Either way the server refuses every later permit and ends the run; a permit already given stays good for its 5 s
\* under "closed" (the app cannot know), never under "stopped". What is left out: README "What FramesLife leaves out".
\* The run's promise (agent-browser.md "The run's promise"): a held write is either within the promise ("ask_a", "ask_b") or
\* not in it yet ("out_a": a field, target or value nobody approved — on frame "a", and only as the run's first write: more of
\* them repeat the same moves and would take the graph past the checker's ceiling). The server never permits one outside it
\* (`permit`'s `browserPromiseVerdict`); the person may add it on the card (`promiseAdd`: it is then within) or say no.
EXTENDS Naturals, FiniteSets

Frames == {"a", "b"}
MaxOf(f) == IF f = "a" THEN 2 ELSE 1
Workers == {1}
N == 3
Ids == 1..N
PERMIT == 1         \* a permit's 5 s (BROWSER_PLAN_TIMES.permit)
GRACE == 1          \* the 30 s grace after it
CAP == PERMIT + GRACE
Min(x, y) == IF x < y THEN x ELSE y
Asking == {"ask_a", "ask_b", "out_a"}
FrameOf(p) == IF p = "ask_b" THEN "b" ELSE "a"

VARIABLES
    \* ---- server (browser_frame_runs, browser_frames, browser_frame_writes) ----
    exSt,         \* the run: waiting (its plan not approved yet), open, locked (a write was unknown), ended
    approved,     \* the plan was approved (by the person on the card, or before: a pre-approved Skill version)
    n,            \* the writes made so far (a row per permit; write n is the latest)
    fr,           \* per write: the frame whose unit its permit took ("-" = not made)
    st,           \* per write: none, permitted, done, notsent, unknown, refused (the site answered it did not take it: 4xx),
                  \* cdone / cnotdone (unknown, and the person answered 済んでいた / されていなかった: the server keeps the
                  \* write unknown and the answer in browser_frame_write_confirms; folded into one value here)
    age,          \* elapsed since the latest permit (capped at CAP): only one write is ever permitted at a time
    lock,         \* the run's one in-flight slot: none, held
    gate,         \* open, stopped (the AI stop: app and server see it), closed (a cause only the server sees): for good
    \* ---- history ----
    everUnknown,  \* a write of this run was unknown at some point
    afterUnknown, \* a permit was given or a write sent after that
    badPermit,    \* a permit given before the plan was approved, or after the run ended (its frames gone)
    badSend,      \* a send without a live permit for that write
    stopSend,     \* a send after the AI was stopped
    outPermit,    \* a permit given to a held write outside the run's promise
    \* ---- network ----
    rep,          \* per write: a report in flight: none, done, notsent, unknown, refused (may come again, late, or never)
    \* ---- app (main process): the worker that handles the held page writes one by one ----
    ph,           \* per worker: idle, ask_a / ask_b (a permit asked for that frame), permitted, sent, gone; a worker
                  \* that is permitted or sent holds write n (the only one ever in flight)
    \* ---- the site ----
    sends         \* per write: how many times it reached the site (capped at 2)

vars == <<exSt, approved, n, fr, st, age, lock, gate, everUnknown, afterUnknown, badPermit, badSend, stopSend, outPermit, rep, ph, sends>>
srvVars == <<exSt, approved, n, fr, st, age, lock, gate, everUnknown, afterUnknown, badPermit, outPermit>>

Init ==
    /\ approved \in BOOLEAN
    /\ exSt = IF approved THEN "open" ELSE "waiting"
    /\ n = 0 /\ fr = [k \in Ids |-> "-"] /\ st = [k \in Ids |-> "none"] /\ age = 0
    /\ lock = "none" /\ gate = "open"
    /\ everUnknown = FALSE /\ afterUnknown = FALSE /\ badPermit = FALSE /\ badSend = FALSE /\ stopSend = FALSE /\ outPermit = FALSE
    /\ rep = [k \in Ids |-> "none"]
    /\ ph = [w \in Workers |-> "idle"]
    /\ sends = [k \in Ids |-> 0]

Used(f) == Cardinality({k \in Ids : fr[k] = f})
Past == age >= CAP
\* What `permit` requires of the run and the frame (one transaction)
MayPermit(f) == exSt = "open" /\ gate = "open" /\ lock = "none" /\ Used(f) < MaxOf(f) /\ n < N
\* ... and of the held write: within the run's promise (`browserPromiseVerdict` kept)
Kept(p) == p # "out_a"

\* =========================== server (browser-frames.ts) ===========================

\* `approve`: the person approves the plan they saw on the card (its hash), the gate open: waiting -> open.
PersonApproves ==
    /\ exSt = "waiting" /\ gate = "open"
    /\ exSt' = "open" /\ approved' = TRUE
    /\ UNCHANGED <<n, fr, st, age, lock, gate, everUnknown, afterUnknown, badPermit, badSend, stopSend, outPermit, rep, ph, sends>>

\* `approve` with the gate closed (the AI stopped, the level lowered, another PC, the approval revoked …): the run ends.
PersonApproveRefused ==
    /\ exSt = "waiting" /\ gate # "open"
    /\ exSt' = "ended"
    /\ UNCHANGED <<approved, n, fr, st, age, lock, gate, everUnknown, afterUnknown, badPermit, badSend, stopSend, outPermit, rep, ph, sends>>

\* `memberLeft` (inside the removal's transaction): the run ends, and a write still permitted becomes unknown at once —
\* also one of a run already ended (nobody will report it).
MemberLeaves ==
    /\ exSt # "ended" \/ (n > 0 /\ st[n] = "permitted")
    /\ exSt' = "ended"
    /\ IF n > 0 /\ st[n] = "permitted"
         THEN st' = [st EXCEPT ![n] = "unknown"] /\ lock' = "none" /\ everUnknown' = TRUE
         ELSE UNCHANGED <<st, lock, everUnknown>>
    /\ UNCHANGED <<approved, n, fr, age, gate, afterUnknown, badPermit, badSend, stopSend, outPermit, rep, ph, sends>>

\* `permit` (one transaction): the run open (approved, not locked, not ended), the gate open, nothing in flight, the
\* frame's units not used up — then a write row `permitted`, one unit of the frame taken, the in-flight slot held. The
\* answer may be lost (the worker gives that page write up; the write then times out unknown and the run locks).
Permit(w) ==
    LET k == n + 1 IN
    /\ n' = k /\ fr' = [fr EXCEPT ![k] = FrameOf(ph[w])] /\ st' = [st EXCEPT ![k] = "permitted"] /\ age' = 0
    /\ lock' = "held"
    /\ afterUnknown' = (afterUnknown \/ everUnknown)
    /\ badPermit' = (badPermit \/ ~approved \/ exSt = "ended")
    /\ outPermit' = (outPermit \/ ~Kept(ph[w]))
    /\ \/ ph' = [ph EXCEPT ![w] = "permitted"]
       \/ ph' = [ph EXCEPT ![w] = "gone"]
    /\ UNCHANGED <<exSt, approved, gate, everUnknown, badSend, stopSend, rep, sends>>
ServerPermits(w) == ph[w] \in Asking /\ Kept(ph[w]) /\ MayPermit(FrameOf(ph[w])) /\ Permit(w)

\* `permit` refused: not open (waiting: BROWSER_RUN_NOT_APPROVED; locked: BROWSER_RUN_AFTER_UNKNOWN; ended), a write in
\* flight (BROWSER_RUN_WRITE_IN_FLIGHT: the second page write waits and asks again), the frame used up, or the gate
\* closed — which ends the run (its frames vanish). The worker holds its page write again, or gives it up.
ServerRefuses(w) ==
    /\ ph[w] \in Asking /\ ~MayPermit(FrameOf(ph[w]))
    /\ exSt' = IF gate # "open" /\ exSt \in {"waiting", "open"} THEN "ended" ELSE exSt
    /\ \/ ph' = [ph EXCEPT ![w] = "idle"]
       \/ ph' = [ph EXCEPT ![w] = "gone"]
    /\ UNCHANGED <<approved, n, fr, st, age, lock, gate, everUnknown, afterUnknown, badPermit, outPermit, badSend, stopSend, rep, sends>>

\* `permit` refused for the run's promise (`BROWSER_PROMISE_ASK` / `_BROKEN`): nothing taken; the app asks the person on the
\* card (the app asks the same rule first, so it never reaches the server; either way nothing is permitted).
ServerRefusesPromise(w) ==
    /\ ph[w] = "out_a" /\ MayPermit("a")
    /\ ph' = [ph EXCEPT ![w] = "idle"]
    /\ UNCHANGED <<srvVars, badSend, stopSend, rep, sends>>

\* `promiseAdd`: the person's 「書いてよい」 on the card while the page's write waits — exactly what the card showed is added;
\* that write is within the promise now. Or 「書かない」 / the card's time / the run's stop: never sent (the page sees a failure).
PersonAdds(w) ==
    /\ ph[w] = "out_a" /\ exSt = "open"
    /\ ph' = [ph EXCEPT ![w] = "ask_a"]
    /\ UNCHANGED <<srvVars, badSend, stopSend, rep, sends>>
PersonDeclines(w) ==
    /\ ph[w] = "out_a"
    /\ ph' = [ph EXCEPT ![w] = "idle"]
    /\ UNCHANGED <<srvVars, badSend, stopSend, rep, sends>>

\* `settle`: the write permitted and silent past permit + 5 s + 30 s (both clocks) -> unknown; the run locks for good.
ServerSettlesUnknown ==
    /\ n > 0 /\ st[n] = "permitted" /\ Past
    /\ st' = [st EXCEPT ![n] = "unknown"] /\ lock' = "none" /\ everUnknown' = TRUE
    /\ exSt' = IF exSt = "open" THEN "locked" ELSE exSt
    /\ UNCHANGED <<approved, n, fr, age, gate, afterUnknown, badPermit, badSend, stopSend, outPermit, rep, ph, sends>>

\* `report` (judged after the time-out): permitted + done / not_sent / unknown / refused -> that state, the slot free;
\* unknown locks the run; refused (the site said no) leaves it open, its unit still used. unknown + done / refused -> that
\* state (late and sure), the run stays locked, unless the person answered about it first: then kept as it was.
\* Anything else: kept as it was.
ServerGetsReport(k) ==
    /\ rep[k] # "none" /\ ~(st[k] = "permitted" /\ Past)
    /\ LET r == rep[k]
           s == st[k]
       IN CASE s = "permitted" /\ r = "done" ->
                 st' = [st EXCEPT ![k] = "done"] /\ lock' = "none" /\ UNCHANGED <<exSt, everUnknown>>
            [] s = "permitted" /\ r = "notsent" ->
                 st' = [st EXCEPT ![k] = "notsent"] /\ lock' = "none" /\ UNCHANGED <<exSt, everUnknown>>
            [] s = "permitted" /\ r = "refused" ->
                 st' = [st EXCEPT ![k] = "refused"] /\ lock' = "none" /\ UNCHANGED <<exSt, everUnknown>>
            [] s = "permitted" /\ r = "unknown" ->
                 /\ st' = [st EXCEPT ![k] = "unknown"] /\ lock' = "none" /\ everUnknown' = TRUE
                 /\ exSt' = IF exSt = "open" THEN "locked" ELSE exSt
            [] s = "unknown" /\ r \in {"done", "refused"} ->
                 st' = [st EXCEPT ![k] = r] /\ UNCHANGED <<lock, exSt, everUnknown>>
            [] OTHER -> UNCHANGED <<st, lock, exSt, everUnknown>>
    /\ \/ rep' = [rep EXCEPT ![k] = "none"]
       \/ rep[k] # "refused" /\ UNCHANGED rep    \* the same report arrives again (a refused one: see RefusedOrNot)
    /\ UNCHANGED <<approved, n, fr, age, gate, afterUnknown, badPermit, badSend, stopSend, outPermit, ph, sends>>

ReportLost(k) ==
    /\ rep[k] \notin {"none", "refused"}
    /\ rep' = [rep EXCEPT ![k] = "none"]
    /\ UNCHANGED <<srvVars, badSend, stopSend, ph, sends>>

\* `end` (the person or the AI ends the run, the run's hour, leaving; also `settle`'s `work-ended`: an open Skill run whose
\* one work run is over and that has no write permitted — a narrower case of this action, so no transition of its own):
\* the run ends and its unused frames vanish. A write still permitted is left to its report or time-out (it may be on its way).
RunEnds ==
    /\ exSt \in {"waiting", "open", "locked"}
    /\ exSt' = "ended"
    /\ UNCHANGED <<approved, n, fr, st, age, lock, gate, everUnknown, afterUnknown, badPermit, badSend, stopSend, outPermit, rep, ph, sends>>

\* `confirm`: the person answers about the write in doubt from the card, once, only past its permit + 5 s + 30 s (both
\* clocks), from the run's own PC (folded in). The person looks at the site, so the answer is true when given:
\* されていなかった only while it has not reached the site, 済んでいた only once it has. It never moves the write, and
\* nothing is sent again; the server then ends a locked run with nothing else in doubt (it lets the domain go): that is
\* `RunEnds` from "locked", already a step of this model.
PersonConfirms(k) ==
    /\ k = n /\ st[k] = "unknown" /\ Past
    /\ \/ sends[k] = 0 /\ st' = [st EXCEPT ![k] = "cnotdone"]
       \/ sends[k] > 0 /\ st' = [st EXCEPT ![k] = "cdone"]
    /\ UNCHANGED <<exSt, approved, n, fr, age, lock, gate, everUnknown, afterUnknown, badPermit, badSend, stopSend, outPermit, rep, ph, sends>>

\* Time since the latest permit: counted while that write is on its way and while it is in doubt (the person's answer
\* waits for permit + 5 s + 30 s).
Tick ==
    /\ n > 0 /\ st[n] \in {"permitted", "unknown"} /\ age < CAP
    /\ age' = age + 1
    /\ UNCHANGED <<exSt, approved, n, fr, st, lock, gate, everUnknown, afterUnknown, badPermit, badSend, stopSend, outPermit, rep, ph, sends>>

\* =========================== app (step ⑤b) ===========================

\* The page made a write; the window's gate holds it; it matches a frame (a write matching none is refused at once and
\* never asked for: not modelled). The worker asks the server for a permit for that frame (frame-writes.ts `ready`).
AppAsks(w) ==
    /\ ph[w] = "idle"
    /\ \E p \in (IF n = 0 THEN Asking ELSE Asking \ {"out_a"}) : ph' = [ph EXCEPT ![w] = p]
    /\ UNCHANGED <<srvVars, badSend, stopSend, rep, sends>>

\* The last check right before the request leaves: the permit live (both clocks) and the AI not stopped; then the page's
\* write goes out ONCE through the core's own write connection (lost, or reaches the site).
\* (A write the server already marked unknown because its member left — `MemberLeaves` — may still be in its 5 s: that
\* very write going out is no "more" after unknown; any other write is. `InDoubt`: the server's unknown, with or without
\* the person's answer — the answer never moves the write.)
InDoubt == {"unknown", "cdone", "cnotdone"}
SendNow(w) ==
    /\ badSend' = (badSend \/ ~(st[n] \in InDoubt \cup {"permitted"} /\ age < PERMIT))
    /\ stopSend' = (stopSend \/ gate = "stopped")
    /\ afterUnknown' = (afterUnknown \/ (everUnknown /\ st[n] \notin InDoubt))
    /\ \/ UNCHANGED sends
       \/ sends' = [sends EXCEPT ![n] = Min(sends[n] + 1, 2)]
    /\ ph' = [ph EXCEPT ![w] = "sent"]
    /\ UNCHANGED <<exSt, approved, n, fr, st, age, lock, gate, everUnknown, badPermit, outPermit, rep>>
AppSends(w) == ph[w] = "permitted" /\ age < PERMIT /\ gate # "stopped" /\ SendNow(w)

\* Permitted, but the last check says no (the permit late, stopped, the window gone): never sent -> not_sent.
AppStopsBeforeSend(w) ==
    /\ ph[w] = "permitted"
    /\ rep' = [rep EXCEPT ![n] = "notsent"]
    /\ ph' = [ph EXCEPT ![w] = "idle"]
    /\ UNCHANGED <<srvVars, badSend, stopSend, sends>>

\* After the send: the site's answer -> done ("the site returned success"; never the machine-verified value of a safe
\* pattern), refused (a 4xx that proves it was not taken: the run goes on; a corrected try is a NEW page write, its own
\* permit and unit; only the app's listed 4xx), or unknown (no answer, a 5xx, any other 4xx). Never sent again. The worker is free for the
\* next page write.
\* The site may refuse the run's first write, on frame "a" (max 2): one refused try, then a corrected one within the same
\* max — the case that matters. Its report arrives once (never lost or repeated: a lost one is the time-out to unknown
\* and a repeated one the same answer, both already explored for the other answers). More refused tries repeat the same
\* move (the unit kept, the slot free) and would take the state graph past what the checker can write out (README "What
\* FramesLife leaves out").
RefusedOrNot == IF n = 1 /\ fr[n] = "a" THEN {"done", "unknown", "refused"} ELSE {"done", "unknown"}

AppAfterSend(w) ==
    /\ ph[w] = "sent"
    /\ \E r \in RefusedOrNot : rep' = [rep EXCEPT ![n] = r]
    /\ ph' = [ph EXCEPT ![w] = "idle"]
    /\ UNCHANGED <<srvVars, badSend, stopSend, sends>>

\* Crash or quit at any step: what it held is lost; the server's time-outs settle it.
AppCrashes(w) ==
    /\ ph[w] \notin {"idle", "gone"}
    /\ ph' = [ph EXCEPT ![w] = "gone"]
    /\ UNCHANGED <<srvVars, badSend, stopSend, rep, sends>>

\* =========================== surroundings ===========================

\* The AI is stopped (whole AI, `web`, `mcp-external`; both sides see it), or a cause only the server sees at the next
\* permit happens (the person lowered to 見るだけ, the approval revoked, …): once, at any time, for good in this run.
GateCloses ==
    /\ gate = "open"
    /\ gate' \in {"stopped", "closed"}
    /\ UNCHANGED <<exSt, approved, n, fr, st, age, lock, everUnknown, afterUnknown, badPermit, badSend, stopSend, outPermit, rep, ph, sends>>

Done ==
    /\ exSt = "ended" /\ lock = "none"
    /\ \A w \in Workers : ph[w] \in {"idle", "gone"}
    /\ \A k \in Ids : rep[k] = "none"
    /\ UNCHANGED vars

ServerNext ==
    \/ PersonApproves \/ PersonApproveRefused \/ MemberLeaves \/ RunEnds \/ Tick \/ ServerSettlesUnknown
    \/ \E w \in Workers : ServerPermits(w) \/ ServerRefuses(w) \/ ServerRefusesPromise(w) \/ PersonAdds(w) \/ PersonDeclines(w)
    \/ \E k \in Ids : ServerGetsReport(k) \/ ReportLost(k) \/ PersonConfirms(k)

AppNext ==
    \E w \in Workers : AppAsks(w) \/ AppSends(w) \/ AppStopsBeforeSend(w) \/ AppAfterSend(w) \/ AppCrashes(w)

Env == GateCloses \/ Done

Next == ServerNext \/ AppNext \/ Env

Spec == Init /\ [][Next]_vars

\* =========================== rules ===========================

TypeOK ==
    /\ exSt \in {"waiting", "open", "locked", "ended"} /\ approved \in BOOLEAN
    /\ n \in 0..N /\ fr \in [Ids -> Frames \cup {"-"}] /\ st \in [Ids -> {"none", "permitted", "done", "notsent", "unknown", "refused", "cdone", "cnotdone"}]
    /\ age \in 0..CAP /\ lock \in {"none", "held"} /\ gate \in {"open", "stopped", "closed"}
    /\ everUnknown \in BOOLEAN /\ afterUnknown \in BOOLEAN /\ badPermit \in BOOLEAN /\ badSend \in BOOLEAN /\ stopSend \in BOOLEAN /\ outPermit \in BOOLEAN
    /\ rep \in [Ids -> {"none", "done", "notsent", "unknown", "refused"}]
    /\ ph \in [Workers -> {"idle", "ask_a", "ask_b", "out_a", "permitted", "sent", "gone"}]
    /\ sends \in [Ids -> 0..2]

\* R1 Each write reaches the site at most once (never resent automatically)
R1_AtMostOneSendPerWrite == \A k \in Ids : sends[k] <= 1

\* R2 Nothing is sent without a live permit for that very write, and no permit before the plan was approved or after
\*    the run ended (its unused frames are gone; a locked run is R10's)
R2_NoSendWithoutApprovalAndLivePermit == ~badSend /\ ~badPermit

\* R4 A write recorded "not sent" (or never permitted) did not reach the site
R4_NotSentMeansNotSent == \A k \in Ids : st[k] \in {"none", "notsent"} => sends[k] = 0

\* R10 After a write of the run was unknown, nothing more is permitted or sent in that run (not even after a late "done")
R10_NothingAfterUnknown == ~afterUnknown

\* R14 A frame is never used more than its max (the permits that took one of its units — a write the site refused
\*     included: its unit is never given back, so a corrected try is a new write within the same max)
R14_WithinFrames == \A f \in Frames : Used(f) <= MaxOf(f)

\* R15 One write of the run on its way at a time: the second page write waits until the first's result is recorded
R15_OneWriteAtATime == Cardinality({k \in Ids : st[k] = "permitted"}) <= 1

\* R16 Nothing is sent after the AI was stopped (the causes only the server sees stop every later permit: R2)
R16_NoSendAfterStop == ~stopSend

\* R19 Nothing outside the run's promise is permitted: a held write with a field, target or value nobody approved is
\*     permitted only once the person added it on the card (agent-browser.md "The run's promise")
R19_WithinPromise == ~outPermit

\* R5 A write the person answered されていなかった about did not reach the site later either (the answer waits for the
\*    write's window: it can no longer be on its way)
R5_NotDoneStaysTrue == \A k \in Ids : st[k] = "cnotdone" => sends[k] = 0

\* R7 From every reachable state a settled state can be reached (reach.mjs on the state graph): every app worker idle
\*    or gone, the run ended (its frames gone), nothing in flight
Settled ==
    /\ \A w \in Workers : ph[w] \in {"idle", "gone"}
    /\ exSt = "ended"
    /\ lock = "none"

====
