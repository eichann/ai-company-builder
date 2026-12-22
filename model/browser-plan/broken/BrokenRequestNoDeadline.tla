---- MODULE BrokenRequestNoDeadline ----
\* Broken variant (must fail Q4_WithinTenMinutes): the app does not look at the deadline right before it sends.
EXTENDS RequestLife

LateSend == lock # "none" /\ ph = "held" /\ PG(hp) = lock /\ gate = "open" /\ SendHeld
BrokenSpec == Init /\ [][Next \/ LateSend]_vars
====
