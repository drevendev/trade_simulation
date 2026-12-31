# Tradecraft economic atlas

Open `docs/index.html` directly or serve `docs/` at the Pages project path.
Each unbookmarked visit generates a fresh 32-bit unsigned seed with the browser's random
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

Switch layers to compare geography, resources, output, prices, prosperity
and infrastructure. **Development** shows household needs, construction,
open road capacities and net migration over up to 48 turns. Resource
abundance ranks the surveyed sites in this world. Zero marks the lowest
local yield.

On **Migration** and **Population**, gold arrows show moves over the last
12 turns ending at the selected turn. Each count combines moves in the
same direction. **Migration** labels show arrivals minus departures for
each town over that same period.

Open the [Chronicle](chronicle.ts) to see how the numbers of residents,
towns and roads changed. Select an event to pause at that turn and focus
on the town. The list covers the retained history up to the selected turn.

The price chart holds up to 180 computed turns. Its vertical scale follows
the visible range. The price change uses unrounded consecutive prices.
Gaps mark periods without an active market. Cell charts use up to 30 turns
ending at the selected turn, starting no earlier than the latest founding.

Click the chart, drag the timeline or step to pause. **Latest** jumps to
the last computed turn. Play advances through any intervening turns, then
continues computing. With focus outside a control, Space toggles playback
and the arrow keys step. Choose 1×, 4× or 16× for a target of 1, 4 or 16
turns per second. Hidden tabs and dialogs suspend autoplay. Reduced motion
disables animated routes and seasonal transitions.

## City records

Select a town or a ruin, then **City record**. The simulation pauses for
inspection. The four charts show residents, prosperity, infrastructure
and savings per resident. Diamonds mark moves. Empty periods have zero
residents and no household measurements. The slider inspects a turn.
**View on map** pauses the atlas at that turn. Closing without jumping
preserves the previous playback state.

The [economic timeline](enquiry.ts) records settlement and road events.
It uses the actual decision at the time of a move, before migrants change
their destination's averages. Other entries are observations. Examples
include a need falling below 65% coverage for three turns, a price rising
at least 50% over six turns with demand above supply, and a switch between
local production and imports. These filters never feed back into the model.
The [panoramas and arms](illuminations.ts) are original drawings generated
from the seed and town. No images or simulation results are fetched.

Try [Stonegate after resettlement](https://drevendev.github.io/trade_simulation/?seed=42&town=c8&turn=241&lang=en).
The worker recomputes the requested turn locally. Manual input interrupts
fast-forward. Links through turn 1200 limit work on page load. Normal play
continues beyond this limit. Founding dates survive the 180-turn window,
and starting towns are recorded as existing at the first census.

## Experimental M8 scenario

[The generator](geography.ts) builds a drainage network, elevation, forests,
fertility and ore fields. It starts with 4–8 towns and surveys 3–4 more
sites where terrain permits. The seed fixes this finite pool, possible
road routes, initial populations, prices and installed capital. Empty
sites stay hidden until settlers arrive. Try seed 42 and follow the first
founding in the Chronicle.

[The frontier rules](frontier.ts) run after each economic turn. Residents
compare prosperity, public works and crowding along open roads. A sustained
advantage draws families to a neighbour. A town with at least 65 residents
can send about 30% of them to settle a site once enough construction work
has accumulated. Crowding and resource opportunities encourage expansion.
Distance slows it down.

Migrants carry their share of household cash and goods. The first settlers
also transfer a share of workshop capital, cash and inventories. A struggling
town can lose its last residents once pending shipments arrive. Its ruins
remain selectable. Returning settlers reopen the existing workshops.

Road capacity responds to traffic, upkeep, development and distance.
Neglected routes can close. Price differences and construction supplies
can bring a route back into use. New settlements open a road to their
town of origin.

## Production and limits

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
and previous prices. A town can book one incoming and one outgoing shipment per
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

For the [100-turn feature check](../../ROADMAP.md#feature-delivery), run
`npm test -- src/game/feature.test.ts`. It runs seed 42 twice and compares
every frame, checking assets, residents and the recipients of paid freight.
Terrain yields and seasonal capacity use eight decimal places to keep
small engine-dependent differences in terrain and weather functions out
of trade decisions. This does not round inventories, wallets or payments.

The GameDevelopmentPlatform route inspection helper at revision 484c9936
provides incoming and outgoing partners for the selected town. It is copied
from `recipes/route-inspection/files/src/relationships.ts` with its
[MIT notice](platform/LICENSE). Silicon Design's direction and game UI guides
informed the focus on a single market and linked views. Literata is distributed
under the [SIL Open Font License](../../docs/play/OFL.txt).
See [art notes](ART.md) for the map.
