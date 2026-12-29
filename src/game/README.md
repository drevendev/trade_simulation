# Tradecraft economic atlas

Open `docs/index.html` directly or serve `docs/` at the Pages project path.
Playback starts automatically in English and loops from turn 300 back to 1.
The language switch remembers English or Russian when local storage is available.
The viewer leaves saves from the retired game untouched.

## Reading the atlas

Select a commodity to change the map prices, trade flows and city details.
Select a city on the map or in the table. Selecting a market cell sets both
city and commodity. Compare unit prices, closing stock or locally traded
quantity. The treasury is the city's balance, counted once across its goods.

The main chart shows all 300 recorded prices for the selected market. The
percentage change uses the unrounded prices of consecutive turns. Small lines
show the latest 30 turns on individual scales. On turns 1–30 they show the
first 30 observations. The highlighted point is the current observation.
Bars compare local supply and demand on a shared scale for the current city
and turn. Needs met is the recorded satisfaction for the selected commodity.

Click a point on the chart, drag the timeline or step to pause and inspect.
Play resumes from that turn. With focus outside a control, Space toggles
playback and the arrow keys step. Hidden tabs and the information dialog
suspend playback. The arrow animation respects reduced motion.

## Data

The source is [run.csv](../../docs/run.csv), the original C# run first
published in 5032a6e8. The atlas is a browser replay. The M4 and M5 research
views are separate and remain accessible through [Research](../../docs/research.html).

| Recording identifier | English | Russian |
| --- | --- | --- |
| Capitalist | Highcourt | Вышеград |
| Forresty | Pinewood | Сосновск |
| Craftovo | Ironfell | Горн |
| Farmland | Goldfield | Златополь |
| Food | Food | Еда |
| Wood | Timber | Лес |
| Tools | Tools | Инструменты |

The three roads connect to Highcourt. A province trades in at most one
direction per good and turn. Its net imports determine the direction. Stroke
width grows with the square root of the absolute volume at the provincial
end. The capital can import and export the same commodity simultaneously.
Imports count units sold after transit loss and exports count units bought
before transport. Some goods can go unsold. For example, on turns 162 and
173 food exports exceed what the other towns sell even after allowing for
the five percent loss.

## Build and verification

Run `npm ci` and `npm run build:game` to embed the CSV and browser code in
`docs/play/trade.js`. No backend, data fetch or development server is needed.
Use `npm run build:game -- --check` to verify the generated script,
`npm run typecheck` for types and `npm test -- src/game` for recording and
browser tests. The canonical library still builds with `npm run build`.

The GameDevelopmentPlatform route inspection helper at revision 484c9936
provides incoming and outgoing partners for the selected town. It is copied
from `recipes/route-inspection/files/src/relationships.ts` with its
[MIT notice](platform/LICENSE). Silicon Design's direction and game UI guides
informed the focus on a single market and linked views. Literata is distributed
under the [SIL Open Font License](../../docs/play/OFL.txt).
See [art notes](ART.md) for the map.
