---- MODULE BrokenPressNotUsedUp ----
\* Broken variant (must fail P2_OnePermitPerPress): the permit leaves the confirmation pressed (not used up), so the next write takes it again.
EXTENDS PressLife

Broken == lock = "none" /\ ph # "idle" /\ \E c \in Ids, fp \in Fps : MayPermit(c, fp) /\ Grant(c, fp, "pressed")

BrokenNext == Next \/ Broken
BrokenSpec == Init /\ [][BrokenNext]_vars
====
