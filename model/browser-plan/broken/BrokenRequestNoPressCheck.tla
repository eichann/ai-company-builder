---- MODULE BrokenRequestNoPressCheck ----
\* Broken variant (must fail Q1_NothingBeforePress): the server's permit without "sending was admitted on a press" (`exSt = "sending"`).
EXTENDS RequestLife

EarlyPermit == lock = "none" /\ ph = "held" /\ \E k \in Pages : hp = k
    /\ gate = "open" /\ age < HOLD /\ k = nxt /\ wst[k] = "none" /\ hv = Pressed /\ (k = 2 => rb = "same") /\ ~Doubt /\ Grant(k)
BrokenSpec == Init /\ [][Next \/ EarlyPermit]_vars
====
