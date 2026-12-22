---- MODULE BrokenPressNoExpiry ----
\* Broken variant (must fail P3_NoPermitAfterTenMinutes): `permit` does not check the 10 minutes (it races the expiry, and wins when the expiry is late).
EXTENDS PressLife

Broken == lock = "none" /\ ph # "idle" /\ \E c \in Ids, fp \in Fps : exSt = "open" /\ gate = "open" /\ c = nc /\ conf[c] = "pressed" /\ age = HOLD /\ cfp[c] = fp /\ Grant(c, fp, "used")

BrokenNext == Next \/ Broken
BrokenSpec == Init /\ [][BrokenNext]_vars
====
