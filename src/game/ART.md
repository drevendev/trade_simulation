# Economic atlas artwork

[Geography](geography.ts) supplies the same terrain to the economy, road
planner and map. The [canvas renderer](terrain.ts) paints shaded relief,
hatched mountain ridges, woods, fields and waterways once per seed. It
keeps that background intact and redraws roads when their visible widths
change. Capacity determines width. Timber decking appears where roads
cross rivers. Rewinding restores the roads and bridges of the selected turn.

[Settlement drawings](settlement.ts) show tents for the first 18 turns
after founding or resettlement, and for camps below 28 residents. Houses,
towers and walls reflect public works. A broken arch marks an abandoned
site. The market disappears, but the ruins remain selectable.

[The map overlay](map.ts) draws freight along roads and uses curved gold
arrows for migrations. Each gold badge counts people moving in one direction
between two towns. The arcs connect endpoints without tracing a walking
route. The browser renders all layers locally.

## Previous map

The [archived valley plate](../../docs/play/valley.webp) is a fictional region
generated with the built-in ImageGen tool and encoded as WebP. The live atlas
no longer loads this static image.

### Original generation prompt

Create an original landscape-format 16:9 regional atlas MAP PLATE, full bleed, print-quality. This is a beautiful functional historical Swiss-inspired topographic map to be printed underneath data, not a fantasy illustration. Strict vertical orthographic overhead view, at a uniform map scale, no horizon. Precision pen-and-ink engraving on off-white paper with delicately layered mineral-color washes and coherent natural relief, richly detailed, mature and restrained. A single river valley in early autumn. Cream and pale buff fields subdivided into plots by hairline brown hedgerows. Soft sage green woodlands detailed with tiny hatch marks, deeper green forests in the west. Fine taupe contour hachures and grey shaded alpine mountains framing the north and east edges of the sheet. A winding river painted muted blue extending from the upper middle edge across the center towards a broad pale powder blue LAKE at bottom right. The lake surface has very sparse fine short horizontal wave strokes, headlands and one small island. No ocean. Small distant bridges, thin earth-colored roads. A visually quiet middle with enough white and pale empty space to overlay large data labels. FOUR small historic European town footprints only, drawn as dense little clusters of tiny muted red and brown building footprints aligned along streets like a real map. Central town at 49% from left 51% down on river crossing, the largest town but still only 6% of the map width. Three smaller towns at 18% from left and 26% down in a forest clearing, at 79% from left and 28% down at the foot of the mountains, and at 23% from left and 76% down amid agricultural fields. Tiny houses at map scale, no big prominent buildings. Each has a fine twisting ochre road towards central town. No other urban areas. No modern highways. Pale restrained watercolor, extremely fine detailed illustrative cartography that is pleasing to study up close. Most important: NO text at all anywhere. NO numbers, frames, labels, pins, legends, UI, calligraphy, place names, grid, icons, crosses, compass or border. No artificial paper distressing or vignette. Fill the image with the map.
