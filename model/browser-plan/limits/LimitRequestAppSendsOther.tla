---- MODULE LimitRequestAppSendsOther ----
\* Accepted limit (fails Q2_SentIsPressed): the server sees digests only. An app that is permitted for the pressed part
\* and then sends another request breaks Q2; the shell sends exactly the held request, and the app's own tests guard that.
EXTENDS RequestLife

Swap == lock # "none" /\ ph = "held" /\ PG(hp) = lock /\ gate = "open" /\ age < HOLD /\ \E c \in Vals : c # hv
    /\ sends' = [sends EXCEPT ![hp] = sends[hp] + 1] /\ other' = (other \/ c # Pressed)
    /\ draft' = (IF hp = 1 THEN c ELSE draft) /\ rep' = PG(hp) /\ ph' = "idle" /\ hp' = 0 /\ hv' = "-" /\ lock' = "none"
    /\ UNCHANGED <<exSt, ver, cnt, pv, age, nxt, wst, rb, tampered, gate, unpressed, late, afterStop, finalBad, inDoubt, stale, disorder>>
LSpec == Init /\ [][Next \/ Swap]_vars
====
