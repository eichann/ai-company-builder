---- MODULE RequestLife ----
\* One APPLICATION as one operation (design memo 「申請の1回の土台」 12-22, with its Codex fixes): the app's main process
\* makes the approved CONTENTS (a snapshot, one version per card: a new card is a new version under the same operation),
\* the responsible person presses ［申請する］ on the latest version, and the server ADMITS sending once, within 10 minutes of
\* the press. The application's pages are then sent in order, each only with a per-page permit whose part matches the
\* pressed version, all before the deadline; before the FINAL page the app reads back the site's draft and the final page
\* is permitted only when it equals the pressed version (otherwise the final press is handed to the person). A write whose
\* result is not known makes the operation unknown: nothing more is admitted or permitted until it is reconciled.
\* The same path serves a person at the card and an unattended run (plan A): an unattended run builds the contents, closes
\* the page and enters the pages again only after the admission, so the page writes below happen only while sending.
\*
\* Trust: the person's press and the server's state are trusted; the AI and the page are not (they may write anything). The
\* app's main process is trusted to compare a held write's part with the snapshot, to send the very held request
\* (`limits/LimitRequestAppSendsOther`), to check the deadline and the stop right before a held request leaves (Q4 and Q5
\* hold at release because of that check; the server's at the permit comes first), and to read the draft back itself — its
\* own reader, never through the page or the AI (a read-back the page could fake would break Q6).
\* Q7 (nothing while in doubt) is kept by the shape of the operation: `unknown` has no way back to `sending` (only
\* reconciliation, which ends it); the `~Doubt` conjuncts below restate it at admission and permit. The site's draft may be edited by someone else; read-back closes that only up to
\* the read (`limits/LimitRequestDraftEditedAfterReadBack`).
\* PressLife.tla stays the model of today's one held write bound to its fingerprint (#1505): the case "one page, contents =
\* that write". FramesLife / LedgerLife stay the models of the frames and of the ledger across runs.
\* No site is named. Two pages (p1: a draft save, p2: the final submit), two card versions, two contents ("a", "b").
\* The 10 minutes = 2.
EXTENDS Naturals

Pages == 1..2
Vers == 1..2
Vals == {"a", "b"}
HOLD == 2
PG(k) == IF k = 1 THEN "p1" ELSE "p2"
PageOf(s) == IF s = "p1" THEN 1 ELSE 2

VARIABLES
    \* ---- server ----
    exSt,           \* the operation: drafted, approved (pressed), sending (admitted), handed (final page to the person),
                    \* unknown; final: succeeded, partial (the draft saved, not submitted), failed (nothing), confirmed
                    \* (reconciled as done), void (stopped before sending)
    ver,            \* card versions made so far (the latest is ver)
    cnt,            \* per version: its contents ("-" = none)
    pv,             \* the version the person pressed (0 = none)
    age,            \* time since the press (capped at HOLD): the 10 minutes run from the press to the last send
    nxt,            \* the next page to send
    wst,            \* per page: none, permitted, done, unknown (the server's write state)
    rb,             \* the read-back of the draft before the final page: none, same, differ
    \* ---- the site ----
    draft,          \* the site's draft after p1 ("-" = none); someone else may edit it
    tampered,       \* the draft was edited by someone else (once)
    \* ---- app ----
    ph,             \* the app's held page write: idle, held
    hp,             \* the held write's page (0 = none)
    hv,             \* the held write's part ("-" = none)
    lock,           \* the per-page permit the app holds: none, p1, p2
    rep,            \* a sent page whose report is on its way: none, p1, p2
    gate,           \* open, stopped (the AI stop; final)
    \* ---- history (ghost) ----
    sends,          \* per page: requests that reached the site
    unpressed,      \* a page reached the site with no press of the operation's contents
    other,          \* a page reached the site with another part than the pressed version's
    late,           \* a page reached the site after the 10 minutes from the press
    afterStop,      \* a page reached the site after the AI stop
    finalBad,       \* the final page was submitted while the draft differed from the pressed version
    inDoubt,        \* something was admitted or permitted while a write of the operation was unknown
    stale,          \* sending was admitted on a press of a version that was not the latest card
    disorder        \* the final page reached the site before the draft page was done

vars == <<exSt, ver, cnt, pv, age, nxt, wst, rb, draft, tampered, ph, hp, hv, lock, rep, gate,
          sends, unpressed, other, late, afterStop, finalBad, inDoubt, stale, disorder>>
hist == <<sends, unpressed, other, late, afterStop, finalBad, inDoubt, stale, disorder>>
siteV == <<draft, tampered>>
appV == <<ph, hp, hv, lock, rep>>

FINALS == {"succeeded", "partial", "failed", "confirmed", "void"}
\* The pressed version's contents ("-" when none: a send then is caught by Q1, never by an undefined lookup).
Pressed == IF pv = 0 THEN "-" ELSE cnt[pv]
Doubt == \E k \in Pages : wst[k] = "unknown"
InFlight == \E k \in Pages : wst[k] = "permitted"

Init ==
    /\ exSt = "drafted" /\ ver = 0 /\ cnt = [v \in Vers |-> "-"] /\ pv = 0 /\ age = 0 /\ nxt = 1
    /\ wst = [k \in Pages |-> "none"] /\ rb = "none" /\ draft = "-" /\ tampered = FALSE
    /\ ph = "idle" /\ hp = 0 /\ hv = "-" /\ lock = "none" /\ rep = "none" /\ gate = "open"
    /\ sends = [k \in Pages |-> 0] /\ unpressed = FALSE /\ other = FALSE /\ late = FALSE /\ afterStop = FALSE
    /\ finalBad = FALSE /\ inDoubt = FALSE /\ stale = FALSE /\ disorder = FALSE

\* =========================== the card and the press ===========================

\* The app's main makes a new card version (any contents: the AI or the record may have changed): the operation keeps its
\* identity; a press of an earlier version stays recorded but no longer admits (Admit wants the latest).
NewCard ==
    /\ exSt \in {"drafted", "approved"} /\ gate = "open" /\ ver < 2
    /\ \E c \in Vals : ver' = ver + 1 /\ cnt' = [cnt EXCEPT ![ver + 1] = c]
    /\ UNCHANGED <<exSt, pv, age, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist

\* The responsible person presses ［申請する］ on the latest card (their session; the AI's pass cannot: PressLife P5).
PersonPresses ==
    /\ exSt \in {"drafted", "approved"} /\ gate = "open" /\ ver > 0 /\ pv # ver
    /\ exSt' = "approved" /\ pv' = ver /\ age' = 0
    /\ UNCHANGED <<ver, cnt, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist

Tick == exSt \in {"approved", "sending"} /\ age < HOLD /\ age' = age + 1
    /\ UNCHANGED <<exSt, ver, cnt, pv, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist

\* A press not admitted within its 10 minutes lapses (the operation stays; the person may press again).
Lapse == exSt = "approved" /\ age = HOLD /\ exSt' = "drafted" /\ pv' = 0 /\ age' = 0
    /\ UNCHANGED <<ver, cnt, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist

\* The server restarts: a press not admitted lapses; a sending operation's 10 minutes cannot be measured any more (over).
Restart ==
    \/ /\ exSt = "approved" /\ exSt' = "drafted" /\ pv' = 0 /\ age' = 0
       /\ UNCHANGED <<ver, cnt, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist
    \/ /\ exSt = "sending" /\ age < HOLD /\ age' = HOLD
       /\ UNCHANGED <<exSt, ver, cnt, pv, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist

\* =========================== the server ===========================

\* What admission must find (one transaction, approved → sending): the press of the LATEST card, within its 10 minutes,
\* the AI not stopped, nothing of the operation in doubt.
MayAdmit == exSt = "approved" /\ gate = "open" /\ age < HOLD /\ pv = ver /\ ~Doubt
AdmitWith(ok) ==
    /\ ok /\ exSt = "approved"
    /\ exSt' = "sending" /\ nxt' = 1
    /\ stale' = (stale \/ pv # ver) /\ inDoubt' = (inDoubt \/ Doubt)
    /\ UNCHANGED <<ver, cnt, pv, age, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>>
    /\ UNCHANGED <<sends, unpressed, other, late, afterStop, finalBad, disorder>>
Admit == AdmitWith(MayAdmit)

\* Before the final page: the app reads the site's draft back and compares it with the pressed version.
ReadBack ==
    /\ exSt = "sending" /\ nxt = 2 /\ wst[1] = "done" /\ rb = "none"
    /\ rb' = (IF draft = Pressed THEN "same" ELSE "differ")
    /\ UNCHANGED <<exSt, ver, cnt, pv, age, nxt, wst>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist

\* The draft differs (or cannot be read): the final page is the person's, on the site (the card says so).
HandOver == exSt = "sending" /\ rb = "differ" /\ ph = "idle" /\ lock = "none" /\ rep = "none" /\ ~InFlight
    /\ exSt' = "handed"
    /\ UNCHANGED <<ver, cnt, pv, age, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist

\* What a per-page permit must find for the held page k (one transaction): sending, before the deadline, not stopped, the
\* next page in order and not yet written, the held part equal to the pressed version's (main compares; trusted), the
\* final page only after a read-back that matched, nothing in doubt.
MayPermit(k) ==
    /\ exSt = "sending" /\ gate = "open" /\ age < HOLD /\ k = nxt /\ wst[k] = "none" /\ hv = Pressed
    /\ (k = 2 => rb = "same") /\ ~Doubt
Grant(k) ==
    /\ lock' = PG(k) /\ wst' = [wst EXCEPT ![k] = "permitted"]
    /\ inDoubt' = (inDoubt \/ Doubt)
    /\ UNCHANGED <<exSt, ver, cnt, pv, age, nxt, rb>> /\ UNCHANGED siteV /\ UNCHANGED <<ph, hp, hv, rep, gate>>
    /\ UNCHANGED <<sends, unpressed, other, late, afterStop, finalBad, stale, disorder>>
ServerPermits == lock = "none" /\ ph = "held" /\ \E k \in Pages : hp = k /\ MayPermit(k) /\ Grant(k)

\* The report of a sent page arrives (done), or is lost or unclear (unknown: the operation is unknown).
Report ==
    /\ rep # "none"
    /\ \E r \in {"done", "unknown"} :
         LET k == PageOf(rep) IN
         /\ wst' = [wst EXCEPT ![k] = r]
         /\ nxt' = (IF r = "done" /\ k = 1 THEN 2 ELSE nxt)
         /\ exSt' = (IF exSt # "sending" THEN exSt ELSE IF r = "unknown" THEN "unknown" ELSE IF k = 2 THEN "succeeded" ELSE exSt)
    /\ rep' = "none"
    /\ UNCHANGED <<ver, cnt, pv, age, rb>> /\ UNCHANGED siteV /\ UNCHANGED <<ph, hp, hv, lock, gate>> /\ UNCHANGED hist

\* A permit whose page never reported: unknown at its time-out (the server cannot tell "not sent" from "sent, unheard").
TimesOut == \E k \in Pages :
    /\ wst[k] = "permitted" /\ lock # PG(k) /\ rep # PG(k)
    /\ wst' = [wst EXCEPT ![k] = "unknown"] /\ exSt' = (IF exSt = "sending" THEN "unknown" ELSE exSt)
    /\ UNCHANGED <<ver, cnt, pv, age, nxt, rb>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist

\* Sending ends at the deadline or after the stop with nothing on its way: what was done stays (the draft: partial).
SendingEnds ==
    /\ exSt = "sending" /\ (age = HOLD \/ gate = "stopped") /\ ph = "idle" /\ lock = "none" /\ rep = "none" /\ ~InFlight /\ ~Doubt
    /\ exSt' = (IF wst[1] = "done" THEN "partial" ELSE "failed")
    /\ UNCHANGED <<ver, cnt, pv, age, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist

\* Reconciliation (the site's list read again, or the person's answer): the operation ends; nothing is sent again.
Reconcile ==
    /\ exSt \in {"unknown", "handed"} /\ lock = "none" /\ rep = "none" /\ ~InFlight
    /\ \E e \in {"confirmed", "partial", "failed"} : exSt' = e
    /\ UNCHANGED <<ver, cnt, pv, age, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist

\* The AI stop: final. An operation not sending yet is void; a sending one gets no new permit and sends nothing more.
AiStop == gate = "open" /\ gate' = "stopped"
    /\ exSt' = (IF exSt \in {"drafted", "approved"} THEN "void" ELSE exSt)
    /\ UNCHANGED <<ver, cnt, pv, age, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED hist

\* =========================== app, page and site ===========================

\* The page makes a write the window holds: any page, any part, at any time (plan A closes it before the press, but nothing
\* here relies on that — the AI or the page may write anything; only the server's permit and main's checks decide).
PageWrites ==
    /\ ph = "idle" /\ lock = "none"
    /\ \E c \in Vals, j \in Pages : ph' = "held" /\ hp' = j /\ hv' = c
    /\ UNCHANGED <<exSt, ver, cnt, pv, age, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED <<lock, rep, gate>> /\ UNCHANGED hist

\* The app sends the held request under its permit, checking the stop and the deadline right before it leaves.
SendHeld ==
    /\ sends' = [sends EXCEPT ![hp] = sends[hp] + 1]
    /\ unpressed' = (unpressed \/ pv = 0 \/ exSt # "sending")
    /\ other' = (other \/ hv # Pressed)
    /\ late' = (late \/ age >= HOLD)
    /\ afterStop' = (afterStop \/ gate # "open")
    /\ finalBad' = (finalBad \/ (hp = 2 /\ draft # Pressed))
    /\ disorder' = (disorder \/ (hp = 2 /\ wst[1] # "done"))
    /\ draft' = (IF hp = 1 THEN hv ELSE draft)
    /\ rep' = PG(hp) /\ ph' = "idle" /\ hp' = 0 /\ hv' = "-" /\ lock' = "none"
    /\ UNCHANGED <<exSt, ver, cnt, pv, age, nxt, wst, rb, tampered, gate, inDoubt, stale>>
AppSends == lock # "none" /\ ph = "held" /\ PG(hp) = lock /\ gate = "open" /\ age < HOLD /\ SendHeld

\* The app drops a held write it may not send (no permit, the stop, the deadline): never sent; a permit lapses unused.
AppDrops == ph = "held" /\ ph' = "idle" /\ hp' = 0 /\ hv' = "-" /\ lock' = "none"
    /\ UNCHANGED <<exSt, ver, cnt, pv, age, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED <<rep, gate>> /\ UNCHANGED hist

\* Someone else edits the site's draft (once), before the read-back (after it: the accepted limit).
Tamper == draft # "-" /\ ~tampered /\ rb = "none" /\ \E c \in Vals : draft' = c /\ tampered' = TRUE
    /\ UNCHANGED <<exSt, ver, cnt, pv, age, nxt, wst, rb>> /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist

\* Settled: nothing more happens (a stutter, so a settled end is not a dead end).
Done == exSt \in FINALS /\ ph = "idle" /\ lock = "none" /\ rep = "none" /\ ~InFlight /\ UNCHANGED vars

Next ==
    \/ NewCard \/ PersonPresses \/ Tick \/ Lapse \/ Restart
    \/ Admit \/ ReadBack \/ HandOver \/ ServerPermits \/ Report \/ TimesOut \/ SendingEnds \/ Reconcile \/ AiStop
    \/ PageWrites \/ AppSends \/ AppDrops \/ Tamper \/ Done
Spec == Init /\ [][Next]_vars

\* =========================== rules ===========================

TypeOK ==
    /\ exSt \in {"drafted", "approved", "sending", "handed", "unknown"} \cup FINALS
    /\ ver \in 0..2 /\ cnt \in [Vers -> Vals \cup {"-"}] /\ pv \in 0..2 /\ age \in 0..HOLD /\ nxt \in Pages
    /\ wst \in [Pages -> {"none", "permitted", "done", "unknown"}] /\ rb \in {"none", "same", "differ"}
    /\ draft \in Vals \cup {"-"} /\ tampered \in BOOLEAN
    /\ ph \in {"idle", "held"} /\ hp \in 0..2 /\ hv \in Vals \cup {"-"} /\ lock \in {"none", "p1", "p2"} /\ rep \in {"none", "p1", "p2"}
    /\ gate \in {"open", "stopped"} /\ sends \in [Pages -> 0..3]
    /\ unpressed \in BOOLEAN /\ other \in BOOLEAN /\ late \in BOOLEAN /\ afterStop \in BOOLEAN /\ finalBad \in BOOLEAN
    /\ inDoubt \in BOOLEAN /\ stale \in BOOLEAN /\ disorder \in BOOLEAN

\* Q1 Nothing reaches the site before the person pressed the operation's contents and sending was admitted
Q1_NothingBeforePress == ~unpressed
\* Q2 Every page that reaches the site carries the pressed version's part (main's trust: limits/LimitRequestAppSendsOther)
Q2_SentIsPressed == ~other
\* Q3 One press, one sending: each page reaches the site at most once in the operation
Q3_EachPageOnce == \A k \in Pages : sends[k] <= 1
\* Q4 Nothing reaches the site after the 10 minutes from the press
Q4_WithinTenMinutes == ~late
\* Q5 Nothing reaches the site after the AI stop (a request already released cannot be recalled: it is reported)
Q5_NothingAfterStop == ~afterStop
\* Q6 The final page is submitted only while the draft equals the pressed version (up to the read-back: the limit)
Q6_FinalOnTheDraftPressed == ~finalBad
\* Q7 Nothing is admitted or permitted while a write of the operation is in doubt (reconciled first, never resent)
Q7_NothingWhileInDoubt == ~inDoubt
\* Q8 Sending is admitted only on a press of the latest card
Q8_OnlyTheLatestCard == ~stale
\* Q9 The pages reach the site in order (the final only after the draft page is done)
Q9_PagesInOrder == ~disorder

\* R7 From every reachable state a settled state can be reached
Settled == exSt \in FINALS /\ ph = "idle" /\ lock = "none"
====
