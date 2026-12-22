---- MODULE BrokenRequestStaleCard ----
\* Broken variant (must fail Q8_OnlyTheLatestCard): sending is admitted on a press of a card that is no longer the latest.
EXTENDS RequestLife

StaleAdmit == AdmitWith(exSt = "approved" /\ gate = "open" /\ age < HOLD /\ ~Doubt)
BrokenSpec == Init /\ [][Next \/ StaleAdmit]_vars
====
