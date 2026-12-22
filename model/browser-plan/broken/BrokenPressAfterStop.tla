---- MODULE BrokenPressAfterStop ----
\* Broken variant (must fail P6_NothingAfterStop): `permit` does not check the AI stop.
EXTENDS PressLife

Broken == ph # "idle" /\ lock = "none" /\ exSt = "open" /\ gate = "stopped" /\ conf = "pressed" /\ age < HOLD /\ confFp = ph /\ Grant(ph, "used")

BrokenNext == Next \/ Broken
BrokenSpec == Init /\ [][BrokenNext]_vars
====
