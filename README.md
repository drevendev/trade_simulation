# TradeCraftSimulation

**[Watch the living world](https://drevendev.github.io/trade_simulation/)**
Each visit starts a live economy on a new map. Watch settlers follow work,
build towns and reopen abandoned markets as trade routes shift. Select
**Seed** to repeat a world. Try `1` for four starting towns, `42` for six
or `28` for eight. The M4 and M5 research runs remain available below.

![Migration in Tradecraft with new camps, settlers on the move and local resources.](docs/play/preview.jpg)

On seed `42`, open the **Chronicle** after turn 32. Select the first
founding to see the new camp and the road its residents opened. On turn 220
the last residents leave it. On turn 239, settlers return.

Pick a town, then follow any of eight goods from production to use. Switch
the map from **Trade routes** to **Resources** to see local specialties.
**Development** shows how well residents' needs are met and what limits
construction. Click the chart or pause and step through the last 180 turns.

Open [docs/index.html](docs/index.html) to watch offline. English is the default.
Choose **RU** for Russian. The [atlas notes](src/game/README.md) describe
the scenario, controls and build.

## Research runs

**Trace a wage payment, a market trade or a shipment through a deterministic economy.**
The TypeScript engine lets you replay the same scenario and check how much money and stock
changed hands at each step.

**Interactive viewer:** [Explore the M4 saved run](https://drevendev.github.io/trade_simulation/research.html) ·
[M5 Trade & FX technical preview (read-only; static sample)](https://drevendev.github.io/trade_simulation/m5.html)

[Run locally](#run-your-first-simulation) · [Implementation evidence](#implementation-evidence) ·
[Contribute](CONTRIBUTING.md) · [CI results](https://github.com/drevendev/trade_simulation/actions/workflows/ci.yml) · [MIT license](LICENSE)

[![M4 at tick 0. Output is 148.50 units, wages are 396.00 ALP and households cover 28.4% of essential needs.](docs/saved-run.png)](https://drevendev.github.io/trade_simulation/research.html)

## Read your first run

In **M4 · Closed economy**, move **Observed tick** from 0 to 5. Realized output drops
from **148.50 to 0.01 units per tick**. Which other measures changed? Open
**Production, employment, household needs** for the exact values behind the display.

The viewer reads [13 observations](docs/m4-preview.json) from a 60-tick run.
It skips the ticks between samples. These observations alone cannot explain the drop.
The research viewer replays saved results. The command below executes the engine.

## Run your first simulation

Use Git, npm and Node.js 22.22.2+ on 22.x, 24.15.0+ on 24.x, or 26.x.
From a fresh checkout, run the last two commands in the repository root.

```sh
git clone https://github.com/drevendev/trade_simulation.git
cd trade_simulation
npm ci
node src/diagnostics/runM4Quickstart.mjs
```

The [quickstart](src/diagnostics/runM4Quickstart.mjs) runs the one-region
`baseline-multistate-v1` fixture in State A Capital with seed 42. Look for these lines
in the output.

```text
Production output: 273.58131440280425 mixed goods units
Gross wages paid: 4446.531980777911 ALP
Household purchases: 399.99999999999983 mixed goods units
Capital formed: 1 capital units
```

These are **totals over all 60 ticks**. Output and purchases count mixed goods,
so neither measures GDP. Wages use the region’s settlement currency, ALP.
Positive totals can coexist with zero output on the final tick.

Run the last command again on the same revision to reproduce the output.
It leaves the saved previews untouched. If startup fails, check `node --version`
and run `npm ci` from the directory containing [package.json](package.json).

## Follow the evidence

| Question | Where to look |
| --- | --- |
| How do prices respond to shortages? | Select **M3 · Local market**, then compare prices and cleared quantities with the [local market guide](docs/reference/local-market-guide.md). |
| Why does a buyer pay more than the seller receives? | Open the M3 settlement breakdown and follow [the tax and payment entries](docs/reference/market-settlement-and-taxes.md). |
| When does a paid shipment actually arrive? | In M5, match the 127.5 units of iron [dispatched at tick 7](docs/m5-preview.json) to the [delivery receipt at tick 8](docs/m5-arrival.json). Payment occurs once, at dispatch. |

## Current state

[Roadmap for core v1 and the next settlement economy](ROADMAP.md) ·
[Track the post-v1 work](https://github.com/drevendev/trade_simulation/issues/1366)

The post-v1 plan connects farm output and household location to village services,
district growth and regional trade. It starts after M12 and successor scope review.

**Milestone 4:** Complete and [released as v0.4.0](https://github.com/drevendev/trade_simulation/releases/tag/v0.4.0).
The one-region model combines production, employment, payroll, household consumption,
finite extraction and capital formation. Its acceptance run covers 240 ticks.
The smaller preview above uses the same canonical engine.

**M5 is a technical preview.** Transport, paid dispatch, FX settlement and delivery
have executable examples. Integrated acceptance and release are pending.
The planned M11 browser observatory will run simulations in a Worker.

<details>
<summary>Earlier milestones and model boundaries</summary>

- **M0–M2** establish migration, world creation, the sixteen-phase tick and reconciliation.
- **M3** adds price formation, local clearing, tax and settlement.
  See [v0.3.0](https://github.com/drevendev/trade_simulation/releases/tag/v0.3.0).
- The six expandable chapters cover M4 through M0 and a separate legacy C# replay.
- Later milestones cover fiscal policy, monetary dynamics, demography and expansion.
  Housing, property, speculative finance, individual agents, warfare and explicit
  political dynamics are outside the core v1 model.

</details>

## Implementation evidence

The [implementation_status.csv](docs/spec/implementation_status.csv) ledger is the authoritative
record for each requirement. The [readable status table](docs/spec/IMPLEMENTATION_STATUS.md)
is generated from it. Only the [release workflow](.github/workflows/release-tag.yml)
tags completed milestones after it verifies merge evidence.

- [Requirement registry](docs/spec/mirror/REQUIREMENTS_REGISTRY.csv) and [implementation handoff](docs/spec/mirror/06%20-%20Handoff/START_HERE%20—%20Economic%20Simulation%20Implementation%20Handoff.md)
- [Architecture decisions](docs/adr/) and [migration notes](docs/migration/)
- [Configuration](src/config/), [domain types](src/domain/), [simulation](src/simulation/) and [diagnostics](src/diagnostics/)

## Building and testing

The canonical runtime lives in [src/](src/). After `npm ci`, run these checks.
The test command prepares Playwright Chromium and may download a browser.

```sh
npm run typecheck
npm test
npm run build
```

The tests cover repeatable replay, stable allocation, nonnegative balances and
reconciliation of money and goods at phase and tick boundaries. Physical losses
have explicit ledger entries.

<details>
<summary>Check the legacy C# reference implementation with the .NET 9 SDK</summary>

[TradeCraftSimulation/](TradeCraftSimulation/) remains a reference for migration.
New canonical functionality belongs in TypeScript.

```sh
dotnet restore
dotnet build --configuration Release --no-restore
dotnet test --configuration Release --no-build
```

</details>

## Contributing and license

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [the repository contract](AGENTS.md)
before picking a [tracked issue](https://github.com/drevendev/trade_simulation/issues).
For a reproducible report, include the revision, scenario, seed, tick and the
expected and observed quantities with units.

Project code and documentation use the [MIT License](LICENSE).
Third-party material retains its own terms.

## Design credits

- [BeautifulRepo](https://github.com/drevendev/BeautifulRepo) · [v0.2.0](https://github.com/drevendev/BeautifulRepo/releases/tag/v0.2.0) guided the README walkthrough and first-run checks.
- [Silicon Design](https://github.com/drevendev/Silicon-Design) · [2026.11.29.1](https://github.com/drevendev/Silicon-Design/releases/tag/2026.11.29.1) guided the Pages layout, typography and interaction review.
