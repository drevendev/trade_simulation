# Tradecraft on GitHub Pages

Open `docs/index.html` directly or serve the contents of `docs/` at the Pages
project path. No back end or build step is needed to play. The game defaults
to Russian and includes an English switch. Existing chapter links and the
`m4` query still open `research.html`.

## Game rules

The goal is 2,000 coins in cash at the end of day 30. A caravan carries 1–50
units. Up to three caravans travel at once. All roads pass through Highcourt.
Freight per unit costs one coin plus one per travel day.

Choose a town on the map or any cell in the comparison table. The highlighted
town supplies the cargo. A flag marks the destination. The quoted return uses
today's prices. Sending an order takes stock and cash immediately. The next
day step pools arrivals by market before repricing and pays all arriving
orders for that good at the same price. For example, the opening 20 grain
cost 160 plus 40 freight. The quote predicts 60 profit. Day two pays 280
for a realized profit of 80.

This scenario borrows the four-town geography and specialties of the first
viewer (5032a6e). It uses the TypeScript engine's `repriceGoodInPhase6` with
scenario-specific inventory targets and price limits. Demand and production
follow deterministic cycles. Production also responds to the previous price.
The initial chart includes ten warm-up days. Each sparkline shows the last
eleven prices, with the most recent daily change beside it.

Only the merchant has a cash account in this game. The prototype does not
simulate household budgets, tax or FX and does not claim milestone coverage.
The research dashboard, canonical evidence and legacy CSV stay separate.

## Files and verification

- `economy.ts` defines the scenario and authoritative transitions.
- `save.ts` stores the day and accepted orders in a versioned log. Reload
  replays it locally with the clock paused. Bump the version if replay rules
  change. A damaged save is replaced only after confirming a new game.
- `main.ts`, `map.ts` and `art.ts` render the UI. Styles and static files
  live in `docs/play/`. The clock pauses when the page is hidden.
- After `npm ci`, use `npm run build:game` to update the checked-in browser
  script. Use `npm run build:game -- --check` to detect stale output.
  `npm run build` still produces the canonical library.
- `npm test -- src/game` exercises price changes, blocked orders, settlement,
  achievable goals, replay and the static site at a repository subpath.

## Credits and design

GameDevelopmentPlatform 0.13.0 (484c9936) provides the tutorial state machine
from `recipes/game-elements/files/src/game-elements/tutorial.ts`. The original
MIT notice is in [platform/LICENSE](platform/LICENSE).
Silicon Design (960ee974) provided the game UI and design direction guides,
plus the gold coin from `examples/assets/atelier/coin.webp` under its
[MIT license](../../docs/play/Silicon-LICENSE.txt).
Its Exchange and Mosslight examples informed the placement of price, available
stock and the purchase action together beside a persistent scene. The map
takes priority over the ledger to keep the route and selected towns in view.

Literata comes from the game asset library under the [SIL Open Font
License](../../docs/play/OFL.txt). The valley, town panoramas and cargo
illustrations are original generated assets. See the [art notes](ART.md).
