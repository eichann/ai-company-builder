---- MODULE BrokenRequestNotOnce ----
\* Broken variant (must fail Q3_EachPageOnce): the server's permit without "not yet written" (`wst[k] = "none"`).
EXTENDS RequestLife

AgainPermit == lock = "none" /\ ph = "held" /\ \E k \in Pages : hp = k
    /\ exSt = "sending" /\ gate = "open" /\ age < HOLD /\ k = nxt /\ hv = Pressed /\ (k = 2 => rb = "same") /\ ~Doubt /\ Grant(k)
BrokenSpec == Init /\ [][Next \/ AgainPermit]_vars
====
