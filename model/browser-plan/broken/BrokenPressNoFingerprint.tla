---- MODULE BrokenPressNoFingerprint ----
\* Broken variant (must fail P4_TheWritePressed): `permit` does not compare the asked write with the one pressed.
EXTENDS PressLife

Broken == lock = "none" /\ ph # "idle" /\ \E c \in Ids, fp \in Fps : exSt = "open" /\ gate = "open" /\ c = nc /\ conf[c] = "pressed" /\ age < HOLD /\ Grant(c, fp, "used")

BrokenNext == Next \/ Broken
BrokenSpec == Init /\ [][BrokenNext]_vars
====
