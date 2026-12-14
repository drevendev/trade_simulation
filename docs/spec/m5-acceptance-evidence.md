# M5 integrated acceptance evidence (REQ-ACCEPTANCE-006)

Implementation evidence, not specification authority. Parent #676 remains open.
Evidence reviewed through master `09392f9b1c42119bafd982e03ffd8eec499c72a6`
(2026-12-14). The following maps the seven parent acceptance criteria to
bounded merged tests; a bounded witness is not an exhaustive gate verdict.

| Criterion in #676 | Merged evidence | Remaining scope / limitation |
| --- | --- | --- |
| 1. Closed border, zero capacity and zero usable FX halt affected trade; local markets survive | [#1168](https://github.com/drevendev/trade_simulation/pull/1168): separate closure/capacity controls with 12 ticks of local trade. [#1163](https://github.com/drevendev/trade_simulation/pull/1163): zero payout reserve isolates a corridor while another corridor and local paid trade remain active. [#1183](https://github.com/drevendev/trade_simulation/pull/1183): zero infrastructure factor suppresses paid dispatch and FX output. | Funded comparison in #1168 is a first-tick witness; #1183 covers one directed corridor. |
| 2. Insufficient FX shrinks shipment before stock mutation | [#1166](https://github.com/drevendev/trade_simulation/pull/1166): funded vs positive insufficient payout reserve; gross paid quantity, actual seller INPUT debit, surviving cargo, loss and reserve floor reconcile. | First-tick paired scenario, not an exhaustive intermediate-mutation or reverse-direction proof. |
| 3. Buyer/pool/seller cash reconciles and charges have named recipients | [#994](https://github.com/drevendev/trade_simulation/pull/994): shared finite FX competition. Current m5ActiveCycleGolden.test.ts: repeated paid bundles, per-owner/pool balances, independently derived charge recipients, misrouting controls; [#1161](https://github.com/drevendev/trade_simulation/pull/1161): concurrent independent FX pairs. [#1170](https://github.com/drevendev/trade_simulation/pull/1170): direct shared-currency payment without pool mutation. | Fixture reconciliation uses numeric tolerances; do not equate it with the separate exact-stock precision backlog. No four-currency genesis certification. |
| 4. No double-owned cargo; delivery and loss reconcile | Current m5ActiveCycleGolden.test.ts: Phase-1 arrival owner/bucket and loss controls; [#1173](https://github.com/drevendev/trade_simulation/pull/1173): gross seller INPUT debit, carried/new shipment ownership, compensated stock/cargo corruption and cross-tick ID reuse checks. | Active oracle is fixture-specific (closing workshop INPUT and delayed routes). |
| 5. Capacity and residual intent anti-double-use | [#1175](https://github.com/drevendev/trade_simulation/pull/1175): Phase 6–8 receipt-driven quantity/cash oracle; [#1177](https://github.com/drevendev/trade_simulation/pull/1177) and [#1179](https://github.com/drevendev/trade_simulation/pull/1179): actual shared seller/buyer and forged overdraw controls; [#1181](https://github.com/drevendev/trade_simulation/pull/1181): gross vs surviving load and loss-hidden overdraw; [#1183](https://github.com/drevendev/trade_simulation/pull/1183): infrastructure factors 1, 0.5 and 0, saturation and negative witness. | Phase-6 opening is post-procurement; [#1187](https://github.com/drevendev/trade_simulation/pull/1187) checks both quantity and spend after paid Phase 4. The fixture has one buyer and one independent Phase-5 offer. |
| 6. Same-input and reordered-registry replay | [#1162](https://github.com/drevendev/trade_simulation/pull/1162): 600 carried ticks with active production/consumption/trade, independent FX pairs and reordered replay. Current active suite retains the five variants and actual shared seller/buyer replay controls. | Late activity is production OR consumption OR paid sales, not proof of continuous per-pair trade. No claim of all topologies/seeds. |
| 7. Earlier M3/M4 gates remain green | REQ-ACCEPTANCE-004 and -005 remain IMPLEMENTED in the ledger. [#1183 CI](https://github.com/drevendev/trade_simulation/actions/runs/45797422743) succeeded; independent acceptance reports 2033 TS tests, 45 retained .NET tests and 900 policy tests. | Evidence is for the accepted candidate before merge, not a separately executed post-merge suite. Open exact-stock issues #799 and related precision backlog remain independent. |

## What remains before M5 acceptance

The regression in `m5SettledPhase4Bridge.test.ts` (#1187) observes Phase-4
wallet and inventory deltas, checks the receipt and predicts Phase-6 prices
for both binding constraints. Restoring the spent cash or consumed quantity
must give a different price. The test replays the transactions and prices.
Extend this only where a distinct case is missing, such as competing owners.

The ledger now records bounded evidence for transport and FX configuration
(#669), allocation (#670), quotes (#671), conversion (#672), delivery (#674),
monetary close (#675) and Pages (#677). Track paid dispatch separately under
#926 and #1286. A closed issue alone cannot establish requirement completion.

Before promoting this gate, reconcile the shared-owner debit limits, verify
redirected FX demand across pairs (#1220), and bind the long-run witnesses
to the exact-stock work in #799. Recheck the published preview against the
accepted runtime after the economic gate closes. Keep #676 open.
