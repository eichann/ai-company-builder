---- MODULE BrokenRequestNotOnce ----
\* Broken variant (must fail Q3_EachPageOnce): a page already permitted is written and permitted again.
EXTENDS RequestLife

Again == exSt = "sending" /\ gate = "open" /\ ph = "idle" /\ lock = "none"
    /\ \E c \in Vals : ph' = "held" /\ hp' = nxt /\ hv' = c
    /\ UNCHANGED <<exSt, ver, cnt, pv, age, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED <<lock, rep, gate>> /\ UNCHANGED hist
AgainPermit == lock = "none" /\ ph = "held" /\ \E k \in Pages : hp = k
    /\ exSt = "sending" /\ gate = "open" /\ age < HOLD /\ k = nxt /\ hv = Pressed /\ (k = 2 => rb = "same") /\ ~Doubt /\ Grant(k)
BrokenSpec == Init /\ [][Next \/ Again \/ AgainPermit]_vars
====
