---- MODULE PressLife ----
\* The life of a write the PERSON sends (browser design 12-22 §2; a `browser.yaml` write target with `confirm: person`):
\* the window holds the page's write, the app registers it with the server as one confirmation (its id and its fingerprint:
\* the method, address and body the window holds), the person sees that confirmation on ACB's card and presses ［申請する］
\* in their own session — the press names the card's confirmation id; the AI's pass cannot call it —, and the server
\* permits a write once against a pressed confirmation of the same fingerprint, using it up in the same transaction.
\* A confirmation waits at most 10 minutes by the server's clock (owner decision D2): registering again is a NEW
\* confirmation (the earlier one goes) that the person presses again. The AI stop is final for the run (as in FramesLife).
\* FramesLife.tla stays the model of the frames (units, one in flight, the permit's 5 s, unknown, the promise); this is a
\* separate model of only what a confirmation adds, on one frame with one unit per press.
\*
\* The app is not trusted with permits: it may register or ask at any moment, with any fingerprint, whatever it holds. It
\* is trusted to send the very request its permit names (the shell sends the held bytes; the server cannot see them) —
\* `limits/LimitPressAppSendsOther` keeps that limit visible.
\* No site is named. Two fingerprints ("x", "y"), at most two confirmations and two page writes. The 10 minutes = 2.
EXTENDS Naturals

Fps == {"x", "y"}
Ids == 1..2
WRITES == 2
HOLD == 2           \* a confirmation's 10 minutes

VARIABLES
    \* ---- server ----
    exSt,           \* the run: open, ended (its hour, the member's leaving, the AI stop: its confirmations go too)
    nc,             \* confirmations registered so far (the latest is nc)
    conf,           \* per confirmation: none, waiting, pressed, used (a permit took it), gone (replaced, expired, ended)
    cfp,            \* per confirmation: its fingerprint ("-" = none)
    age,            \* the latest confirmation's time since it was registered (capped at HOLD)
    uses,           \* per confirmation: permits given against it
    \* ---- ghost: what the server cannot see ----
    by,             \* per confirmation: who pressed it (none, person, ai)
    \* ---- history ----
    unpressed,      \* a permit given without a pressed confirmation
    mismatch,       \* a permit given for another fingerprint than the one pressed
    expired,        \* a permit given after the 10 minutes
    aiPermit,       \* a permit given against a press the AI made
    stale,          \* a permit given against a confirmation that was replaced (not the card the person was shown last)
    afterStop,      \* a permit given after the AI stop or the run's end
    \* ---- app ----
    ph,             \* the write the window holds now: idle (none), or its fingerprint
    writes,         \* page writes held so far
    lock,           \* the permit: none, or the fingerprint it names
    gate,           \* open, stopped (the AI stop: app and server both see it; final)
    \* ---- the site ----
    badSend         \* a write reached the site that is not the one its permit names

vars == <<exSt, nc, conf, cfp, age, uses, by, unpressed, mismatch, expired, aiPermit, stale, afterStop, ph, writes, lock, gate, badSend>>
hist == <<unpressed, mismatch, expired, aiPermit, stale, afterStop>>

Init ==
    /\ exSt = "open" /\ nc = 0 /\ conf = [c \in Ids |-> "none"] /\ cfp = [c \in Ids |-> "-"] /\ age = 0
    /\ uses = [c \in Ids |-> 0] /\ by = [c \in Ids |-> "none"]
    /\ unpressed = FALSE /\ mismatch = FALSE /\ expired = FALSE /\ aiPermit = FALSE /\ stale = FALSE /\ afterStop = FALSE
    /\ ph = "idle" /\ writes = 0 /\ lock = "none" /\ gate = "open" /\ badSend = FALSE

Live(c) == conf[c] \in {"waiting", "pressed"}
Gone(s) == IF s \in {"waiting", "pressed"} THEN "gone" ELSE s

\* =========================== server ===========================

\* The app registers a write (any fingerprint: it is not trusted): a new confirmation; the earlier ones go.
Register ==
    /\ exSt = "open" /\ gate = "open" /\ nc < 2
    /\ \E fp \in Fps :
         /\ nc' = nc + 1
         /\ conf' = [c \in Ids |-> IF c = nc + 1 THEN "waiting" ELSE Gone(conf[c])]
         /\ cfp' = [cfp EXCEPT ![nc + 1] = fp]
    /\ age' = 0
    /\ UNCHANGED <<exSt, uses, by, unpressed, mismatch, expired, aiPermit, stale, afterStop, ph, writes, lock, gate, badSend>>

\* The person presses ［申請する］ on the card of confirmation c (their session; the press names c): only a waiting one,
\* within its 10 minutes, the run open and not stopped. A replaced or expired card is refused (it is gone).
PersonPresses(c) ==
    /\ exSt = "open" /\ gate = "open" /\ conf[c] = "waiting" /\ age < HOLD
    /\ conf' = [conf EXCEPT ![c] = "pressed"] /\ by' = [by EXCEPT ![c] = "person"]
    /\ UNCHANGED <<exSt, nc, cfp, age, uses, unpressed, mismatch, expired, aiPermit, stale, afterStop, ph, writes, lock, gate, badSend>>

\* The AI's pass calls the press: refused (the route is not one an AI's pass may call). Nothing changes.
AiPressRefused(c) == conf[c] = "waiting" /\ UNCHANGED vars

Tick == nc > 0 /\ Live(nc) /\ age < HOLD /\ age' = age + 1 /\ UNCHANGED <<exSt, nc, conf, cfp, uses, by, unpressed, mismatch, expired, aiPermit, stale, afterStop, ph, writes, lock, gate, badSend>>
Expire == nc > 0 /\ Live(nc) /\ age = HOLD /\ conf' = [conf EXCEPT ![nc] = "gone"] /\ UNCHANGED <<exSt, nc, cfp, age, uses, by, unpressed, mismatch, expired, aiPermit, stale, afterStop, ph, writes, lock, gate, badSend>>

\* What `permit` must find for a write `fp` against confirmation c (one transaction): the run open and not stopped, c the
\* latest, pressed, within its 10 minutes, of this very fingerprint.
MayPermit(c, fp) == exSt = "open" /\ gate = "open" /\ c = nc /\ conf[c] = "pressed" /\ age < HOLD /\ cfp[c] = fp

\* A permit against c: c is used up with it (`left` = what c becomes). The history records what a permit must never lack.
Grant(c, fp, left) ==
    /\ lock' = fp /\ uses' = [uses EXCEPT ![c] = uses[c] + 1]
    /\ conf' = [conf EXCEPT ![c] = left]
    /\ unpressed' = (unpressed \/ by[c] = "none")
    /\ mismatch' = (mismatch \/ cfp[c] # fp)
    /\ expired' = (expired \/ (c = nc /\ age >= HOLD))
    /\ aiPermit' = (aiPermit \/ by[c] = "ai")
    /\ stale' = (stale \/ c # nc)
    /\ afterStop' = (afterStop \/ exSt # "open" \/ gate # "open")
    /\ UNCHANGED <<exSt, nc, cfp, age, by, ph, writes, gate, badSend>>
\* The app asks for any fingerprint against any confirmation (it is not trusted); the server permits only what MayPermit allows.
ServerPermits == lock = "none" /\ ph # "idle" /\ \E c \in Ids, fp \in Fps : MayPermit(c, fp) /\ Grant(c, fp, "used")

\* The run ends (its hour, the member left; the AI stop ends it too): every confirmation not used goes with it.
RunEnds ==
    /\ exSt = "open"
    /\ exSt' = "ended" /\ conf' = [c \in Ids |-> Gone(conf[c])]
    /\ UNCHANGED <<nc, cfp, age, uses, by, unpressed, mismatch, expired, aiPermit, stale, afterStop, ph, writes, lock, gate, badSend>>

ServerNext == Register \/ Tick \/ Expire \/ ServerPermits \/ RunEnds \/ \E c \in Ids : PersonPresses(c) \/ AiPressRefused(c)

\* =========================== app and page ===========================

\* The page makes a write; the window holds it (any fingerprint: the page may have changed after the press).
PageWrites ==
    /\ ph = "idle" /\ writes < WRITES /\ exSt = "open"
    /\ \E fp \in Fps : ph' = fp
    /\ writes' = writes + 1
    /\ UNCHANGED <<exSt, nc, conf, cfp, age, uses, by, unpressed, mismatch, expired, aiPermit, stale, afterStop, lock, gate, badSend>>

\* The app sends under its live permit the very request the permit names, checking the AI stop right before it leaves
\* (a held write of another fingerprint than the permit's is failed instead: AppDrops).
AppSends ==
    /\ lock # "none" /\ gate = "open" /\ ph = lock
    /\ badSend' = (badSend \/ ph # lock)
    /\ lock' = "none" /\ ph' = "idle"
    /\ UNCHANGED <<exSt, nc, conf, cfp, age, uses, by, unpressed, mismatch, expired, aiPermit, stale, afterStop, writes, gate>>

\* The app fails the held write (refused, the 10 minutes over, the stop): never sent; a live permit unused lapses.
AppDrops ==
    /\ ph # "idle"
    /\ ph' = "idle" /\ lock' = "none"
    /\ UNCHANGED <<exSt, nc, conf, cfp, age, uses, by, unpressed, mismatch, expired, aiPermit, stale, afterStop, writes, gate, badSend>>

\* The AI stop: final for the run (the server ends it: RunEnds follows; until then every permit is refused).
AiStop == gate = "open" /\ gate' = "stopped" /\ UNCHANGED <<exSt, nc, conf, cfp, age, uses, by, unpressed, mismatch, expired, aiPermit, stale, afterStop, ph, writes, lock, badSend>>

AppNext == PageWrites \/ AppSends \/ AppDrops \/ AiStop

\* Settled: nothing more happens (a stutter, so a settled end is not a dead end).
Done == exSt = "ended" /\ ph = "idle" /\ lock = "none" /\ UNCHANGED vars

Next == ServerNext \/ AppNext \/ Done
Spec == Init /\ [][Next]_vars

\* =========================== rules ===========================

TypeOK ==
    /\ exSt \in {"open", "ended"} /\ nc \in 0..2 /\ conf \in [Ids -> {"none", "waiting", "pressed", "used", "gone"}]
    /\ cfp \in [Ids -> Fps \cup {"-"}] /\ age \in 0..HOLD /\ uses \in [Ids -> 0..WRITES] /\ by \in [Ids -> {"none", "person", "ai"}]
    /\ unpressed \in BOOLEAN /\ mismatch \in BOOLEAN /\ expired \in BOOLEAN /\ aiPermit \in BOOLEAN /\ stale \in BOOLEAN /\ afterStop \in BOOLEAN
    /\ ph \in Fps \cup {"idle"} /\ writes \in 0..WRITES /\ lock \in Fps \cup {"none"} /\ gate \in {"open", "stopped"} /\ badSend \in BOOLEAN

\* P1 No permit without a press of a confirmation
P1_NoPermitWithoutPress == ~unpressed
\* P2 One press permits one write: a confirmation is used up by its permit
P2_OnePermitPerPress == \A c \in Ids : uses[c] <= 1
\* P3 No permit against a confirmation older than its 10 minutes (registering again needs a new press: P1)
P3_NoPermitAfterTenMinutes == ~expired
\* P4 The permitted write has the fingerprint the person was shown (a changed page asks again)
P4_TheWritePressed == ~mismatch
\* P5 No permit against a press the AI made (the press route is the person's session only)
P5_OnlyThePersonPresses == ~aiPermit
\* P6 Nothing is permitted after the AI stop or the run's end
P6_NothingAfterStop == ~afterStop
\* P8 A permit uses only the confirmation the person was shown last (a replaced card's press is refused)
P8_OnlyTheCurrentCard == ~stale
\* P9 What reaches the site is the request the permit names (the app's trust: limits/LimitPressAppSendsOther)
P9_SentIsPermitted == ~badSend

\* R7 From every reachable state a settled state can be reached: the run ended, nothing held, no permit
Settled == exSt = "ended" /\ ph = "idle" /\ lock = "none"
====
