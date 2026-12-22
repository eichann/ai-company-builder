---- MODULE BrokenPressNoFingerprint ----
\* Broken variant (must fail P4_TheWritePressed): `permit` does not compare the held write with the one pressed.
EXTENDS PressLife

Broken == ph # "idle" /\ lock = "none" /\ exSt = "open" /\ gate = "open" /\ conf = "pressed" /\ age < HOLD /\ Grant(ph, "used")

BrokenNext == Next \/ Broken
BrokenSpec == Init /\ [][BrokenNext]_vars
====
