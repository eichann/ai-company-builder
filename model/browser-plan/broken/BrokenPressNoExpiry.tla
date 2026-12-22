---- MODULE BrokenPressNoExpiry ----
\* Broken variant (must fail P3_NoPermitAfterTenMinutes): `permit` does not check the 10 minutes (and nothing expires the confirmation first).
EXTENDS PressLife

Broken == ph # "idle" /\ lock = "none" /\ exSt = "open" /\ gate = "open" /\ conf = "pressed" /\ confFp = ph /\ age = HOLD /\ Grant(ph, "used")

BrokenNext == Next \/ Broken
BrokenSpec == Init /\ [][BrokenNext]_vars
====
