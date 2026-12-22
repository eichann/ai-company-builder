---- MODULE PressLife ----
\* The life of a write the PERSON sends (browser design 12-22 §2; a `browser.yaml` write target with `confirm: person`):
\* the window holds the page's write, the app registers it with the server as one confirmation (its fingerprint: the
\* method, address and body the window holds), the person sees it on ACB's card and presses ［申請する］ in their own
\* session — never the AI's pass —, and the server permits that very write once against the pressed confirmation, using
\* it up in the same transaction. A confirmation waits for its press at most 10 minutes, by the server's clock (owner
\* decision D2). The held write's own wait is the app's timer (it fails the page's write then); an app that registers the
\* same write again makes a NEW confirmation, which the person has to press again — so no press is older than 10 minutes
\* when it is used, whatever the app does (P3 is about the confirmation, the thing the server can know).
\* FramesLife.tla stays the model of the frames themselves (units, one in flight, unknown, the promise); this model adds
\* only what a confirmation changes, on one frame with one unit per press.
\*
\* The app is not trusted here (the server is the authority): it may ask for a permit at any moment, for any write it
\* holds, with or without a confirmation, and the page may make another write after the press (another fingerprint).
\* No site is named. Two fingerprints ("x", "y"), at most two held writes per run. Abstract time: the 10 minutes = 2.
EXTENDS Naturals

Fps == {"x", "y"}
WRITES == 2
HOLD == 2           \* a confirmation's 10 minutes waiting for the press

VARIABLES
    \* ---- server ----
    exSt,           \* the run: open, ended (its hour, a stop the server sees, the member's leaving: its confirmations go too)
    conf,           \* the run's latest confirmation: none, waiting (registered), pressed, used (a permit took it), gone
    confFp,         \* its fingerprint ("-" = none)
    age,            \* elapsed since it was registered (capped at HOLD)
    onConf,         \* permits given against the latest confirmation
    \* ---- history ----
    unpressed,      \* a permit given without a pressed confirmation
    mismatch,       \* a permit given for another write than the one pressed
    expired,        \* a permit given after the 10 minutes
    aiPressed,      \* a confirmation pressed by the AI's pass
    afterStop,      \* a permit given after the AI was stopped or the run ended
    \* ---- app ----
    ph,             \* the write the window holds now: idle (none), or its fingerprint
    writes,         \* page writes held so far
    lock,           \* the permit: none, held (live, for `ph`)
    gate,           \* open, stopped (the AI stop: app and server both see it)
    \* ---- the site ----
    sends           \* writes that reached it

vars == <<exSt, conf, confFp, age, onConf, unpressed, mismatch, expired, aiPressed, afterStop, ph, writes, lock, gate, sends>>

Init ==
    /\ exSt = "open" /\ conf = "none" /\ confFp = "-" /\ age = 0 /\ onConf = 0
    /\ unpressed = FALSE /\ mismatch = FALSE /\ expired = FALSE /\ aiPressed = FALSE /\ afterStop = FALSE
    /\ ph = "idle" /\ writes = 0 /\ lock = "none" /\ gate = "open" /\ sends = 0

Live == conf \in {"waiting", "pressed"}

\* =========================== server ===========================

\* The app registers the write it holds (its fingerprint) as the run's confirmation; a new one replaces any earlier.
Register ==
    /\ exSt = "open" /\ gate = "open" /\ ph # "idle"
    /\ conf' = "waiting" /\ confFp' = ph /\ age' = 0 /\ onConf' = 0
    /\ UNCHANGED <<exSt, unpressed, mismatch, expired, aiPressed, afterStop, ph, writes, lock, gate, sends>>

\* The person presses ［申請する］ (their session; the ConfirmDialog folded in): waiting -> pressed, within the 10 minutes.
PersonPresses ==
    /\ exSt = "open" /\ conf = "waiting" /\ age < HOLD
    /\ conf' = "pressed"
    /\ UNCHANGED <<exSt, confFp, age, onConf, unpressed, mismatch, expired, aiPressed, afterStop, ph, writes, lock, gate, sends>>

\* The AI's pass calls the press: refused (the route is not one an AI's pass may call). Nothing changes.
AiPressRefused == conf = "waiting" /\ UNCHANGED vars

\* The 10 minutes pass: the confirmation goes (the held write is then failed by the app: never sent).
Tick == Live /\ age < HOLD /\ age' = age + 1 /\ UNCHANGED <<exSt, conf, confFp, onConf, unpressed, mismatch, expired, aiPressed, afterStop, ph, writes, lock, gate, sends>>
Expire == Live /\ age = HOLD /\ conf' = "gone" /\ UNCHANGED <<exSt, confFp, age, onConf, unpressed, mismatch, expired, aiPressed, afterStop, ph, writes, lock, gate, sends>>

\* What `permit` must find for a write `fp` (one transaction): the run open and not stopped, the latest confirmation
\* pressed, within its 10 minutes, for this very fingerprint.
MayPermit(fp) == exSt = "open" /\ gate = "open" /\ conf = "pressed" /\ age < HOLD /\ confFp = fp

\* A permit: the confirmation is used up with it. The history records what a permit must never have been given without.
Grant(fp, used) ==
    /\ lock' = "held" /\ onConf' = onConf + 1
    /\ conf' = used
    /\ unpressed' = (unpressed \/ conf # "pressed")
    /\ mismatch' = (mismatch \/ confFp # fp)
    /\ expired' = (expired \/ age >= HOLD)
    /\ afterStop' = (afterStop \/ exSt # "open" \/ gate # "open")
    /\ UNCHANGED <<exSt, confFp, age, aiPressed, ph, writes, gate, sends>>
ServerPermits == ph # "idle" /\ lock = "none" /\ MayPermit(ph) /\ Grant(ph, "used")

\* The run ends (its hour, the member left, the gate closed): a confirmation not used goes with it.
RunEnds ==
    /\ exSt = "open"
    /\ exSt' = "ended" /\ conf' = IF Live THEN "gone" ELSE conf
    /\ UNCHANGED <<confFp, age, onConf, unpressed, mismatch, expired, aiPressed, afterStop, ph, writes, lock, gate, sends>>

ServerNext == Register \/ PersonPresses \/ AiPressRefused \/ Tick \/ Expire \/ ServerPermits \/ RunEnds

\* =========================== app and page ===========================

\* The page makes a write; the window holds it (any fingerprint: the page may have changed after the press).
PageWrites ==
    /\ ph = "idle" /\ writes < WRITES /\ exSt = "open"
    /\ \E fp \in Fps : ph' = fp
    /\ writes' = writes + 1
    /\ UNCHANGED <<exSt, conf, confFp, age, onConf, unpressed, mismatch, expired, aiPressed, afterStop, lock, gate, sends>>

\* The app sends the held write once under its live permit, checking the AI stop right before it leaves.
AppSends ==
    /\ lock = "held" /\ gate = "open"
    /\ sends' = sends + 1 /\ lock' = "none" /\ ph' = "idle"
    /\ UNCHANGED <<exSt, conf, confFp, age, onConf, unpressed, mismatch, expired, aiPressed, afterStop, writes, gate>>

\* The app fails the held write (refused, the 10 minutes over, the stop): never sent; a live permit unused lapses.
AppDrops ==
    /\ ph # "idle"
    /\ ph' = "idle" /\ lock' = "none"
    /\ UNCHANGED <<exSt, conf, confFp, age, onConf, unpressed, mismatch, expired, aiPressed, afterStop, writes, gate, sends>>

AiStop == gate = "open" /\ gate' = "stopped" /\ UNCHANGED <<exSt, conf, confFp, age, onConf, unpressed, mismatch, expired, aiPressed, afterStop, ph, writes, lock, sends>>

AppNext == PageWrites \/ AppSends \/ AppDrops \/ AiStop

\* Settled: nothing more happens (a stutter, so a settled end is not a dead end).
Done == exSt = "ended" /\ ph = "idle" /\ lock = "none" /\ UNCHANGED vars

Next == ServerNext \/ AppNext \/ Done
Spec == Init /\ [][Next]_vars

\* =========================== rules ===========================

TypeOK ==
    /\ exSt \in {"open", "ended"} /\ conf \in {"none", "waiting", "pressed", "used", "gone"} /\ confFp \in Fps \cup {"-"}
    /\ age \in 0..HOLD /\ onConf \in 0..WRITES
    /\ unpressed \in BOOLEAN /\ mismatch \in BOOLEAN /\ expired \in BOOLEAN /\ aiPressed \in BOOLEAN /\ afterStop \in BOOLEAN
    /\ ph \in Fps \cup {"idle"} /\ writes \in 0..WRITES /\ lock \in {"none", "held"} /\ gate \in {"open", "stopped"}
    /\ sends \in 0..WRITES

\* P1 No permit without the person's press of a confirmation
P1_NoPermitWithoutPress == ~unpressed
\* P2 One press permits one write: the confirmation is used up by its permit
P2_OnePermitPerPress == onConf <= 1
\* P3 No permit against a confirmation older than its 10 minutes (registering again needs a new press: P1)
P3_NoPermitAfterTenMinutes == ~expired
\* P4 The permitted write is the one the person saw (the same fingerprint); a changed page asks again
P4_TheWritePressed == ~mismatch
\* P5 Only the person presses (never the AI's pass)
P5_OnlyThePersonPresses == ~aiPressed
\* P6 Nothing is permitted after the AI stop or the run's end
P6_NothingAfterStop == ~afterStop
\* R7 From every reachable state a settled state can be reached: the run ended, nothing held, no permit
Settled == exSt = "ended" /\ ph = "idle" /\ lock = "none"
====
