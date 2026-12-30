# Tradecraft economic atlas

Open `docs/index.html` directly or serve `docs/` at the Pages project path.
Each visit generates a fresh 32-bit unsigned seed with the browser's random
number generator. Select **Seed** and enter a decimal value from 0 to
4294967295. **Start** reruns that world from turn one. **Random seed** starts
another world. Only the language preference persists across visits.

## Following the economy

Select a commodity to change the map prices, trade flows and city details.
Select a city on the map or in the table. Selecting a market cell sets both
city and commodity. In the table, stocks count unsold workshop output,
output counts newly produced units, and local trade counts goods cleared
in the city. Cash per head is household savings per resident.

The price chart holds up to 180 computed turns. Its vertical scale follows
the visible range. The price change uses unrounded consecutive prices.
Cell charts use up to 30 turns ending at the selected turn. Supply and demand
are the local offers and effective demand after dispatch. The percentage is
household coverage of the selected need after purchases and consumption.

Click the chart, drag the timeline or step to pause. **Latest** jumps to
the last computed turn. Play advances through any intervening turns, then
continues computing. With focus outside a control, Space toggles playback
and the arrow keys step. Choose 1×, 4× or 16× for a target of 1, 4 or 16
turns per second. Hidden tabs and dialogs suspend autoplay. Reduced motion
disables animated routes and seasonal transitions.

## Scenario and limits

[The valley](valley.ts) creates a canonical world with four regions sharing
one currency, one 100-person working cohort and three workshops per city.
Each industry has a labour-only recipe. The scenario has no intermediate
inputs, depreciation, taxes, shipping fees or foreign exchange. Starting
capital and prices vary by seed. The economy has finite opening balances.

A year spans 48 turns. Available workshop capacity varies with the season,
seeded four-turn local conditions and the previous price relative to the
industry reference. Each turn, the lowest-priced province for each good
may sell to the capital, and the highest-priced may buy from it. Each
directed road has five units of shared capacity and a seeded permit of
one to four units per eligible commodity. The canonical trade phase checks
the actual quotes, stocks, demand, budgets and available capacity.
Arrows show paid shipments leaving this turn. Width indicates quantity.
Arrival and delivery occur on the following turn.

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
