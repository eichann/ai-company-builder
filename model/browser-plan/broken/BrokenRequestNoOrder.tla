---- MODULE BrokenRequestNoOrder ----
\* Broken variant (must fail Q9_PagesInOrder): a permit does not keep the pages in order.
EXTENDS RequestLife

PageAny == exSt = "sending" /\ gate = "open" /\ ph = "idle" /\ lock = "none"
    /\ \E k \in Pages, c \in Vals : ph' = "held" /\ hp' = k /\ hv' = c
    /\ UNCHANGED <<exSt, ver, cnt, pv, age, nxt, wst, rb>> /\ UNCHANGED siteV /\ UNCHANGED <<lock, rep, gate>> /\ UNCHANGED hist
AnyPermit == lock = "none" /\ ph = "held" /\ \E k \in Pages : hp = k
    /\ exSt = "sending" /\ gate = "open" /\ age < HOLD /\ wst[k] = "none" /\ hv = Pressed /\ (k = 2 => rb = "same") /\ ~Doubt /\ Grant(k)
\* The read-back as soon as the draft exists (the draft page's report may still be on its way).
EarlyRead == exSt = "sending" /\ draft # "-" /\ rb = "none" /\ rb' = (IF draft = Pressed THEN "same" ELSE "differ")
    /\ UNCHANGED <<exSt, ver, cnt, pv, age, nxt, wst>> /\ UNCHANGED siteV /\ UNCHANGED appV /\ UNCHANGED <<gate>> /\ UNCHANGED hist
BrokenSpec == Init /\ [][Next \/ PageAny \/ AnyPermit \/ EarlyRead]_vars
====
