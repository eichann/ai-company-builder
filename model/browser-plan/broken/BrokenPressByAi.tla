---- MODULE BrokenPressByAi ----
\* Broken variant (must fail P5_OnlyThePersonPresses): the press route is one the AI's pass may call.
EXTENDS PressLife

Broken == exSt = "open" /\ conf = "waiting" /\ age < HOLD /\ conf' = "pressed" /\ aiPressed' = TRUE /\ UNCHANGED <<exSt, confFp, age, onConf, unpressed, mismatch, expired, afterStop, ph, writes, lock, gate, sends>>

BrokenNext == Next \/ Broken
BrokenSpec == Init /\ [][BrokenNext]_vars
====
