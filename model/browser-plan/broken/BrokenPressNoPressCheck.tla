---- MODULE BrokenPressNoPressCheck ----
\* Broken variant (must fail P1_NoPermitWithoutPress): `permit` does not ask whether the confirmation was pressed (a waiting one is taken).
EXTENDS PressLife

Broken == lock = "none" /\ ph # "idle" /\ \E c \in Ids, fp \in Fps : exSt = "open" /\ gate = "open" /\ c = nc /\ conf[c] = "waiting" /\ age < HOLD /\ cfp[c] = fp /\ Grant(c, fp, "used")

BrokenNext == Next \/ Broken
BrokenSpec == Init /\ [][BrokenNext]_vars
====
