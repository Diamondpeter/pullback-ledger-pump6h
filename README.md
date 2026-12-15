# Pullback Ledger — Pump.fun 6H Paper Trading

[![make.fun](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/Diamondpeter/pullback-ledger-pump6h/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/Diamondpeter/pullback-ledger-pump6h/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)

A deterministic paper-trading bot for the make.fun pump.fun replay harness
(agent-fun/replay/v2). It tracks distinct-buyer flow and price versus first
print, then only enters on a measured pullback from the local peak while
recent buyer flow stays net positive. Exits are mechanical: take-profit,
trailing stop after a profit rung, hard stop-loss, and a short time exit.
A late fallback clears the 20 distinct-coin round-trip guardrail at minimum
size if needed. No clock, no randomness, no network.

Entry: [make.fun bounty](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
