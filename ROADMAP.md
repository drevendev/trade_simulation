# TradeCraftSimulation roadmap

[Current release and previews](README.md) · [Execution order](docs/spec/mirror/EXECUTION_ORDER.md) · [Requirement register](docs/spec/mirror/REQUIREMENTS_REGISTRY.csv) · [Delivery evidence](docs/spec/implementation_status.csv)

## Feature delivery

Start the next playable feature after **100 clean consecutive turns** of the
changed scenario. Record the revision, seed, scenario and outcome in its PR.
Prefer one observable behaviour and the smallest test that demonstrates it.
Keep one active change per overlapping file set. A working experiment can
advance while the corresponding formal acceptance work is still open.

1. **Now — settlement dynamics.** Use the live M5 worker for the
   [M8 experiment](https://github.com/drevendev/trade_simulation/issues/1376).
   Track movers, founding, decline, reopened markets and road use in the
   same world. Show why a change happened and let the observer revisit it.
2. **Next — consequences.** Exercise a temporary supply or access shock
   inspired by M9. Compare with the same seed without the shock. Observe
   how shortages, migration, trade and rebuilding change. Draw in fiscal
   or monetary mechanisms from M6 and M7 when an experiment needs them.
3. **M10 — certify accounting and scale.** Schedule extended precision
   engineering here. Revisit exact balances and posting ownership
   ([#797](https://github.com/drevendev/trade_simulation/issues/797),
   [#798](https://github.com/drevendev/trade_simulation/issues/798),
   [#800](https://github.com/drevendev/trade_simulation/issues/800)),
   [long-run conservation](https://github.com/drevendev/trade_simulation/issues/799),
   cross-currency stress, cumulative rounding drift, replay under reordered
   registries and performance budgets. Retain the source milestone and
   evidence for each obligation. Link any new precision finding to this pass.

### What counts as a clean run

Run from a fresh seed through turn 100, replay that seed, and compare the
observations. Check that the intended feature actually runs. Fail on any
exception, non-finite result, negative stock or balance, failed existing
reconciliation, duplicated or missing paid cargo, or unexplained population
transfer. Fix real loss, duplication and regressions immediately. Defer work
whose sole purpose is stronger numeric precision or broader certification.
If the feature cannot occur within that window, also supply a focused
fixture that exercises it.

This is the decision to begin the next feature. Continue running existing
tests and all four required GitHub checks for integration. Formal milestone
acceptance, the evidence ledger and releases retain their own requirements.
Never mark an unmet requirement complete based on a prototype run.

## Formal milestones

The next major modelling goal after core v1 is an
autonomous settlement economy on a single grid of ordinary hexes. A good run should
explain why two farms pool their haulage, which market earns the crossing toll, and
how a growing town can become dependent on imports when it builds over a field.

[Track the successor work in #1366](https://github.com/drevendev/trade_simulation/issues/1366).
That issue stays open when the documentation lands. H0–H6 below identify a proposed
delivery sequence. They carry no release numbers or implementation credit. The
specification owner assigns permanent requirement IDs and the execution order.
Use the ledger for the status of each requirement.

### Core v1 acceptance order

At [the December baseline](https://github.com/drevendev/trade_simulation/commit/f02666030bf732e960d2ca6bf12b85a9dcdc6efe),
M4 was released and M5 had a technical preview. A preview is insufficient evidence
for the [integrated M5 gate](https://github.com/drevendev/trade_simulation/issues/676).
The following sequence preserves the [milestone contract](docs/spec/mirror/06%20-%20Handoff/11%20%E2%80%94%20REPOSITORY_MIGRATION_AND_MILESTONE_GATES.md).

1. **M0–M4.** Retain canonical identities, genesis, monthly accounting, local markets,
   production, labour, wages and household consumption.
2. **M5–M7.** Complete paid interregional shipments and FX, then fiscal rules,
   clans, debt and monetary policy. These determine who owns a cargo and who gets paid.
3. **M8–M9.** Establish demographic flows, migration, settlement, discovery,
   jurisdiction changes and shocks. Reuse [migration settlement](https://github.com/drevendev/trade_simulation/issues/705),
   [project funding](https://github.com/drevendev/trade_simulation/issues/706) and
   [market lifecycle](https://github.com/drevendev/trade_simulation/issues/707).
4. **M10–M12.** Verify reconciliation, replay, throughput and bounded history,
   deliver the read-only browser observatory, then complete legacy removal and
   the [M12 release-candidate gate](https://github.com/drevendev/trade_simulation/issues/746).

REQ-SCOPE-001 keeps the run autonomous after configuration. REQ-SCOPE-002 excludes
housing and property from core v1. REQ-ACCEPTANCE-016 protects the release candidate
from extra economics. Nothing below changes the v1 run, queue or release gate.
The [research handoff](docs/spec/FEEDBACK_TO_RESEARCHER.md) records the entry decision.

## Successor sequence

Each stage depends on acceptance of the previous stage. Each should have a small
seeded scenario, a negative control and a read-only trace before expanding the map.
All quantities in the examples are proposed test inputs. Calibrate them independently
of these accounting checks.

### H0 — Version the spatial scenario

**Entry.** Require the M12 gate and explicit review of the successor scope. First
define a versioned schema, migration rules, units, measurement protocol, acceptance
fixtures and requirement ownership. Specify exactly which new fields relax the
housing and land-use exclusion. Keep one canonical TypeScript simulation and the
monthly clock. A season groups three monthly observations.

- A Region hosts a local market and can contain multiple settlements. A tile is a
  site within a region. A clan can hold use rights on both sides of a market boundary.
- A cohort owns people, wallets and household stocks. Occupied dwellings count
  household units for settlement growth. Neither counts people a second time.
  Production units own their inputs and outputs. A storage location or address is
  an index into an owner's stock. A toll, lease or transfer identifies its recipient.
- Keep existing scenarios on their original path. Give converted scenarios a new
  version and reproducible allocation record. Reject unknown versions or an
  allocation that cannot preserve stocks, ownership, shipments and identifiers.

**Exit.** Replay a frozen v1 scenario unchanged, including normalized result and
random stream. Round-trip a spatial fixture and reconcile population, inventory by
good and money by currency. Prove that changing camera position has no effect.

### H1 — Make terrain constrain access

Build one axial grid with six neighbours. A site has terrain, water access, crop
suitability, a finite deposit where applicable and one main use. A crossing has
per-mode access, travel effort, weight capacity, fees and a beneficiary. A person
on foot and a loaded cart can have different legal paths.

Compile feasible intermarket corridors into sparse directed TransportLinks.
Preserve the M5 settlement interface. Internal access to the departure market
consumes local haulage. A shared physical crossing has one capacity pool across
directions and goods. Apportion it before committing directed reservations.
No per-household world search or automatic resale through intermediate markets.

**Exit.** Two otherwise equivalent sites on opposite banks can differ in reachable
jobs and saleable output. A closed crossing carries zero new loads. In opposing
traffic eight units of capacity admit at most eight units of total weight. Reorder
inputs and obtain the same allocation. A route change cannot charge an existing
shipment twice or silently delete it.

### H2 — Close the agricultural year

Add a replenishing grain source as a separate scenario. The existing
[baseline recipes](src/config/fixtures/baselineDefinitionPack.ts) include grain as an
input to food production. Retain the baseline for regression tests.

Sow from owned seed stock, record crop stage and committed labour, then harvest
only the portion supported by area, weather, soil, tools and harvest labour.
Record seed use, unharvested potential, spoilage, physical output and consumption
separately. Allow fallow or rotation. Site improvements consume materials and work.
Drainage, better access or a second dwelling compete for investment. Improvements
and fertility have different state, so an improved field can still be exhausted.

**Exit.** Run at least two crop years without an infinite supplier. The second year
must reflect the first year's seed use. Test a failed harvest and a seed drawdown.
With no seed or no harvest labour there is no corresponding output. Aggregate
after local constraints, so idle labour behind a barrier cannot harvest a remote field.

### H3 — Settle households without creating people

Start with dispersed farms or an existing village. An initial rural holding supports
one dwelling. A second requires a funded improvement and accessible work.
Compare a bounded set of feasible sites using subsistence through the next harvest,
then expected net proceeds after dues, travel, maintenance and relocation. Give
the existing home a relocation cost. Tie-break by a stable identifier.

New households arise from a recorded split, a real origin with a feasible migration
route, or scenario genesis. Move the relevant people, dependants, wallets and goods
once. An empty dwelling may attract migrants and eventually decay. Crowding can
affect welfare and future demographic rates. Births do not supply instant labour.
Keep residence, productive work, land use and clan affiliation distinct.

**Exit.** With no eligible origin, vacant housing attracts nobody. Two applicants
cannot occupy the last place. A move changes both addresses and leaves reconciled
world totals. Replaying a household split cannot duplicate a claim or a dwelling.

### H4 — Let villages form and specialise

Two active rural holdings of different households with a common accessible site
can pool a service when a third household settles there. Require usable water,
site rights, paid construction and an actual service agreement. The initial result
is **one resident household and three participating households**. A founding grant
may settle multiple households together if the scenario funds every home.

A shared cart uses labour, draft power and upkeep. A family can farm and carry
part-time. Storage preserves distinct ownership. Service benefits require access
and spare capacity. At five resident households, evaluate a local market, a
fortified service centre, a monastic estate or continued agricultural specialisation.
Use observed surplus, access, committed funding and upkeep. A fort is a supply
obligation and crossing service. A monastery is an economic landholder. Neither
requires tactical combat or player input. Later institutions may coexist.

**Exit.** Run the third-household fixture below. A market privilege alone creates
no purchasing power. Removing a road can idle a service without evicting residents.
A funded service can change the distribution of income while conserving cash.

### H5 — Grow connected towns and districts

Allow town status when at least five resident households remain after proposed
moves, at least two have sustained non-farm employment for two seasons, and
authority and food coverage through the next harvest are present. Convert the
existing village to the central district in one transition. Preserve IDs or record
lineage, assets and obligations. Resolve incompatible farm jobs before conversion.

Districts are adjacent urban hexes with local jobs and housing. Start with one
building slot and open one more at 3, 5 and 7 local households. Keep housing
capacity separate. A test centre has four residential plots with one, two or three
places per plot. Allow density upgrades at 3 and 7 so ten residents are reachable.

At 10, 15 and 20 urban households across the town, allow one additional district
per threshold. Each needs a passable border with an existing district, land,
materials, work and a moving household. Use observed demand to choose workshops,
market storage, wharves or service provision. Charge the lost use of the site.
An occupied farm cannot turn into an empty building plot without resolving its
crop, residents and rights.

**Exit.** Rural providers never count toward city thresholds. Moving one household
from a centre of ten leaves nine plus one. Repeated 9 → 10 transitions do not issue
a second entitlement. A disconnected district keeps its assets. Verify the urban
food balance below and show why the new deficit arose.

### H6 — Prove the integrated economy at scale

Run a closed, multi-year comparison on the same initial world with a ford, a
bridge and a flood. Let producers, migrants and carriers act autonomously. Trace
the effects through local labour, sowing, haulage, paid demand, shipment arrival,
consumption, migration and the next land-use decision. Expose both the beneficiary
and the displaced activity in the M11-style observatory.

- Process active holdings, occupied cohorts, outstanding orders, sparse links
  and arrivals due this month. Cache terrain access by mode and network revision.
  Rebuild affected components on a closure, including a whole component when a
  single bridge cuts it in two. Never dispatch against stale access.
- Compare a bounded candidate search with exhaustive results on small maps.
  Test a flexible user of crossings A/B against two users limited to A with
  capacities 2/1. All three must be served independent of input order.
- Extend the [M10 performance work](https://github.com/drevendev/trade_simulation/issues/724)
  with two proposed spatial profiles, 12,000 sites in 24 regions and 50,000 in 100.
  Fix occupancy, goods, links, seeds and hardware at H0. Measure full Worker ticks,
  a bridge failure, mass migration, peak memory, retained snapshots and browser
  response separately. Record warm-up, at least five 1,000-month series, median
  and p95. Compare against agreed budgets and the unchanged v1 controls.

**Exit.** Publish reproducible evidence for uninterrupted and saved/restored runs,
shuffled inputs, per-owner reconciliations, performance and a bounded explanation
trace. Require the same economic results with the observatory closed. A map-only
benchmark or a rendered map cannot satisfy this stage.

## Two reference checks

### The third household

Use a 19-hex fixture with two farms, a real third household, one crossing and a
finite buyer. Compare three preconfigured labour policies without intervention
during the run. In this single harvest comparison each household has four labour
shares. Each old farm uses three for harvest and one to move one unit. The third
can farm, split its labour or operate a cart full time.

For comparison only, reserve two grain units per sown field and twelve for household
food through the next year. Protect two additional units from sale. Charge any
in-kind levy once, after seed and before food. Payment is four coins per unit,
three to the supplier group and one to the crossing holder. Buyer budget is 32,
order is eight, transit is one month. Equal unit weights apply.

| Third household | Harvest | Fields | Haul limit | Dispatched over bridge | Supplier receipts | Remaining after food and seed, including buffer |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Farm | 32 | 3 | 3 | 3 | 9 | 11 |
| Farm and cart | 28 | 3 | 5 | 5 | 15 | 5 |
| Cart | 24 | 2 | 8 | 6 | 18 | 2 |

The bridge carries eight units and the first comparison has no levy. With a
two-unit ford all three earn six coins. With the bridge and a four-unit levy,
receipts become 9, 12 and 6. With a zero budget the buyer still needs eight but
receives none. A paid load enters transit at dispatch and becomes usable on
arrival. The food allocation above is a reservation until consumed. Never debit
it a second time. These checks isolate constraints and do not estimate profit.

### The cost of the next district

Ten town households need forty food units a year. A farm yields twelve, keeps two
for seed and four for its own household. Seven such farms can supply 42 before
transport losses. Building on an unused site leaves a surplus of two. Building on
one farm leaves 36 and a deficit of four if that household relocates outside this
catchment. If it joins the town the deficit becomes eight. Trace the household at
its actual destination in both runs. Check realized consumption separately from
these supply ceilings.
