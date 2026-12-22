---- MODULE BrokenPressNoPressCheck ----
\* Broken variant (must fail P1_NoPermitWithoutPress): `permit` does not ask whether the confirmation was pressed.
EXTENDS PressLife

Broken == ph # "idle" /\ lock = "none" /\ exSt = "open" /\ gate = "open" /\ conf = "waiting" /\ age < HOLD /\ confFp = ph /\ Grant(ph, "used")

BrokenNext == Next \/ Broken
BrokenSpec == Init /\ [][BrokenNext]_vars
====
