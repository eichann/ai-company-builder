---- MODULE BrokenRequestRetryInDoubt ----
\* Broken variant (must fail Q7_NothingWhileInDoubt): the design rule Q7 rests on removed — an operation whose draft page is
\* unknown goes back to sending (a way back that does not exist) and the final page is permitted without `~Doubt`.
EXTENDS RequestLife

Retry == exSt = "unknown" /\ wst[1] = "unknown" /\ exSt' = "sending" /\ nxt' = 2
    /\ UNCHANGED <<ver, cnt, pv, age, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist
DoubtPermit == lock = "none" /\ ph = "held" /\ \E k \in Pages : hp = k
    /\ exSt = "sending" /\ gate = "open" /\ age < HOLD /\ k = nxt /\ wst[k] = "none" /\ hv = Pressed /\ Grant(k)
Back == exSt = "sending" /\ Doubt /\ ph = "idle" /\ lock = "none" /\ rep = "none" /\ ~InFlight /\ exSt' = "unknown"
    /\ UNCHANGED <<ver, cnt, pv, age, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist
BrokenSpec == Init /\ [][Next \/ Retry \/ DoubtPermit \/ Back]_vars
====
