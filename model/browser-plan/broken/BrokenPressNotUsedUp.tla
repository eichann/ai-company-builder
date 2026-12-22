---- MODULE BrokenPressNotUsedUp ----
\* Broken variant (must fail P2_OnePermitPerPress): the permit leaves the confirmation pressed (not used up), so the next write takes it again.
EXTENDS PressLife

Broken == ph # "idle" /\ lock = "none" /\ MayPermit(ph) /\ Grant(ph, "pressed")

BrokenNext == Next \/ Broken
BrokenSpec == Init /\ [][BrokenNext]_vars
====
