# Tradecraft economic atlas

Open `docs/index.html` directly or serve `docs/` at the Pages project path.
Each visit generates a fresh 32-bit unsigned seed with the browser's random
number generator. Select **Seed** and enter a decimal value from 0 to
4294967295. **Start** reruns that world from turn one. **Random seed** starts
another world. Only the language preference persists across visits.

## Following the economy

Select a good and a town, or select both in a market cell. The trade layer
shows the local price and paid shipments of the chosen good. Arrows point
to the buyer. Their width follows volume. Rust marks outgoing cargo from
the selected town. Goods arrive the following turn.

Compare prices, stocks, output, use or local trade. Stocks include workshop
inputs, unsold output and household inventories. Use counts inputs consumed
in production and goods consumed by households. Trade counts local sales.
Supply and demand show local offers and effective demand after dispatch.
Prices and savings use pennies, with 100 pennies per crown.

Switch layers to inspect geography, local resources, population, output,
prices, prosperity or infrastructure. Open **Development** to compare
needs met, construction and road capacity. Local abundance ranks a town's
surroundings relative to other towns in this world. Zero denotes the
lowest local yield. All towns have some capacity in every industry.

The price chart holds up to 180 computed turns. Its vertical scale follows
the visible range. The price change uses unrounded consecutive prices.
Cell charts use up to 30 turns ending at the selected turn.

Click the chart, drag the timeline or step to pause. **Latest** jumps to
the last computed turn. Play advances through any intervening turns, then
continues computing. With focus outside a control, Space toggles playback
and the arrow keys step. Choose 1×, 4× or 16× for a target of 1, 4 or 16
turns per second. Hidden tabs and dialogs suspend autoplay. Reduced motion
disables animated routes and seasonal transitions.

## Scenario and limits

[The generator](geography.ts) builds a drainage network, elevation, forests,
fertility and ore fields. It picks 4–12 spaced settlements on the mainland,
samples the land around each site and connects them with roads that favour
easier terrain. The seed also determines initial population, market prices
and installed capital. Try 1, 42 and 28 for four, eight and twelve towns.

[The scenario](valley.ts) creates a single currency, one working cohort and
eight production units per town. Labour is required throughout. Each row
describes a full batch or a final use.

| Input | Result | Effect |
| --- | --- | --- |
| 32 grain | 38 food | Nutrition |
| 12 timber and an iron deposit | 8 iron | Mine supports |
| 8 iron and 4 copper | 10 tools | Equipment for building and repairs |
| Stone and tools | Construction | The lower of the two coverage rates limits work |
| Cloth | Clothing | Contributes to household welfare |

Farmland supports grain and textile fibres. Forests support timber. Stone,
iron and copper draw down finite deposits. The engine deducts inputs and
household consumption. Development uses the resulting coverage rates once.
Food, cloth and construction carry weights of 52%, 24% and 24% in the
smoothed prosperity measure. Maintenance costs rise with development.
Construction above upkeep improves infrastructure and expands housing.
Every 12 turns, population adjusts toward a target based on housing and
prosperity. A year lasts 48 turns.

Workshop capacity responds to seasons, seeded local conditions, development
and previous prices. Longer roads carry less, and development at both ends
raises capacity. A town can book one incoming and one outgoing shipment per
good per turn. Permits favour large prior price spreads along better roads.
The trade phase checks actual quotes, stocks, demand, budgets and available
capacity. The scenario omits taxes, shipping fees, equipment depreciation
and foreign exchange. Starting funds are finite.

[The worker](worker.ts) owns the world and calls
`executeM5AutonomousRegionalTradeTick` once per new turn. It enables the
canonical household planning, labour, production, local settlement and
consumption phases. Only a [projection](simulation.ts) of the result goes to
the UI. Speed and selections have no effect on the economic decisions.
There is no turn limit or automatic loop. The atlas is a small scenario for
these systems. It makes no claim of milestone completion or perpetual growth.
The archived C# and research examples remain under [Research](../../docs/research.html).

## Build and verification

Run `npm ci` and `npm run build:game` to bundle the UI and worker into
`docs/play/trade.js`. The worker runs from an inline Blob so no backend
or data fetch is needed. Use `npm run build:game -- --check` to verify the
checked-in script, `npm run typecheck` for types and `npm test -- src/game`
for conservation, deterministic restarts, charts and Chromium tests.
The canonical library still builds with `npm run build`.

The GameDevelopmentPlatform route inspection helper at revision 484c9936
provides incoming and outgoing partners for the selected town. It is copied
from `recipes/route-inspection/files/src/relationships.ts` with its
[MIT notice](platform/LICENSE). Silicon Design's direction and game UI guides
informed the focus on a single market and linked views. Literata is distributed
under the [SIL Open Font License](../../docs/play/OFL.txt).
See [art notes](ART.md) for the map.
