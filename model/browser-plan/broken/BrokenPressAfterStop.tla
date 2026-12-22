---- MODULE BrokenPressAfterStop ----
\* Broken variant (must fail P6_NothingAfterStop): `permit` does not check the AI stop.
EXTENDS PressLife

Broken == lock = "none" /\ ph # "idle" /\ \E c \in Ids, fp \in Fps : exSt = "open" /\ gate = "stopped" /\ c = nc /\ conf[c] = "pressed" /\ age < HOLD /\ cfp[c] = fp /\ Grant(c, fp, "used")

BrokenNext == Next \/ Broken
BrokenSpec == Init /\ [][BrokenNext]_vars
====
