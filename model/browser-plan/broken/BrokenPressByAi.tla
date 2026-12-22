---- MODULE BrokenPressByAi ----
\* Broken variant (must fail P5_OnlyThePersonPresses): the press route is one the AI's pass may call (the server then sees a press like any other).
EXTENDS PressLife

Broken == \E c \in Ids : exSt = "open" /\ gate = "open" /\ conf[c] = "waiting" /\ age < HOLD /\ conf' = [conf EXCEPT ![c] = "pressed"] /\ by' = [by EXCEPT ![c] = "ai"] /\ UNCHANGED <<exSt, nc, cfp, age, uses, unpressed, mismatch, expired, aiPermit, stale, afterStop, ph, writes, lock, gate, badSend>>

BrokenNext == Next \/ Broken
BrokenSpec == Init /\ [][BrokenNext]_vars
====
