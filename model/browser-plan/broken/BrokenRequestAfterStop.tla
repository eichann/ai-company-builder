---- MODULE BrokenRequestAfterStop ----
\* Broken variant (must fail Q5_NothingAfterStop): the app does not look at the AI stop right before it sends.
EXTENDS RequestLife

StopSend == lock # "none" /\ ph = "held" /\ PG(hp) = lock /\ age < HOLD /\ SendHeld
BrokenSpec == Init /\ [][Next \/ StopSend]_vars
====
