---- MODULE LimitPressAppSendsOther ----
\* Accepted limit (fails P9_SentIsPermitted): the server cannot see the bytes the app sends. An app that asks a permit for the
\* write the person pressed and then sends another request breaks P9; the shell sends exactly the held request
\* (`HeldPageWrite.send`), and the app's own tests guard that, not the server.
EXTENDS PressLife

Limit == lock # "none" /\ gate = "open" /\ ph # "idle" /\ ph # lock
    /\ badSend' = TRUE /\ lock' = "none" /\ ph' = "idle"
    /\ UNCHANGED <<exSt, nc, conf, cfp, age, uses, by, unpressed, mismatch, expired, aiPermit, stale, afterStop, writes, gate>>

LSpec == Init /\ [][Next \/ Limit]_vars
====
