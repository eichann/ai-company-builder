---- MODULE BrokenRequestNoPartCheck ----
\* Broken variant (must fail Q2_SentIsPressed): a permit does not compare the held part with the pressed version.
EXTENDS RequestLife

NoPart == lock = "none" /\ ph = "held" /\ \E k \in Pages : hp = k
    /\ exSt = "sending" /\ gate = "open" /\ age < HOLD /\ k = nxt /\ wst[k] = "none" /\ (k = 2 => rb = "same") /\ ~Doubt /\ Grant(k)
BrokenSpec == Init /\ [][Next \/ NoPart]_vars
====
