---- MODULE BrokenRequestNoReadBack ----
\* Broken variant (must fail Q6_FinalOnTheDraftPressed): the final page is permitted without a matching read-back.
EXTENDS RequestLife

NoRead == lock = "none" /\ ph = "held" /\ hp = 2
    /\ exSt = "sending" /\ gate = "open" /\ age < HOLD /\ nxt = 2 /\ wst[2] = "none" /\ hv = Pressed /\ ~Doubt /\ Grant(2)
BrokenSpec == Init /\ [][Next \/ NoRead]_vars
====
