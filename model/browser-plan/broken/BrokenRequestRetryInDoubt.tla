---- MODULE BrokenRequestRetryInDoubt ----
\* Broken variant (must fail Q7_NothingWhileInDoubt): an operation whose draft page is unknown goes on to the final page without reconciling.
EXTENDS RequestLife

Retry == exSt = "unknown" /\ wst[1] = "unknown" /\ exSt' = "sending" /\ nxt' = 2
    /\ UNCHANGED <<ver, cnt, pv, age, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist
DoubtPermit == lock = "none" /\ ph = "held" /\ \E k \in Pages : hp = k
    /\ exSt = "sending" /\ gate = "open" /\ age < HOLD /\ k = nxt /\ wst[k] = "none" /\ hv = Pressed /\ Grant(k)
RetryPage == exSt = "sending" /\ gate = "open" /\ ph = "idle" /\ lock = "none" /\ Doubt
    /\ \E k \in Pages, c \in Vals : wst[k] = "none" /\ ph' = "held" /\ hp' = k /\ hv' = c
    /\ UNCHANGED <<exSt, ver, cnt, pv, age, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED <<lock, rep, gate>> /\ UNCHANGED hist
Back == exSt = "sending" /\ Doubt /\ ph = "idle" /\ lock = "none" /\ rep = "none" /\ ~InFlight /\ exSt' = "unknown"
    /\ UNCHANGED <<ver, cnt, pv, age, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist
BrokenSpec == Init /\ [][Next \/ Retry \/ DoubtPermit \/ RetryPage \/ Back]_vars
====
