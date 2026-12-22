---- MODULE LimitRequestDraftEditedAfterReadBack ----
\* Accepted limit (fails Q6_FinalOnTheDraftPressed): someone edits the site's draft after the read-back and before the final
\* submit. Closed only where the site offers a version check on submit; elsewhere the result is read again afterwards.
EXTENDS RequestLife

LateEdit == draft # "-" /\ ~tampered /\ rb = "same" /\ \E c \in Vals : draft' = c /\ tampered' = TRUE
    /\ UNCHANGED <<exSt, ver, cnt, pv, age, nxt, wst, rb>> /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist
LSpec == Init /\ [][Next \/ LateEdit]_vars
====
