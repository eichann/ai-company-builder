---- MODULE BrokenRequestNoPressCheck ----
\* Broken variant (must fail Q1_NothingBeforePress): the page writes and is permitted before sending was admitted on a press.
EXTENDS RequestLife

Early == exSt \in {"drafted", "approved"} /\ gate = "open" /\ ph = "idle" /\ lock = "none"
    /\ \E c \in Vals : ph' = "held" /\ hp' = 1 /\ hv' = c
    /\ UNCHANGED <<exSt, ver, cnt, pv, age, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED <<lock, rep, gate>> /\ UNCHANGED hist
EarlyPermit == lock = "none" /\ ph = "held" /\ hp = 1 /\ exSt \in {"drafted", "approved"} /\ gate = "open" /\ age < HOLD /\ wst[1] = "none" /\ Grant(1)
BrokenSpec == Init /\ [][Next \/ Early \/ EarlyPermit]_vars
====
