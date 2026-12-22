---- MODULE BrokenPressReplacedCard ----
\* Broken variant (must fail P8_OnlyTheCurrentCard): a new registration does not retire the earlier confirmation, and `permit` takes any pressed one, not only the latest.
EXTENDS PressLife

Broken == lock = "none" /\ ph # "idle" /\ \E c \in Ids, fp \in Fps : c < nc /\ by[c] = "person" /\ uses[c] = 0 /\ exSt = "open" /\ gate = "open" /\ cfp[c] = fp /\ Grant(c, fp, "used")

BrokenNext == Next \/ Broken
BrokenSpec == Init /\ [][BrokenNext]_vars
====
