// Built by npm run build:game. Source in src/game/.
(function() {
	// src/game/model.ts
	var goods = [
		"food",
		"grain",
		"wood",
		"stone",
		"iron",
		"copper",
		"tools",
		"cloth"
	];
	var natural = [
		"grain",
		"wood",
		...[
			"stone",
			"iron",
			"copper"
		]
	];
	var inputs = {
		food: { grain: 32 },
		grain: {},
		wood: {},
		stone: {},
		iron: { wood: 12 },
		copper: {},
		tools: {
			iron: 8,
			copper: 4
		},
		cloth: {}
	};
	function parseSeed(value) {
		const clean = value.trim();
		return /^\d{1,10}$/.test(clean) && Number(clean) <= 4294967295 ? Number(clean) : void 0;
	}
	// src/domain/numeric.ts
	/**
	* Finite-number invariant (REQ-CORE-002).
	*
	* See `docs/spec/mirror/06 - Handoff/01 — CORE_SCHEMA_AND_LIFECYCLES.md` section 2:
	* "All quantities, money values and rates use finite IEEE-754 numbers in v1... No
	* NaN/Infinity may enter canonical state." Every subsystem that writes a canonical
	* numeric field (quantities, money, rates, tolerances) must route the value through
	* this guard before it is stored.
	*/
	/** True for any finite `number` — rejects `NaN`, `+Infinity`, `-Infinity`, and non-numbers. */
	function isFiniteCanonicalNumber(value) {
		return typeof value === "number" && Number.isFinite(value);
	}
	/**
	* Throws unless `value` is a finite `number`. `label` identifies the field being
	* validated so the error names the offending canonical value, not just "a number".
	*/
	function assertFiniteCanonicalNumber(value, label) {
		if (!isFiniteCanonicalNumber(value)) throw new Error(`${label} must be a finite number, got ${describeNonFinite(value)}`);
	}
	function describeNonFinite(value) {
		if (typeof value === "number") return Number.isNaN(value) ? "NaN" : value.toString();
		return JSON.stringify(value);
	}
	// src/config/rng.ts
	/**
	* Keyed deterministic RNG service (REQ-CONFIG-002).
	*
	* See `docs/spec/mirror/06 - Handoff/11 — REPOSITORY_MIGRATION_AND_MILESTONE_GATES.md`
	* Milestone 1: "Implement keyed deterministic RNG service. RNG keys must include
	* seed + tick + phase + entity/event key as specified; iteration order must not
	* alter results." `deriveKeyedRandom` is a pure function of its four-part key —
	* there is no shared/mutable generator state — so evaluating the same key twice,
	* or interleaved with any number of other keys in any order, always reproduces
	* the same value.
	*/
	/**
	* Derives a deterministic value in `[0, 1)` from `rngKey`. Calling this with the
	* same key — at any point in a run, in any order relative to other keys — always
	* returns the same value; changing any one of `seed`, `tick`, `phase` or `key`
	* changes the derived value.
	*/
	function deriveKeyedRandom(rngKey) {
		assertFiniteCanonicalNumber(rngKey.seed, "RngKey.seed");
		assertFiniteCanonicalNumber(rngKey.tick, "RngKey.tick");
		if (rngKey.phase.length === 0) throw new Error("RngKey.phase must be a non-empty string");
		if (rngKey.key.length === 0) throw new Error("RngKey.key must be a non-empty string");
		return hashToUnitInterval(JSON.stringify([
			rngKey.seed,
			rngKey.tick,
			rngKey.phase,
			rngKey.key
		]));
	}
	/**
	* `cyrb53` (public-domain string hash by bryc) mixed down to a 53-bit unsigned
	* integer, then normalized to `[0, 1)`. Chosen for good avalanche behavior
	* (small input changes flip roughly half the output bits) using only integer
	* arithmetic representable exactly as JS numbers — no external dependency, no
	* platform-specific `Math.random`.
	*/
	function hashToUnitInterval(input) {
		let h1 = 3735928559;
		let h2 = 1103547991;
		for (let i = 0; i < input.length; i++) {
			const ch = input.charCodeAt(i);
			h1 = Math.imul(h1 ^ ch, 2654435761);
			h2 = Math.imul(h2 ^ ch, 1597334677);
		}
		h1 = Math.imul(h1 ^ h1 >>> 16, 2246822507);
		h1 ^= Math.imul(h2 ^ h2 >>> 13, 3266489909);
		h2 = Math.imul(h2 ^ h2 >>> 16, 2246822507);
		h2 ^= Math.imul(h1 ^ h1 >>> 13, 3266489909);
		return (4294967296 * (2097151 & h2) + (h1 >>> 0)) / 9007199254740992;
	}
	// src/game/geography.ts
	var width = 1672;
	var height = 941;
	var clamp$1 = (n) => Math.min(1, Math.max(0, n));
	var lerp = (a, b, t) => a + (b - a) * t;
	var distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
	function field(draw, key, scale) {
		const cols = Math.ceil(width / scale) + 2;
		const data = Float32Array.from({ length: cols * (Math.ceil(height / scale) + 2) }, (_, i) => 2 * draw(key + i) - 1);
		const ease = (t) => t * t * (3 - 2 * t);
		return (x, y) => {
			const u = x / scale, v = y / scale, i = Math.floor(v) * cols + Math.floor(u);
			const t = ease(u % 1);
			return lerp(lerp(data[i], data[i + 1], t), lerp(data[i + cols], data[i + cols + 1], t), ease(v % 1));
		};
	}
	function watershed(draw, east) {
		const a = 6.28 * draw("bend"), b = 6.28 * draw("delta"), c = 6.28 * draw("source");
		const channel = (u) => height * (.5 + .135 * Math.sin(6 * u + a) + .087 * Math.sin(13 * u + b) + .043 * Math.sin(28 * u + c) + .017 * Math.sin(67 * u + b) + .007 * Math.sin(137 * u + a));
		const main = Array.from({ length: 210 }, (_, i) => ({
			x: east ? 8 * i : width - 8 * i,
			y: channel(i / 209)
		}));
		const rivers = [main];
		for (let n = 0; n < 6; n++) {
			const junction = main[Math.floor(33 + 24 * n + 15 * draw("mouth" + n))];
			const edge = n % 2 ? height : 0;
			const angle = 6.28 * draw("meander" + n);
			const reach = 95 + 135 * draw("reach" + n);
			const steps = Math.ceil(distance(junction, {
				x: junction.x + reach,
				y: edge
			}) / 8);
			const branch = Array.from({ length: steps }, (_, i) => {
				const t = 1 - i / steps;
				const bend = Math.sin(t * Math.PI) * (37 * Math.sin(10 * t + angle) + 14 * Math.sin(23 * t + b) + 5 * Math.sin(46 * t + a));
				const x = junction.x + (east ? -1 : 1) * (reach * t + bend);
				return {
					x,
					y: lerp(channel(east ? x / width : 1 - x / width), edge, t)
				};
			});
			rivers.push([...branch, junction]);
		}
		return rivers;
	}
	function landscape$1(draw, east, rivers) {
		const step = 6, cols = Math.ceil(width / step) + 1, rows = Math.ceil(height / step) + 1;
		const water = new Float32Array(cols * rows);
		for (const river of rivers) for (const point of river) {
			const cx = point.x / step, cy = point.y / step;
			for (let j = Math.max(0, Math.ceil(cy - 18)); j <= Math.min(157, cy + 18); j++) for (let i = Math.max(0, Math.ceil(cx - 18)); i <= Math.min(279, cx + 18); i++) {
				const k = j * cols + i;
				water[k] = Math.max(water[k], 1 - Math.sqrt((cx - i) ** 2 + (cy - j) ** 2) / 18);
			}
		}
		const massif = field(draw, "massif", 355), hills = field(draw, "hills", 138);
		const rock = field(draw, "rock", 59), detail = field(draw, "detail", 24);
		const rain = field(draw, "rain", 165), veins = field(draw, "veins", 203);
		const angle = 6.28 * draw("shore");
		const grid = [];
		for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
			const x = step * i, y = step * j, u = east ? x / width : 1 - x / width;
			const v = y / height, bank = water[grid.length];
			const ridge = massif(x, y), hill = hills(x, y), outcrop = rock(x, y), noise = detail(x, y);
			const relief = .08 + .72 * Math.abs(2 * v - 1) + Math.max(0, .35 - 1.65 * u) + .39 * ridge + .24 * hill + .13 * outcrop + .06 * noise;
			const coast = 5 * (.89 - u) + clamp$1(24 * (1 - u)) * (.26 * Math.sin(10 * v + angle) + .23 * hill + .21 * outcrop + .13 * noise);
			const elevation = Math.min(Math.max(coast, 2 * (.82 + .015 * Math.sin(31 * v + angle) - u)), .07 + .93 * clamp$1(relief) * (1 - .86 * bank));
			const forest = clamp$1(.55 + .64 * rain(x, y) + .23 * outcrop + .19 * noise - .53 * bank - 2 * Math.max(0, elevation - .55));
			const fertility = clamp$1(.69 + .44 * bank - .57 * elevation - .31 * forest + .11 * hill);
			const ore = clamp$1(.12 + .72 * elevation + .42 * veins(x, y) + .18 * outcrop);
			grid.push(elevation < 0 ? {
				elevation,
				forest: 0,
				fertility: 0,
				ore: 0
			} : {
				elevation,
				forest,
				fertility,
				ore
			});
		}
		function terrain(x, y) {
			const u = clamp$1(x / width) * width / step, v = clamp$1(y / height) * height / step;
			const i = Math.floor(v) * cols + Math.floor(u);
			function sample(key) {
				return lerp(lerp(grid[i][key], grid[i + 1][key], u % 1), lerp(grid[i + cols][key], grid[i + cols + 1][key], u % 1), v % 1);
			}
			return {
				elevation: sample("elevation"),
				forest: sample("forest"),
				fertility: sample("fertility"),
				ore: sample("ore")
			};
		}
		const shore = Array.from({ length: rows }, (_, j) => {
			let d = Math.floor(width * .78 / step) * step;
			while (d < width && terrain(east ? d : width - d, j * step).elevation >= 0) d += step;
			return d - step;
		});
		for (let j = 1; j < rows; j++) shore[j] = Math.min(shore[j], shore[j - 1] + step);
		for (let j = 156; j >= 0; j--) shore[j] = Math.min(shore[j], shore[j + 1] + step);
		const inland = (x, y) => shore[Math.round(y / step)] - (east ? x : width - x);
		return {
			terrain,
			inland
		};
	}
	var names$1 = {
		grain: [
			["Goldfield", "Златополь"],
			["Millford", "Мельники"],
			["Meadwell", "Луговое"],
			["Ryehill", "Ржаницы"]
		],
		wood: [
			["Pinewood", "Сосновск"],
			["Oakmere", "Дубравино"],
			["Birchwood", "Берёзовка"],
			["Alderwick", "Ольхово"]
		],
		stone: [
			["Highcourt", "Вышеград"],
			["Greycliff", "Утёсово"],
			["Stonegate", "Каменск"],
			["Whitewall", "Белогорье"]
		],
		iron: [
			["Ironfell", "Горн"],
			["Redforge", "Рудница"],
			["Blacktor", "Черногор"],
			["Anvilton", "Кузнецк"]
		],
		copper: [
			["Copperton", "Медянка"],
			["Verdale", "Зелёный Дол"],
			["Brassford", "Медный Яр"],
			["Redrock", "Рыжий Лог"]
		]
	};
	var materials = Object.keys(names$1);
	function settle(draw, { terrain, inland }, rivers) {
		const initial = 4 + Math.floor(draw("count") * 5);
		const count = initial + 3 + Math.floor(draw("frontier") * 2);
		const candidates = [];
		const channels = rivers.flat();
		for (let y = 152; y <= 796; y += 31) for (let x = 145; x <= 1532; x += 31) {
			const land = terrain(x, y);
			if (inland(x, y) < 70 || land.elevation > .61) continue;
			let river = Infinity;
			for (const p of channels) river = Math.min(river, (x - p.x) ** 2 + (y - p.y) ** 2);
			if (river < 576) continue;
			const quality = .27 * land.fertility + .16 * land.forest + .21 * land.ore + .26 * clamp$1(1 - river / 105 ** 2) + .27 * draw("plot" + x + ":" + y);
			candidates.push({
				x,
				y,
				quality,
				spacing: Infinity
			});
		}
		const copper = field(draw, "copper", 330);
		const sites = [];
		for (let k = 0; k < count; k++) {
			let score = -Infinity, best;
			for (const p of candidates) {
				if (p.spacing < 185) continue;
				const value = k === 0 ? p.quality - distance(p, {
					x: width / 2,
					y: height / 2
				}) / 760 : (p.quality + .86) * Math.min(p.spacing, 560);
				if (value > score) {
					best = p;
					score = value;
				}
			}
			if (!best) break;
			for (const p of candidates) p.spacing = Math.min(p.spacing, distance(p, best));
			const { x, y } = best;
			const resources = {
				grain: 0,
				wood: 0,
				stone: 0,
				iron: 0,
				copper: 0
			};
			for (let j = y - 96; j <= y + 96; j += 24) for (let i = x - 96; i <= x + 96; i += 24) {
				const land = terrain(i, j);
				if (land.elevation < 0) continue;
				const vein = .5 + .43 * copper(i, j);
				resources.grain += land.fertility;
				resources.wood += land.forest;
				resources.stone += land.elevation ** 2;
				resources.iron += land.ore * (1 - vein);
				resources.copper += land.ore * vein;
			}
			sites.push({
				x,
				y,
				resources
			});
		}
		for (const key of materials) {
			const yields = sites.map((s) => s.resources[key]);
			const lo = Math.min(...yields), hi = Math.max(...yields);
			for (const site of sites) site.resources[key] = hi === lo ? 1 : Math.round(1e8 * (site.resources[key] - lo) / (hi - lo)) / 1e8;
		}
		const taken = /* @__PURE__ */ new Set();
		return sites.map((site, i) => {
			const options = [...materials].sort((a, b) => site.resources[b] - site.resources[a]).flatMap((key) => [...names$1[key]].filter(([en]) => !taken.has(en)));
			const [en, ru] = options[Math.floor(draw("name" + i) * Math.min(4, options.length))];
			taken.add(en);
			return {
				...site,
				id: "c" + i,
				frontier: i >= initial,
				name: {
					en,
					ru
				},
				population: 78 + Math.floor(draw("population" + i) * 68)
			};
		});
	}
	function connect(towns, { terrain, inland }, draw) {
		const step = 18, cols = Math.floor(width / step);
		const nodes = Array.from({ length: 4784 }, (_, i) => {
			const x = step * (i % cols + .2 + .6 * draw("roadX" + i));
			const y = step * (Math.floor(i / cols) + .2 + .6 * draw("roadY" + i));
			const { elevation, forest } = terrain(x, y);
			return {
				x,
				y,
				cost: inland(x, y) < 36 ? Infinity : 1 + .26 * forest + 15 * Math.max(0, elevation - .35) ** 2
			};
		});
		const index = (p) => Math.floor(p.y / step) * cols + Math.floor(p.x / step);
		const neighbors = [
			-93,
			-92,
			-91,
			-1,
			1,
			91,
			cols,
			93
		];
		function route(from, to) {
			const start = index(from), end = index(to);
			const open = /* @__PURE__ */ new Set([start]);
			const parent = new Int32Array(nodes.length);
			const cost = new Float64Array(nodes.length).fill(Infinity);
			const estimate = new Float64Array(nodes.length);
			cost[start] = 0;
			while (open.size) {
				let i = -1;
				for (const k of open) if (i < 0 || estimate[k] < estimate[i]) i = k;
				if (i === end) break;
				open.delete(i);
				for (const offset of neighbors) {
					const k = i + offset;
					if (!nodes[k] || Math.abs(k % cols - i % cols) > 1) continue;
					const next = cost[i] + distance(nodes[i], nodes[k]) * nodes[k].cost;
					if (next >= cost[k]) continue;
					cost[k] = next;
					estimate[k] = next + distance(nodes[k], nodes[end]);
					parent[k] = i;
					open.add(k);
				}
			}
			if (!Number.isFinite(cost[end])) throw Error("No road to " + to.id);
			const path = [{
				x: to.x,
				y: to.y
			}];
			for (let i = parent[end]; i !== start; i = parent[i]) path.push(nodes[i]);
			path.push({
				x: from.x,
				y: from.y
			});
			path.reverse();
			return path.map((p, i) => i === 0 || i === path.length - 1 ? p : {
				x: (path[i - 1].x + 2 * p.x + path[i + 1].x) / 4,
				y: (path[i - 1].y + 2 * p.y + path[i + 1].y) / 4
			});
		}
		const roads = [];
		for (const a of towns) for (const b of towns) {
			if (a.id >= b.id) continue;
			const frontier = a.frontier || b.frontier;
			if (towns.some((p) => p !== a && p !== b && (frontier || !p.frontier) && (p.x - a.x) * (p.x - b.x) + (p.y - a.y) * (p.y - b.y) <= 0)) continue;
			const points = route(a, b);
			const length = points.reduce((s, p, i) => i ? s + distance(p, points[i - 1]) : 0, 0);
			roads.push({
				from: a.id,
				to: b.id,
				points,
				distance: length
			});
		}
		return roads;
	}
	function generateWorld(seed) {
		const draw = (key) => deriveKeyedRandom({
			seed,
			tick: 0,
			phase: "geography",
			key
		});
		const east = draw("coast") < .5;
		const rivers = watershed(draw, east);
		const land = landscape$1(draw, east, rivers);
		const { terrain } = land;
		const main = rivers[0];
		const mouth = main.findIndex((p) => terrain(p.x, p.y).elevation < 0);
		if (mouth >= 0) main.length = mouth + 1;
		const towns = settle(draw, land, rivers);
		return {
			width,
			height,
			seed,
			rivers,
			towns,
			roads: connect(towns, land, draw),
			terrain
		};
	}
	// src/game/art.ts
	var drawings = {
		dice: "<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"4\"/><path d=\"M8 8h.1M16 8h.1M12 12h.1M8 16h.1M16 16h.1\" stroke-width=\"2.8\"/>",
		down: "<path d=\"m6 9 6 6 6-6\"/>",
		spring: "<path d=\"M12 21v-7C12 8 15 4 22 4c0 6-3 10-10 10ZM12 17C4 17 2 12 2 8c5 0 10 3 10 9Z\"/>",
		summer: "<circle cx=\"12\" cy=\"12\" r=\"5\"/><path d=\"M12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5m13 13L20 20M4 20l1.5-1.5m13-13L20 4\"/>",
		autumn: "<path d=\"M4 21 15 10M6 19C-2 4 14 7 20 2c1 10-1 20-14 17Z\"/>",
		winter: "<path d=\"M12 1v22M3 7l18 10M3 17 21 7M9 3l3 3 3-3M9 21l3-3 3 3M3 11l5-2-1-5M21 13l-5 2 1 5M3 13l5 2-1 5M21 11l-5-2 1-5\"/>",
		layers: "<path d=\"m2 8 10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5\"/>",
		people: "<circle cx=\"9\" cy=\"8\" r=\"3.7\"/><path d=\"M2 20v-1a6 6 0 0 1 6-5h2a6 6 0 0 1 6 5v1M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 4 5v1\"/>",
		food: "<path d=\"M3 16C-1 8 11 2 17 5q6 2 5 9c-1 5-15 7-19 2ZM6 8l2 3m2-5 2 3m2-4 2 3M5 16q9 1 14-3\"/>",
		iron: "<path d=\"m2 15 10-9 7 1 3 5-10 8-10-1Zm0 0 8 1 9-9m-9 9 2 4M2 15v4\"/>",
		copper: "<path d=\"M3 10 12 3l8 3 2 9-7 6-9-2zM3 10l9 1 8-5m-8 5 3 10m-3-10V3M6 19l6-8\"/>",
		stone: "<path d=\"M2 17 6 9l8-5 6 4 2 10-7 2-6-2zM6 9l7 3 7-4M9 18l4-6 2 8\"/>",
		cloth: "<path d=\"M4 13V6a3 3 0 0 1 3-3h12l2 4v13H7a3 3 0 0 1-3-6h14a3 3 0 1 1-3 3h3M8 3v11m3-11v11m6-11v11\"/>",
		grain: "<path d=\"M3 21 18 6m-4 4c-4-1-4-5-3-7 4 2 4 4 3 7Zm0 0c1 4 5 4 7 3-2-4-4-4-7-3ZM9 15c-4-1-4-5-3-7 4 2 4 4 3 7Zm0 0c1 4 5 4 7 3-2-4-4-4-7-3ZM16 8c0-4 2-5 5-6 0 4-2 6-5 6Z\"/>",
		wood: "<path d=\"m8 2-5 8h2l-4 7h14l-4-7h2zM8 17v5m8-16 4 6h-2l4 6h-5m0 0v4\"/>",
		tools: "<path d=\"m3 17 10-10 4 4L7 21zM9 5l3-3 9 9-3 3zM14 17l4 4 3-3-4-4M7 10 3 6l-1-4 4 1 4 4\"/>",
		play: "<path d=\"M6 4v16l14-8z\" fill=\"currentColor\"/>",
		pause: "<path d=\"M8 5v14m8-14v14\" stroke-width=\"3.6\" stroke-linecap=\"butt\"/>",
		step: "<path d=\"M4 5v14l11-7z\" fill=\"currentColor\"/><path d=\"M19 5v14\" stroke-width=\"2\"/>",
		back: "<path d=\"M20 5v14L9 12z\" fill=\"currentColor\"/><path d=\"M5 5v14\" stroke-width=\"2\"/>",
		rewind: "<path d=\"M4 11a8 8 0 1 0 2-4l-2 3m0-6v6h6\"/>",
		plus: "<path d=\"M4 12h16M12 4v16\"/>",
		minus: "<path d=\"M4 12h16\"/>",
		center: "<path d=\"M3 9V4h5m8 0h5v5M3 15v5h5m13-5v5h-5\"/><circle cx=\"12\" cy=\"12\" r=\"3\"/>",
		arrow: "<path d=\"M3 12h17m-6-6 6 6-6 6\"/>",
		research: "<path d=\"M9 3h6m-5 0v7L4 19q-1 2 2 2h12q3 0 2-2l-6-9V3M7 15h10\"/>",
		info: "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 11v5m0-9v.4\" stroke-width=\"2.3\"/>",
		close: "<path d=\"m5 5 14 14m0-14L5 19\"/>"
	};
	function icon(name) {
		return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${drawings[name]}</svg>`;
	}
	function control(glyph, label, id = glyph) {
		return `<button id="${id}" aria-label="${label}" title="${label}">${icon(glyph)}</button>`;
	}
	// src/game/chronicle.ts
	var chronicleIcon = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
  <path d="M12 6C8 3 5 4 2 4v15c3-1 6-1 10 1 4-2 7-2 10-1V4c-3 0-6-1-10 2v14M5 8l4 1m-4 3 4 1m6-4 4-1m-4 5 4-1"/></svg>`;
	var signs = {
		founding: "M5 21V3l14 3-14 5M3 21h7",
		return: "M4 13l8-8 8 8v7H4Zm6 7v-6h4v6M7 6V3",
		abandonment: "M3 21v-9l5 2 1-10 5 2 1 9 6-3v9H3Zm8 0v-4h3v4",
		road: "M4 21l5-18m6 0 5 18m-8-16v3m0 4v2m0 4v3",
		disuse: "M4 21l2-7m1-5 2-6m6 0 2 6m1 5 2 7M3 11h18",
		growth: "M4 16l6-6 4 4 7-8m-7 0h7v7",
		decline: "M4 7l6 6 4-4 7 8m-7 0h7v-7"
	};
	function sign(kind) {
		return kind === "migration" ? icon("people") : `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${signs[kind]}"/></svg>`;
	}
	function describe(e, names, ru) {
		const a = names[e.from], b = names[e.to], n = e.people;
		const route = `${a} → ${b}`;
		const pair = `${a} — ${b}`;
		const title = ru ? {
			founding: `Новое поселение · ${b}`,
			return: `Снова заселено · ${b}`,
			migration: `${route} · ${n} чел.`,
			abandonment: `Заброшено · ${a}`,
			road: `Открыта дорога · ${pair}`,
			disuse: `Закрыта дорога · ${pair}`,
			growth: `${a} · расширение`,
			decline: `${a} · упадок`
		} : {
			founding: `${b} founded`,
			return: `${b} resettled`,
			migration: `${route} · ${n} moved`,
			abandonment: `The last residents left ${a}`,
			road: `Road opened · ${pair}`,
			disuse: `Road closed · ${pair}`,
			growth: `${a} expanded`,
			decline: `${a} declined`
		};
		const prospects = ru ? "Достаток, инфраструктура и плотность населения" : "Prosperity, infrastructure and crowding";
		const causes = ru ? {
			land: "Свободные земли",
			jobs: prospects,
			supply: "Снабжение",
			trade: "Торговля",
			upkeep: "Содержание",
			resources: "Ресурсы"
		} : {
			land: "Open land",
			jobs: prospects,
			supply: "Supply",
			trade: "Trade",
			upkeep: "Upkeep",
			resources: "Resources"
		};
		const detail = e.kind === "founding" || e.kind === "return" || e.kind === "abandonment" ? `${a} → ${b} · ${n} ${ru ? "чел." : "migrants"} · ` : "";
		const cause = e.kind === "migration" ? prospects : e.decision?.trigger === "population" ? ru ? "Меньше 12 жителей" : "Fewer than 12 residents" : e.decision?.trigger === "distress" ? ru ? "Затяжной упадок" : "Prolonged decline" : causes[e.reason];
		return {
			title: title[e.kind],
			detail: detail + cause,
			glyph: sign(e.kind)
		};
	}
	function totals(frame) {
		const towns = Object.values(frame.settlements);
		return [
			towns.reduce((sum, s) => sum + s.population, 0),
			towns.filter((s) => s.state === "active").length,
			frame.roadCapacity.filter((n) => n > 0).length
		];
	}
	function bulletin(frames, index, names, ru) {
		const [people, towns, roads] = totals(frames[index]);
		let title = ru ? `Поселений ${towns} · Дорог ${roads} · Жителей ${people}` : `${towns} towns · ${roads} roads · ${people} residents`;
		for (let i = index; i >= 0; i--) {
			const frame = frames[i];
			if (!frame.events.length) continue;
			const event = frame.events.find((e) => [
				"founding",
				"return",
				"abandonment"
			].includes(e.kind)) ?? frame.events[0];
			title = `${ru ? "Ход" : "Turn"} ${frame.turn} · ${describe(event, names, ru).title}`;
			break;
		}
		return `${chronicleIcon}<strong>${ru ? "Летопись" : "Chronicle"}</strong><span>${title}</span>${icon("arrow")}`;
	}
	function trace(data) {
		const lo = Math.min(...data), hi = Math.max(...data);
		return `<svg viewBox="0 0 100 26" preserveAspectRatio="none" aria-hidden="true">
    <polyline points="${data.map((v, i) => [data.length === 1 ? 50 : i / (data.length - 1) * 100, hi === lo ? 13 : 24 - (v - lo) / (hi - lo) * 22].map((n) => n.toFixed(2)).join(",")).join(" ")}" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
	}
	function chronicle(frames, index, names, ru) {
		const past = frames.slice(0, index + 1);
		const rows = past.map(totals);
		const overview = (ru ? [
			"Жители",
			"Поселения",
			"Дороги"
		] : [
			"Residents",
			"Towns",
			"Roads"
		]).map((name, i) => {
			const data = rows.map((r) => r[i]);
			return `<div><span>${name}</span><b>${data.at(-1)}</b>${trace(data)}</div>`;
		}).join("");
		const items = past.reverse().flatMap((frame) => frame.events.map((e) => {
			const { title, detail, glyph } = describe(e, names, ru);
			const target = e.kind === "abandonment" ? e.from : e.to;
			const layer = e.kind === "road" || e.kind === "disuse" ? "infrastructure" : "migration";
			return `<button data-jump="${frame.turn}" data-focus="${target}" data-layer="${layer}" data-event="${e.kind}">
      <time>${ru ? "Ход" : "Turn"} ${frame.turn}</time>${glyph}
      <span><b>${title}</b><small>${detail}</small></span>${icon("arrow")}</button>`;
		}));
		return `<h2 id="modal-title">${chronicleIcon}${ru ? "Летопись мира" : "World chronicle"}</h2>
    <div class="summary">${overview}</div>
    <p>${ru ? "Выберите событие, чтобы увидеть его на карте." : "Select an event to see it on the map."}
    ${ru ? "Ходы" : "Turns"} ${frames[0].turn}–${frames[index].turn}</p>
    <div id="entries">${items.join("") || `<p>${ru ? "Первые поселения основаны. Здесь появятся переселения, новые дороги и перемены в городах." : "The first towns are settled. Migrations, roads and changes in the towns will appear here."}</p>`}</div>`;
	}
	// src/game/platform/relationships.ts
	function relationships(graph, node) {
		const ids = new Set(graph.nodes);
		if (ids.size !== graph.nodes.length || !ids.has(node) || graph.edges.some((edge) => !ids.has(edge.from) || !ids.has(edge.to))) throw Error("Invalid stored graph/node");
		return {
			incoming: graph.edges.filter((edge) => edge.to === node).map((edge) => edge.from),
			outgoing: graph.edges.filter((edge) => edge.from === node).map((edge) => edge.to)
		};
	}
	// src/game/terrain.ts
	var clamp = (x) => Math.max(0, Math.min(1, x));
	var mix = (a, b, t) => a + (b - a) * t;
	function ink$1(seed) {
		let state = seed ^ 332761506;
		return () => {
			state = Math.imul(1664525, state) + 1013904223 | 0;
			return (state >>> 0) / 4294967296;
		};
	}
	function paper(w, h) {
		const layer = document.createElement("canvas");
		layer.width = w;
		layer.height = h;
		return layer.getContext("2d");
	}
	function line$1(c, color, width) {
		c.strokeStyle = color;
		c.lineWidth = width;
		c.stroke();
	}
	function fill(c, color) {
		c.fillStyle = color;
		c.fill();
	}
	function stroke(c, points) {
		c.beginPath();
		for (const p of points) c.lineTo(p.x, p.y);
	}
	function noiseField(random) {
		const size = 256;
		const table = Float32Array.from({ length: size * size }, () => random() - .5);
		const at = (x, y) => table[(x & 255) + ((y & 255) << 8)];
		return (x, y) => {
			const i = Math.floor(x), j = Math.floor(y);
			return mix(mix(at(i, j), at(i + 1, j), x - i), mix(at(i, j + 1), at(i + 1, j + 1), x - i), y - j);
		};
	}
	function landscape(c, world, noise, random) {
		const { width, height, terrain } = world;
		const wash = paper(width, height);
		const image = wash.createImageData(width, height);
		const data = image.data;
		const pixels = new Uint32Array(data.buffer);
		const sea = wash.createImageData(width, height);
		const water = new Uint32Array(sea.data.buffer);
		const mouth = world.rivers[0].at(-1);
		const spacing = 6;
		const fibres = Float32Array.from({ length: 65536 }, (_, k) => noise(k % 256 / 6, (k >> 8) / 2));
		const grid = Array.from({ length: Math.ceil(height / spacing) + 1 }, (_, j) => Array.from({ length: Math.ceil(width / spacing) + 1 }, (_, i) => terrain(Math.min(width, i * spacing), Math.min(height, j * spacing))));
		const siteAt = (x, y) => grid[Math.round(y / spacing)][Math.round(x / spacing)];
		for (let y = 0, k = 0; y < height; y++) {
			const row = Math.floor(y / spacing);
			const top = grid[row], bottom = grid[row + 1];
			const fy = y % spacing / spacing;
			for (let i = 0; i < top.length - 1; i++) {
				const a = top[i], b = top[i + 1], d = bottom[i], e = bottom[i + 1];
				const tone = noise(i * spacing / 32, y / 21), nextTone = noise((i + 1) * spacing / 32, y / 21);
				const z = mix(a.elevation, d.elevation, fy);
				const dx = (mix(b.elevation, e.elevation, fy) - z) / spacing;
				const left = mix(a.forest, d.forest, fy), right = mix(b.forest, e.forest, fy);
				const lo = mix(a.fertility, d.fertility, fy), hi = mix(b.fertility, e.fertility, fy);
				for (let j = 0, x = i * spacing; j < spacing && x < width; j++, x++, k += 4) {
					const fx = j / spacing;
					const dy = mix(d.elevation - a.elevation, e.elevation - b.elevation, fx) / spacing;
					const slope = 55e-5 + Math.abs(dx) + Math.abs(dy);
					const cloud = mix(tone, nextTone, fx), fibre = fibres[(x & 255) + ((y & 255) << 8)];
					const h = z + dx * j + slope * (cloud * 8 + fibre * 2.4);
					const coast = h / slope;
					const grain = 17 * (random() - .5) + 16 * fibre + 13 * cloud;
					let r, g, blue;
					if (h < 0) {
						const surf = Math.exp(coast / 29);
						const glaze = grain * .54 + 13 * noise(x / 129, y / 68) + surf * 24;
						const ripple = Math.abs(coast + 4) < .75 || Math.abs(coast + 10) < .45;
						const tint = (x - mouth.x) ** 2 + (y - mouth.y) ** 2 < 576 ? grain * .56 + 9 : glaze + (ripple ? 16 : 0) - (coast > -1.15 ? 60 : 0);
						r = 139 + tint;
						g = 180 + tint;
						blue = 193 + tint;
					} else {
						const wood = clamp(mix(left, right, fx) + cloud * .2);
						const hill = clamp((h - .32) * 2.5);
						const fields = clamp(mix(lo, hi, fx));
						const light = 68 * (clamp(.5 + (dx + dy) * 64) - .5);
						const inked = h % .044 < slope * .65 && fibre > -.17;
						const tint = grain + light * (.54 + hill * .46) - (inked ? 28 : 0);
						r = 240 - wood * 80 - hill * 33 + fields * 5 + tint;
						g = 224 - wood * 52 - hill * 27 + fields * 4 + tint;
						blue = 189 - wood * 68 - hill * 17 - fields * 10 + tint;
						if (coast < 5) {
							r = 234 + grain;
							g = 213 + grain;
							blue = 174 + grain;
						}
					}
					data[k] = r;
					data[k + 1] = g;
					data[k + 2] = blue;
					data[k + 3] = 255;
					if (h < 0) water[k >> 2] = pixels[k >> 2];
				}
			}
		}
		wash.putImageData(image, 0, 0);
		c.drawImage(wash.canvas, 0, 0);
		wash.putImageData(sea, 0, 0);
		for (const color of ["#405e6677", "#fffde68f"]) {
			wash.beginPath();
			for (let i = 0; i < 11400; i++) {
				const x = random() * width, y = random() * height;
				if (siteAt(x, y).elevation > -.027) continue;
				wash.moveTo(x, y);
				wash.lineTo(x + 2 + random() * 11, y + random() - .5);
			}
			line$1(wash, color, .8);
		}
		return {
			shore: wash.canvas,
			siteAt
		};
	}
	function fields(c, world, random, noise) {
		const { width, height, terrain } = world;
		const patch = (x, y) => ({
			x: x + 47 * noise(x / 105, y / 90) + 17 * noise(x / 41, y / 41),
			y: y + 34 * noise(x / 110 + 45, y / 76) + 14 * noise(x / 41 + 13, y / 31)
		});
		const colors = [
			"#edcf83",
			"#d9c386",
			"#f7e9bc",
			"#bdc480",
			"#eedfa9"
		];
		const between = (a, b, t) => ({
			x: mix(a.x, b.x, t),
			y: mix(a.y, b.y, t)
		});
		for (let y = -40; y < height; y += 39) for (let x = -60; x < width; x += 62) {
			const site = terrain(x + 31, y + 20);
			if (site.elevation < .04 || site.elevation > .58 || site.forest > .52 || site.fertility < .43 + random() * .28) continue;
			const plot = [
				patch(x, y),
				patch(x + 62, y),
				patch(x + 62, y + 39),
				patch(x, y + 39)
			];
			c.globalAlpha = .61;
			stroke(c, plot);
			c.closePath();
			fill(c, colors[Math.floor(random() * colors.length)]);
			line$1(c, "#695a3b", .8);
			if (random() < .5) plot.push(plot.shift());
			c.beginPath();
			const rows = 8 + Math.floor(random() * 10);
			for (let i = 1; i < rows; i++) {
				const a = between(plot[0], plot[1], i / rows);
				const b = between(plot[3], plot[2], i / rows);
				c.moveTo(a.x, a.y);
				c.lineTo(b.x, b.y);
			}
			line$1(c, "#95733b", .7);
			c.globalAlpha = 1;
		}
	}
	function ridge(random, a, b, depth) {
		if (!depth) return [a];
		const r = (random() - .5) * .32;
		const m = {
			x: (a.x + b.x) / 2 + r * (a.y - b.y),
			y: (a.y + b.y) / 2 + r * (b.x - a.x)
		};
		return [...ridge(random, a, m, depth - 1), ...ridge(random, m, b, depth - 1)];
	}
	function mountain(c, random, x, y, size) {
		const peak = {
			x,
			y: y - size
		};
		const toe = {
			x: x + size * (random() - .38),
			y
		};
		const seam = ridge(random, peak, toe, 4);
		const snow = clamp((size - 28) / 50);
		for (const side of [-1, 1]) {
			const foot = {
				x: x + side * size * (1.1 + random()),
				y: y - size * random() * .23
			};
			const rim = ridge(random, peak, foot, 5);
			const light = side === -1;
			const color = c.createLinearGradient(x, peak.y, x, y);
			const rock = light ? "#d6cbb0" : "#8a7f74";
			color.addColorStop(0, snow > 0 ? light ? "#fff9ec" : "#d3d0c8" : rock);
			color.addColorStop(.15 + snow * .55, rock);
			color.addColorStop(1, "#c8b48700");
			stroke(c, [
				...rim,
				foot,
				toe,
				...seam.slice().reverse()
			]);
			c.fillStyle = color;
			c.fill();
			c.beginPath();
			for (let j = 1; j < rim.length; j++) {
				const r = rim[j];
				const base = seam[Math.floor(j / 2)];
				const length = .32 + random() * .68;
				const striation = ridge(random, r, {
					x: mix(r.x, base.x + (foot.x - toe.x) * j / 43, length) + side * size * .14,
					y: mix(r.y, y, length)
				}, 3);
				c.moveTo(r.x, r.y);
				for (const p of striation) c.lineTo(p.x, p.y);
			}
			line$1(c, light ? "#76655485" : "#493f38a8", light ? .62 : .86);
			stroke(c, rim);
			line$1(c, "#534739b0", 1.12);
		}
		stroke(c, seam);
		line$1(c, "#4c4136ac", 1);
	}
	function tree(c, x, random, pine, autumn) {
		c.save();
		c.translate(x, 0);
		c.scale(2, 2);
		c.translate(10, 25);
		c.beginPath();
		c.ellipse(2, 0, 7, 2.3, .18, 0, 2 * Math.PI);
		fill(c, "#57483163");
		c.beginPath();
		c.moveTo(0, .6);
		c.lineTo(0, -6);
		line$1(c, "#463826", 1.8);
		c.beginPath();
		if (pine) {
			for (const side of [-1, 1]) for (let i = 0; i <= 5; i++) {
				const n = side < 0 ? i : 5 - i;
				const w = 1 + n * .95 + random() * 1.8;
				const y = -21 + n * 3.75;
				c.lineTo(side * w, y);
				c.lineTo(side * (w - 2.5), y + (side < 0 ? -.7 : -2));
			}
			c.lineTo(0, -24);
		} else for (let i = 0; i < 29; i++) {
			const t = i * Math.PI * 2 / 29;
			const r = 5.7 + random() * 2.1;
			c.lineTo(Math.cos(t) * r, -11 + Math.sin(t) * r * 1.35);
		}
		c.closePath();
		const color = c.createLinearGradient(-6, -18, 5, -4);
		color.addColorStop(0, autumn ? "#ffdd72" : pine ? "#acb674" : "#c8ca78");
		color.addColorStop(.52, autumn ? "#cd873a" : pine ? "#5d693b" : "#859450");
		color.addColorStop(1, autumn ? "#946231" : "#39492e");
		c.fillStyle = color;
		c.fill();
		line$1(c, "#3b3729", .93);
		c.clip();
		c.beginPath();
		for (let i = 0; i < 22; i++) {
			const x = random() * 12 - 6, y = random() * 16 - 21;
			c.moveTo(x, y);
			c.lineTo(x + Math.sign(x) * 2, y + random() * 4);
		}
		line$1(c, "#352c2488", .82);
		c.restore();
	}
	function waterways(c, rivers, random, noise) {
		const channels = rivers.map((river, n) => river.map(({ x, y }, i) => {
			const prev = river[Math.max(0, i - 1)], next = river[Math.min(i + 1, river.length - 1)];
			const length = Math.hypot(next.x - prev.x, next.y - prev.y) || 1;
			const t = i / (river.length - 1);
			const flare = n ? 0 : 13 * Math.max(0, 1 - (river.length - 1 - i) / 5) ** 2;
			return {
				x,
				y,
				radius: (n ? 1 + t * 2.7 : 2 + t * 7) * (1 + noise(x / 32, y / 32) * .65) + flare,
				nx: (next.y - prev.y) / length,
				ny: (prev.x - next.x) / length
			};
		}));
		const water = new Path2D();
		channels.forEach((points, n) => {
			const start = points[0], end = points.at(-1);
			const path = new Path2D();
			for (const side of [-1, 1]) for (const p of side < 0 ? points : points.slice().reverse()) path.lineTo(p.x + p.nx * p.radius * side, p.y + p.ny * p.radius * side);
			path.closePath();
			water.addPath(path);
			const direction = Math.sign(start.x - end.x);
			for (const [width, color] of [
				[8, "#a8915d75"],
				[5, "#ecd5a0"],
				[2.7, "#655c46"]
			]) {
				if (n) c.strokeStyle = color;
				else {
					const fade = c.createLinearGradient(end.x + direction * 22, end.y, end.x, end.y);
					fade.addColorStop(0, color);
					fade.addColorStop(1, "transparent");
					c.strokeStyle = fade;
				}
				c.lineWidth = width;
				c.stroke(path);
			}
		});
		c.fillStyle = "#98bfcd";
		c.fill(water);
		for (const channel of channels) {
			c.beginPath();
			for (const p of channel) for (let i = 0; i < 7; i++) {
				const pos = (random() * 2 - 1) * p.radius * .85;
				const x = p.x + p.nx * pos, y = p.y + p.ny * pos;
				c.moveTo(x, y);
				c.lineTo(x - p.ny * (2 + random() * 5), y + p.nx * (2 + random() * 5));
			}
			line$1(c, "#efeed472", .7);
		}
		return water;
	}
	function roadPainter(canvas, background, world, water) {
		const c = canvas.getContext("2d", { alpha: false });
		c.scale(canvas.width / world.width, canvas.height / world.height);
		c.lineCap = c.lineJoin = "round";
		const paths = world.roads.map((road) => {
			const path = new Path2D();
			for (const p of road.points) path.lineTo(p.x, p.y);
			return path;
		});
		let previous;
		return (capacity) => {
			const widths = capacity.map((value) => value > 0 ? 2 + Math.round(Math.min(32, value) * .75) / 4 : 0);
			const key = widths.join(",");
			if (previous === key) return;
			previous = key;
			c.drawImage(background, 0, 0, world.width, world.height);
			const coat = (offset, color, dash = []) => {
				c.strokeStyle = color;
				c.setLineDash(dash);
				paths.forEach((path, i) => {
					const width = widths[i];
					if (width <= 0 || width + offset <= 0) return;
					c.lineWidth = width + offset;
					c.stroke(path);
				});
			};
			coat(3.5, "#fff3c897");
			coat(0, "#684628");
			coat(-1.6, "#d99958");
			coat(-3.2, "#f9d99d");
			c.save();
			c.clip(water);
			c.lineCap = "butt";
			coat(2.4, "#392f23");
			coat(0, "#8e6446");
			coat(0, "#e8c599", [2.5, .85]);
			c.restore();
		};
	}
	function paintTerrain(canvas, world) {
		const { seed, width, height, rivers, terrain } = world;
		const towns = world.towns.filter((t) => !t.frontier);
		const scale = Math.min(1.5, Math.max(1, canvas.clientWidth * devicePixelRatio / width));
		canvas.width = Math.round(width * scale);
		canvas.height = Math.round(height * scale);
		const c = paper(canvas.width, canvas.height);
		c.scale(canvas.width / width, canvas.height / height);
		c.lineCap = c.lineJoin = "round";
		const random = ink$1(seed);
		const noise = noiseField(random);
		const { shore, siteAt } = landscape(c, world, noise, random);
		fields(c, world, random, noise);
		const columns = Math.ceil(width / 4);
		const index = (x, y) => Math.floor(x / 4) + Math.floor(y / 4) * columns;
		const mask = new Uint8Array(columns * Math.ceil(height / 4));
		function reserve(x, y, radius, level) {
			for (let py = Math.max(y - radius, 0); py < Math.min(y + radius, height); py += 4) for (let px = Math.max(x - radius, 0); px < Math.min(x + radius, width); px += 4) {
				if ((px - x) ** 2 + (py - y) ** 2 > radius ** 2) continue;
				const k = index(px, py);
				mask[k] = Math.max(mask[k], level);
			}
		}
		const bank = 1, clear = 2;
		for (const { x, y } of towns) reserve(x, y, 35, clear);
		rivers.forEach((river, i) => river.forEach(({ x, y }) => {
			reserve(x, y, i ? 19 : 27, bank);
			reserve(x, y, i ? 7 : 12, clear);
		}));
		const peaks = [];
		for (let y = 0; y < height; y += 37) for (let x = 0; x < width; x += 43) {
			const px = x + random() * 42, py = y + random() * 36;
			if (px >= width || py >= height || mask[index(px, py)]) continue;
			const h = terrain(px, py).elevation;
			if (h < .53 + random() * .16 || towns.some((t) => Math.hypot(t.x - px, t.y - py) < 70)) continue;
			const size = (18 + (h - .53) * 106) * (.7 + .55 * random());
			peaks.push({
				x: px,
				y: py + size * .48,
				size
			});
		}
		peaks.sort((a, b) => a.y - b.y);
		for (const p of peaks) mountain(c, random, p.x, p.y, p.size);
		const water = waterways(c, rivers, random, noise);
		c.drawImage(shore, 0, 0);
		const trees = paper(1056, 58);
		for (let i = 0; i < 24; i++) tree(trees, i * 44, random, i < 8, i >= 16);
		for (let y = 0; y < height; y += 5.5) for (let x = 0; x < width; x += 6.5) {
			const px = x + random() * 6.5, py = y + random() * 5.5;
			const zone = mask[index(px, py)];
			if (px >= width || py >= height || zone === clear) continue;
			const { forest, elevation } = siteAt(px, py);
			if (elevation < .012 || elevation > .62) continue;
			const waterside = zone === bank || elevation < .045;
			if (forest + noise(px / 55, py / 38) * .74 + noise(px / 15, py / 12) * .26 + (waterside ? .46 : 0) < .33 + random() * .46) continue;
			const pine = !waterside && random() < forest * 1.25;
			const stamp = (pine ? 0 : random() < .24 ? 16 : 8) + Math.floor(random() * 8);
			const size = (.3 + random() * .32) * (pine ? 1.3 : 1);
			c.drawImage(trees.canvas, stamp * 44, 0, 44, 58, px - 10 * size, py - 25 * size, size * 22, size * 29);
		}
		return roadPainter(canvas, c.canvas, world, water);
	}
	// src/game/illuminations.ts
	function plate(town, seed) {
		let key = seed;
		for (const c of town.id) key = Math.imul(key ^ c.charCodeAt(0), 16777619);
		return () => {
			key = Math.imul(1664525, key) + 1013904223 >>> 0;
			return key / 4294967296;
		};
	}
	var repeat = (count, draw) => Array.from({ length: count }, (_, i) => draw(i)).join("");
	var path = (fill, d) => `<path fill="${fill}" d="${d}"/>`;
	var ink = "#202835";
	var gilt = "#f4cc7c";
	var ivory = "#fff1bd";
	var enamels = [
		["#9c3836", "#682331"],
		["#205174", "#163152"],
		["#276252", "#143f40"],
		["#764367", "#48233e"],
		["#237385", "#184456"],
		["#b45233", "#7d2c28"]
	];
	var charges = [
		"M13 21h4v4h3v-4h4v7h2V17h4v11h2v-7h4v4h3v-4h4v9l-3 3v11H16V33l-3-3ZM24 44v-6a4 4 0 0 1 8 0v6ZM19 30v5h2v-5Zm16 0v5h2v-5Z",
		"M24 28Q10 25 13 14l3 7 3 1-1-8 4 9 4 3h4l4-3 4-9-1 8 3-1 3-7Q46 25 32 28l-1 2 9-2-6 7-3 11-3 2-3-2-3-11-6-7 9 2ZM23 33l3 4v-3Zm10 0-3 4v-3Z",
		"M28 13l3 11 8-5-5 9 11 3-11 3 5 9-8-5-3 11-3-11-8 5 5-9-11-3 11-3-5-9 8 5ZM28 26l-4 5 4 5 4-5Z",
		"M28 15a9 9 0 0 1 2 17.8V36h7v4h-3v2h3v4H26V32.8A9 9 0 0 1 28 15Zm0 4-5 5 5 5 5-5Z",
		"M14 20l5-5 12 12-5 5-3-3-5 5-4-4 5-5ZM26 32l3-3 13 12-4 4ZM14 41l22-22-5-2q9-2 14 9l-5-4-22 23Z",
		"M27 48v-5Q17 41 16 33q8 2 11 7v-5q-9-2-11-10 9 2 11 7v-5q-7-2-8-9 6 1 8 6-4-5 1-12 5 7 1 12 2-5 8-6-1 7-8 9v5q2-5 11-7-2 8-11 10v5q3-5 11-7-1 8-11 10v5Z"
	];
	function arms(town, seed) {
		const index = Number.parseInt(town.id.slice(1), 10) || 0;
		const slot = ((seed >>> 0) + index * 13) % (enamels.length * charges.length);
		return {
			colors: enamels[slot % enamels.length],
			charge: charges[Math.floor(slot / enamels.length)]
		};
	}
	function heraldry(town, seed) {
		const draw = plate(town, seed);
		const { colors, charge } = arms(town, seed);
		const shield = "M28 2Q17 8 3 6v20q0 26 25 38 25-12 25-38V6Q39 8 28 2Z";
		return `<svg class="heraldry" viewBox="0 0 56 66" aria-hidden="true">
    <path d="${shield}" fill="#b78141" stroke="#291f1b" stroke-width="2.8"/>
    <path d="${shield}" fill="none" stroke="#f8d491" stroke-width="1.2"/>
    <path d="M28 6Q17 11 7 10v16q0 22 21 33 21-11 21-33V10Q39 11 28 6Z" fill="${colors[0]}" stroke="#553520" stroke-width="2"/>
    ${path(colors[1], draw() < .5 ? "M28 7v26H8q4 16 20 25V33h19q1-5 1-22-9 1-20-4Z" : "M8 11v16l26 27q9-7 12-17L22 9Q13 11 8 11Z")}
    <g fill-rule="evenodd">
      <path d="${charge}" fill="#301f1e" transform="translate(0 1.4)"/>
      <path d="${charge}" fill="${gilt}" stroke="${ivory}" stroke-width=".5"/>
    </g>
    <path d="M10 13q10 0 18-4l8 3-24 26Q9 31 10 13Z" fill="#fff" opacity=".1"/>
    ${path(ivory, "M3 9l1.5 11L6 9l11-2L6 7 4 2v5L0 8Zm46 24 2 5 5 .5-5 1-2 5-.5-5-5-1 5-.5Z")}
  </svg>`;
	}
	function grove(draw, color, x, y, width, rise, height, count) {
		return path(color, repeat(count, (i) => {
			const h = Math.max(4, Math.round(height * (.33 + draw() * .67)));
			const a = Math.max(1, Math.round(h / 6));
			return `M${Math.round(x + width * i / count)} ${Math.round(y - rise * i / count) - h}l${a} ${a * 3}h-${a}l${a * 2} ${h - a * 3}h-${a * 4}l${a * 2} -${h - a * 3}h-${a}Z`;
		}));
	}
	function houses(draw, x, y, width, count) {
		let plaster = "", walls = "", tiles = "", eaves = "", light = "";
		for (let i = 0; i < count; i++) {
			const u = Math.round(x + i * width / count), v = Math.round(y - draw() * 7);
			const w = 5 + Math.round(draw() * 4);
			plaster += `M${u} ${v}l3-5 4 5v8h-7Z`;
			walls += `M${u + 7} ${v}h${w}v8h-${w}Z`;
			tiles += `M${u + 3} ${v - 5}h${w}l4 5h-${w}Z`;
			eaves += `M${u - 1} ${v}l4-6 5 6-5-4ZM${u + 2} ${v}h2v2h-2Z`;
			light += `M${u + 9} ${v + 2}h1v2h-1Z`;
		}
		return path("#f8ce91", plaster) + path("#765054", walls) + path("#b45137", tiles) + path("#4c3942", eaves) + path("#ffdb84", light);
	}
	function belfry(x, y, height, color) {
		return `<g transform="translate(${x} ${y})">
    ${path("#524053", `M-5 0H6v${height}H-5Z`)}
    ${path("#eaba7d", `M-5 0H0v${height}H-5Z`)}
    ${path("#983b2d", "M-7 0-3-6 0-19 4-6 8 0Z")}
    ${path("#412e3c", "M0-19 4-6 8 0H1ZM-7 0H8v2H-7ZM-4 5q1-4 2 0v4h-2ZM-4 14h2v5h-2Z")}
    ${path(color, "M0-17v-6q4 2 10 1l-4 3 4 2q-6 1-9-1v1Z")}
    ${path(gilt, "M-6 10H7v1H-6ZM1 5q1-4 2 0v4H1ZM-1-23l1-3 1 3Z")}
  </g>`;
	}
	function keep(x, color) {
		return `<g transform="translate(${x} 37)">
    ${path("#6b4446", "M-9 37V7l-2-2v-6h5v4h4v-4h5v4h4v-4h5v6l-2 2v30Z")}
    ${path("#eaba7d", "M-11-1h5v4h4v-4h2v38h-9V7l-2-2Z")}
    ${path(ink, "M-11 5h23v2h-23ZM-7 11q2-4 3 0v5h-3ZM2 11q2-4 3 0v5H2Zm-9 10h3v7h-3ZM0 0v-17h1V0Z")}
    ${path(color, "M1-17q5-2 8 0t9 0l-4 3 5 4q-5 2-9 0t-9 0Z")}
  </g>`;
	}
	function ruins$1() {
		return path("#57474a", "M277 79V61l5 4 6-2 4 8h7V46l5 5 3-11 4 5 4-2v15l5 9v12h-7V68a5 5 0 0 0-10 0v11Zm49 2V60l4 2 4-7 6 7v12h7l4-4 6 2v9Z") + path("#bf8e67", "M299 78V46l5 5-1 8-3 7v12Zm8-38 4 5-3 2ZM326 60l4 2v16h-4Zm-49 1 5 4-2 11h-3Z") + path(ink, "M306 52q2-6 4 0v6h-4Zm27 14 2-5 2 5v4h-4ZM268 83l18-9 8 3 8-6 9 7 5-4 50 9Z");
	}
	function camp$1() {
		return repeat(3, (i) => `<g transform="translate(${267 + i * 29} ${75 + i % 2 * 4})">
    ${path("#75463c", "M-11 1 0-15h14L25 1Z")}
    ${path("#ffe5a7", "M-11 1 0-15 11 1ZM0-15h14l3 4H4Z")}
    ${path("#483845", "M-4 1 0-11 4 1Z")}
  </g>`) + path("#8d382a", "M313 73V43l16 3-15 4v23Z");
	}
	var oak = "#975631";
	var shadow = "#573932";
	var tile = "#b7472c";
	var slate = "#36515c";
	var pine = "#33635a";
	var stone = "#e7d4a9";
	var copper = "#c46a36";
	var ochre = "#db974a";
	var coal = "#392e31";
	var line = (d, color = shadow, width = 1) => `<path fill="none" stroke="${color}" stroke-width="${width}" d="${d}"/>`;
	var circle = (x, y, r, color) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}"/>`;
	function wheel(x, y, r) {
		return `<g transform="translate(${x} ${y}) scale(${r / 10})">
    <circle r="10" stroke="${shadow}" fill="none" stroke-width="3.5"/>
    <circle r="10" stroke="${ochre}" fill="none" stroke-width="1.3"/>
    ${line("M0-10V10M-10 0H10M-7-7 7 7M-7 7 7-7", shadow, 2)}
    ${circle(0, 0, 2.4, gilt)}</g>`;
	}
	function mill(fine) {
		const blade = path(ivory, "M0-5V-24H6L4-6Z") + (fine ? line("M0-18H5M0-12H4M0-24v24") : "");
		return path(stone, "M-14 0-9-33H8L14 0Z") + path("#baa077", "M3-33H8L14 0H5Z") + path(tile, "M-12-31 0-45 12-31Z") + path(shadow, "M-4 0v-8q3-5 7 0v8ZM-12-16H12v3H-12Z") + (fine ? line("M-12-3h4m-3-4h3m12-3h4m-15-13h2m8-3h4M-2-29h3v7h-3Z") + path(ochre, "M-29 1q-3-7 3-11l-2-3h7l-2 3q5 3 4 11Zm47 0q-2-6 2-9l-2-3h6l-1 3q5 4 3 9Z") + line("M-27-10h5m41 2h5M-26-6l-1 4M19-5l1 3") : "") + `<g transform="translate(0 -28) rotate(34)">
      ${repeat(4, (i) => `<g transform="rotate(${i * 90})">${blade}</g>`)}
      ${circle(0, 0, 3.3, oak)}${circle(0, 0, 1.3, gilt)}</g>`;
	}
	function bakery(fine) {
		return path(tile, "M7-23v-20h7v20Zm11 3v-16h5v16Z") + path(stone, "M5-45h11v4H5Zm11 7h9v4h-9ZM-26 0v-24h51V0Z") + path(tile, "M-30-23l10-12h32l17 12Z") + path(ochre, "M5 0v-12c0-20 27-20 27 0V0Z") + path(coal, "M10-4v-7q8-11 16 0v7Z") + path("#ffbf4c", "M13-5l1-5 2 3 2-6 2 4 2-1 1 5Z") + path(shadow, "M-22-12H1v8h-23Z") + repeat(6, (i) => path(i % 2 ? ivory : tile, `M${-25 + i * 5}-20h5l-3 9q-3 3-5 0Z`)) + (fine ? repeat(4, (i) => path(gilt, `M${-24 + i * 6}-4q3-7 7 0Z`)) + line("M-20-32H9M-23-29h38M-26-26h46M9-28h5M6-4h24M16-21h5m-10 3h4") + line("M-20-34h32M-23-30h38M-26-27h43M8-38h4M10-18q8-10 17 2", gilt, .8) : "");
	}
	function sawmill(fine) {
		return path(ochre, "M-26 0v-25l11-12 13 12h23V0Z") + path(pine, "M-30-23l15-17h27l16 16H1L-14-35l-13 13Z") + path(shadow, "M-19-24l4-6 5 6ZM-22 0v-18h16V0Z") + (fine ? line("M-23-20H3M-4-26l-6-10m11 10L-5-36M5-26l-6-10m16 10L9-36M-27 0v-13") + line("M-12-38H11L23-26M3-36l8 9M-23-22H0", gilt, .8) : "") + wheel(14, -11, 14) + repeat(6, (i) => {
			const x = [
				-28,
				-20,
				-12,
				-24,
				-16,
				-20
			][i], y = i < 3 ? -2 : i < 5 ? -9 : -16;
			return circle(x, y, 4.5, gilt) + (fine ? circle(x, y, 2, ochre) : "");
		});
	}
	function quarry(fine) {
		return path("#ac9079", "M-37 0l6-15 9-5 2-10 20-3L16-3Z") + line("M-13 0v-48M-25-38 21-45M-12-25 8-42M-26 0l14-26L-2 0", shadow, 5) + line("M-13 0v-48M-25-39 21-46M-13-25 8-42M-26 0l14-26L-2 0", ochre, 1.8) + line("M-25-39l13-10 29 4v17l-9 7m9-7 11 7", coal, 1.6) + circle(17, -45, 3, gilt) + path(stone, "M6-21h24v10H6ZM-17-10H1V0h-18Zm18 2h25v8H1Z") + path("#9c917d", "M23-21h7v10h-7ZM-5-10h6V0h-6Zm24 2h7v8h-7Z") + (fine ? line("M8-18h5m2 0h3m-31 11h4m14 2h8M-31-12l6-4 3-3") + line("M7-20H22M-16-9H-6M2-7h16M-29-12l8-5", ivory) : "");
	}
	function mine(red, fine) {
		const ore = red ? copper : slate;
		const tower = red ? path("#b36f40", "M-11 0v-32h32V0Z") + path(ochre, "M-11 0v-31H4V0Z") + path(pine, "M-18-29 5-49l23 20ZM-16-16H26l-5-7h-32Z") + path(ink, "M-4-27h4v5h-4Zm12 0h4v5H8ZM-2 0v-12h13V0Z") + (fine ? line("M5-49v-5M-10-33l14-14-6 14m11 0L6-45l12 12M-8-12V0M14 0v-12", shadow) + line("M-13-31 4-46 0-31M-13-18H19M15-13v10", gilt) : "") : line("M-10 0 0-42H10L24 0M-5-16l19-14M-1-30l20 14M-9-31h30", coal, 4) + line("M-11 0 0-42H10L24 0M-9-32h30", ochre, 1.5) + wheel(5, -41, 8) + line("M6-32v22m3-38 24 32", coal, 1.5) + path(slate, "M-11-18 4-29l20 11V0H-11Z") + path(ink, "M-5 0v-13q8-11 17 0V0Z") + (fine ? line("M-9-18 4-27 22-18M-9-16H21M15-12v10m3-10v10", gilt) : "");
		return path("#997663", "M-37 0l4-14 11-2 8-14L1-16l17-8 12 4 9 20Z") + tower + path(ore, "M-32-11l7-7 5 1 5-6 9 12Z") + path(oak, "M-34-12h29l-4 10h-21Z") + line("M-34-10h29", gilt, 1.8) + circle(-26, -1, 3, ink) + circle(-12, -1, 3, ink) + (fine ? line("M-29-7h19m-17-9 4 2m4-4 3 3M25-10l4-5 4 8", stone) : "");
	}
	function forge(fine) {
		return path(tile, "M-21-19l2-30h10l3 30ZM-2-19l1-20h7l3 20Z") + path(stone, "M-21-51H-7v5h-14ZM-3-42H8v5H-3ZM-28 0v-23h47V0Z") + path(slate, "M-33-21l8-10h34l15 10Z") + path(coal, "M-25 0v-11q11-14 22 0V0Z") + path("#e75827", "M-23 0l1-11 5 6 3-12 4 9 4-3 1 11Z") + path("#ffdf78", "M-20 0l5-8 2 4 3-2 1 6Z") + path(slate, "M0-13h33l-5 6h-6v4l6 4H5l5-4v-5Z") + line("M29-14 15-27", oak, 3) + path(ink, "M7-23l13-14 6 6-13 14Z") + (fine ? line("M-18-43h7m-6 4h3m12 4h5M3-11h26M-28-24h29M-22-29H8M10-23l10-11", gilt) + line("M-23-25h20m-16-2H8M-27-16h5m16 0h9M-4-5h5", shadow) : "");
	}
	function weavingHall(fine) {
		return path(stone, "M-27 0v-26l13-12 14 12 12-12 14 12V0Z") + path(tile, "M-31-24l17-18L0-28l12-14 18 18-3 2-15-13-12 13-14-13-14 13Z") + path(shadow, "M-17-23v-5h6v5Zm26 0v-5h6v5Z") + line("M-32 0v-24m64 0V0m-65-21h66", shadow, 2) + repeat(4, (i) => path([
			pine,
			ivory,
			tile,
			slate
		][i], `M${-28 + i * 14}-21h12v${i % 2 ? 18 : 15}q-5 3-12 0Z`)) + (fine ? repeat(4, (i) => line(`M${-26 + i * 14}-19v11m6-11v8m-8 1h11`, gilt)) + line("M-29-25l15-15L0-26l12-14 16 15", gilt) : "");
	}
	var stamps = {
		grain: mill,
		food: bakery,
		wood: sawmill,
		stone: quarry,
		tools: forge,
		cloth: weavingHall,
		iron: (fine) => mine(false, fine),
		copper: (fine) => mine(true, fine)
	};
	function landmark(good, fine = false) {
		return `<g data-workshop="${good}" stroke="${coal}" stroke-width="${fine ? 1 : 1.65}" stroke-linejoin="round" stroke-linecap="round">
    ${stamps[good](fine)}</g>`;
	}
	function workshop(good) {
		const land = good === "iron" || good === "stone" || good === "copper" ? path("#d6c6a9", "M1 54l33-32 9 5 10-11 20 24 28-23 35 37Z") + path(ivory, "M15 44l19-22-6 12 6-3ZM82 36l19-19-5 10 5 1Z") : path("#dac58f", "M4 54q35-25 65-10 37-19 65 10Z");
		return `<svg class="workshop-art" viewBox="0 0 140 70" aria-hidden="true">
    ${circle(93, 20, 13, "#efcc86")}${line("M84 12h17M83 15h13M92 18h16M97 21h14", ivory)}${land}
    ${path("#aaa16e", "M4 56q50-15 75-8 42-9 57 8l-29 9H37Z")}
    ${path("#e3bd7e", "M20 59l72-8 36 8-36 8H43Z")}
    ${path("#77634a", "M22 58l37-9 60 8-36 5Z")}
    ${line("M7 56h18m2 7h20m-10 3h17m31-2h32m-19-3h26m-64 4h10M28 15l4 2 4-3m-17 6 3 2 4-2", "#a78255")}
    ${repeat(6, (i) => `<g transform="translate(${i < 3 ? 13 + 8 * i : 92 + 7 * i} 55) scale(${.55 + i % 3 * .22})">
      ${path(i % 2 ? pine : "#69805b", "M0-34l5 15H3l6 12H5l5 6H-9l4-6H-8l6-12H-5Z")}
      ${line("M0 0v-23m0 14 4-5m-4-2-2-4", "#b5aa72")}</g>`)}
    <g transform="translate(70 56)">${landmark(good, true)}</g>
    ${path("#827840", "M17 60l-6-8 7 4 3-9 2 10 6-3-4 6Zm91 0-6-5 8 2 4-7v7l6-2-3 5Z")}
  </svg>`;
	}
	function skyline(town, s, seed, isCamp = s.population < 28, industry) {
		const draw = plate(town, seed);
		const sun = 222 + Math.floor(draw() * 43);
		const tower = 305 + Math.floor(draw() * 28);
		const peak = 368 + Math.floor(draw() * 58);
		const flag = arms(town, seed).colors[0];
		const fortress = draw() > .5;
		const abandoned = s.state === "ruins";
		const sky = repeat(14, (i) => `<rect width="460" height="${63 - i * 4}" fill="#905976" opacity=".055"/>`);
		const clouds = path("#ffddab", repeat(7, (i) => `M${Math.round(draw() * 425)} ${7 + i * 5}l19-1 7-2 14 1 4 1 24 1Z`));
		const highlands = `<g transform="translate(${peak} 0)">
    ${path("#9c6770", "M-185 69l42-12 8-5 13 2 33-16 8 2 14-7 6 3 21-9 8 4 14-3L0 13l5 4 5-1 11 9 12-3 23 14 10-1 31 20 20 15Z")}
    ${path("#f8b989", "M-39 28l7 3 14-3L0 13l-8 13 1 3-18 17 10-16-16 6Zm39-15 5 4 5-1 8 8-7-3-4 4 2-5Zm28 15 5-6 12 8-10-4-17 13ZM-89 38l7 2-20 8Z")}
    ${path("#755364", "M0 13l7 21 12-4-9 8 4 8-10-9-20 16 14-17-10 4 10-11ZM33 22l17 14 17 6 5 20-31-14Z")}
    ${path("#c68676", repeat(7, (i) => `M${18 + i * 2} ${32 + i}l-16 13 14-10Z`))}
  </g>`;
		const backdrop = path("#bf7d69", "M0 16l32 8 44 18 42-9 37 8 18 8 17-5 36 7 19 10 20-7 19 5 56 13H0Z") + path("#845665", "M0 29l55 9 21 10 20-2 53 13 20-4 31 7 40 6 28-8 9 2 22-10 24 4 85-22 24 1 28-10v55H0Z") + grove(draw, "#5c4753", 244, 77, 230, 29, 15, 44) + path("#5c4753", "M236 78 460 45v40Z");
		const scene = abandoned ? ruins$1() : s.state === "wild" ? "" : isCamp ? camp$1() : houses(draw, 266, 69, 132, 13) + (fortress ? keep(tower, flag) : belfry(tower, 48 - 2 * s.stage, 35 + 2 * s.stage, flag)) + (s.stage > 0 ? belfry(tower + 32, 53, 26, flag) : "") + (industry ? `<g transform="translate(279 70) scale(.7)">${landmark(industry)}</g>` : s.stage > 1 ? belfry(tower - 25, 55, 24, flag) : "") + houses(draw, 254, 77, 136, 13);
		const bridge = s.state !== "active" || isCamp ? "" : path("#604047", "M190 80q41-10 89-3v6h-13a6 5 0 0 0-12 0h-4a7 6 0 0 0-14 0h-4a7 6 0 0 0-14 0h-4a6 5 0 0 0-12 0h-12Z") + path("#efac72", "M190 80q41-10 89-3v1q-48-7-89 2Z");
		const shore = path("#353541", "M0 54 62 47 128 59 176 69 225 74 250 75 277 72 303 78 353 74 460 70v35H0Z") + path("#d78b6e", "M175 75h121q-102 5-15 10t68 20H195q111-10 38-15t-16-11Z") + path("#ffcd84", "M217 76h56l-26 1h-18Zm1 7h30l-21 1Zm21 3h47l-33 1Zm24 5 53-1-30 2Zm-23 10 92-1-71 2Z") + path("#805259", "M252 79l-6 1 4 2-32 1 25 1-1 1 26-1-12-2Zm34 16 24-1-13 2h-16Zm-9 3 56-1-15 1Z") + bridge;
		return `<svg class="skyline" aria-hidden="true" viewBox="0 0 460 105" preserveAspectRatio="xMidYMid slice">
    <rect width="460" height="105" fill="#ffd38d"/>${sky}
    ${repeat(5, (i) => `<circle cx="${sun}" cy="38" r="${54 - i * 9}" fill="#ffdb83" opacity=".2"/>`)}
    <circle cx="${sun}" cy="38" r="13" fill="${ivory}"/>
    ${clouds}${highlands}${backdrop}${scene}${shore}
    ${path("#3c3042", `M${sun + 17} 23q4-1 6 2 1-4 5-4-4 2-5 6-2-3-6-4Zm9-8q3-1 5 1 1-3 4-3-3 2-4 5Z`)}
    ${grove(draw, "#24323a", 353, 88, 110, 22, 38, 22)}
    ${path(ink, "M0 74l82-2 54 8 38 6 63 19H0ZM306 105l27-9 49-12 33-12 45-9v42Z")}
    ${grove(draw, ink, 386, 91, 82, 16, 59, 10)}
    ${grove(draw, ink, 72, 81, 110, -13, 30, 20)}
    ${path("#614751", "M351 102l56-15-22 8Zm-15-1 35-11-17 7Zm40-11 38-13-25 10Z")}
    ${abandoned ? "<rect width=\"460\" height=\"105\" fill=\"#253b56\" opacity=\".38\"/>" : ""}
  </svg>`;
	}
	// src/game/settlement.ts
	function specialty(town) {
		return natural.reduce((best, g) => town.resources[g] > town.resources[best] ? g : best);
	}
	function ruins() {
		return `<svg class="town-art" viewBox="-54 -58 108 94" aria-hidden="true" fill="#d8c49c"
    stroke="#4b4534" stroke-width="2.1" stroke-linejoin="round" stroke-linecap="round">
    <ellipse rx="39" ry="15" cy="3" fill="#aa945f" opacity=".69" stroke="none"/>
    <path d="M-31 6l12-10 33-5 19 8-7 13-38 3Z" fill="#6a6149" opacity=".58" stroke="none"/>
    <path d="M3-6v-12l10 2v6h6v-13l9-4v24l-7 6Z" fill="#94856c"/>
    <path d="M-24 5v-36l8 2v6l10 2v-8l9 2v10l6 1V9L0 8V-6q-6-12-13-2V6Z"/>
    <path d="M9 9l8-5v-24l-8 4ZM-13 6l6-3V-9q-3-3-6 1Z" fill="#92836b"/>
    <path d="M-21-19l7 1m-2 0v5h-7M3-9h5m-6 9h6m-2 1v5" fill="none" stroke="#907c62"/>
    <path d="M-31 5l5-7 6 2 3 6 6 2-1 5-18-3ZM11 9l4-7 7 4 6-2 6 4-5 5-20 1Z"/>
    <path d="M-30-6q-5-6 1-8-1-8 6-6 9 2 4 9 7 8-3 9ZM20 5q-5-7 2-10 6-7 8 1 7 9-10 9Z" fill="#71804c"/>
  </svg>`;
	}
	function camp() {
		const tent = `<path d="M-17 1 1-29 17 4Z" fill="#fff0c1"/>
    <path d="M1-29 18-31 32-2 17 4Z" fill="#cf9a57"/>
    <path d="M-6 2 1-21 7 3Z" fill="#664427"/>
    <path d="M-19 2 4-34m-6 0L20 5" fill="none"/>`;
		return `<svg class="town-art" viewBox="-54 -58 108 94" aria-hidden="true" fill="#f3d09a"
    stroke="#533a26" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">
    <ellipse rx="41" ry="17" cy="4" fill="#b7925c" stroke="none" opacity=".73"/>
    <path d="M-18 10V-43m0 1 22 4-7 5 7 6-22-3Z" fill="#c14c25" stroke-width="2.5"/>
    <g transform="translate(-22 4) scale(.8)">${tent}</g>
    <g transform="translate(6 7)">${tent}</g>
    <path d="M-17 15l13-4m-12 0 11 5" fill="none" stroke-width="3"/>
    <path d="M-12 12q-6-2-2-10l2 4 3-10q10 16-3 16Z" fill="#ed7527"/>
    <path d="M-11 7l1 3" stroke="#ffdf78" stroke-width="3"/>
  </svg>`;
	}
	function village(town, stage, industry) {
		const roofs = [
			"#af4c2b",
			"#984028",
			"#a55a37",
			"#814737",
			"#587171"
		];
		const offsets = [
			[-18, 1],
			[9, 4],
			[-3, 11],
			[-1, -10],
			[21, 12],
			[-26, 13],
			[15, -8],
			[-35, 0],
			[32, 0],
			[7, 17],
			[-12, 19],
			[-21, -11],
			[29, 18],
			[36, 9],
			[-38, 10]
		];
		function house(x, y, roof, size) {
			return `<g transform="translate(${x} ${y}) scale(${size})">
      <path d="M-9 1 4 5 16-2 5-6Z" fill="#584631" opacity=".39" stroke="none"/>
      <path d="M-8 0V-10l5-8 5 8V2Z" fill="#fff1cd"/>
      <path d="M2 2v-12l10-4v12Z" fill="#cda379"/>
      <path d="M-3-18 7-21l6 7-11 5Z" fill="${roof}"/>
      <path d="M-9-9l6-10 6 10" stroke="#663924" fill="none" stroke-width="1.8"/>
      <path d="M-5 0v-6h3v7M5-6v3m4-5v3" fill="#664635" stroke-width="1.6"/>
    </g>`;
		}
		const buildings = offsets.slice(0, 3 + stage * 3).map(([x, y], i) => ({
			y,
			svg: house(x, y, roofs[(i + town.population) % roofs.length], i % 3 === 1 ? .75 : .92)
		}));
		if (stage >= 1) buildings.push({
			y: -4,
			svg: `<g transform="translate(2 -4)">
      <path d="M-7 0V-26H7V0Z" fill="#f3ddb0"/>
      <path d="M2 0V-26H7V0Z" fill="#ae8664"/>
      <path d="M-9-26 0-46 9-26Z" fill="#3c5956"/>
      <path d="M0-46v-9l12 3-12 3" fill="#b13c26"/>
      <path d="M-3-20v6m4-6v6" stroke-width="2"/>
    </g>`
		});
		if (industry) buildings.push({
			y: 20,
			svg: `<g transform="translate(-19 10) scale(.8)">${landmark(industry)}</g>`
		});
		const wall = stage >= 3 ? `<path d="M-42 6v7l15 9 24 6 28-5 17-11V6L25 16-3 21l-24-5Z" fill="#cbbb9d"/>
    <path d="M-8 27v-7q5-6 10 0v7" fill="#604538"/>
    <path d="M-35 17V5h9v15M24 23V10h9v9" fill="#eee0bf"/>` : "";
		return `<svg class="town-art" viewBox="-54 -58 108 94" aria-hidden="true" fill="#ede2c9" stroke="#493a29"
      stroke-width="1.15" stroke-linejoin="round" stroke-linecap="round">
    <ellipse rx="${29 + stage * 5}" ry="${15 + stage * 3}" cy="3" fill="#ad9267" opacity=".45"/>
    ${buildings.sort((a, b) => a.y - b.y).map((b) => b.svg).join("")}${wall}</svg>`;
	}
	// src/game/map.ts
	var roads = document.querySelector("#roads");
	var markers = document.querySelector("#markers");
	var viewport = document.querySelector("#viewport");
	var land = document.querySelector("#land");
	var world;
	var paintRoads;
	var movements = "";
	var selected;
	var layout = "";
	var zoom = 1;
	var x$1 = 0;
	var y = 0;
	var dragging;
	function drawWorld(geo) {
		world = geo;
		selected = geo.towns[0].id;
		layout = "";
		movements = "";
		paintRoads = paintTerrain(document.querySelector("canvas.valley"), world);
		markers.innerHTML = "<div id=\"journeys\" aria-hidden=\"true\"></div>" + geo.towns.map((t) => `<button id="city-${t.id}" data-city="${t.id}" class="pin" hidden
    style="left:${100 * t.x / geo.width}%;top:${100 * t.y / geo.height}%">
    <i class="settlement"></i><span class="label"><b></b><small></small></span></button>`).join("");
		roads.innerHTML = geo.roads.map((road, i) => {
			const d = road.points.map(({ x, y }, n) => (n ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1)).join("");
			const k = Math.floor(road.points.length / 2);
			const p = road.points[k], q = road.points[k + 1] ?? road.points[k - 1];
			const angle = Math.atan2(q.y - p.y, q.x - p.x) * 180 / Math.PI;
			return `<g id="flow-${i}" style="display:none">
      <path d="${d}" class="underlay"/><path d="${d}" class="ribbon"/><path d="${d}" class="motion"/>
      <g transform="translate(${p.x} ${p.y}) rotate(${angle})">
        <path d="M-14 -12 12 0 -14 12 -9 0Z" class="direction"/>
      </g></g>`;
		}).join("") + "<g id=\"migrations\"></g>";
		zoomMap(0);
	}
	function showMovements(events, frame) {
		const groups = /* @__PURE__ */ new Map();
		for (const { from, to, people } of events) {
			if (from === to || people <= 0 || frame.settlements[from].state === "wild" || frame.settlements[to].state === "wild") continue;
			const key = from + "/" + to;
			const group = groups.get(key);
			if (group) group.people += people;
			else groups.set(key, {
				from,
				to,
				people
			});
		}
		const key = [...groups].map(([route, g]) => route + ":" + g.people).join(",");
		if (movements === key) return;
		movements = key;
		let pins = "", arcs = "";
		for (const { from, to, people } of groups.values()) {
			const a = world.towns.find((t) => t.id === from);
			const b = world.towns.find((t) => t.id === to);
			const dx = b.x - a.x, dy = b.y - a.y;
			const bend = Math.min(.38, 165 / Math.hypot(dx, dy));
			const cx = a.x + dx * .5 + dy * bend;
			const cy = a.y + dy * .5 - dx * bend;
			const d = `M${a.x} ${a.y} Q${cx} ${cy} ${b.x} ${b.y}`;
			const point = (t) => ({
				x: a.x + t * dx + 2 * t * (1 - t) * dy * bend,
				y: a.y + t * dy - 2 * t * (1 - t) * dx * bend
			});
			const mid = point(.44), arrow = point(.72), next = point(.73);
			const angle = Math.atan2(next.y - arrow.y, next.x - arrow.x) * 180 / Math.PI;
			arcs += `<g class="migration" data-from="${from}" data-to="${to}">
      <path d="${d}" class="trail-edge"/><path d="${d}" class="trail"/>
      <path d="${d}" class="footsteps"/>
      <g transform="translate(${arrow.x} ${arrow.y}) rotate(${angle})">
        <path class="travel-arrow" d="M-11 -10 12 0 -11 10 -7 0Z"/>
      </g>
    </g>`;
			pins += `<span class="party" style="left:${100 * mid.x / world.width}%;top:${100 * mid.y / world.height}%">
      ${icon("people")}${people}</span>`;
		}
		document.getElementById("migrations").innerHTML = arcs;
		document.getElementById("journeys").innerHTML = pins;
	}
	var hammer = `<svg viewBox="0 0 20 20" aria-hidden="true" fill="currentColor">
  <path d="m2 15 8-8 3 3-8 8H2Zm4-9 5-5 4 1 4 4-2 2-1-1-2 2 1 1-3 3Z"/></svg>`;
	function paintMap(frame, city, good, layer, names, items, fmt, recent, ru) {
		if (selected !== city && zoom > 1) {
			centerOn(city);
			fit();
		}
		selected = city;
		const shipments = frame.cargo.filter((c) => c.good === good);
		land.dataset.layer = layer;
		paintRoads(frame.roadCapacity);
		showMovements(layer === "migration" || layer === "population" ? recent : [], frame);
		world.roads.forEach(({ from, to }, i) => {
			const group = roads.querySelector("#flow-" + i);
			const cargo = shipments.find((c) => from === c.from && to === c.to || to === c.from && from === c.to);
			const active = layer === "trade" && !!cargo;
			const capacity = frame.roadCapacity[i];
			const infrastructure = layer === "infrastructure" && capacity > 0;
			group.dataset.capacity = String(capacity);
			group.style.display = active || infrastructure ? "" : "none";
			group.classList.toggle("active", active);
			if (!active && !infrastructure) return;
			group.dataset.from = cargo?.from ?? from;
			group.dataset.to = cargo?.to ?? to;
			group.classList.toggle("reverse", cargo?.from === to);
			group.classList.toggle("outgoing", cargo?.from === city);
			group.classList.toggle("secondary", from !== city && to !== city);
			group.style.setProperty("--weight", String(infrastructure ? 2 + capacity * .51 : 5 + 2.8 * (cargo?.quantity ?? 0)));
		});
		const readings = world.towns.map((t) => {
			const summary = frame.settlements[t.id];
			if (summary.state !== "active") return 0;
			const market = frame.markets[t.id][good];
			switch (layer) {
				case "population": return summary.population;
				case "migration": return recent.reduce((net, e) => net + (e.to === t.id ? e.people : e.from === t.id ? -e.people : 0), 0);
				case "prosperity": return summary.prosperity * 100;
				case "infrastructure": return summary.works * 100;
				case "production": return market.produced;
				default: return market.price;
			}
		});
		const inhabited = readings.filter((_, i) => frame.settlements[world.towns[i].id].state === "active");
		const min = Math.min(...inhabited), max = Math.max(...inhabited);
		const sizes = [];
		world.towns.forEach((town, i) => {
			const pin = document.getElementById("city-" + town.id);
			const summary = frame.settlements[town.id];
			pin.hidden = summary.state === "wild";
			if (pin.hidden) {
				pin.dataset.state = "wild";
				delete pin.dataset.specialty;
				pin.removeAttribute("aria-pressed");
				sizes.push("wild");
				return;
			}
			const abandoned = summary.state === "ruins";
			const district = abandoned ? void 0 : frame.industry?.[town.id];
			const leader = district?.specialty;
			const young = !abandoned && (summary.population < 28 || summary.founded > 0 && frame.turn - summary.founded < 18);
			if (pin.dataset.stage !== String(summary.stage) || pin.dataset.state !== summary.state || pin.dataset.camp !== String(young) || pin.dataset.specialty !== leader) {
				pin.dataset.stage = String(summary.stage);
				pin.dataset.state = summary.state;
				pin.dataset.camp = String(young);
				if (leader) pin.dataset.specialty = leader;
				else delete pin.dataset.specialty;
				pin.querySelector(".settlement").innerHTML = abandoned ? ruins() : young ? camp() : village(town, summary.stage, leader);
			}
			const value = readings[i];
			const relative = (value - min) / Math.max(1e-4, max - min);
			const resource = layer === "resources" && !abandoned;
			const craft = layer === "industry" ? leader : void 0;
			const project = craft && district?.project;
			const delay = project?.delay;
			const waiting = !delay ? "" : ru ? " · Не хватает " + {
				cash: "средств",
				wood: "древесины",
				stone: "камня",
				tools: "инструментов"
			}[delay] : " · Waiting for " + (delay === "cash" ? delay : items[delay].toLowerCase());
			const building = project ? (ru ? "Расширение — " : "Expansion — ") + items[project.good] + waiting : "";
			const label = abandoned ? ru ? "Руины" : "Ruins" : resource ? items[specialty(town)] : craft ? items[craft] : layer === "geography" || layer === "industry" ? "" : layer === "migration" ? value === 0 ? "" : (value > 0 ? "+" : "") + value : layer === "population" ? String(value) : layer === "prosperity" || layer === "infrastructure" ? fmt(value, 0) + "%" : fmt(value, layer === "production" ? 1 : 2);
			const info = craft ? (ru ? "Специализация · " : "Specialty · ") + label : label;
			const detail = [
				names[town.id],
				young && (ru ? "Лагерь" : "Camp"),
				info,
				building
			].filter(Boolean).join(" · ");
			pin.title = detail;
			pin.setAttribute("aria-label", detail);
			pin.setAttribute("aria-pressed", String(town.id === city));
			pin.style.setProperty("--intensity", String(abandoned ? 0 : .2 + .75 * relative));
			pin.dataset.net = value > 0 ? "gain" : value < 0 ? "loss" : "zero";
			const name = pin.querySelector("b");
			if (name.textContent !== names[town.id]) name.textContent = names[town.id];
			const badge = pin.querySelector("small");
			if (craft) {
				if (badge.dataset.craft !== detail) {
					badge.dataset.craft = detail;
					const seal = project ? `<i class="project-seal" title="${building}" aria-hidden="true">${hammer}</i>` : "";
					badge.innerHTML = icon(craft) + `<span class="craft-name">${label}</span>` + seal;
				}
			} else {
				delete badge.dataset.craft;
				if (resource) badge.innerHTML = icon(specialty(town));
				else badge.textContent = label;
			}
			sizes.push(summary.state + (craft ? craft + (project ? "+" : "") : label.length));
		});
		const key = city + layer + good + names[city] + zoom + sizes.join("/") + movements;
		if (layout !== key) {
			layout = key;
			placeLabels();
		}
		return relationships({
			nodes: world.towns.map((t) => t.id),
			edges: shipments
		}, city);
	}
	function placeLabels() {
		if (!world) return;
		const w = land.clientWidth, h = land.clientHeight;
		const small = w < 600;
		markers.querySelectorAll(".abbreviated,.symbolic").forEach((pin) => pin.classList.remove("abbreviated", "symbolic"));
		const pins = world.towns.flatMap((t) => {
			const node = document.getElementById("city-" + t.id);
			if (node.hidden) return [];
			const label = node.querySelector(".label");
			return [{
				node,
				label,
				active: t.id === selected,
				cx: (t.x / world.width - .5) * w * zoom + w / 2 + x$1,
				cy: (t.y / world.height - .5) * h * zoom + h / 2 + y,
				width: label.offsetWidth,
				height: label.offsetHeight
			}];
		}).sort((a, b) => Number(b.active) - Number(a.active));
		const mask = viewport.getBoundingClientRect();
		const boxes = Array.from(document.querySelectorAll("#layers,#calendar,#key,#zoom,.party"), (element) => {
			const r = element.getBoundingClientRect();
			return {
				l: r.left - mask.left,
				t: r.top - mask.top,
				r: r.right - mask.left,
				b: r.bottom - mask.top
			};
		});
		for (const { cx, cy } of pins) {
			const radius = (small ? 12 : 19) * Math.sqrt(zoom);
			boxes.push({
				l: cx - radius,
				r: cx + radius,
				t: cy - radius,
				b: cy + radius * .6
			});
		}
		for (const { node, label, cx, cy, active, width, height } of pins) {
			if (!active && node.dataset.state === "ruins") continue;
			const gap = (small ? 14 : 21) * Math.sqrt(zoom);
			function place(size) {
				const choices = [
					[0, gap],
					[0, -height - 1.6 * gap],
					[size / 2 + gap * 1.35, -height / 2],
					[-size / 2 - gap * 1.35, -height / 2]
				];
				if (active && land.dataset.layer === "industry") for (const shift of [-size * .35, size * .35]) choices.push([shift, gap], [shift, -height - 1.6 * gap]);
				for (const [dx, dy] of choices) {
					const l = Math.max(4, Math.min(w - size - 4, cx - size / 2 + dx)), t = cy + dy;
					if (cx < 0 || cx > w || t < 2 || t + height > h - 2 || boxes.some((box) => box.r + 3 > l && box.l < l + size + 3 && box.b + 3 > t && box.t < t + height + 3)) continue;
					label.style.transform = `translate(${l - cx}px,${t - cy}px)`;
					boxes.push({
						l,
						t,
						r: l + size,
						b: t + height
					});
					return true;
				}
				return false;
			}
			let placed = place(width);
			if (!placed && label.querySelector(".craft-name")) {
				node.classList.add("symbolic");
				placed = place(label.offsetWidth);
			}
			if (!placed && !active && label.querySelector("small").hasChildNodes()) {
				node.classList.add("abbreviated");
				placed = place(label.offsetWidth);
			}
			if (!placed && active && land.dataset.layer === "industry" && cx >= 0 && cx <= w && cy >= 0 && cy <= h) {
				const size = label.offsetWidth;
				const l = Math.max(4, Math.min(w - size - 4, cx - size / 2));
				const t = cy + gap + height < h - 2 ? cy + gap : cy - height - 1.6 * gap;
				label.style.transform = `translate(${l - cx}px,${t - cy}px)`;
				boxes.push({
					l,
					t,
					r: l + size,
					b: t + height
				});
			} else if (!placed) label.style.transform = `translate(-50%,${gap}px)`;
			node.classList.toggle("compact", !placed && !active);
		}
	}
	function centerOn(id) {
		const town = world.towns.find((t) => t.id === id);
		x$1 = (.5 - town.x / world.width) * land.clientWidth * zoom;
		y = (.5 - town.y / world.height) * land.clientHeight * zoom;
	}
	function zoomMap(amount) {
		const prior = zoom;
		zoom = amount ? Math.max(1, Math.min(3, zoom + amount)) : 1;
		if (world && prior === 1 && zoom > prior) centerOn(selected);
		else {
			x$1 *= zoom / prior;
			y *= zoom / prior;
		}
		fit();
	}
	function fit() {
		const dx = (zoom - 1) * land.clientWidth / 2;
		const dy = (zoom - 1) * land.clientHeight / 2;
		x$1 = Math.max(-dx, Math.min(dx, x$1));
		y = Math.max(-dy, Math.min(dy, y));
		land.style.transform = `translate(${x$1}px, ${y}px) scale(${zoom})`;
		land.style.setProperty("--unzoom", String(1 / zoom));
		land.classList.toggle("zoomed", zoom > 1);
		document.querySelector("#zoom-in").disabled = zoom === 3;
		document.querySelector("#zoom-out").disabled = zoom === 1;
		land.style.setProperty("--scale-art", String(Math.sqrt(zoom)));
		placeLabels();
	}
	land.addEventListener("pointerdown", (e) => {
		if (zoom === 1 || e.target.closest("button")) return;
		land.setPointerCapture(e.pointerId);
		dragging = {
			x: e.clientX - x$1,
			y: e.clientY - y
		};
	});
	land.addEventListener("pointermove", (e) => {
		if (!dragging || !land.hasPointerCapture(e.pointerId)) return;
		x$1 = e.clientX - dragging.x;
		y = e.clientY - dragging.y;
		fit();
	});
	land.addEventListener("lostpointercapture", () => {
		dragging = void 0;
	});
	window.addEventListener("resize", fit);
	document.fonts.ready.then(placeLabels);
	// src/game/history.ts
	function x(i, count) {
		return count === 1 ? 50 : 100 * i / (count - 1);
	}
	function spark(frames, index, city, good, metric) {
		const founded = frames[index].settlements[city]?.founded ?? 0;
		const data = frames.slice(Math.max(0, index - 29), index + 1).filter((f) => f.turn >= founded).map((f) => f.markets[city][good][metric]);
		const min = Math.min(...data);
		const max = Math.max(...data);
		const middle = (max + min) / 2;
		const span = Math.max(.01, max - min);
		const points = data.map((v, i) => ({
			x: (2.9 * x(i, data.length)).toFixed(1),
			y: (50 - 80 * (v - middle) / span).toFixed(1)
		}));
		const end = points.at(-1);
		return `<svg class="spark" viewBox="-8 0 306 100" preserveAspectRatio="none" aria-hidden="true">
    <polyline points="${points.map((p) => p.x + "," + p.y).join(" ")}" fill="none" vector-effect="non-scaling-stroke" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/>
    <circle cx="${end.x}" cy="${end.y}" r="8" fill="var(--rust)"/>
  </svg>`;
	}
	function priceScale(prices) {
		const low = Math.min(...prices);
		const high = Math.max(...prices);
		const pad = Math.max(.02, high * .005, (high - low) * .09);
		const places = Math.max(0, Math.min(2, -Math.floor(Math.log10(pad))));
		const step = 2 * 10 ** -places;
		const bottom = Math.max(0, Math.floor((low - pad) / step) * step);
		const top = Math.ceil((high + pad) / step) * step;
		return {
			places,
			labels: [
				top,
				(top + bottom) / 2,
				bottom
			],
			y: (price) => (100 * (top - price) / (top - bottom)).toFixed(2)
		};
	}
	function turnLabels(frames) {
		const last = frames.length - 1;
		const count = last < 2 ? last + 1 : last < 6 || frames[last].turn >= 1e5 ? 3 : 4;
		return Array.from({ length: count }, (_, n) => {
			const i = Math.round(last * x(n, count) / 100);
			const align = count === 1 ? 50 : n === 0 ? 0 : n === count - 1 ? 100 : 50;
			return `<span style="position:absolute;left:${x(i, frames.length)}%;transform:translateX(-${align}%)">${frames[i].turn}</span>`;
		}).join("");
	}
	function graph(frames, index, city, good, fmt) {
		const data = frames.map((f) => f.markets[city][good].price);
		const active = frames.map((f) => (f.settlements[city]?.state ?? "active") === "active");
		const { labels, places, y } = priceScale(data.filter((_, i) => active[i]));
		const ticks = labels.map((n) => fmt(n, places));
		const width = Math.max(...ticks.map((label) => label.length)) + 1;
		const line = data.map((v, i) => !active[i] ? "" : `${active[i - 1] ? "L" : "M"}${x(i, data.length).toFixed(2)} ${y(v)}`).join("");
		const fill = data.map((v, i) => {
			if (!active[i]) return "";
			const u = x(i, data.length).toFixed(2);
			return `${active[i - 1] ? "" : "M" + u + " 100"}L${u} ${y(v)}${active[i + 1] ? "" : "L" + u + " 100Z"}`;
		}).join("");
		return `<div class="plot" style="margin-left:max(34px,${width}ch)">
    <div class="axis">${ticks.map((label) => `<span>${label}</span>`).join("")}</div>
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="price-fade" x2="0" y2="1">
        <stop stop-color="#298571" stop-opacity=".24"/>
        <stop offset="1" stop-color="#298571" stop-opacity=".025"/>
      </linearGradient></defs>
      ${data.length > 1 ? `<path class="area" style="fill:url(#price-fade)" d="${fill}"/>` : ""}
      <path class="series-line" d="${line}" vector-effect="non-scaling-stroke"/>
    </svg>
    <div class="vertical" style="left:${x(index, data.length)}%"><span style="top:${y(data[index])}%"></span></div>
    <div class="ticks">${turnLabels(frames)}</div>
  </div>`;
	}
	// src/game/trends.ts
	var measures = [
		"population",
		"prosperity",
		"works",
		"cash"
	];
	function reading(s, measure) {
		if (s.state !== "active" && measure !== "population") return void 0;
		return s[measure] * (measure === "prosperity" || measure === "works" ? 100 : 1);
	}
	function trend(values, miniature) {
		const valid = values.filter((v) => v !== void 0);
		const low = Math.min(...valid), high = Math.max(...valid);
		const points = values.map((value, i) => {
			if (value === void 0) return;
			return {
				x: values.length === 1 ? 50 : i * 100 / (values.length - 1),
				y: high === low ? 50 : 93 - 86 * (value - low) / (high - low)
			};
		});
		const strokes = [];
		let run = [];
		for (const [i, p] of points.entries()) {
			if (!p) continue;
			run.push(p.x.toFixed(2) + "," + p.y.toFixed(2));
			if (points[i + 1]) continue;
			const first = points[i - run.length + 1];
			if (run.length === 1) strokes.push(`<path d="M${p.x} ${p.y}h.01" stroke-width="5"/>`);
			else {
				const line = run.join(" ");
				if (!miniature) strokes.push(`<polygon stroke="none" fill="currentColor" opacity=".12"
        points="${first.x},100 ${line} ${p.x},100"/>`);
				strokes.push(`<polyline points="${line}"/>`);
			}
			run = [];
		}
		return {
			low,
			high,
			points,
			svg: `<svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none"
    stroke="currentColor" stroke-linecap="round" fill="none" stroke-linejoin="round">${strokes.join("")}</svg>`
		};
	}
	// src/game/industryView.ts
	var trades = (ru) => ru ? {
		food: "Пекарня",
		grain: "Мельница",
		wood: "Лесопилка",
		iron: "Железный рудник",
		copper: "Медный рудник",
		stone: "Каменоломня",
		tools: "Кузница",
		cloth: "Ткацкая мастерская"
	} : {
		food: "Bakery",
		grain: "Gristmill",
		wood: "Sawmill",
		iron: "Iron mine",
		copper: "Copper mine",
		stone: "Quarry",
		tools: "Smithy",
		cloth: "Weaving hall"
	};
	var net = (p) => p.revenue - p.wages - p.purchases;
	function deliveries(past, city, good) {
		const start = past.at(-1).settlements[city].founded;
		const period = past.slice(-13).filter((f) => f.turn >= start);
		let local = 0, imported = 0, exported = 0;
		const sellers = /* @__PURE__ */ new Map(), buyers = /* @__PURE__ */ new Map();
		const received = /* @__PURE__ */ new Map(), sent = /* @__PURE__ */ new Map();
		for (let i = 1; i < period.length; i++) {
			local += period[i].markets[city][good].produced;
			for (const lot of period[i - 1].cargo) {
				if (lot.good !== good) continue;
				if (lot.to === city) {
					sellers.set(lot.from, (sellers.get(lot.from) ?? 0) + lot.quantity);
					received.set(lot.from, period[i - 1].turn);
					imported += lot.quantity;
				}
				if (lot.from === city) {
					buyers.set(lot.to, (buyers.get(lot.to) ?? 0) + lot.quantity);
					sent.set(lot.to, period[i - 1].turn);
					exported += lot.quantity;
				}
			}
		}
		return {
			local,
			imported,
			exported,
			sellers,
			buyers,
			received,
			sent,
			turns: period.length - 1
		};
	}
	function industryBook(root, past, city, names, items, ru, link, initial) {
		const t = (en, russian) => ru ? russian : en;
		const fmt = (n, precision = 1) => ru ? n.toFixed(precision).replace(".", ",") : n.toFixed(precision);
		const sign = (n) => (n > 0 ? "+" : "") + fmt(n, 2);
		const percent = (n) => fmt(n * 100, 0) + "%";
		const label = trades(ru);
		const now = past.at(-1);
		const { plants, specialty, project } = now.industry[city];
		const workforce = goods.reduce((n, g) => n + plants[g].workers, 0);
		const workers = t("Workers", "Работники");
		const utilization = t("Utilisation", "Загрузка");
		const eventNames = ru ? {
			expanded: "Расширение оплачено",
			building: "Начало расширения",
			contracted: "Сокращение мощностей",
			closed: "Остановка",
			reopened: "Возобновление работы",
			cancelled: "Заказ отменён"
		} : {
			expanded: "Expansion paid",
			building: "Work ordered",
			contracted: "Capacity cut",
			closed: "Suspended",
			reopened: "Restarted",
			cancelled: "Order withdrawn"
		};
		const time = t("Turn", "Ход");
		const badge = (g) => `<i class="insignia">${icon(g)}</i>`;
		const reason = (why) => why === "demand" ? t("Local shortfall", "Нехватка местной продукции") : t("Operating surplus", "Избыток выручки");
		function construction() {
			if (!project) return "";
			const { delay, good, start } = project;
			const cost = t("Timber 0.5 · Stone 0.25 · Tools 0.125", "Лес 0,5 · Камень 0,25 · Инструменты 0,125");
			const status = delay ? t("Waiting for " + (delay === "cash" ? "funds" : items[delay].toLowerCase()), "Не хватает " + {
				cash: "денег",
				wood: "древесины",
				stone: "камня",
				tools: "инструментов"
			}[delay]) : reason(project.reason) + " · " + (now.turn - start) + "/8";
			return `<button id="works-order" data-select="${good}">${icon("tools")}<span>
      <b>${t("Expansion", "Расширение")} · ${label[good]}</b>
      <strong>${status}</strong><small>${cost}</small></span>${icon("arrow")}</button>`;
		}
		root.innerHTML = `<section class="district">
    <div class="leader">${badge(specialty)}<div>
      <small>${t("Leading industry", "Специализация")}</small><h3>${label[specialty]}</h3></div>
      <button id="industry-map" data-jump="${now.turn}" data-focus="${city}" data-layer="industry"
        data-commodity="${specialty}">${icon("layers")}${t("Map", "Карта")}</button></div>
    <div class="roll"><strong>${t("Workshops", "Предприятия")}</strong><span>${workers}</span><span>${utilization}</span></div>
    <nav class="plants">${goods.map((g) => {
			const p = plants[g];
			return `<button data-plant="${g}" class="${p.active ? "" : "dormant"}" title="${label[g]}">
        ${icon(g)}<span>${label[g]}</span><b>${fmt(p.workers)}</b>
        <em>${p.event === "closed" || p.active ? percent(p.utilized) : t("Idle", "Простой")}</em>
        <i style="width:${percent(p.utilized)}"></i></button>`;
		}).join("")}</nav>
    <div class="payroll">${icon("people")} ${t("Total labour", "Всего занято")} <b>${fmt(workforce)}</b></div>
    <small class="method">${t("Full-time equivalents. Specialisation follows relative output per resident and exports.", "Занятость в полных ставках. Специализация зависит от выпуска на жителя относительно соседей и от экспорта.")}</small>
    ${construction()}</section><section id="plant-view"></section>`;
		const holder = root.querySelector("#plant-view");
		const buttons = root.querySelectorAll("[data-plant]");
		const partner = (flows, dates, g) => [...flows].sort((a, b) => b[1] - a[1]).map(([id, q]) => `<button data-jump="${dates.get(id)}" data-focus="${id}" data-layer="trade" data-commodity="${g}"
        title="${t("Last dispatch · Turn ", "Последняя отправка · Ход ")}${dates.get(id)}">${names[id]} <b>${fmt(q)}</b></button>`).join("") || "—";
		function supply(g) {
			const trade = deliveries(past, city, g);
			if (!trade.turns) return `<small>${t("Deliveries appear after the first trading interval.", "Поставки появятся после первого торгового хода.")}</small>`;
			const sources = Object.keys(inputs[g]);
			const inputRows = (sources.length ? sources : [g]).map((raw) => {
				const { local, imported, sellers, received } = deliveries(past, city, raw);
				const share = local + imported ? percent(imported / (local + imported)) : "—";
				return `<div class="flows"><span>${icon(raw)}${items[raw]}</span>
        <strong>${share}</strong><div>${partner(sellers, received, raw)}</div></div>`;
			}).join("");
			return `<div class="connections"><h3>${t("Trade", "Торговля")} <small>${t("Last", "За")} ${trade.turns} ${t(trade.turns === 1 ? "turn" : "turns", "ход.")}</small></h3>
      <div class="flows subtitle"><span>${t("Supply", "Снабжение")}</span><span>${t("Import", "Импорт")}</span><span>${t("Delivered by", "Поставщики")}</span></div>
      ${inputRows}
      <div class="flows"><span>${icon("arrow")}${t("Exports", "Экспорт")}</span>
        <strong>${fmt(trade.exported)}</strong><div>${partner(trade.buyers, trade.sent, g)}</div></div>
      <small>${t("Import share of output + deliveries. Select a partner to see the last dispatch.", "Доля импорта в выпуске и поставках. Нажмите на город, чтобы увидеть последнюю отправку.")}</small></div>`;
		}
		function journal(g) {
			const events = past.slice().reverse().flatMap((f) => {
				const d = f.industry?.[city], p = d?.plants[g], event = p?.event;
				if (!p || !event) return [];
				const detail = event === "expanded" ? fmt(p.investment, 2) + t(" d", " пенс.") : event === "building" ? reason(d.project.reason) : event === "cancelled" ? t("24 turns on hold", "24 хода ожидания") : event === "reopened" ? t("Shortage", "Дефицит") : t("Losses and unsold stock", "Убытки и затоваривание");
				return [`<button data-jump="${f.turn}" data-focus="${city}" data-layer="industry" data-commodity="${g}">
        <time>${time} ${f.turn}</time><span>${eventNames[event]} · ${detail}</span>${icon("arrow")}</button>`];
			}).slice(0, 3).join("");
			return events ? `<div class="decisions">${events}</div>` : "";
		}
		function inspect(g) {
			buttons.forEach((b) => b.setAttribute("aria-pressed", String(g === b.dataset.plant)));
			const p = plants[g], m = now.markets[city][g];
			const current = past.slice(-48).filter((f) => f.turn >= now.settlements[city].founded);
			const chart = (name, value, read) => `<div><span>${name}</span><b>${value}</b>${trend(current.map(read), false).svg}</div>`;
			const limits = {
				inputs: t("Short of inputs", "Не хватает сырья"),
				labour: t("Short of labour", "Не хватает рабочих"),
				deposit: t("Limited by deposits", "Истощение залежей")
			};
			const status = p.event ? eventNames[p.event] : !p.active ? t("Suspended", "Приостановлено") : p.limit ? limits[p.limit] : m.produced > 0 ? t("Operating", "В работе") : t("No output", "Нет выпуска");
			const cost = (title, n) => `<div>${title}<b>${fmt(n, 2)}</b></div>`;
			holder.innerHTML = `<div class="plant-heading">${workshop(g)}
      <div><small>${items[g]} · ${time} ${now.turn}</small><h3>${label[g]}</h3>
        <strong class="${p.active ? "" : "idle"}">${status}</strong></div>
      ${now.turn <= 1200 ? `<a id="plant-link" href="${link}&amp;plant=${g}" target="_blank" rel="noopener">${t("Link", "Ссылка")}</a>` : ""}</div>
      <div class="industrial-charts" title="${time} ${current[0].turn}–${now.turn}">
        ${chart(t("Output", "Выпуск"), fmt(m.produced), (f) => f.markets[city][g].produced)}
        ${chart(workers, fmt(p.workers), (f) => f.industry[city].plants[g].workers)}
        ${chart(utilization, percent(p.utilized), (f) => f.industry[city].plants[g].utilized)}
        ${chart(t("Capital", "Капитал"), fmt(p.capital, 2), (f) => f.industry[city].plants[g].capital)}
      </div>
      <div class="cashflow">
        <h3>${t("Operating balance", "Операционный итог")} <small>${t("pence", "пенсы")}</small>
          <strong class="${net(p) < 0 ? "idle" : ""}">${sign(net(p))}</strong></h3>
        <div>${cost(t("Sales", "Выручка"), p.revenue)}${cost(t("Inputs", "Закупки"), p.purchases)}
          ${cost(t("Wages", "Зарплаты"), p.wages)}${cost(t("Investment", "Вложения"), p.investment)}</div>
        <small>${t("Sales less purchases and wages this turn. Investment is separate.", "Выручка за ход за вычетом закупок и зарплат. Вложения учтены отдельно.")}</small>
      </div>${supply(g)}${journal(g)}`;
		}
		root.querySelectorAll("[data-plant],[data-select]").forEach((b) => {
			b.onclick = () => inspect(b.dataset.plant ?? b.dataset.select);
		});
		inspect(initial ?? specialty);
	}
	// src/game/enquiry.ts
	var pct = (x) => Math.round(100 * x) + "%";
	var building = (s) => Math.min(s.coverage.stone, s.coverage.tools);
	var material = (s) => s.coverage.stone < s.coverage.tools ? "stone" : "tools";
	function investigate(frames, town, names, ru) {
		const findings = [];
		const { id } = town;
		const t = (en, russian) => ru ? russian : en;
		const label = ru ? {
			food: "Еда",
			grain: "Зерно",
			wood: "Лес",
			stone: "Камень",
			iron: "Железо",
			copper: "Медь",
			tools: "Инструменты",
			cloth: "Ткань"
		} : {
			food: "Food",
			grain: "Grain",
			wood: "Timber",
			stone: "Stone",
			iron: "Iron",
			copper: "Copper",
			tools: "Tools",
			cloth: "Cloth"
		};
		const num = (x) => ru ? x.toFixed(2).replace(".", ",") : x.toFixed(2);
		const wellbeing = t("Prosperity", "Достаток");
		const works = t("Infrastructure", "Инфраструктура");
		const local = (f) => f.settlements[id];
		let live = 0, lastPrice = -Infinity, lastShortage = -Infinity;
		frames.forEach((frame, i) => {
			const { turn } = frame;
			const s = local(frame);
			const previous = frames[i - 1]?.turn === turn - 1 ? frames[i - 1] : void 0;
			const before = previous && local(previous);
			const note = (kind, title, detail, refs = {}) => findings.push({
				turn,
				kind,
				title,
				detail,
				...refs
			});
			for (const { from, to, kind, people, reason, decision } of frame.events) {
				if (from !== id && to !== id) continue;
				const partner = from === id ? to : from;
				const route = `${names[from]} → ${names[to]} · ${people} ${t("people", "чел.")}`;
				if (kind === "road" || kind === "disuse") {
					const open = kind === "road";
					const detail = open ? reason === "land" ? t("The road connects the new settlement to its founders.", "Дорога связала поселение с родным городом.") : t("Builders connected markets with different prices.", "Цены на рынках различались. Строители проложили дорогу.") : reason === "upkeep" ? t("One end of the road is now uninhabited.", "На одном конце пути больше никто не живёт.") : t("Traffic stopped and upkeep fell short.", "Грузы перестали ходить. Дороге не хватало ухода.");
					note("trade", (open ? t("Road opened", "Открыта дорога") : t("Road closed", "Закрыта дорога")) + " · " + names[partner], detail, { partner });
				} else if (kind === "growth" || kind === "decline") {
					const title = kind === "growth" ? t("Infrastructure expanded", "Развитие инфраструктуры") : t("Infrastructure declined", "Износ инфраструктуры");
					const measured = s.state === "active" ? s : before;
					const detail = measured ? `${works} ${pct(measured.works)} · ${label.stone} ${pct(measured.coverage.stone)} · ${label.tools} ${pct(measured.coverage.tools)}` : t("A change of at least 20 percentage points in infrastructure.", "Инфраструктура изменилась минимум на 20 п. п.");
					note("works", title, s.state !== "active" && before ? t("Previous turn · ", "Прошлый ход · ") + detail : detail);
				} else if (kind === "founding" || kind === "return") {
					const founded = kind === "founding";
					note("people", names[to] + (founded ? t(" founded", " · основание") : t(" resettled", " · возвращение")), route + (founded ? t(". Settlers took a share of workshop capital.", " Переселенцы взяли часть капитала мастерских.") : t(". The old workshops reopened.", " Старые мастерские снова открылись.")), { partner });
				} else if (kind === "abandonment") {
					let detail = route;
					if (decision && decision.trigger !== "prospects") {
						detail += ` · ${t("Turn", "Ход")} ${decision.turn} · `;
						detail += decision.trigger === "population" ? t(`Only ${decision.population} residents remained (minimum 12).`, `Осталось ${decision.population} чел. при минимуме 12.`) : t(`Distress ${num(decision.distress)} (threshold 9) · Infrastructure ${pct(decision.works)}.`, `Упадок ${num(decision.distress)} (порог 9) · Инфраструктура ${pct(decision.works)}.`);
						if (decision.turn < turn) detail += t(" Residents waited for the last deliveries.", " Жители дождались последних поставок.");
					}
					note("people", t("Last residents left", "Уехали последние жители") + " · " + names[from], detail, { partner });
				} else {
					const a = frame.settlements[from], b = frame.settlements[to];
					note("people", route, decision?.trigger === "prospects" ? `${t("Prospects", "Привлекательность")} +${num(decision.gap)} · ${wellbeing} ${pct(decision.fromProsperity)} → ${pct(decision.toProsperity)} · ${works} ${pct(a.works)} → ${pct(b.works)}. ${t("The score also reflects crowding.", "Оценка учитывает и плотность населения.")}` : t("The move reflects prosperity, infrastructure and crowding.", "При переезде важны достаток, инфраструктура и плотность населения."), { partner });
				}
			}
			if (!previous || s.founded === turn || s.state !== "active") {
				live = 0;
				lastPrice = lastShortage = -Infinity;
			}
			if (s.state !== "active" || s.founded === turn) return;
			live++;
			const market = frame.markets[id];
			if (live >= 4 && turn - lastShortage >= 6) {
				const recent = frames.slice(i - 2, i + 1).map(local);
				const start = local(frames[i - 3]);
				const low = (read) => read(start) >= .65 && recent.every((city) => read(city) < .65);
				const food = low((city) => city.coverage.food);
				const repairs = low(building);
				if (food || repairs || low((city) => city.coverage.cloth)) {
					const good = food ? "food" : repairs ? material(s) : "cloth";
					const construction = !food && repairs;
					const title = construction ? t("Building supplies ran short", "Стройке не хватает материалов") : food ? t("Food shortage", "Нехватка еды") : t("Cloth shortage", "Нехватка ткани");
					const detail = construction ? `${label.stone} ${pct(s.coverage.stone)} · ${label.tools} ${pct(s.coverage.tools)} · ${t("Work completed", "Выполнено работ")} ${pct(building(s))}.` : `${label[good]} ${pct(s.coverage[good])} · ${t("Weight in living standards", "Вес в оценке уровня жизни")} ${food ? 52 : 24}% · ${wellbeing} ${pct(start.prosperity)} → ${pct(s.prosperity)}.`;
					note(construction ? "works" : "supply", title + t(" · 3 turns", " · 3 хода"), detail, { good });
					lastShortage = turn;
				}
			}
			if (live >= 7 && turn - lastPrice >= 18) {
				const old = frames[i - 6].markets[id];
				const ratio = (g) => market[g].price / old[g].price;
				const good = goods.filter((g) => old[g].price > 0 && market[g].demand > market[g].supply && ratio(g) >= 1.5).sort((a, b) => ratio(b) - ratio(a))[0];
				if (good) {
					const m = market[good];
					note("trade", `${label[good]} · +${pct(ratio(good) - 1)} ${t("in 6 turns", "за 6 ходов")}`, `${t("Price", "Цена")} ${num(old[good].price)} → ${num(m.price)} · ${t("Demand", "Спрос")} ${num(m.demand)} · ${t("Supply", "Предложение")} ${num(m.supply)}`, { good });
					lastPrice = turn;
				}
			}
			if (live >= 13 && turn % 12 === 0) {
				function share(g, end) {
					let imports = 0, output = 0;
					for (let j = end - 5; j <= end; j++) {
						imports += frames[j - 1].markets[id][g].imported;
						output += frames[j].markets[id][g].produced;
					}
					return imports + output > 0 ? imports / (imports + output) : void 0;
				}
				const change = goods.flatMap((good) => {
					const a = share(good, i - 6), b = share(good, i);
					return a !== void 0 && b !== void 0 && a > .5 !== b > .5 && Math.abs(a - b) >= .4 ? [{
						good,
						a,
						b,
						delta: Math.abs(a - b)
					}] : [];
				}).sort((a, b) => b.delta - a.delta)[0];
				if (change) {
					const { good, a, b } = change;
					const sources = /* @__PURE__ */ new Map();
					for (const f of frames.slice(i - 6, i)) for (const lot of f.cargo) if (lot.to === id && lot.good === good) sources.set(lot.from, (sources.get(lot.from) ?? 0) + lot.quantity);
					const partner = [...sources].sort((a, b) => b[1] - a[1])[0]?.[0];
					const supply = t("Imports in new supply over two 6-turn periods", "Доля ввоза в поступлениях за два периода по 6 ходов");
					const source = partner ? t(" · Top supplier ", " · Главный поставщик ") + names[partner] : "";
					note("trade", label[good] + " · " + (b > a ? t("imports took the lead", "преобладает ввоз") : t("local output took the lead", "выросла доля местного выпуска")), `${supply} · ${pct(a)} → ${pct(b)}${source}`, partner ? {
						good,
						partner
					} : { good });
				}
			}
			if (i === frames.length - 1 && turn - (findings.at(-1)?.turn ?? -Infinity) >= 6) {
				const good = material(s);
				note("supply", `${wellbeing} · ${pct(s.prosperity)}`, t(`Needs met · food ${pct(s.coverage.food)}, cloth ${pct(s.coverage.cloth)}, building ${pct(building(s))}. Food carries the most weight.`, `Обеспечение · еда ${pct(s.coverage.food)}, ткань ${pct(s.coverage.cloth)}, стройка ${pct(building(s))}. Еда сильнее всего влияет на достаток.`), { good: building(s) < s.coverage.food ? good : "food" });
			}
		});
		return findings.sort((a, b) => b.turn - a.turn);
	}
	// src/game/dossier.ts
	function openDossier(dialog, past, town, seed, founded, names, items, ru, plant) {
		const t = (en, russian) => ru ? russian : en;
		const fmt = (n, digits = 1) => ru ? n.toFixed(digits).replace(".", ",") : n.toFixed(digits);
		const label = t("Turn", "Ход");
		const date = (turn) => t("Year ", "Год ") + Math.ceil(turn / 48) + " · " + label + " " + turn;
		const { id } = town;
		const now = past.at(-1);
		const district = now.industry?.[id];
		const permalink = (turn) => "?" + new URLSearchParams({
			seed: String(seed),
			town: id,
			turn: String(turn),
			lang: ru ? "ru" : "en",
			...now.industry ? { industry: "1" } : {}
		});
		const link = (turn, title) => turn > 0 && turn <= 1200 ? `<a href="${permalink(turn)}" target="_blank" rel="noopener">${title}</a>` : title;
		const s = now.settlements[id];
		const active = s.state === "active";
		const history = past.filter((f) => f.settlements[id].state !== "wild");
		const first = history[0].turn;
		const records = history.map((f) => f.settlements[id]);
		const findings = investigate(history, town, names, ru);
		const started = founded ? t("Founded", "Основание") + " · " + date(founded) : t("Settled before the first census", "Существует с начала летописи");
		const returned = s.founded > founded ? t("Resettled", "Повторное заселение") + " · " + date(s.founded) : "";
		const camp = s.population < 28 || s.founded > 0 && now.turn - s.founded < 18;
		const labels = ru ? {
			population: "Население",
			prosperity: "Достаток",
			works: "Инфраструктура",
			cash: "Сбережения"
		} : {
			population: "Population",
			prosperity: "Prosperity",
			works: "Infrastructure",
			cash: "Savings per head"
		};
		const value = (m, n) => n === void 0 || !Number.isFinite(n) ? "—" : m === "population" ? String(n) : m === "cash" ? fmt(n, 2) : fmt(n) + "%";
		const categories = ru ? {
			all: "Все",
			people: "Люди",
			supply: "Снабжение",
			works: "Стройки",
			trade: "Торговля"
		} : {
			all: "All",
			people: "People",
			supply: "Supply",
			works: "Works",
			trade: "Trade"
		};
		const kinds = {
			people: "people",
			supply: "food",
			works: "tools",
			trade: "arrow"
		};
		const layers = {
			people: "migration",
			supply: "prices",
			works: "infrastructure",
			trade: "trade"
		};
		const entries = findings.map((f) => `<button data-jump="${f.turn}" data-kind="${f.kind}" data-focus="${id}"
    data-layer="${f.kind === "trade" && !f.good ? "infrastructure" : layers[f.kind]}" ${f.good ? `data-commodity="${f.good}"` : ""}>
    <time>${label}<b>${f.turn}</b></time><i>${icon(f.good ?? kinds[f.kind])}</i>
    <span><b>${f.title}</b><small>${f.detail}</small></span>${icon("arrow")}</button>`).join("");
		const signature = [...natural].sort((a, b) => town.resources[b] - town.resources[a]).slice(0, 3);
		const annual = records.slice(-48);
		const delta = (n) => n > 0 ? "+" + n : n;
		const growth = annual.reduce((n, a) => n + a.growth, 0);
		const moves = annual.reduce((n, a) => n + a.netMigration, 0);
		const advantages = !active ? t("Workshops are dormant. Settlers can reopen them.", "Мастерские законсервированы. Переселенцы могут запустить их снова.") : s.works === 0 ? t("No infrastructure bonus. Stone and tools are needed to rebuild.", "Бонусов от инфраструктуры пока нет. Для строительства нужны камень и инструменты.") : `${t("Housing bonus", "Вместимость жилья")} <b>+${fmt(.68 * s.works * town.population)}</b><br>
      ${t("Seasonal capacity before limits", "Мощность до ограничений")} <b>+${fmt(13 * s.works)} ${t("pp", "п. п.")}</b>`;
		const rows = measures.map((m) => {
			const data = records.map((a) => reading(a, m));
			return `<button data-series="${m}" aria-pressed="false">
      <span>${labels[m]}</span><b>${value(m, data.at(-1))}</b>${trend(data, true).svg}</button>`;
		}).join("");
		const needs = active && s.founded !== now.turn ? `<section class="needs">
    <h3>${t("Household needs", "Потребности жителей")}</h3>
    ${[
			"food",
			"cloth",
			"stone",
			"tools"
		].map((g) => `<div>${icon(g)}${items[g]}
      <meter min="0" max="1" value="${s.coverage[g]}"></meter><b>${fmt(100 * s.coverage[g], 0)}%</b></div>`).join("")}
    <p>${t("Construction completed", "Выполнено работ")} <b>${fmt(100 * Math.min(s.coverage.stone, s.coverage.tools))}%</b> ·
      ${t("limited by the scarcer of stone and tools.", "темп задаёт более дефицитный материал.")}</p></section>` : "";
		dialog.innerHTML = `<div class="dossier">
    <div class="panorama">
      ${skyline(town, s, seed, camp, district?.specialty)}${heraldry(town, seed)}
      <div class="placard"><small>${active ? date(now.turn) : t("Abandoned", "Покинуто") + " · " + date(now.turn)}</small>
        <h2 id="modal-title">${names[id]}</h2><span id="founded">${link(founded, started)}</span>${returned ? `<span>${link(s.founded, returned)}</span>` : ""}</div>
      ${control("close", t("Close", "Закрыть"))}
    </div>
    ${district ? `<nav class="record-tabs">
      <button id="record-overview">${t("Overview", "Обзор")}</button>
      <button id="record-industry">${icon(district.specialty)}${t("Industry", "Промышленность")}</button>
    </nav><div id="industries" hidden></div>` : ""}
    <div class="book-pages">
      <section class="town-survey">
        <nav class="series-tabs" aria-label="${t("City indicators", "Показатели города")}">${rows}</nav>
        <div class="trend-heading"><strong id="measure-name"></strong>
          <span>${label} <b id="inspect-turn"></b> · <output for="town-cursor" id="reading"></output></span></div>
        <div id="town-trend"></div>
        <div class="inspect-controls">
          <span>${first}</span><input id="town-cursor" type="range" min="${first}" max="${now.turn}" value="${now.turn}"
            aria-label="${t("Inspect a turn", "Выбрать ход")}" ${first === now.turn ? "disabled" : ""}><span>${now.turn}</span>
          <button id="visit-turn" data-focus="${id}">${t("View on map", "На карте")} ${icon("arrow")}</button>
        </div>
        <div id="turn-note"></div>
        <div class="census"><span>${t("Last", "За")} ${annual.length} ${t(annual.length === 1 ? "turn" : "turns", "ход.")}</span>
          <span>${t("Natural change", "Прирост")} <b>${delta(growth)}</b></span>
          <span>${t("Migration", "Миграция")} <b>${delta(moves)}</b></span></div>
        <div class="local-facts"><section><h3>${t("Local advantages", "Преимущества")}</h3>
          <div class="endowments">${signature.map((g) => `<span>${icon(g)}${items[g]} <b>${fmt(town.resources[g] * 100, 0)}%</b></span>`).join("")}</div>
          <small>${t("Relative resource abundance", "Богатство природных ресурсов")}</small><p>${advantages}</p></section>${needs}</div>
      </section>
      <section class="inquiry">
        <h3>${t("What changed here?", "Что изменилось?")}</h3>
        <nav aria-label="${t("Filter events", "Фильтр событий")}">${Object.entries(categories).map(([k, name]) => `<button data-filter="${k}" aria-pressed="${k === "all"}">${name}</button>`).join("")}</nav>
        <div id="findings">${entries}<p id="no-events" ${entries ? "hidden" : ""}>
          ${t("No events of this kind in the visible period.", "За этот период таких событий нет.")}</p></div>
        <small>${t("Select an event to revisit it on the map.", "Выберите событие, чтобы увидеть его на карте.")}
        ${now.turn <= 1200 ? link(now.turn, t("Link to this record", "Ссылка на карточку")) : ""}</small>
      </section>
    </div>
  </div>`;
		const root = dialog.querySelector(".dossier");
		const byId = (id) => root.querySelector("#" + id);
		const cursor = byId("town-cursor");
		const plot = byId("town-trend");
		const visit = byId("visit-turn");
		const controls = root.querySelectorAll("[data-series]");
		function explain(i, m) {
			const here = records[i];
			const turn = history[i].turn;
			const change = findings.find((f) => f.turn === turn && f.kind === "people");
			if (m === "population" && change) return change.title + " · " + change.detail;
			if (here.state !== "active") return t("The settlement is deserted. Its market is closed.", "Поселение опустело. Рынок закрыт.");
			if (here.founded === turn) return t("The first market session will take place next turn.", "Первые торги пройдут на следующем ходу.");
			if (m === "population") return t("Natural change", "Прирост") + " " + delta(here.growth) + " · " + t("Migration", "Миграция") + " " + delta(here.netMigration) + " · " + t("Housing capacity", "Вместимость жилья") + " " + fmt(town.population * (.79 + .68 * here.works), 0);
			if (m === "cash") return t("Household savings per resident", "Сбережения на человека") + " · " + fmt(here.cash * here.population, 2) + " ÷ " + here.population;
			const { stone, tools, food, cloth } = here.coverage;
			const built = Math.min(stone, tools);
			if (m === "works") {
				const prior = records[i - 1];
				return t("Work completed", "Выполнено работ") + " " + fmt(100 * built) + "%" + (prior ? " · " + t("Upkeep needed", "Для поддержания") + " " + fmt(60 + 34 * prior.works) + "%" : "") + (stone === tools ? "" : " · " + t("Limiting input", "Ограничение") + " — " + items[stone < tools ? "stone" : "tools"].toLowerCase());
			}
			return t("Needs met", "Обеспеченность") + " " + fmt(52 * food + 24 * cloth + 24 * built) + "% · " + t("Food counts for 52%, cloth 24% and construction 24%.", "Веса в расчёте — еда 52%, ткань 24%, стройка 24%.");
		}
		const events = root.querySelectorAll("#findings button");
		function chart(m) {
			controls.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.series === m)));
			const data = records.map((a) => reading(a, m));
			const { svg, low, high, points } = trend(data, false);
			const axis = !Number.isFinite(high) ? "" : high === low ? `<span>${value(m, high)}</span>` : `<span>${value(m, high)}</span><span>${value(m, low)}</span>`;
			const ticks = [...new Set(findings.filter((f) => f.kind === "people").map((f) => f.turn))].map((turn) => `<span class="milestone" style="left:${(turn - first) * 100 / Math.max(1, now.turn - first)}%"></span>`);
			plot.innerHTML = `<div>${axis}</div><div class="plot-field">${ticks.join("")}${svg}<i></i></div>`;
			plot.dataset.measure = m;
			byId("measure-name").textContent = labels[m];
			const area = plot.querySelector(".plot-field");
			const marker = area.querySelector("i");
			function inspect(turn) {
				const i = turn - first;
				const point = points[i];
				marker.style.left = (history.length === 1 ? 50 : 100 * i / (history.length - 1)) + "%";
				marker.classList.toggle("absent", !point);
				marker.style.setProperty("--height", (point?.y ?? 0) + "%");
				byId("inspect-turn").textContent = String(turn);
				byId("reading").textContent = value(m, data[i]);
				byId("turn-note").textContent = explain(i, m);
				cursor.setAttribute("aria-valuetext", label + " " + cursor.value + " · " + value(m, data[cursor.valueAsNumber - first]));
				visit.dataset.jump = cursor.value;
				visit.dataset.layer = {
					population: "population",
					prosperity: "prosperity",
					works: "infrastructure",
					cash: "prosperity"
				}[m];
				events.forEach((b) => b.classList.toggle("at-cursor", Number(b.dataset.jump) === turn));
			}
			const restore = () => inspect(cursor.valueAsNumber);
			cursor.oninput = restore;
			events.forEach((b) => {
				b.onpointerenter = (e) => {
					if (e.pointerType === "mouse") inspect(Number(b.dataset.jump));
				};
				b.onfocus = () => inspect(Number(b.dataset.jump));
				b.onblur = b.onpointerleave = restore;
			});
			area.onclick = (event) => {
				const rect = area.getBoundingClientRect();
				cursor.valueAsNumber = first + Math.round((event.clientX - rect.left) / rect.width * (now.turn - first));
				restore();
			};
			restore();
		}
		controls.forEach((b) => b.onclick = () => chart(b.dataset.series));
		chart("population");
		const filters = root.querySelectorAll("[data-filter]");
		filters.forEach((button) => button.onclick = () => {
			filters.forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
			const filter = button.dataset.filter;
			root.querySelectorAll("[data-kind]").forEach((b) => b.hidden = filter !== "all" && b.dataset.kind !== filter);
			byId("no-events").hidden = !!root.querySelector("[data-kind]:not([hidden])");
			byId("findings").scrollTop = 0;
		});
		if (district) {
			const overview = byId("record-overview"), industry = byId("record-industry");
			const panel = byId("industries");
			const survey = root.querySelector(".book-pages");
			const show = (open) => {
				survey.hidden = open;
				panel.hidden = !open;
				overview.setAttribute("aria-pressed", String(!open));
				industry.setAttribute("aria-pressed", String(open));
				if (open && !panel.childElementCount) industryBook(panel, history, id, names, items, ru, permalink(now.turn), plant);
				(open ? panel : survey).scrollTop = 0;
			};
			overview.onclick = () => show(false);
			industry.onclick = () => show(true);
			show(!!plant);
		}
		dialog.showModal();
		dialog.scrollTop = 0;
	}
	// src/game/main.ts
	var workerUrl = URL.createObjectURL(new Blob(["(function(){var e=(e,t)=>()=>(t||(e((t={exports:{}}).exports,t,t.exports),e=null),t.exports);function t(e){return typeof e==`number`&&Number.isFinite(e)}function n(e,n){if(!t(e))throw Error(`${n} must be a finite number, got ${r(e)}`)}function r(e){return typeof e==`number`?Number.isNaN(e)?`NaN`:e.toString():JSON.stringify(e)}function i(e){if(n(e.seed,`RngKey.seed`),n(e.tick,`RngKey.tick`),e.phase.length===0)throw Error(`RngKey.phase must be a non-empty string`);if(e.key.length===0)throw Error(`RngKey.key must be a non-empty string`);return a(JSON.stringify([e.seed,e.tick,e.phase,e.key]))}function a(e){let t=3735928559,n=1103547991;for(let r=0;r<e.length;r++){let i=e.charCodeAt(r);t=Math.imul(t^i,2654435761),n=Math.imul(n^i,1597334677)}return t=Math.imul(t^t>>>16,2246822507),t^=Math.imul(n^n>>>13,3266489909),n=Math.imul(n^n>>>16,2246822507),n^=Math.imul(t^t>>>13,3266489909),(4294967296*(2097151&n)+(t>>>0))/9007199254740992}var o=1672,s=941,c=e=>Math.min(1,Math.max(0,e)),l=(e,t,n)=>e+(t-e)*n,u=(e,t)=>Math.hypot(e.x-t.x,e.y-t.y);function d(e,t,n){let r=Math.ceil(o/n)+2,i=Float32Array.from({length:r*(Math.ceil(s/n)+2)},(n,r)=>2*e(t+r)-1),a=e=>e*e*(3-2*e);return(e,t)=>{let o=e/n,s=t/n,c=Math.floor(s)*r+Math.floor(o),u=a(o%1);return l(l(i[c],i[c+1],u),l(i[c+r],i[c+r+1],u),a(s%1))}}function f(e,t){let n=6.28*e(`bend`),r=6.28*e(`delta`),i=6.28*e(`source`),a=e=>s*(.5+.135*Math.sin(6*e+n)+.087*Math.sin(13*e+r)+.043*Math.sin(28*e+i)+.017*Math.sin(67*e+r)+.007*Math.sin(137*e+n)),c=Array.from({length:210},(e,n)=>({x:t?8*n:o-8*n,y:a(n/209)})),d=[c];for(let i=0;i<6;i++){let f=c[Math.floor(33+24*i+15*e(`mouth`+i))],p=i%2?s:0,m=6.28*e(`meander`+i),h=95+135*e(`reach`+i),g=Math.ceil(u(f,{x:f.x+h,y:p})/8),_=Array.from({length:g},(e,i)=>{let s=1-i/g,c=Math.sin(s*Math.PI)*(37*Math.sin(10*s+m)+14*Math.sin(23*s+r)+5*Math.sin(46*s+n)),u=f.x+(t?-1:1)*(h*s+c);return{x:u,y:l(a(t?u/o:1-u/o),p,s)}});d.push([..._,f])}return d}function p(e,t,n){let r=Math.ceil(o/6)+1,i=Math.ceil(s/6)+1,a=new Float32Array(r*i);for(let e of n)for(let t of e){let e=t.x/6,n=t.y/6;for(let t=Math.max(0,Math.ceil(n-18));t<=Math.min(157,n+18);t++)for(let i=Math.max(0,Math.ceil(e-18));i<=Math.min(279,e+18);i++){let o=t*r+i;a[o]=Math.max(a[o],1-Math.sqrt((e-i)**2+(n-t)**2)/18)}}let u=d(e,`massif`,355),f=d(e,`hills`,138),p=d(e,`rock`,59),m=d(e,`detail`,24),h=d(e,`rain`,165),g=d(e,`veins`,203),_=6.28*e(`shore`),v=[];for(let e=0;e<i;e++)for(let n=0;n<r;n++){let r=6*n,i=6*e,l=t?r/o:1-r/o,d=i/s,y=a[v.length],b=u(r,i),x=f(r,i),S=p(r,i),C=m(r,i),w=.08+.72*Math.abs(2*d-1)+Math.max(0,.35-1.65*l)+.39*b+.24*x+.13*S+.06*C,T=5*(.89-l)+c(24*(1-l))*(.26*Math.sin(10*d+_)+.23*x+.21*S+.13*C),E=Math.min(Math.max(T,2*(.82+.015*Math.sin(31*d+_)-l)),.07+.93*c(w)*(1-.86*y)),D=c(.55+.64*h(r,i)+.23*S+.19*C-.53*y-2*Math.max(0,E-.55)),O=c(.69+.44*y-.57*E-.31*D+.11*x),k=c(.12+.72*E+.42*g(r,i)+.18*S);v.push(E<0?{elevation:E,forest:0,fertility:0,ore:0}:{elevation:E,forest:D,fertility:O,ore:k})}function y(e,t){let n=c(e/o)*o/6,i=c(t/s)*s/6,a=Math.floor(i)*r+Math.floor(n);function u(e){return l(l(v[a][e],v[a+1][e],n%1),l(v[a+r][e],v[a+r+1][e],n%1),i%1)}return{elevation:u(`elevation`),forest:u(`forest`),fertility:u(`fertility`),ore:u(`ore`)}}let b=Array.from({length:i},(e,n)=>{let r=Math.floor(o*.78/6)*6;for(;r<o&&y(t?r:o-r,n*6).elevation>=0;)r+=6;return r-6});for(let e=1;e<i;e++)b[e]=Math.min(b[e],b[e-1]+6);for(let e=156;e>=0;e--)b[e]=Math.min(b[e],b[e+1]+6);return{terrain:y,inland:(e,n)=>b[Math.round(n/6)]-(t?e:o-e)}}var m={grain:[[`Goldfield`,`Златополь`],[`Millford`,`Мельники`],[`Meadwell`,`Луговое`],[`Ryehill`,`Ржаницы`]],wood:[[`Pinewood`,`Сосновск`],[`Oakmere`,`Дубравино`],[`Birchwood`,`Берёзовка`],[`Alderwick`,`Ольхово`]],stone:[[`Highcourt`,`Вышеград`],[`Greycliff`,`Утёсово`],[`Stonegate`,`Каменск`],[`Whitewall`,`Белогорье`]],iron:[[`Ironfell`,`Горн`],[`Redforge`,`Рудница`],[`Blacktor`,`Черногор`],[`Anvilton`,`Кузнецк`]],copper:[[`Copperton`,`Медянка`],[`Verdale`,`Зелёный Дол`],[`Brassford`,`Медный Яр`],[`Redrock`,`Рыжий Лог`]]},h=Object.keys(m);function g(e,{terrain:t,inland:n},r){let i=4+Math.floor(e(`count`)*5),a=i+3+Math.floor(e(`frontier`)*2),l=[],f=r.flat();for(let r=152;r<=796;r+=31)for(let i=145;i<=1532;i+=31){let a=t(i,r);if(n(i,r)<70||a.elevation>.61)continue;let o=1/0;for(let e of f)o=Math.min(o,(i-e.x)**2+(r-e.y)**2);if(o<576)continue;let s=.27*a.fertility+.16*a.forest+.21*a.ore+.26*c(1-o/105**2)+.27*e(`plot`+i+`:`+r);l.push({x:i,y:r,quality:s,spacing:1/0})}let p=d(e,`copper`,330),g=[];for(let e=0;e<a;e++){let n=-1/0,r;for(let t of l){if(t.spacing<185)continue;let i=e===0?t.quality-u(t,{x:o/2,y:s/2})/760:(t.quality+.86)*Math.min(t.spacing,560);i>n&&(r=t,n=i)}if(!r)break;for(let e of l)e.spacing=Math.min(e.spacing,u(e,r));let{x:i,y:a}=r,c={grain:0,wood:0,stone:0,iron:0,copper:0};for(let e=a-96;e<=a+96;e+=24)for(let n=i-96;n<=i+96;n+=24){let r=t(n,e);if(r.elevation<0)continue;let i=.5+.43*p(n,e);c.grain+=r.fertility,c.wood+=r.forest,c.stone+=r.elevation**2,c.iron+=r.ore*(1-i),c.copper+=r.ore*i}g.push({x:i,y:a,resources:c})}for(let e of h){let t=g.map(t=>t.resources[e]),n=Math.min(...t),r=Math.max(...t);for(let t of g)t.resources[e]=r===n?1:Math.round(1e8*(t.resources[e]-n)/(r-n))/1e8}let _=new Set;return g.map((t,n)=>{let r=[...h].sort((e,n)=>t.resources[n]-t.resources[e]).flatMap(e=>[...m[e]].filter(([e])=>!_.has(e))),[a,o]=r[Math.floor(e(`name`+n)*Math.min(4,r.length))];return _.add(a),{...t,id:`c`+n,frontier:n>=i,name:{en:a,ru:o},population:78+Math.floor(e(`population`+n)*68)}})}function _(e,{terrain:t,inland:n},r){let i=Math.floor(o/18),a=Array.from({length:4784},(e,a)=>{let o=18*(a%i+.2+.6*r(`roadX`+a)),s=18*(Math.floor(a/i)+.2+.6*r(`roadY`+a)),{elevation:c,forest:l}=t(o,s);return{x:o,y:s,cost:n(o,s)<36?1/0:1+.26*l+15*Math.max(0,c-.35)**2}}),s=e=>Math.floor(e.y/18)*i+Math.floor(e.x/18),c=[-93,-92,-91,-1,1,91,i,93];function l(e,t){let n=s(e),r=s(t),o=new Set([n]),l=new Int32Array(a.length),d=new Float64Array(a.length).fill(1/0),f=new Float64Array(a.length);for(d[n]=0;o.size;){let e=-1;for(let t of o)(e<0||f[t]<f[e])&&(e=t);if(e===r)break;o.delete(e);for(let t of c){let n=e+t;if(!a[n]||Math.abs(n%i-e%i)>1)continue;let s=d[e]+u(a[e],a[n])*a[n].cost;s>=d[n]||(d[n]=s,f[n]=s+u(a[n],a[r]),l[n]=e,o.add(n))}}if(!Number.isFinite(d[r]))throw Error(`No road to `+t.id);let p=[{x:t.x,y:t.y}];for(let e=l[r];e!==n;e=l[e])p.push(a[e]);return p.push({x:e.x,y:e.y}),p.reverse(),p.map((e,t)=>t===0||t===p.length-1?e:{x:(p[t-1].x+2*e.x+p[t+1].x)/4,y:(p[t-1].y+2*e.y+p[t+1].y)/4})}let d=[];for(let t of e)for(let n of e){if(t.id>=n.id)continue;let r=t.frontier||n.frontier;if(e.some(e=>e!==t&&e!==n&&(r||!e.frontier)&&(e.x-t.x)*(e.x-n.x)+(e.y-t.y)*(e.y-n.y)<=0))continue;let i=l(t,n),a=i.reduce((e,t,n)=>n?e+u(t,i[n-1]):0,0);d.push({from:t.id,to:n.id,points:i,distance:a})}return d}function v(e){let t=t=>i({seed:e,tick:0,phase:`geography`,key:t}),n=t(`coast`)<.5,r=f(t,n),a=p(t,n,r),{terrain:c}=a,l=r[0],u=l.findIndex(e=>c(e.x,e.y).elevation<0);u>=0&&(l.length=u+1);let d=g(t,a,r);return{width:o,height:s,seed:e,rivers:r,towns:d,roads:_(d,a,t),terrain:c}}function y(e,t){return[...e].sort((e,n)=>{let r=t(e),i=t(n);return r<i?-1:+(r>i)})}var b={minHouseholdCashPerCapita:2.5,liquidityFloorShare:.1,baseParticipationByStratum:{VULNERABLE:.7,WORKING_MIDDLE:.7,AFFLUENT:.7},minParticipation:.4,maxParticipation:.9,minHealthParticipationFactor:.75,maxHealthParticipationFactor:1.02,minWeakOpportunityFactor:.9,maxWeakOpportunityFactor:1.05,wageSignalAdjustmentSpeed:.2,maxWageSignalStep:Math.log(1.05),essentialAlpha:.25,incomeAlpha:.15,employmentAlpha:.2,prosperityAlpha:.15,scenarioRealIncomeScale:10,healthRecoveryRate:.05,healthMaintenanceThreshold:.85,serviceHealthRate:.02,serviceBaseline:.5};function x(){return{...b,baseParticipationByStratum:{...b.baseParticipationByStratum}}}function S(e){for(let t of[`transportCapacityUtilizationTarget`,`transportConditionMinimum`,`maxExportShareOfAvailableSurplus`,`shipmentLossFromOrdinaryTrade`]){let n=e[t];if(n===void 0)continue;let r=t===`shipmentLossFromOrdinaryTrade`;if(!Number.isFinite(n)||n<0||(r?n>=1:n>1))throw Error(`TradeConfig.${t} must be a finite share in ${r?`[0,1)`:`[0,1]`}, got ${n}`)}if(e.shipmentMinimumQuantity!==void 0&&(!Number.isFinite(e.shipmentMinimumQuantity)||e.shipmentMinimumQuantity<=0))throw Error(`TradeConfig.shipmentMinimumQuantity must be positive and finite`);if(e.tradeOpportunityMinimumMarginShare!==void 0&&(!Number.isFinite(e.tradeOpportunityMinimumMarginShare)||e.tradeOpportunityMinimumMarginShare<0))throw Error(`TradeConfig.tradeOpportunityMinimumMarginShare must be non-negative and finite`);if(e.tradeOpportunityMaximumRoutesPerGoodPerRegion!==void 0&&(!Number.isSafeInteger(e.tradeOpportunityMaximumRoutesPerGoodPerRegion)||e.tradeOpportunityMaximumRoutesPerGoodPerRegion<=0))throw Error(`TradeConfig.tradeOpportunityMaximumRoutesPerGoodPerRegion must be a positive safe integer`);if(e.defaultTransitTicksPerLink!==void 0&&(!Number.isSafeInteger(e.defaultTransitTicksPerLink)||e.defaultTransitTicksPerLink<0))throw Error(`TradeConfig.defaultTransitTicksPerLink must be a non-negative safe integer`)}var C=[`numeric`,`cadence`,`markets`,`trade`,`production`,`labor`,`population`,`clans`,`fiscal`,`monetary`,`expansion`,`events`,`performance`];function w(){return{configVersion:`1.0.0`,numeric:{moneyEpsilon:1e-9,quantityEpsilon:1e-9,populationEpsilon:1e-6,rateEpsilon:1e-12,reconciliationRelativeTolerance:1e-9,maxFiniteMagnitude:0x38d7ea4c68000},cadence:{},markets:{shortageSignalWeight:.65,inventorySignalWeight:.35,basePriceAdjustmentSpeed:.12,maxAbsoluteLogPriceMovePerTick:.18,targetInventoryCoverageTicks:1,expectationAlpha:.25},trade:{transportCapacityUtilizationTarget:.8,transportConditionMinimum:.05,shipmentMinimumQuantity:1e-6,tradeOpportunityMinimumMarginShare:.03,tradeOpportunityMaximumRoutesPerGoodPerRegion:4,maxExportShareOfAvailableSurplus:.5,defaultTransitTicksPerLink:1,shipmentLossFromOrdinaryTrade:0},production:{baseTargetUtilization:.7,minTargetUtilization:.1,maxTargetUtilization:1,targetSellThrough:.8,marginResponse:.15,sellThroughResponse:.2,inventoryResponse:.25,outputCoverageTicks:.75,inputCoverageTicks:1,inputSafetyCoverageTicks:.5,productionSignalAlpha:.25,liquidityBufferShare:.1,minOperatingCash:0,maxInputCriticality:4,investmentReviewCadenceTicks:3,investmentUtilizationThreshold:.75,minimumInvestmentMargin:.05,investmentPropensity:.35,maxInvestmentShareOfExcessCash:.5,maxCapitalGrowthPerReview:.25,lifecycleReviewCadenceTicks:3,mothballMarginThreshold:-.1,mothballUtilizationThreshold:.25,mothballAfterReviews:3,reactivateMarginThreshold:.05,reactivateAfterReviews:2,closeAfterReviews:8,closingGraceReviews:4,minimumLifecycleScale:1e-6},labor:{baselineParticipationRate:.7,laborWageAttractivenessElasticity:.5,minWageWeight:.5,maxWageWeight:2,wageAdjustmentSpeed:.1,startingReferenceWage:10,unemploymentWagePressure:.4,vacancyWagePressure:.4,minimumWorkingHealthFactor:.5,maximumWorkingHealthFactor:1.05,allowedLaborCategories:[`GENERAL`],maxLogWageStep:Math.log(1.05),unitVacancyResponse:.02,maxTightnessSignal:2},population:x(),clans:{},fiscal:{},monetary:{},expansion:{},events:{},performance:{}}}function T(e,t){let n=w().labor.startingReferenceWage,r=e??t.startingReferenceWage??n;if(r===void 0)throw Error(`canonical LaborConfig defaults must define startingReferenceWage`);return D(`ProductionUnitState.wageOffer`,r),r}function E(e,n,r,i){if(!t(n)||n<r||n>i)throw Error(`${e} must be a finite number in [${r},${i}], got ${String(n)}`)}function D(e,n){if(!t(n)||n<0)throw Error(`${e} must be a non-negative finite number, got ${String(n)}`)}function O(e,t){if(!Number.isInteger(t)||t<0)throw Error(`${e} must be a non-negative integer, got ${String(t)}`)}function k(e,t){for(let[n,r]of t)D(`${e}[${String(n)}]`,r)}function A(e){let t=w().production,n=e.baseTargetUtilization??t.baseTargetUtilization,r=e.targetSellThrough??t.targetSellThrough;if(n===void 0||r===void 0)throw Error(`canonical ProductionConfig defaults must define M4 production-signal targets`);return E(`ProductionSignalState.utilizationEma`,n,0,1),E(`ProductionSignalState.sellThroughEma`,r,0,1),{utilizationEma:n,sellThroughEma:r,marginSignalEma:0,outputSalesEma:0,inputUseEma:{},consecutiveNonviableReviews:0,consecutiveViableReviews:0}}function j(e,n){if(D(`ProductionUnitState.installedCapital`,e.installedCapital),!t(n.batchesPerCapitalUnit)||n.batchesPerCapitalUnit<=0)throw Error(`RecipeDefinition.batchesPerCapitalUnit must be a positive finite number, got ${String(n.batchesPerCapitalUnit)}`);let r=e.installedCapital*n.batchesPerCapitalUnit;if(!t(r))throw Error(`derived nameplate capacity must be finite, got ${String(r)}`);return r}function M(e){if(![`PLANNED`,`ACTIVE`,`MOTHBALLED`,`CLOSING`].includes(e.status))throw Error(`ProductionUnitState.status must be PLANNED, ACTIVE, MOTHBALLED or CLOSING, got ${String(e.status)}`);if(D(`ProductionUnitState.wageOffer`,e.wageOffer),D(`ProductionUnitState.installedCapital`,e.installedCapital),e.inputInventory===e.outputInventory||e.inputInventory===e.investmentInventory||e.outputInventory===e.investmentInventory)throw Error(`ProductionUnitState INPUT, OUTPUT and INVESTMENT inventories must be distinct physical stocks`);k(`ProductionUnitState.inputInventory`,e.inputInventory),k(`ProductionUnitState.outputInventory`,e.outputInventory),k(`ProductionUnitState.investmentInventory`,e.investmentInventory),E(`ProductionSignalState.utilizationEma`,e.signals.utilizationEma,0,1),E(`ProductionSignalState.sellThroughEma`,e.signals.sellThroughEma,0,1),E(`ProductionSignalState.marginSignalEma`,e.signals.marginSignalEma,-1,1),D(`ProductionSignalState.outputSalesEma`,e.signals.outputSalesEma);for(let[t,n]of Object.entries(e.signals.inputUseEma))D(`ProductionSignalState.inputUseEma[${t}]`,n);if(O(`ProductionSignalState.consecutiveNonviableReviews`,e.signals.consecutiveNonviableReviews),O(`ProductionSignalState.consecutiveViableReviews`,e.signals.consecutiveViableReviews),!Number.isInteger(e.lastLifecycleReviewTick)||e.lastLifecycleReviewTick<-1)throw Error(`ProductionUnitState.lastLifecycleReviewTick must be an integer >= -1, got ${String(e.lastLifecycleReviewTick)}`)}function N(e,n){if(!t(n))throw Error(`${e} must be finite, got ${String(n)}`);return n}function P(e,t){if(N(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function F(e,t){if(N(e,t),t<=0)throw Error(`${e} must be > 0, got ${String(t)}`);return t}function I(e){let t={};for(let[n,r]of y(e,([e])=>String(e)))t[n]=r;return t}function L(e){return F(`NumericConfig.quantityEpsilon`,e.simulationConfig.numeric.quantityEpsilon??1e-9)}function ee(e,t,n,r){if(e.seed.recipeId!==t.id)throw Error(`ProductionUnit ${String(e.productionUnitId)} recipe provenance mismatch: seed=${e.seed.recipeId}, definition=${t.id}`);let i=P(`ProductionUnit ${String(e.productionUnitId)} installedCapital`,e.installedCapital),a=N(`Recipe ${t.id} depreciationRatePerTick`,t.depreciationRatePerTick);if(a<0||a>=1)throw Error(`Recipe ${t.id} depreciationRatePerTick must be in [0,1), got ${String(a)}`);let o=y(Object.entries(t.investmentGoodsPerCapitalUnit),([e])=>String(e)),s=[],c=[],l=0;if(o.length>0){l=1/0;for(let[n,r]of o){let i=F(`Recipe ${t.id} investmentGoodsPerCapitalUnit[${String(n)}]`,r),a=P(`ProductionUnit ${String(e.productionUnitId)} INVESTMENT ${String(n)}`,e.investmentInventory.get(n)??0);s.push([n,a]),l=Math.min(l,a/i)}l=P(`ProductionUnit ${String(e.productionUnitId)} possibleCapitalFromGoods`,l)}let u=e.status===`ACTIVE`||e.status===`PLANNED`||e.status===`MOTHBALLED`?l:0;for(let[t,n]of o){let i=P(`ProductionUnit ${String(e.productionUnitId)} consumed INVESTMENT ${String(t)}`,u*n),a=e.investmentInventory.get(t)??0;if(i>a&&i-a>r)throw Error(`ProductionUnit ${String(e.productionUnitId)} capital formation consumes more ${String(t)} than INVESTMENT inventory`);let o=i>a?a:i;c.push([t,o])}let d=P(`ProductionUnit ${String(e.productionUnitId)} postFormationInstalledCapital`,i+u),f=P(`ProductionUnit ${String(e.productionUnitId)} depreciationUnits`,d*a),p=P(`ProductionUnit ${String(e.productionUnitId)} installedCapitalNext`,Math.max(0,d-f)),m=j({installedCapital:p},t);return{tick:n,unitId:e.productionUnitId,recipeId:t.id,openingInstalledCapital:i,openingInvestmentQuantityByGood:I(s),possibleCapitalFromGoods:l,capitalBuilt:u,investmentGoodsConsumedByGood:I(c),postFormationInstalledCapital:d,depreciationUnits:f,installedCapitalNext:p,nameplateCapacityNext:m}}function te(e){let{world:t,tick:n}=e;if(!Number.isInteger(n)||n<0)throw Error(`Phase-12 capital tick must be a non-negative integer, got ${String(n)}`);let r=L(t),i=[];for(let e of y(t.productionUnits.values(),e=>String(e.productionUnitId))){let a=t.definitionRegistry.recipes[e.seed.recipeId];if(!a)throw Error(`ProductionUnit ${String(e.productionUnitId)} references missing recipe ${e.seed.recipeId}`);i.push(ee(e,a,n,r))}return{executions:i}}function ne(e,t){let n=Object.entries(e).sort(([e],[t])=>e.localeCompare(t)),r=Object.entries(t).sort(([e],[t])=>e.localeCompare(t));return n.length===r.length&&n.every(([e,t],n)=>{let i=r[n];return i!==void 0&&e===i[0]&&Object.is(t,i[1])})}function re(e,t){return e.tick===t.tick&&e.unitId===t.unitId&&e.recipeId===t.recipeId&&Object.is(e.openingInstalledCapital,t.openingInstalledCapital)&&ne(e.openingInvestmentQuantityByGood,t.openingInvestmentQuantityByGood)&&Object.is(e.possibleCapitalFromGoods,t.possibleCapitalFromGoods)&&Object.is(e.capitalBuilt,t.capitalBuilt)&&ne(e.investmentGoodsConsumedByGood,t.investmentGoodsConsumedByGood)&&Object.is(e.postFormationInstalledCapital,t.postFormationInstalledCapital)&&Object.is(e.depreciationUnits,t.depreciationUnits)&&Object.is(e.installedCapitalNext,t.installedCapitalNext)&&Object.is(e.nameplateCapacityNext,t.nameplateCapacityNext)}function ie(e,t,n){if(!Number.isInteger(n)||n<0)throw Error(`Phase-12 capital transition tick must be a non-negative integer, got ${String(n)}`);let r=e.lastCapitalFormationTransitionTick;if(!Number.isInteger(r)||r<-1)throw Error(`WorldState.lastCapitalFormationTransitionTick must be an integer >= -1, got ${String(r)}`);if(r>=n)throw Error(`Phase-12 capital transition for tick ${n} cannot persist after tick ${r}; each canonical tick may persist Phase 12 once`);let i=L(e),a=new Map;for(let e of t){if(a.has(e.unitId))throw Error(`Duplicate Phase-12 capital execution for ProductionUnit ${String(e.unitId)}`);a.set(e.unitId,e)}if(a.size!==e.productionUnits.size)throw Error(`Phase-12 capital transition must cover every ProductionUnit exactly once: expected ${e.productionUnits.size}, got ${a.size}`);for(let t of e.productionUnits.keys())if(!a.has(t))throw Error(`Phase-12 capital transition must cover every ProductionUnit exactly once; missing ${String(t)}`);let o=new Map(e.productionUnits);for(let r of y(t,e=>String(e.unitId))){let t=e.productionUnits.get(r.unitId);if(!t)throw Error(`Phase-12 capital execution references unknown ProductionUnit ${String(r.unitId)}`);let a=e.definitionRegistry.recipes[t.seed.recipeId];if(!a)throw Error(`ProductionUnit ${String(t.productionUnitId)} references missing recipe ${t.seed.recipeId}`);if(!re(ee(t,a,n,i),r))throw Error(`Phase-12 capital execution for ProductionUnit ${String(r.unitId)} does not match current authoritative stock/evidence`);let s=new Map(t.investmentInventory);for(let[e,n]of Object.entries(r.investmentGoodsConsumedByGood)){let r=P(`ProductionUnit ${String(t.productionUnitId)} INVESTMENT ${String(e)}`,s.get(e)??0);if(n>r&&n-r>i)throw Error(`Phase-12 capital execution over-consumes ${String(e)} for ProductionUnit ${String(t.productionUnitId)}`);let a=r-n;s.set(e,a<0?0:a)}let c={...t,investmentInventory:s,installedCapital:r.installedCapitalNext};M(c),o.set(t.productionUnitId,c)}return{...e,productionUnits:o,lastCapitalFormationTransitionTick:n}}function R(e){switch(e.type){case`STATE`:return`STATE:${e.stateId}`;case`CLAN`:return`CLAN:${e.clanId}`;case`COHORT`:return`COHORT:${e.cohortId}`;case`PRODUCTION_UNIT`:return`PU:${e.productionUnitId}`;case`MONETARY_AUTHORITY`:return`AUTHORITY:${e.authorityId}`}}function ae(){return{records:[]}}function oe(e,t){return{records:[...e.records,t]}}function se(e){return{tick:e,records:[]}}function ce(e,t){if(t.type===`PHYSICAL_LOSS`){let e=t;if(!Number.isFinite(e.amount))throw Error(`PHYSICAL_LOSS amount must be finite; got ${e.amount}`);if(e.amount<0)throw Error(`PHYSICAL_LOSS amount must be non-negative (loss magnitude >= 0); got ${e.amount}`)}return{tick:e.tick,records:[...e.records,t]}}function le(e,t){let n=new Map;for(let r of e.records){if(r.type!==t)continue;let e,i;if(r.type===`MONEY`){let t=r;e=t.currencyId,i=t.delta}else if(r.type===`GOOD`){let t=r;e=t.goodId,i=t.delta}else{let t=r;e=`${t.resourceId}:${t.locationKey}`,i=t.amount}let a=n.get(e)??0;n.set(e,a+i)}return n}function ue(e,t=1e-9){let n=[],r=le(e,`MONEY`),i=le(e,`GOOD`);for(let[e,i]of r.entries())Math.abs(i)>t&&n.push({category:`MONEY`,key:e,residual:i});for(let[e,r]of i.entries())Math.abs(r)>t&&n.push({category:`GOOD`,key:e,residual:r});return n.length>0?n:null}var de=(1n<<52n)-1n,fe=1n<<52n,pe=new DataView(new ArrayBuffer(8));function me(e){if(!Number.isFinite(e)||e<0)throw RangeError(`Expected finite nonnegative binary64 quantity, got ${e}`);if(e===0)return 0n;pe.setFloat64(0,e,!1);let t=pe.getBigUint64(0,!1),n=Number(t>>52n&2047n),r=t&de;if(n===2047)throw RangeError(`Nonfinite binary64 quantity`);return n===0?r:(fe|r)<<BigInt(n-1)}function he(e,t){let n=0n;for(let t of e)n+=me(t);let r=me(t);return n>=r?n-r:r-n}function ge(e,t,n){return he(e,t)<=me(n)}function z(e){return me(e)}function _e(e){if(!e.startsWith(`mi:`))throw Error(`MarketIntentId must start with \"mi:\", got ${e}`);return e}function ve(e){if(!e.id||!e.id.startsWith(`mi:`))throw Error(`MarketIntent must have valid id starting with 'mi:'`);if(!e.actor)throw Error(`MarketIntent must have actor`);if(!e.regionId)throw Error(`MarketIntent must have regionId`);if(!e.goodId)throw Error(`MarketIntent must have goodId`);if(e.side!==`BUY`&&e.side!==`SELL`)throw Error(`MarketIntent side must be BUY or SELL, got ${e.side}`);let t=[`CONSUMPTION`,`INPUT`,`INVESTMENT`,`PUBLIC_PROCUREMENT`,`INVENTORY_REBALANCE`];if(!t.includes(e.purpose))throw Error(`MarketIntent purpose must be one of ${t.join(`, `)}, got ${e.purpose}`);if(typeof e.desiredQuantity!=`number`)throw Error(`MarketIntent desiredQuantity must be a number`);if(e.desiredQuantity<0)throw Error(`MarketIntent desiredQuantity must be >= 0, got ${e.desiredQuantity}`);if(n(e.desiredQuantity,`MarketIntent desiredQuantity`),e.side===`BUY`){if(typeof e.maxSpend!=`number`)throw Error(`BUY intent must have maxSpend as a number`);if(e.maxSpend<0)throw Error(`BUY intent maxSpend must be >= 0, got ${e.maxSpend}`);n(e.maxSpend,`BUY intent maxSpend`)}else if(e.maxSpend!==void 0)throw Error(`SELL intent must not have maxSpend`);if(e.side===`SELL`){let t=e.minimumReserveQuantity??0;if(typeof t!=`number`)throw Error(`SELL intent minimumReserveQuantity must be a number`);if(t<0)throw Error(`SELL intent minimumReserveQuantity must be >= 0, got ${t}`);n(t,`SELL intent minimumReserveQuantity`)}if(e.actor.type===`MONETARY_AUTHORITY`)throw Error(`MonetaryAuthority is not a MarketIntent actor (HANDOFF-REPAIR-016)`);if(e.actor.type===`CLAN`)throw Error(`Clan MarketIntent has no physical goods inventory`);if(e.inventoryBucket){let t=[`GENERAL`,`INPUT`,`OUTPUT`,`INVESTMENT`];if(!t.includes(e.inventoryBucket))throw Error(`inventoryBucket must be one of ${t.join(`, `)}, got ${e.inventoryBucket}`)}if((e.actor.type===`STATE`||e.actor.type===`COHORT`)&&e.inventoryBucket!==void 0&&e.inventoryBucket!==`GENERAL`)throw Error(`${e.actor.type} MarketIntent must use GENERAL inventory bucket`);if(e.actor.type===`PRODUCTION_UNIT`){if(e.side===`BUY`&&e.purpose===`INPUT`){if(e.inventoryBucket!==`INPUT`)throw Error(`ProductionUnit BUY/INPUT must use INPUT bucket, got ${e.inventoryBucket}`)}else if(e.side===`BUY`&&e.purpose===`INVESTMENT`){if(e.inventoryBucket!==`INVESTMENT`)throw Error(`ProductionUnit BUY/INVESTMENT must use INVESTMENT bucket, got ${e.inventoryBucket}`)}else if(e.inventoryBucket!==`INPUT`&&e.inventoryBucket!==`OUTPUT`&&e.inventoryBucket!==`INVESTMENT`)throw Error(`ProductionUnit ${e.side} must use INPUT, OUTPUT, or INVESTMENT bucket, got ${e.inventoryBucket}`)}}function ye(e,t,n){return`${R(e)}|${t}|${n}`}function be(){return{commitmentsByEnvelope:new Map}}function xe(e,t,n,r,i,a){let o=ye(t,n,r);if(!Number.isFinite(i)||i<0||!Number.isFinite(a)||a<0)return`Budget commitment and envelope limit must be finite and nonnegative`;let s=e.commitmentsByEnvelope.get(o)??0n,c=s+z(i);return c>z(a)?`Budget commitment for ${i} in envelope ${r} would exceed limit ${a} (currently ${Se(s)} committed)`:{commitmentsByEnvelope:new Map(e.commitmentsByEnvelope).set(o,c)}}function Se(e){let t=Math.max(0,e.toString(2).length-53),n=BigInt(t),r=e>>n;if(t>0){let t=e-(r<<n),i=1n<<n-1n;(t>i||t===i&&(r&1n)!=0n)&&(r+=1n)}return Number(r)*2**(t-1074)}e(((e,t)=>{t.exports={}}))();function Ce(e){if(!e.startsWith(`tx:`))throw Error(`TransactionId must start with \"tx:\", got ${e}`);return e}function we(e){if(!e.startsWith(`tb:`))throw Error(`TransactionBundleId must start with \"tb:\", got ${e}`);return e}function Te(e){if(!e.startsWith(`fxs:`))throw Error(`FxSettlementId must start with \"fxs:\", got ${e}`);return e}function Ee(...e){return(t,n,r)=>e.reduce((e,n)=>n(t,e,r),n)}function De(e,t){return{tick:e,phase:0,effectiveJurisdictionByRegion:new Map,rngSeed:t^e,transactions:[],currentLedger:se(e),budgetLedger:be(),marketTelemetry:[],marketAllocations:[],marketPrices:new Map,marketClearingAggregates:new Map}}function Oe(e,t,n,r,i){if(e<0||e>=16)throw Error(`Invalid phase ${e}: must be 0–15`);return t(n,{...r,phase:e},i)}function ke(e,t=1e-9){return ue(e.currentLedger,t)}function Ae(e,t,n,r){if(!Number.isSafeInteger(n)||n<0||!Number.isSafeInteger(r)||r<0||r>15)throw Error(`Market settlement requires a nonnegative safe-integer tick and phase 0..15`);if(!Number.isSafeInteger(e.value)||e.value<0||e.value>2**53-1-t)throw Error(`Market settlement transaction counter cannot reserve ${t} safe ordinal(s)`)}function je(e,t,n){return we(`tb:${JSON.stringify([t,n,e.pass,e.marketId,e.regionId,e.goodId,e.marketCurrencyId,e.sellerIntentId,e.buyerIntentId,e.id])}`)}function Me(e,t,n,r){return Ce(`tx:${e}:${t}:${n}:${r}`)}function Ne(e,t,r){if(e.quantity<0)return`Allocation quantity must be >= 0, got ${e.quantity}`;if(n(e.quantity,`allocation.quantity`),e.sellerNetUnitPrice<0)return`sellerNetUnitPrice must be >= 0, got ${e.sellerNetUnitPrice}`;if(n(e.sellerNetUnitPrice,`sellerNetUnitPrice`),e.buyerGrossUnitPrice<0)return`buyerGrossUnitPrice must be >= 0, got ${e.buyerGrossUnitPrice}`;if(n(e.buyerGrossUnitPrice,`buyerGrossUnitPrice`),e.consumptionTaxAmount<0)return`consumptionTaxAmount must be >= 0, got ${e.consumptionTaxAmount}`;if(n(e.consumptionTaxAmount,`consumptionTaxAmount`),!Number.isSafeInteger(t)||t<0||!Number.isSafeInteger(r)||r<0||r>15)return`Market settlement requires a nonnegative safe-integer tick and phase 0..15`;if(e.consumptionTaxAmount>0&&(typeof e.destinationStateId!=`string`||e.destinationStateId.trim()===``))return`Collected consumption tax has no destinationStateId; it must reach a State treasury`;let i=e.quantity*e.sellerNetUnitPrice,a=e.quantity*e.buyerGrossUnitPrice,o=i+e.consumptionTaxAmount;if(!Number.isFinite(i)||!Number.isFinite(a)||!Number.isFinite(o))return`Derived seller receipt, buyer debit and receipt plus tax must be finite`;if(e.quantity>0&&(e.sellerNetUnitPrice>0&&i===0||e.buyerGrossUnitPrice>0&&a===0))return`Positive quantity and positive price underflow to a zero money transfer`;let s=1e-8;if(Math.abs(a-o)>s)return`Buyer debit (${a}) must equal seller net (${i}) + tax (${e.consumptionTaxAmount}), got difference of ${Math.abs(a-o)}`;let c=a-i-e.consumptionTaxAmount;return e.consumptionTaxAmount>0&&a===i||Math.abs(c)>s?`Buyer debit cannot fund the separately posted seller receipt and collected tax`:null}function Pe(e,t,r,i,a){if(n(e.quantity,`allocation.quantity`),n(e.sellerNetUnitPrice,`sellerNetUnitPrice`),e.quantity<0||e.sellerNetUnitPrice<0)throw Error(`Market sale quantity and sellerNetUnitPrice must be >= 0`);let o=e.quantity*e.sellerNetUnitPrice;if(n(o,`sellerNetValue`),e.quantity>0&&e.sellerNetUnitPrice>0&&o===0)throw Error(`Positive market sale quantity and price underflow to zero`);return Ae(a,1,r,i),{tick:r,phase:i,type:`MARKET_SALE`,transactionId:Me(r,i,`market-sale`,a.value++),bundleId:t,source:e.buyer,destination:e.seller,goodId:e.goodId,quantity:e.quantity,currencyId:e.marketCurrencyId,unitPrice:e.sellerNetUnitPrice,moneyAmount:o,sourceRegionId:e.regionId,destinationRegionId:e.regionId,amount:o}}function Fe(e,t,r,i,a,o){if(n(e.consumptionTaxAmount,`allocation.consumptionTaxAmount`),e.consumptionTaxAmount<0)throw Error(`consumptionTaxAmount must be >= 0`);if(e.consumptionTaxAmount===0)return null;if(typeof e.destinationStateId!=`string`||e.destinationStateId.trim()===``)throw Error(`Collected consumption tax has no destinationStateId; it must reach a State treasury`);Ae(o,1,i,a);let s=Me(i,a,`consumption-tax`,o.value++),c={type:`STATE`,stateId:e.destinationStateId};return{tick:i,phase:a,type:`CONSUMPTION_TAX`,transactionId:s,bundleId:r,originatingTransactionId:t,source:e.buyer,destination:c,currencyId:e.marketCurrencyId,taxAmount:e.consumptionTaxAmount,moneyAmount:e.consumptionTaxAmount,amount:e.consumptionTaxAmount}}function Ie(e,t,n,r){let i=Ne(e,t,n);if(i)throw Error(`Market settlement preflight failed: ${i}`);Ae(r,e.consumptionTaxAmount>0?2:1,t,n);let a={value:r.value},o=je(e,t,n),s=Pe(e,o,t,n,a),c=Fe(e,s.transactionId,o,t,n,a);return r.value=a.value,{bundleId:o,marketSaleTransaction:s,consumptionTaxTransaction:c}}var Le=class extends Error{constructor(e){super(e),this.name=`SettlementRefusedError`}};function Re(e){throw new Le(e)}function ze(e,t,n){switch(e.type){case`COHORT`:return t!==`GENERAL`&&Re(`executeAllocation: ${n} cohort ${e.cohortId} has one householdInventory and no \"${t}\" bucket. A Cohort holds a single authoritative household goods stock (Handoff/04 §11); only GENERAL resolves to it.`),{kind:`COHORT_HOUSEHOLD`,cohortId:e.cohortId};case`STATE`:return t!==`GENERAL`&&Re(`executeAllocation: ${n} state ${e.stateId} has one publicInventory and no \"${t}\" bucket. Only GENERAL resolves to a State's public goods stock.`),{kind:`STATE_PUBLIC`,stateId:e.stateId};case`PRODUCTION_UNIT`:return t===`GENERAL`&&Re(`executeAllocation: ${n} production unit ${e.productionUnitId} was given bucket \"GENERAL\". A ProductionUnit owns three distinct authoritative inventories (INPUT/OUTPUT/INVESTMENT); Handoff/04 §11 declares a settlement path that writes to an unspecified generic ProductionUnit inventory invalid, so settlement refuses rather than guessing which one was meant.`),t!==`INPUT`&&t!==`OUTPUT`&&t!==`INVESTMENT`&&Re(`executeAllocation: ${n} production unit has an unknown inventory bucket \"${String(t)}\"`),{kind:`PRODUCTION_UNIT`,productionUnitId:e.productionUnitId,bucket:t};case`CLAN`:Re(`executeAllocation: ${n} clan ${e.clanId} owns no physical goods inventory. A Clan owns a treasury only and must not duplicate the household consumption inventory its cohorts hold (Handoff/01 §§5.3/5.4/7), so there is no canonical stock endpoint to debit or credit.`);case`MONETARY_AUTHORITY`:Re(`executeAllocation: ${n} monetary authority ${e.authorityId} is not a market actor. HANDOFF-REPAIR-016 scopes the MonetaryAuthority owner to genesis accounting and does not authorize it as a MarketIntent, MarketAllocation or EconomicTransaction actor.`)}}function Be(e,t){switch(e.type){case`COHORT`:return{kind:`COHORT`,cohortId:e.cohortId};case`CLAN`:return{kind:`CLAN`,clanId:e.clanId};case`STATE`:return{kind:`STATE`,stateId:e.stateId};case`PRODUCTION_UNIT`:return{kind:`PRODUCTION_UNIT`,productionUnitId:e.productionUnitId};case`MONETARY_AUTHORITY`:Re(`executeAllocation: ${t} monetary authority ${e.authorityId} holds no live market wallet. Authority cash is genesis accounting only (HANDOFF-REPAIR-016).`)}}function Ve(e,t){switch(t.kind){case`COHORT_HOUSEHOLD`:return We(e,t.cohortId).householdInventory;case`STATE_PUBLIC`:return Ke(e,t.stateId).publicInventory;case`PRODUCTION_UNIT`:{let n=qe(e,t.productionUnitId);return t.bucket===`INPUT`?n.inputInventory:t.bucket===`OUTPUT`?n.outputInventory:n.investmentInventory}}}function He(e,t,n,r=`seller`){return Ve(e,ze(t,n,r))}function Ue(e,t){switch(t.kind){case`COHORT`:return We(e,t.cohortId).wallet;case`CLAN`:return Ge(e,t.clanId).treasury;case`STATE`:return Ke(e,t.stateId).treasury;case`PRODUCTION_UNIT`:return qe(e,t.productionUnitId).wallet}}function We(e,t){let n=e.cohorts.get(t);return n||Re(`executeAllocation: no CohortState for ${R({type:`COHORT`,cohortId:t})}`),n}function Ge(e,t){let n=e.clans.get(t);return n||Re(`executeAllocation: no ClanState for ${R({type:`CLAN`,clanId:t})}`),n}function Ke(e,t){let n=e.states.get(t);return n||Re(`executeAllocation: no StateState for ${R({type:`STATE`,stateId:t})}`),n}function qe(e,t){let n=e.productionUnits.get(t);return n||Re(`executeAllocation: no ProductionUnitState for ${R({type:`PRODUCTION_UNIT`,productionUnitId:t})}`),n}function Je(e,t){let n=t.endpoint;switch(n.kind){case`COHORT_HOUSEHOLD`:{let r=We(e,n.cohortId),i=new Map(e.cohorts);return i.set(n.cohortId,{...r,householdInventory:Xe(r.householdInventory,t.goodId,t.delta)}),{...e,cohorts:i}}case`STATE_PUBLIC`:{let r=Ke(e,n.stateId),i=new Map(e.states);return i.set(n.stateId,{...r,publicInventory:Xe(r.publicInventory,t.goodId,t.delta)}),{...e,states:i}}case`PRODUCTION_UNIT`:{let r=qe(e,n.productionUnitId),i=new Map(e.productionUnits),a=n.bucket===`INPUT`?`inputInventory`:n.bucket===`OUTPUT`?`outputInventory`:`investmentInventory`;return i.set(n.productionUnitId,{...r,[a]:Xe(r[a],t.goodId,t.delta)}),{...e,productionUnits:i}}}}function Ye(e,t){let n=t.endpoint;switch(n.kind){case`COHORT`:{let r=We(e,n.cohortId),i=new Map(e.cohorts);return i.set(n.cohortId,{...r,wallet:Xe(r.wallet,t.currencyId,t.delta)}),{...e,cohorts:i}}case`CLAN`:{let r=Ge(e,n.clanId),i=new Map(e.clans);return i.set(n.clanId,{...r,treasury:Xe(r.treasury,t.currencyId,t.delta)}),{...e,clans:i}}case`STATE`:{let r=Ke(e,n.stateId),i=new Map(e.states);return i.set(n.stateId,{...r,treasury:Xe(r.treasury,t.currencyId,t.delta)}),{...e,states:i}}case`PRODUCTION_UNIT`:{let r=qe(e,n.productionUnitId),i=new Map(e.productionUnits);return i.set(n.productionUnitId,{...r,wallet:Xe(r.wallet,t.currencyId,t.delta)}),{...e,productionUnits:i}}}}function Xe(e,t,n){let r=new Map(e);return r.set(t,(e.get(t)??0)+n),r}function Ze(e){let t=e.endpoint;return`${t.kind===`COHORT_HOUSEHOLD`?`${R({type:`COHORT`,cohortId:t.cohortId})}:HOUSEHOLD`:t.kind===`STATE_PUBLIC`?`${R({type:`STATE`,stateId:t.stateId})}:PUBLIC`:`${R({type:`PRODUCTION_UNIT`,productionUnitId:t.productionUnitId})}:${t.bucket}`}:${e.goodId}`}function Qe(e){let t=e.endpoint;return`${t.kind===`COHORT`?R({type:`COHORT`,cohortId:t.cohortId}):t.kind===`CLAN`?R({type:`CLAN`,clanId:t.clanId}):t.kind===`STATE`?R({type:`STATE`,stateId:t.stateId}):R({type:`PRODUCTION_UNIT`,productionUnitId:t.productionUnitId})}:${e.currencyId}`}function $e(e,t){return Ue(e,Be(t,`actor wallet read`))}function et(e,t,n=`actor money transition`){let r=t.map(e=>(Number.isFinite(e.delta)||Re(`${n}: money delta for ${R(e.actor)} must be finite, got ${String(e.delta)}`),{endpoint:Be(e.actor,n),currencyId:e.currencyId,delta:e.delta}));rt(e,[],r);let i=e;for(let e of r)i=Ye(i,e);return i}function tt(e,t,n){let r=Ne(n,t.tick,t.phase);r&&Re(`executeAllocation: preflight failed: ${r}`),n.consumptionTaxAmount>0&&n.destinationStateId===null&&Re(`executeAllocation: collected consumption tax ${n.consumptionTaxAmount} has no destinationStateId. Tax collected from the buyer must be credited to a State treasury; an uncontrolled Region collects zero State consumption tax (HANDOFF-REPAIR-006).`);let i=ze(n.seller,n.sellerInventoryBucket,`seller`),a=ze(n.buyer,n.buyerInventoryBucket,`buyer`),o=Be(n.seller,`seller`),s=Be(n.buyer,`buyer`),c=n.quantity*n.sellerNetUnitPrice,l=n.quantity*n.buyerGrossUnitPrice,u=[{endpoint:i,goodId:n.goodId,delta:-n.quantity},{endpoint:a,goodId:n.goodId,delta:n.quantity}],d=[{endpoint:s,currencyId:n.marketCurrencyId,delta:-l},{endpoint:o,currencyId:n.marketCurrencyId,delta:c}];n.consumptionTaxAmount>0&&n.destinationStateId!==null&&d.push({endpoint:{kind:`STATE`,stateId:n.destinationStateId},currencyId:n.marketCurrencyId,delta:n.consumptionTaxAmount}),rt(e,u,d);let f=e;for(let e of u)f=Je(f,e);for(let e of d)f=Ye(f,e);let p=new Map;for(let t of u){let n=Ze(t),r=p.get(n);p.set(n,{opening:r?.opening??Ve(e,t.endpoint).get(t.goodId)??0,closing:Ve(f,t.endpoint).get(t.goodId)??0,requested:(r?.requested??0)+t.delta})}let m=new Map;for(let t of d){let n=Qe(t),r=m.get(n);m.set(n,{opening:r?.opening??Ue(e,t.endpoint).get(t.currencyId)??0,closing:Ue(f,t.endpoint).get(t.currencyId)??0,requested:(r?.requested??0)+t.delta})}function h(e,t){let n=0,r=0;for(let{opening:i,closing:a,requested:o}of t){(Math.abs(o)>1e-8&&i===a||o===0&&Math.abs(a-i)>1e-8)&&Re(`executeAllocation: `+e+` transfer lost to binary64 rounding or zero-net stock drift (requested=`+o+`, opening=`+i+`, closing=`+a+`)`);let t=a-i;Math.abs(t-o)>1e-8&&Re(`executeAllocation: `+e+` endpoint rounded away from requested posting (requested=`+o+`, actual=`+t+`, opening=`+i+`, closing=`+a+`)`);let s=n+t;r+=Math.abs(n)>=Math.abs(t)?n-s+t:t-s+n,n=s}let i=n+r;Math.abs(i)>1e-8&&Re(`executeAllocation: materialized `+e+` conservation residual `+i)}return h(`goods`,p.values()),h(`money`,m.values()),f}function nt(e,t){let n=e;for(let e of t.marketAllocations)e.pass===`MAIN`&&(n=tt(n,t,e));return n}function rt(e,t,n){let r=new Map;for(let n of t){let t=Ze(n),i=r.get(t),a=i?.opening??Ve(e,n.endpoint).get(n.goodId)??0,o=(i?.balance??a)+n.delta;(!Number.isFinite(a)||a<0||!Number.isFinite(n.delta)||!Number.isFinite(o))&&Re(`executeAllocation: ${t} has invalid or non-finite goods projection; opening=${String(a)}, delta=${String(n.delta)}, final=${String(o)}`),r.set(t,{delta:n,opening:a,balance:o})}for(let{delta:e,opening:t,balance:n}of r.values())n<0&&Re(`executeAllocation: ${Ze(e)} holds ${t} of good \"${e.goodId}\" and cannot release the requested atomic net change; final balance would be ${n}. Settlement never drives an inventory negative (Handoff/04 §10 preflight).`);let i=new Map;for(let t of n){let n=Qe(t),r=i.get(n),a=r?.opening??Ue(e,t.endpoint).get(t.currencyId)??0,o=(r?.balance??a)+t.delta;(!Number.isFinite(a)||a<0||!Number.isFinite(t.delta)||!Number.isFinite(o))&&Re(`executeAllocation: ${n} has invalid or non-finite wallet projection; opening=${String(a)}, delta=${String(t.delta)}, final=${String(o)}`),i.set(n,{delta:t,opening:a,balance:o})}for(let{delta:e,opening:t,balance:n}of i.values())n<0&&Re(`executeAllocation: ${Qe(e)} holds ${t} of currency \"${e.currencyId}\" and cannot pay the requested atomic net change; final balance would be ${n}. Settlement never drives a wallet negative (Handoff/04 §10 preflight).`)}var it=(1n<<52n)-1n,at=1n<<52n,ot=new DataView(new ArrayBuffer(8));function st(e){ot.setFloat64(0,e);let t=ot.getBigUint64(0),n=Number(t>>52n&2047n),r=t&it;return n===0?r:(at|r)<<BigInt(n-1)}function ct(e,t){let n=e.sum+t;Math.abs(e.sum)>=Math.abs(t)?e.correction+=e.sum-n+t:e.correction+=t-n+e.sum,e.sum=n}function lt(e,t){let n=st(t);e.exactUnits+=n,e.smallestUnits=e.smallestUnits===void 0||n<e.smallestUnits?n:e.smallestUnits,ct(e,t)}function ut(e){return e.sum+e.correction}function dt(e,t){let n=ut(e);if(!Number.isFinite(n))return mt(`gross money leg amount cannot be represented without precision loss`);let r=st(n),i=e.exactUnits>=r?e.exactUnits-r:r-e.exactUnits;return i>st(t)||e.smallestUnits!==void 0&&i*2n>=e.smallestUnits?mt(`gross money leg amount cannot be represented without precision loss`):n}function ft(){return{sum:0,correction:0,exactUnits:0n}}function pt(e,t){return e<t?-1:+(e>t)}function mt(e){throw Error(`Phase-7 money bundle: `+e)}function ht(e,t){if(!Number.isFinite(t)||t<=0)return mt(`moneyEpsilon must be finite and positive`);let n=ft();for(let t of e){if(!Number.isFinite(t)||t<0)return mt(`preflight money amount must be finite and nonnegative`);t>0&&lt(n,t)}return dt(n,t)}function gt(e,t){if(!Array.isArray(t)||t.length===0)return mt(`bundle must contain at least one money leg`);let n=e.simulationConfig.numeric.moneyEpsilon??1e-9;if(!Number.isFinite(n)||n<=0)return mt(`moneyEpsilon must be finite and positive`);let r=[...t].sort((e,t)=>pt(e.legId,t.legId)),i=new Set,a=new Map,o=(e,t,n,r)=>{let i=JSON.stringify([R(e),t]),o=a.get(i);o||(o={key:i,actor:e,currencyId:t,debits:ft(),credits:ft()},a.set(i,o));let s=o[r];lt(s,n)};for(let t of r){if(typeof t.legId!=`string`||t.legId.trim()===``||i.has(t.legId))return mt(`missing or duplicate legId`);if(i.add(t.legId),!Number.isFinite(t.amount)||t.amount<=0)return mt(`money leg amount must be finite and positive`);if(!e.currencies.has(t.currencyId))return mt(`money leg currency is not in the live currency registry`);if(R(t.from)===R(t.to))return mt(`self-payment cannot authorize a journal transfer`);$e(e,t.from),$e(e,t.to),o(t.from,t.currencyId,t.amount,`debits`),o(t.to,t.currencyId,t.amount,`credits`)}let s=[],c=new Map,l=new Map;for(let t of[...a.values()].sort((e,t)=>pt(e.key,t.key))){let r=dt(t.debits,n),i=dt(t.credits,n),a=$e(e,t.actor).get(t.currencyId)??0;if(![r,i,a].every(e=>Number.isFinite(e)&&e>=0))return mt(`non-finite or negative opening/gross money amount`);if(r>a)return mt(`gross debit exceeds opening money; inbound legs cannot fund outflow`);let o=a-r,u=o+i,d=i-r,f=a+d;if(![o,u,d,f].every(Number.isFinite)||f<0||r>0&&(o===a||Math.abs(a-o-r)>n)||i>0&&(u===o||Math.abs(u-o-i)>n)||d!==0&&f===a||Math.abs(u-f)>n||Math.abs(f-a-d)>n)return mt(`money leg cannot be represented without silent stock loss or creation`);let p=c.get(t.currencyId);p||(p=ft(),c.set(t.currencyId,p)),ct(p,f-a),l.set(t.key,f),d!==0&&s.push({actor:t.actor,currencyId:t.currencyId,delta:d})}for(let[e,t]of c)if(!Number.isFinite(ut(t))||Math.abs(ut(t))>n)return mt(`non-conserving observed cash in currency `+e);let u=et(e,s,`Phase-7 money bundle`);for(let e of a.values()){let t=e.key;if(($e(u,e.actor).get(e.currencyId)??0)!==l.get(t))return mt(`committed balance differs from the verified preflight`)}return u}var _t=.125,vt={wood:.5,stone:.25,tools:.125},yt=.075,bt=Object.keys(vt).map(e=>({good:e,id:`good:`+e,quantity:vt[e]})),xt=Object.fromEntries(bt.map(({id:e,quantity:t})=>[e,t/_t]));function St(e,t,n){let r=new Map,i=[],a=new Set,o=new Map(e.productionUnits),s=e.simulationConfig.numeric.quantityEpsilon??1e-9,c=(e,t)=>{let n=e+t;if(!Number.isFinite(n)||n<0||e===n||Math.abs(n-e-t)>s)throw Error(`Unrepresentable construction stock transfer`);return n};for(let[t,s]of n){let n=e.frontier.sites[t];if(n?.state!==`active`||n.draining)continue;let l=`region:`+t,u=[...e.cohorts.values()].find(e=>e.seed.regionKey===l),d=[...e.markets.values()].find(e=>e.seed.regionKey===l),f=[...e.regions.values()].find(e=>e.seed.key===l).settlementCurrencyId,p=[...e.productionUnits.values()].filter(e=>e.seed.regionKey===l),m=e=>p.find(t=>t.seed.recipeId===`recipe:`+e),h=m(s);if(h.status!==`ACTIVE`||!u.seed.population)continue;let g=bt.map(e=>({...e,seller:m(e.good)})),_=g.find(({seller:e,id:t,quantity:n})=>e.status!==`ACTIVE`||(e.outputInventory.get(t)??0)<n);if(_){r.set(t,{good:s,paid:0,sales:{},blocked:_.good});continue}let v={type:`PRODUCTION_UNIT`,productionUnitId:h.productionUnitId},y={},b=[{legId:t+`:labor`,from:v,to:{type:`COHORT`,cohortId:u.cohortId},currencyId:f,amount:yt}];for(let{good:e,id:n,seller:r,quantity:i}of g){if(r===h)continue;let a=i*d.priceByGood.get(n);y[e]=a,b.push({legId:t+`:`+e,from:v,amount:a,currencyId:f,to:{type:`PRODUCTION_UNIT`,productionUnitId:r.productionUnitId}})}let x=ht(b.map(e=>e.amount),e.simulationConfig.numeric.moneyEpsilon??1e-9);if((h.wallet.get(f)??0)<x){r.set(t,{good:s,paid:0,sales:{},blocked:`cash`});continue}let S=new Map(h.investmentInventory);for(let{id:e,seller:t,quantity:n}of g){let r=new Map(t.outputInventory);r.set(e,c(r.get(e),-n)),o.set(t.productionUnitId,{...t,outputInventory:r}),S.set(e,c(S.get(e)??0,n))}o.set(h.productionUnitId,{...o.get(h.productionUnitId),investmentInventory:S}),a.add(h.productionUnitId),i.push(...b),r.set(t,{good:s,paid:x,sales:y})}if(!a.size)return{world:e,receipts:r};let l=Object.fromEntries(Object.entries(e.definitionRegistry.recipes).map(([e,t])=>[e,{...t,investmentGoodsPerCapitalUnit:xt}])),u=gt({...e,productionUnits:o},i),d={...u,definitionRegistry:{...e.definitionRegistry,recipes:l}},{executions:f}=te({world:d,tick:t}),p=ie(d,f,t),m=new Map(u.productionUnits);for(let e of f){let t=a.has(e.unitId);if(e.capitalBuilt!==(t?.125:0)||e.depreciationUnits!==0)throw Error(`Unexpected capital change in `+e.unitId);if(t){let t=c(e.openingInstalledCapital,_t);if(e.installedCapitalNext!==t)throw Error(`Construction addition mismatch`);m.set(e.unitId,p.productionUnits.get(e.unitId))}}return{world:{...e,productionUnits:m,cohorts:u.cohorts,lastCapitalFormationTransitionTick:p.lastCapitalFormationTransitionTick},receipts:r}}var Ct=[`food`,`grain`,`wood`,`stone`,`iron`,`copper`,`tools`,`cloth`],wt=[`stone`,`iron`,`copper`];[...wt];var Tt={food:{grain:32},grain:{},wood:{},stone:{},iron:{wood:12},copper:{},tools:{iron:8,copper:4},cloth:{}},Et=(e,t)=>e<t?e:t,Dt=e=>e<0n?-e:e;function Ot(e,t,n,r,i){let a=new Set,o=z(r),s=z(i);for(let[r,i]of[[t,`seller`],[n,`buyer`]]){let t=new Map;for(let n of e){if(!(n.quantity>0&&Number.isFinite(n.quantity)))return!1;let e=n[i].id;t.set(e,(t.get(e)??0n)+z(n.quantity))}let n=Dt(r.reduce((e,t)=>e+z(t.correctedFill),0n)-o)+s;for(let e of r){let r=e.intent.id;if(!r||a.has(r))return!1;a.add(r);let i=t.get(r)??0n,o=z(e.correctedFill);if(i>z(e.capacity)||o>0n&&i===0n||Dt(i-o)>n)return!1;t.delete(r)}if(t.size!==0)return!1}return!0}function kt(e){let t=[];for(;e>0n;){let n=Math.max(0,e.toString(2).length-53),r=e>>BigInt(n),i=Number(r)*2**(n-1074),a=z(i);if(a<=0n||a>e)throw Error(`Exact clearing cannot represent a positive matched quantity`);t.push(i),e-=a}return t}function At(e,t,n){let r=e.map(e=>z(e.capacity)),i=e.map((e,t)=>Et(z(e.correctedFill),r[t])),a=t-i.reduce((e,t)=>e+t,0n);if(a>0n)for(let e=0;e<i.length&&a>0n;e++){let t=Et(a,r[e]-i[e]);i[e]=i[e]+t,a-=t}else if(a<0n)for(let t of[!1,!0])for(let r=0;r<i.length&&a<0n;r++){if(e[r].correctedFill<=n!==t)continue;let o=i[r],s=e[r].correctedFill>0?1n:0n,c=o>s?o-s:0n,l=Et(-a,c);i[r]=o-l,a+=l}if(a!==0n)throw Error(`Exact clearing cannot reconcile positive fills within physical capacities`);return i}function jt(e,t,n,r){let i=z(n),a=z(r),o=Et(i,Et(e.reduce((e,t)=>e+z(t.capacity),0n),t.reduce((e,t)=>e+z(t.capacity),0n)));if(i-o>a)throw Error(`Exact clearing target exceeds physical capacity beyond epsilon`);let s=At(e,o,r),c=At(t,o,r),l=[],u=0,d=0;for(;u<e.length&&d<t.length;){let n=Et(s[u],c[d]);for(let r of kt(n))l.push({seller:e[u].intent,buyer:t[d].intent,quantity:r});s[u]=s[u]-n,c[d]=c[d]-n,s[u]===0n&&u++,c[d]===0n&&d++}return l}function Mt(e){if(!e.startsWith(`ma:`))throw Error(`MarketAllocationId must start with \"ma:\", got ${e}`);return e}function Nt(e,t,n=0,r=0){if(e.side!==`SELL`)throw Error(`computeSellableQuantity only applies to SELL intents`);let i=Math.max(0,t-n-r);return Math.min(e.desiredQuantity,i)}function Pt(e,t,n=1e-8){if(e.side!==`BUY`)throw Error(`computeEffectiveDemand only applies to BUY intents`);if(typeof e.maxSpend!=`number`)throw Error(`BUY intent must have maxSpend`);let r=Math.max(t,n),i=Math.min(e.desiredQuantity,e.maxSpend/r);if(!(i>0)||!(i*r>e.maxSpend))return i;let a=new DataView(new ArrayBuffer(8));a.setFloat64(0,i),a.setBigUint64(0,a.getBigUint64(0)-1n);let o=a.getFloat64(0);if(o<0||o*r>e.maxSpend)throw Error(`Local effective demand cannot represent an affordable quantity`);return o}function Ft(e,t,r,i=1e-8,a){let o=e=>`${R(e.actor)}|${e.id}`,s=y(e.buyerIntents,o),c=y(e.sellerIntents,o);if(s.length===0||c.length===0)return[];let l=s.map(t=>{let i=e.computeGrossUnitPrice(t,r),a=e.computeEffectiveDemand(t,i);return n(a,`effectiveDemand for buyer ${t.id}`),{intent:t,effectiveDemand:a,grossPrice:i}}),u=c.map(r=>{let i=e.computeSellableQuantity(r,t);return n(i,`sellable for seller ${r.id}`),{intent:r,sellable:i}}),d=l.reduce((e,t)=>e+t.effectiveDemand,0),f=u.reduce((e,t)=>e+t.sellable,0);if(d<=0||f<=0)return[];let p=Math.min(d,f),m=u.map(e=>({...e,provisionalFill:p===f?e.sellable:p*e.sellable/f})),h=l.map(e=>({...e,provisionalFill:p===d?e.effectiveDemand:p*e.effectiveDemand/d})),g=It(m,p,i,e=>e.sellable),_=It(h,p,i,e=>e.effectiveDemand);return Bt(e,Rt(g.map(e=>({...e,capacity:e.sellable})),_.map(e=>({...e,capacity:e.effectiveDemand})),p,i),r,a)}function It(e,t,r,i){let a=y(e,e=>`${R(e.intent.actor)}|${e.intent.id}`).map(e=>({...e,correctedFill:e.provisionalFill})),o=t-a.reduce((e,t)=>e+t.correctedFill,0);if(Math.abs(o)>r){let e=o;for(let t=0;t<a.length&&Math.abs(e)>r;t++){let r=a[t],o=i(r);if(n(o,`residual-correction capacity for ${r.intent.id}`),o<0)throw Error(`Residual-correction capacity must be >= 0 for ${r.intent.id}, got ${o}`);let s=e>0?Math.min(e,Math.max(0,o-r.correctedFill)):Math.max(e,-r.correctedFill);r.correctedFill+=s,e-=s}if(Math.abs(e)>r)throw Error(`Residual correction could not reconcile target total within epsilon: remaining=${e}`)}return a}function Lt(e,t){let n=[],r=0,i=0,a=e[0]?.correctedFill??0,o=t[0]?.correctedFill??0;for(;r<e.length&&i<t.length;){let s=e[r],c=t[i],l=Math.min(a,o);l>0&&n.push({seller:s.intent,buyer:c.intent,quantity:l}),a-=l,o-=l,a<=0&&(r++,a=e[r]?.correctedFill??0),o<=0&&(i++,o=t[i]?.correctedFill??0)}return n}function Rt(e,t,n,r){if(!(Number.isFinite(n)&&n>0)||!(Number.isFinite(r)&&r>=0))throw Error(`Local clearing requires finite positive quantity and finite nonnegative epsilon`);let i=i=>ge(i.map(e=>e.quantity),n,r)&&Ot(i,e,t,n,r),a=Lt(e,t);if(i(a))return a;let o=jt(e,t,n,r);if(i(o))return o;throw Error(`Local clearing cannot safely materialize match plan within physical capacities and epsilon`)}function zt(e,t,n){if(n===0n)return 0;let r=new DataView(new ArrayBuffer(8));r.setFloat64(0,e);let i=0n,a=r.getBigUint64(0);for(;i<a;){let e=(i+a+1n)/2n;r.setBigUint64(0,e);let o=r.getFloat64(0)*t;Number.isFinite(o)&&z(o)<=n?i=e:a=e-1n}return r.setBigUint64(0,i),r.getFloat64(0)}function Bt(e,t,r,i){let a=i.value;if(!Number.isSafeInteger(a)||a<0)throw Error(`Local clearing allocation counter must be a nonnegative safe integer`);let o=Number.MIN_VALUE*r;if(t.filter(e=>!(r>0&&(e.buyer.maxSpend===0||typeof e.buyer.maxSpend==`number`&&e.buyer.maxSpend>0&&e.buyer.maxSpend<o||e.quantity*r===0))).length>2**53-1-a)throw Error(`Local clearing allocation counter cannot reserve safe ordinals for potentially payable matches`);if(n(r,`marketPrice for local allocation materialization`),r<0)throw Error(`Local clearing marketPrice must be >= 0`);let s=new Map,c=t.map(t=>{let i=e.getTaxationInfo(t.buyer,t.buyer.regionId,e.goodId);if(n(i.assessedTaxRate,`assessedTaxRate for local allocation`),n(i.collectionEfficiency,`collectionEfficiency for local allocation`),i.assessedTaxRate<0||i.assessedTaxRate>1||i.collectionEfficiency<0||i.collectionEfficiency>1)throw Error(`Local clearing taxation rate and collection efficiency must be in [0, 1]`);let a=r*i.assessedTaxRate*i.collectionEfficiency,o=r+a;if(!Number.isFinite(o))throw Error(`Local clearing taxation/money products must be finite before allocation`);if(o<0)throw Error(`Local clearing grossUnitPrice must be >= 0`);let c=t.buyer.maxSpend;if(typeof c!=`number`||!Number.isFinite(c)||c<0)throw Error(`Local clearing BUY intent must have finite nonnegative maxSpend`);let l=s.get(t.buyer.id)??0n,u=z(c),d=u-l;if(d<0n)throw Error(`Local clearing BUY budget already exceeded`);let f=t.quantity;if(o>0){if(c===0)f=0;else{let e=f*o;(!Number.isFinite(e)||z(e)>d)&&(f=zt(f,o,d))}}if(f>0&&(r>0&&f*r===0||o>0&&f*o===0)&&(f=0),f===0)return null;let p=f===t.quantity?t:{...t,quantity:f},m=f*a,h=f*r,g=f*o;if(![a,o,m,h,g].every(Number.isFinite))throw Error(`Local clearing taxation/money products must be finite before allocation`);if(t.quantity>0&&(r>0&&h===0||o>0&&g===0))throw Error(`Local clearing positive quantity/price underflows to a zero transfer`);if(m>0&&(typeof i.destinationStateId!=`string`||i.destinationStateId.trim()===``))throw Error(`Local clearing collected consumption tax has no State treasury destination`);let _=l+z(g);if(_>u)throw Error(`Local clearing emitted buyer debit exceeds maxSpend`);return s.set(t.buyer.id,_),{match:p,grossUnitPrice:o,consumptionTaxAmount:m,destinationStateId:i.destinationStateId}}).filter(e=>e!==null);if(e.acceptLiveAllocation===void 0&&c.length>2**53-1-a)throw Error(`Local clearing allocation counter cannot reserve safe ordinals for emitted matches`);let l=[];for(let{match:t,grossUnitPrice:n,consumptionTaxAmount:i,destinationStateId:o}of c){let s=a+l.length+1,c={id:Mt(`ma:${e.marketId}/${e.goodId}/${e.pass}/${Number.isSafeInteger(s)?s:`preflight`}`),marketId:e.marketId,regionId:e.regionId,goodId:e.goodId,pass:e.pass,sellerIntentId:t.seller.id,buyerIntentId:t.buyer.id,seller:t.seller.actor,buyer:t.buyer.actor,quantity:t.quantity,sellerNetUnitPrice:r,buyerGrossUnitPrice:n,marketCurrencyId:e.marketCurrencyId,consumptionTaxAmount:i,destinationStateId:o,sellerInventoryBucket:t.seller.inventoryBucket??`GENERAL`,buyerInventoryBucket:t.buyer.inventoryBucket??`GENERAL`};if(e.acceptLiveAllocation?.(c)!==!1){if(!Number.isSafeInteger(s))throw Error(`Local clearing allocation counter cannot reserve safe ordinals for emitted matches`);l.push(c)}}return i.value=a+l.length,l}function Vt(e,t,n,r){return n*e+r*t}function Ht(e,t,n){let r=t*e;return Math.max(-n,Math.min(n,r))}function Ut(e,t,n,r){let i=e*Math.exp(t);return Math.max(n,Math.min(r,i))}function Wt(e,t,n,r,i,a,o){let s=t,c=n,l=Math.max(s+c,a);if(s<=a&&c<=a)return e;let u=Math.max(-1,Math.min(1,(s-c)/l)),d=r/(i.observationCount===0?Math.max(s,a):Math.max(i.expectedUseEma,a)),f=o.targetInventoryCoverageTicks;return Ut(e,Ht(Vt(u,Math.max(-1,Math.min(1,(f-d)/Math.max(f,a))),o.shortageSignalWeight,o.inventorySignalWeight),o.basePriceAdjustmentSpeed,o.maxAbsoluteLogPriceMovePerTick),o.minimumPrice,o.maximumPrice)}function Gt(e,t,n,r,i,a){if(t<=i&&n<=i)return e;let o=t,s=Math.max(0,t-r),c=Math.max(0,n-r),l=t>i?s/t:0,u=n>i?c/n:0;if(e.observationCount===0)return{observationCount:1,expectedUseEma:o,shortageEma:l,surplusEma:u,lastEffectiveDemand:t,lastOfferedQuantity:n,lastClearedQuantity:r};let d=a*o+(1-a)*e.expectedUseEma,f=a*l+(1-a)*e.shortageEma,p=a*u+(1-a)*e.surplusEma;return{observationCount:e.observationCount+1,expectedUseEma:d,shortageEma:f,surplusEma:p,lastEffectiveDemand:t,lastOfferedQuantity:n,lastClearedQuantity:r}}var Kt={observationCount:0,expectedUseEma:0,shortageEma:0,surplusEma:0,lastEffectiveDemand:0,lastOfferedQuantity:0,lastClearedQuantity:0};function qt(e,t){return`${e}|${t}`}function Jt(e){let t=e.indexOf(`|`);if(t===-1)throw Error(`Malformed market price key (expected \"marketId|goodId\"): ${e}`);return{marketId:e.slice(0,t),goodId:e.slice(t+1)}}var Yt=e=>{let{getFixtureIntents:t,getFixtureMarketIds:n,getFixtureCurrentPrice:r,getFixtureExpectation:i,getFixtureMarketFacingStock:a,priceConfig:o}=e;return(e,s,c)=>{if(s.phase!==6||!t)return s;let l=t(e,s),u=n?.(e)??new Map,d=e.simulationConfig.numeric.quantityEpsilon??1e-9,f=new Map;for(let e of l){let t=u.get(e.regionId)||`market:1`,n=e.goodId,r=qt(t,n);f.has(r)||f.set(r,{buyers:[],sellers:[],marketId:t,goodId:n});let i=f.get(r);e.side===`BUY`?i.buyers.push(e):i.sellers.push(e)}let p=new Map(s.marketPrices);for(let t of f.values()){let n=qt(t.marketId,t.goodId),s=e.markets.get(t.marketId),c=r?.(t.marketId,t.goodId,e)??s?.priceByGood.get(t.goodId)??10,l=i?.(t.marketId,t.goodId,e)??s?.expectationsByGood.get(t.goodId)??Kt,u=t.buyers.reduce((e,t)=>e+Pt(t,c,d),0),f=t.sellers.reduce((e,t)=>e+Nt(t,t.desiredQuantity),0),m=Wt(c,u,f,a?.(t.marketId,t.goodId,f)??f,l,d,o);p.set(n,m)}return{...s,marketPrices:p}}};function Xt(e,t){if(t.marketPrices.size===0&&t.marketClearingAggregates.size===0)return e;let n=e.simulationConfig.numeric.quantityEpsilon??1e-9,r=e.simulationConfig.markets.expectationAlpha??.25,i=new Set([...t.marketPrices.keys(),...t.marketClearingAggregates.keys()]),a=new Map(e.markets);for(let e of i){let{marketId:i,goodId:o}=Jt(e),s=a.get(i);if(!s)throw Error(`applyMarketStateTransition: no canonical LocalMarketState for marketId \"${i}\" (good \"${o}\"). This boundary updates existing market state; it never invents one.`);let c=new Map(s.priceByGood),l=new Map(s.expectationsByGood),u=t.marketPrices.get(e);u!==void 0&&c.set(o,u);let d=t.marketClearingAggregates.get(e);if(d!==void 0){let e=Gt(l.get(o)??Kt,d.effectiveDemandQuantity,d.offeredQuantity,d.clearedQuantity,n,r);l.set(o,e)}let f={...s,priceByGood:c,expectationsByGood:l};a.set(i,f)}return{...e,markets:a}}function Zt(e,n){if(!t(n))throw Error(`${e} must be finite, got ${String(n)}`);return n}function Qt(e,t){if(Zt(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function $t(e,t){if(Zt(e,t),t<=0)throw Error(`${e} must be > 0, got ${String(t)}`);return t}function en(e){let{tick:t,unit:n,regionId:r,settlementCurrencyId:i,recipe:a,config:o,evidence:s}=e;if(n.status!==`PLANNED`&&n.status!==`MOTHBALLED`)return{investmentIntents:[],investableCash:0,investmentBudget:0};if(!Number.isInteger(t)||t<0)throw Error(`ProductionUnit startup/recapitalization tick must be a non-negative integer, got ${String(t)}`);let c=w(),l=Zt(`ProductionConfig.reactivateMarginThreshold`,o.production.reactivateMarginThreshold??c.production.reactivateMarginThreshold);if(n.status===`MOTHBALLED`&&Zt(`ProductionUnit ${String(n.productionUnitId)} marginSignalEma`,n.signals.marginSignalEma)<=l)return{investmentIntents:[],investableCash:0,investmentBudget:0};let u=$t(`NumericConfig.quantityEpsilon`,o.numeric.quantityEpsilon??c.numeric.quantityEpsilon),d=$t(`NumericConfig.moneyEpsilon`,o.numeric.moneyEpsilon??c.numeric.moneyEpsilon),f=Qt(`ProductionConfig.minOperatingCash`,o.production.minOperatingCash??c.production.minOperatingCash),p=Qt(`ProductionConfig.liquidityBufferShare`,o.production.liquidityBufferShare??c.production.liquidityBufferShare),m=$t(`ProductionConfig.investmentReviewCadenceTicks`,o.production.investmentReviewCadenceTicks??c.production.investmentReviewCadenceTicks);if(!Number.isInteger(m))throw Error(`ProductionConfig.investmentReviewCadenceTicks must be an integer, got ${String(m)}`);if(p>1)throw Error(`ProductionConfig.liquidityBufferShare must be <= 1, got ${p}`);if(t===0||t%m!==0)return{investmentIntents:[],investableCash:0,investmentBudget:0};let h=Qt(`Recipe ${a.id} minimumStartupCapital`,a.minimumStartupCapital),g=Qt(`ProductionUnit ${String(n.productionUnitId)} installedCapital`,n.installedCapital),_=Qt(`Recipe ${a.id} depreciationRate`,a.depreciationRatePerTick);if(_>=1&&h>u)throw Error(`Recipe ${a.id} depreciationRate must be < 1 for finite PLANNED startup capital`);let v=_>=1?0:h/(1-_),b=Math.max(0,v-g);if(b<=u)return{investmentIntents:[],investableCash:0,investmentBudget:0};let x=Qt(`ProductionUnit wallet[${String(i)}]`,n.wallet.get(i)??0),S=Qt(`PlannedStartupPlanningEvidence.mandatoryKnownCash`,s?.mandatoryKnownCash??0),C=Math.max(f,x*p),T=Math.max(0,x-S-C),E=[],D=0;for(let[e,t]of y(Object.entries(a.investmentGoodsPerCapitalUnit),([e])=>String(e))){let r=$t(`Recipe ${a.id} investmentGoodsPerCapitalUnit[${String(e)}]`,t),i=Qt(`ProductionUnit INVESTMENT[${String(e)}]`,n.investmentInventory.get(e)??0),o=Math.max(0,b*r-i);if(o<=u)continue;let c=s?.priorCloseGrossInvestmentPriceByGood?.[e];if(c===void 0)throw Error(`ProductionUnit startup/recapitalization requires prior-close INVESTMENT price for ${String(e)}`);let l=$t(`PlannedStartupPlanningEvidence.priorCloseGrossInvestmentPriceByGood[${String(e)}]`,c),d=o*l;D+=d,E.push({goodId:e,desiredQuantity:o,expectedPrice:l,requiredCost:d})}let O=Math.min(T,D),k=[],A=z(O);for(let e of E){let i=D>d?O*e.requiredCost/D:0,a=Math.max(0,A.toString(2).length-53),o=Number(A>>BigInt(a))*2**(a-1074),s=Math.min(i,o);A-=z(s);let c={id:_e(`mi:${t}:${String(n.productionUnitId)}:INVESTMENT:${String(e.goodId)}`),actor:{type:`PRODUCTION_UNIT`,productionUnitId:n.productionUnitId},regionId:r,goodId:e.goodId,side:`BUY`,purpose:`INVESTMENT`,desiredQuantity:e.desiredQuantity,maxSpend:s,sourcePlanId:`production-plan:${t}:${String(n.productionUnitId)}`,inventoryBucket:`INVESTMENT`};ve(c),k.push(c)}return{investmentIntents:k,investableCash:T,investmentBudget:O}}var tn=new WeakMap,nn=new WeakMap;function rn(e,t,n){let r=tn.get(t);if(r===void 0||r.tick!==n||r.world!==e||r.laborDemandPlans!==t)throw Error(`Phase-2 labor-demand evidence for tick ${n} was not issued by the canonical Phase-2 handler for this WorldState`)}var an=(e,t,n)=>Math.min(n,Math.max(t,e));function on(e,n){if(!t(n))throw Error(`${e} must be finite, got ${String(n)}`);return n}function B(e,t){if(on(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function sn(e,t){if(on(e,t),t<=0)throw Error(`${e} must be > 0, got ${String(t)}`);return t}function cn(e,t){if(on(e,t),!Number.isInteger(t)||t<1)throw Error(`${e} must be an integer >= 1, got ${String(t)}`);return t}function ln(e,t,n,r){if(on(e,t),t<n||t>r)throw Error(`${e} must be in [${n}, ${r}], got ${String(t)}`);return t}function un(e,t,n){let r=t??n;if(r===void 0)throw Error(`${e} is required for Phase-2 production planning`);return on(e,r)}function dn(e){let t={};for(let[n,r]of y(e,([e])=>String(e)))t[n]=r;return t}function fn(e){let t=w();return{quantityEpsilon:sn(`SimulationConfig.numeric.quantityEpsilon`,e.numeric.quantityEpsilon??t.numeric.quantityEpsilon),moneyEpsilon:sn(`SimulationConfig.numeric.moneyEpsilon`,e.numeric.moneyEpsilon??t.numeric.moneyEpsilon),baseTargetUtilization:un(`ProductionConfig.baseTargetUtilization`,e.production.baseTargetUtilization,t.production.baseTargetUtilization),minTargetUtilization:un(`ProductionConfig.minTargetUtilization`,e.production.minTargetUtilization,t.production.minTargetUtilization),maxTargetUtilization:un(`ProductionConfig.maxTargetUtilization`,e.production.maxTargetUtilization,t.production.maxTargetUtilization),marginResponse:un(`ProductionConfig.marginResponse`,e.production.marginResponse,t.production.marginResponse),sellThroughResponse:un(`ProductionConfig.sellThroughResponse`,e.production.sellThroughResponse,t.production.sellThroughResponse),inventoryResponse:un(`ProductionConfig.inventoryResponse`,e.production.inventoryResponse,t.production.inventoryResponse),targetSellThrough:un(`ProductionConfig.targetSellThrough`,e.production.targetSellThrough,t.production.targetSellThrough),outputCoverageTicks:B(`ProductionConfig.outputCoverageTicks`,e.production.outputCoverageTicks??t.production.outputCoverageTicks),inputCoverageTicks:B(`ProductionConfig.inputCoverageTicks`,e.production.inputCoverageTicks??t.production.inputCoverageTicks),inputSafetyCoverageTicks:B(`ProductionConfig.inputSafetyCoverageTicks`,e.production.inputSafetyCoverageTicks??t.production.inputSafetyCoverageTicks),minOperatingCash:B(`ProductionConfig.minOperatingCash`,e.production.minOperatingCash??t.production.minOperatingCash),liquidityBufferShare:ln(`ProductionConfig.liquidityBufferShare`,e.production.liquidityBufferShare??t.production.liquidityBufferShare,0,1),maxInputCriticality:sn(`ProductionConfig.maxInputCriticality`,e.production.maxInputCriticality??t.production.maxInputCriticality),investmentReviewCadenceTicks:cn(`ProductionConfig.investmentReviewCadenceTicks`,e.production.investmentReviewCadenceTicks??t.production.investmentReviewCadenceTicks),investmentUtilizationThreshold:ln(`ProductionConfig.investmentUtilizationThreshold`,e.production.investmentUtilizationThreshold??t.production.investmentUtilizationThreshold,0,1),minimumInvestmentMargin:on(`ProductionConfig.minimumInvestmentMargin`,e.production.minimumInvestmentMargin??t.production.minimumInvestmentMargin),investmentPropensity:B(`ProductionConfig.investmentPropensity`,e.production.investmentPropensity??t.production.investmentPropensity),maxInvestmentShareOfExcessCash:ln(`ProductionConfig.maxInvestmentShareOfExcessCash`,e.production.maxInvestmentShareOfExcessCash??t.production.maxInvestmentShareOfExcessCash,0,1),maxCapitalGrowthPerReview:B(`ProductionConfig.maxCapitalGrowthPerReview`,e.production.maxCapitalGrowthPerReview??t.production.maxCapitalGrowthPerReview),startingReferenceWage:B(`LaborConfig.startingReferenceWage`,e.labor.startingReferenceWage??t.labor.startingReferenceWage),minimumWorkingHealthFactor:B(`LaborConfig.minimumWorkingHealthFactor`,e.labor.minimumWorkingHealthFactor??t.labor.minimumWorkingHealthFactor),maximumWorkingHealthFactor:sn(`LaborConfig.maximumWorkingHealthFactor`,e.labor.maximumWorkingHealthFactor??t.labor.maximumWorkingHealthFactor)}}function pn(e){let{tick:t,unit:n,regionId:r,settlementCurrencyId:i,recipe:a,config:o}=e;if(!Number.isInteger(t)||t<0)throw Error(`Phase-2 planning tick must be a non-negative integer, got ${String(t)}`);let s=fn(o);if(s.minTargetUtilization>s.maxTargetUtilization)throw Error(`ProductionConfig minTargetUtilization must not exceed maxTargetUtilization`);if(s.minimumWorkingHealthFactor>s.maximumWorkingHealthFactor)throw Error(`LaborConfig minimumWorkingHealthFactor must not exceed maximumWorkingHealthFactor`);let c=`production-plan:${t}:${String(n.productionUnitId)}`,l=`labor-demand-plan:${t}:${String(n.productionUnitId)}`;if(n.status!==`ACTIVE`){let u=n.status===`PLANNED`||n.status===`MOTHBALLED`?en({tick:t,unit:n,regionId:r,settlementCurrencyId:i,recipe:a,config:o,...e.evidence===void 0?{}:{evidence:{mandatoryKnownCash:e.evidence.mandatoryKnownCash,...e.evidence.priorCloseGrossInvestmentPriceByGood===void 0?{}:{priorCloseGrossInvestmentPriceByGood:e.evidence.priorCloseGrossInvestmentPriceByGood}}}}):{investmentIntents:[],investableCash:0,investmentBudget:0},d=[];if(n.status===`CLOSING`){let e=[{bucket:`INPUT`,inventory:n.inputInventory},{bucket:`INVESTMENT`,inventory:n.investmentInventory}];for(let{bucket:i,inventory:a}of e)for(let[e,o]of y(a.entries(),([e])=>String(e))){let a=B(`ProductionUnit ${String(n.productionUnitId)} CLOSING ${i}[${String(e)}]`,o);if(a<=s.quantityEpsilon)continue;let l={id:_e(`mi:${t}:${String(n.productionUnitId)}:CLOSING-LIQUIDATION:${i}:${String(e)}`),actor:{type:`PRODUCTION_UNIT`,productionUnitId:n.productionUnitId},regionId:r,goodId:e,side:`SELL`,purpose:`INVENTORY_REBALANCE`,desiredQuantity:a,minimumReserveQuantity:0,sourcePlanId:c,inventoryBucket:i};ve(l),d.push(l)}}let f=dn(y(Object.keys(a.inputsPerBatch),String).map(e=>[e,0]));return{productionPlan:{planId:c,unitId:n.productionUnitId,tick:t,recipeId:a.id,effectiveCapacityBatches:0,targetUtilization:0,plannedBatches:0,plannedOutputQuantity:0,desiredInputQuantity:f,openingUsableInputQuantity:dn(y(Object.keys(a.inputsPerBatch),String).map(e=>[e,n.inputInventory.get(e)??0])),plannedInputPurchaseQuantity:f,procurementCashEnvelope:0,grossWageCashEnvelope:0,operatingLiquidityBuffer:0,workingCapitalTarget:0,investableCash:u.investableCash,investmentPressure:0,investmentBudget:u.investmentBudget,laborDemandPlanId:l,investmentIntentIds:u.investmentIntents.map(e=>e.id),inputIntentIds:[]},laborDemandPlan:{planId:l,productionPlanId:c,unitId:n.productionUnitId,regionId:r,laborCategory:a.laborCategory,requestedWorkerEquivalents:0,grossWageOffer:0,grossPayrollCap:0},inputIntents:[],investmentIntents:u.investmentIntents,liquidationIntents:d}}let u=e.evidence;if(u===void 0)throw Error(`ACTIVE ProductionUnit ${String(n.productionUnitId)} requires Phase-2 planning evidence`);let d=B(`ProductionPlanningEvidence.mandatoryKnownCash`,u.mandatoryKnownCash),f=B(`ProductionPlanningEvidence.legalMinimumWageFloor`,u.legalMinimumWageFloor),p=ln(`ProductionPlanningEvidence.infrastructureFactor`,u.infrastructureFactor,0,1),m=ln(`ProductionPlanningEvidence.resourceAccessFactor`,u.resourceAccessFactor,0,1),h=ln(`ProductionPlanningEvidence.healthLaborProductivityFactor`,u.healthLaborProductivityFactor??1,s.minimumWorkingHealthFactor,s.maximumWorkingHealthFactor),g=j(n,a),_=an(on(`ProductionUnit condition`,n.seed.condition),0,1),v=g*sn(`RecipeDefinition.baseThroughputFactor`,a.baseThroughputFactor)*_*p*m*h;B(`effectiveCapacityBatches`,v);let b=n.outputInventory.get(a.outputGoodId)??0;B(`outputInventory[${String(a.outputGoodId)}]`,b);let x=Math.max(a.outputPerBatch,n.signals.outputSalesEma*s.outputCoverageTicks),S=an((x-b)/Math.max(x,s.quantityEpsilon),-1,1),C=an(s.baseTargetUtilization+s.marginResponse*n.signals.marginSignalEma+s.sellThroughResponse*(n.signals.sellThroughEma-s.targetSellThrough)+s.inventoryResponse*S,s.minTargetUtilization,s.maxTargetUtilization),w=v*C,T=w*sn(`RecipeDefinition.outputPerBatch`,a.outputPerBatch),E=y(Object.keys(a.inputsPerBatch),String),D=[],O=[],k=[],A=[],M=0;for(let e of E){let t=w*B(`RecipeDefinition.inputsPerBatch[${String(e)}]`,a.inputsPerBatch[e]??0),r=B(`ProductionSignalState.inputUseEma[${String(e)}]`,n.signals.inputUseEma[e]??0)*s.inputSafetyCoverageTicks,i=t+Math.max(t,r)*s.inputCoverageTicks,o=B(`inputInventory[${String(e)}]`,n.inputInventory.get(e)??0),c=Math.max(0,i-o);if(D.push([e,i]),O.push([e,o]),k.push([e,c]),c>s.quantityEpsilon){let n=u.priorCloseGrossInputPriceByGood[e];if(n===void 0)throw Error(`ProductionPlanningEvidence.priorCloseGrossInputPriceByGood[${String(e)}] is required when INPUT procurement is planned`);let r=c*sn(`ProductionPlanningEvidence.priorCloseGrossInputPriceByGood[${String(e)}]`,n);M+=r;let i=o/Math.max(t,s.quantityEpsilon),a=an(1/Math.max(i,.25),1,s.maxInputCriticality);A.push([e,r*a])}}let N=B(`ProductionUnit wallet[${String(i)}]`,n.wallet.get(i)??0),P=Math.max(s.minOperatingCash,s.liquidityBufferShare*N),F=B(`ProductionUnit wageOffer`,n.wageOffer),I=Math.max(F,f),L=w*B(`RecipeDefinition.laborPerBatch`,a.laborPerBatch),ee=Math.max(0,N-d-P)/Math.max(I,s.moneyEpsilon),te=Math.min(L,ee),ne=te*I,re=Math.max(0,N-d-P-ne),ie=Math.min(re,M),R=A.reduce((e,[,t])=>e+t,0),ae=t>0&&t%s.investmentReviewCadenceTicks===0,oe=ae?an((n.signals.utilizationEma-s.investmentUtilizationThreshold)/Math.max(1-s.investmentUtilizationThreshold,s.quantityEpsilon),-1,1):0,se=ae?Math.max(0,n.signals.marginSignalEma-s.minimumInvestmentMargin):0,ce=ae?Math.max(0,n.signals.sellThroughEma-s.targetSellThrough):0,le=ae?an((oe+se+ce)/3,0,1):0,ue=d+ne+M+P,de=Math.max(0,N-ue),fe=ae?de*an(s.investmentPropensity*le,0,s.maxInvestmentShareOfExcessCash):0,pe=n.installedCapital*s.maxCapitalGrowthPerReview*le,me=[],he=[],ge=0;for(let e of y(Object.keys(a.investmentGoodsPerCapitalUnit),String)){let t=pe*B(`RecipeDefinition.investmentGoodsPerCapitalUnit[${String(e)}]`,a.investmentGoodsPerCapitalUnit[e]??0),r=B(`investmentInventory[${String(e)}]`,n.investmentInventory.get(e)??0),i=Math.max(0,t-r);if(he.push([e,i]),i<=s.quantityEpsilon)continue;let o=u.priorCloseGrossInvestmentPriceByGood?.[e];if(o===void 0)throw Error(`ProductionPlanningEvidence.priorCloseGrossInvestmentPriceByGood[${String(e)}] is required when INVESTMENT procurement is planned`);let c=i*sn(`ProductionPlanningEvidence.priorCloseGrossInvestmentPriceByGood[${String(e)}]`,o);me.push([e,c]),ge+=c}let ye=[],be=z(fe);for(let[e,i]of y(me,([e])=>String(e))){let a=he.find(([t])=>t===e)?.[1]??0,o=ge>s.moneyEpsilon?fe*i/ge:0,l=Math.max(0,be.toString(2).length-53),u=Number(be>>BigInt(l))*2**(l-1074),d=Math.min(o,u);be-=z(d);let f={id:_e(`mi:${t}:${String(n.productionUnitId)}:INVESTMENT:${String(e)}`),actor:{type:`PRODUCTION_UNIT`,productionUnitId:n.productionUnitId},regionId:r,goodId:e,side:`BUY`,purpose:`INVESTMENT`,desiredQuantity:a,maxSpend:d,sourcePlanId:c,inventoryBucket:`INVESTMENT`};ve(f),ye.push(f)}let xe=[],Se=z(ie);for(let[e,i]of y(A,([e])=>String(e))){let a=k.find(([t])=>t===e)?.[1]??0;if(a<=s.quantityEpsilon)continue;let o=R>s.moneyEpsilon?ie*i/R:0,l=Math.max(0,Se.toString(2).length-53),u=Number(Se>>BigInt(l))*2**(l-1074),d=Math.min(o,u);Se-=z(d);let f={id:_e(`mi:${t}:${String(n.productionUnitId)}:INPUT:${String(e)}`),actor:{type:`PRODUCTION_UNIT`,productionUnitId:n.productionUnitId},regionId:r,goodId:e,side:`BUY`,purpose:`INPUT`,desiredQuantity:a,maxSpend:d,sourcePlanId:c,inventoryBucket:`INPUT`};ve(f),xe.push(f)}let Ce=xe.map(e=>e.id),we=ye.map(e=>e.id);return{productionPlan:{planId:c,unitId:n.productionUnitId,tick:t,recipeId:a.id,effectiveCapacityBatches:v,targetUtilization:C,plannedBatches:w,plannedOutputQuantity:T,desiredInputQuantity:dn(D),openingUsableInputQuantity:dn(O),plannedInputPurchaseQuantity:dn(k),procurementCashEnvelope:ie,grossWageCashEnvelope:ne,operatingLiquidityBuffer:P,workingCapitalTarget:ue,investableCash:de,investmentPressure:le,investmentBudget:fe,laborDemandPlanId:l,investmentIntentIds:we,inputIntentIds:Ce},laborDemandPlan:{planId:l,productionPlanId:c,unitId:n.productionUnitId,regionId:r,laborCategory:a.laborCategory,requestedWorkerEquivalents:te,grossWageOffer:I,grossPayrollCap:ne},inputIntents:xe,investmentIntents:ye,liquidationIntents:[]}}function mn(e,t){let n=y(e.regions.values(),e=>String(e.regionId)).find(e=>e.seed.key===t.seed.regionKey);if(n===void 0)throw Error(`ProductionUnit ${String(t.productionUnitId)} references unknown region seed ${t.seed.regionKey}`);return n}function hn(e,t,n,r){if(n.controllerStateId===null)return{mandatoryKnownCash:0,legalMinimumWageFloor:0};let i=e.states.get(n.controllerStateId);if(i===void 0)throw Error(`Canonical Phase-2 planning Region ${String(n.regionId)} references missing controller State ${String(n.controllerStateId)}`);let a=i.seed.policy.m4ProductionPlanning;if(a===void 0)throw Error(`Canonical Phase-2 planning requires an explicit M4 production-planning policy fixture for controlled Region ${String(n.regionId)}`);let o=a.minimumWageFloorByRegionKey[n.seed.key]?.[r.laborCategory]??0,s=a.mandatoryKnownCashByProductionUnitKey[t.seed.key]??0;return{mandatoryKnownCash:B(`StatePolicySeed.m4ProductionPlanning.mandatoryKnownCashByProductionUnitKey[${t.seed.key}]`,s),legalMinimumWageFloor:B(`StatePolicySeed.m4ProductionPlanning.minimumWageFloorByRegionKey[${n.seed.key}][${r.laborCategory}]`,o)}}function gn(e){return e===void 0?null:y(Object.entries(e),([e])=>e).map(([e,t])=>[e,t])}function _n(e,t){return JSON.stringify(y(e.productionUnits.values(),e=>String(e.productionUnitId)).map(e=>{let n=t.get(e.productionUnitId);return n===void 0?{unitId:String(e.productionUnitId),evidence:null}:{unitId:String(e.productionUnitId),evidence:{mandatoryKnownCash:n.mandatoryKnownCash,legalMinimumWageFloor:n.legalMinimumWageFloor,priorCloseGrossInputPriceByGood:gn(n.priorCloseGrossInputPriceByGood),priorCloseGrossInvestmentPriceByGood:gn(n.priorCloseGrossInvestmentPriceByGood),infrastructureFactor:n.infrastructureFactor,resourceAccessFactor:n.resourceAccessFactor,healthLaborProductivityFactor:n.healthLaborProductivityFactor??null}}}))}function vn(e,t,n,r){let i=y([...e.markets.values()].filter(e=>e.seed.regionKey===n.seed.key),e=>String(e.marketId));if(i.length!==1)throw Error(`Canonical Phase-2 planning requires exactly one local market for Region ${String(n.regionId)}, got ${i.length}`);let a=i[0],o=e=>{let t={};for(let r of y(e,String)){let e=a.priceByGood.get(String(r));if(e===void 0)throw Error(`Canonical Phase-2 planning is missing prior-close local price for ${String(r)} in Region ${String(n.regionId)}`);t[r]=sn(`LocalMarket prior-close price[${String(r)}]`,e)}return t},s=r.infrastructureCategory===void 0?1:ln(`Region infrastructure[${r.infrastructureCategory}]`,n.seed.infrastructure[r.infrastructureCategory]??0,0,1),c=r.extractionResourceId===void 0?1:+(n.seed.deposits.find(e=>e.resourceId===r.extractionResourceId)?.initiallyKnown===!0&&(n.resourceDeposits.get(r.extractionResourceId)??0)>0),l=hn(e,t,n,r);return{mandatoryKnownCash:l.mandatoryKnownCash,legalMinimumWageFloor:l.legalMinimumWageFloor,priorCloseGrossInputPriceByGood:o(Object.keys(r.inputsPerBatch)),priorCloseGrossInvestmentPriceByGood:o(Object.keys(r.investmentGoodsPerCapitalUnit)),infrastructureFactor:s,resourceAccessFactor:c,healthLaborProductivityFactor:1}}function yn(e,t){return e.length===t.length&&e.every((e,n)=>{let r=t[n];return r!==void 0&&e.planId===r.planId&&e.productionPlanId===r.productionPlanId&&e.unitId===r.unitId&&e.regionId===r.regionId&&e.laborCategory===r.laborCategory&&e.requestedWorkerEquivalents===r.requestedWorkerEquivalents&&e.grossWageOffer===r.grossWageOffer&&e.grossPayrollCap===r.grossPayrollCap})}function bn(e,t){return(n,r,i)=>{if(r.phase!==2)return r;let a=[],o=[],s=[],c=new Map,l=r.budgetLedger;for(let i of y(n.productionUnits.values(),e=>String(e.productionUnitId))){let u=n.definitionRegistry.recipes[i.seed.recipeId];if(u===void 0)throw Error(`ProductionUnit ${String(i.productionUnitId)} references unknown recipe ${i.seed.recipeId}`);let d=mn(n,i),f=t?vn(n,i,d,u):e?.evidenceByUnit.get(i.productionUnitId);f!==void 0&&c.set(i.productionUnitId,f);let p=pn({tick:r.tick,unit:i,regionId:d.regionId,settlementCurrencyId:d.settlementCurrencyId,recipe:u,config:n.simulationConfig,...f===void 0?{}:{evidence:f}});for(let e of p.inputIntents){let t=e.maxSpend;if(t===void 0)throw Error(`Phase-2 INPUT intent ${String(e.id)} is missing maxSpend`);let n=xe(l,e.actor,d.settlementCurrencyId,p.productionPlan.planId,t,p.productionPlan.procurementCashEnvelope);if(typeof n==`string`)throw Error(`Phase-2 INPUT budget commitment failed for ${String(e.id)}: ${n}`);l=n}let m=`${p.productionPlan.planId}:INVESTMENT`;for(let e of p.investmentIntents){let t=e.maxSpend;if(t===void 0)throw Error(`Phase-2 INVESTMENT intent ${String(e.id)} is missing maxSpend`);let n=xe(l,e.actor,d.settlementCurrencyId,m,t,p.productionPlan.investmentBudget);if(typeof n==`string`)throw Error(`Phase-2 INVESTMENT budget commitment failed for ${String(e.id)}: ${n}`);l=n}a.push(p.productionPlan),o.push(p.laborDemandPlan),s.push(...p.inputIntents,...p.investmentIntents,...p.liquidationIntents)}let u=Object.freeze(o.map(e=>Object.freeze({...e})));if(!t)return{...r,budgetLedger:l,productionPlans:a,laborDemandPlans:u,productionMarketIntents:s};let d=_n(n,c),f=nn.get(n);f===void 0&&(f=new Map,nn.set(n,f));let p=f.get(r.tick),m=u;if(p===void 0)f.set(r.tick,{evidenceFingerprint:d,laborDemandPlans:u});else{if(p.evidenceFingerprint!==d)throw Error(`Phase-2 production-planning authority for tick ${r.tick} already exists for this WorldState; alternate same-world/tick planning evidence is not authoritative`);if(!yn(p.laborDemandPlans,u))throw Error(`Phase-2 production-planning authority for tick ${r.tick} changed under identical authoritative evidence`);m=p.laborDemandPlans}return tn.set(m,{tick:r.tick,world:n,laborDemandPlans:m}),{...r,budgetLedger:l,productionPlans:a,laborDemandPlans:m,productionMarketIntents:s}}}function xn(){return bn(void 0,!0)}var Sn=new WeakMap;function Cn(e,t,n){let r=Sn.get(t);if(r===void 0||r.tick!==n||r.world!==e||r.laborSupplyPlans!==t)throw Error(`Phase-2 labor-supply evidence for tick ${n} was not issued by the canonical Phase-2 handler for this WorldState`)}var wn=(e,t,n)=>Math.min(n,Math.max(t,e)),Tn=e=>wn(e,0,1);function En(e,n){if(!t(n))throw Error(`${e} must be finite, got ${String(n)}`);return n}function Dn(e,t){if(En(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function On(e,t){if(En(e,t),t<0||t>1)throw Error(`${e} must be in [0, 1], got ${String(t)}`);return t}function kn(e,t,n){let r=t??n;if(r===void 0)throw Error(`${e} is required for M4 labor supply planning`);return En(e,r)}function An(e){let t=w().population,n=e.population.baseParticipationByStratum??t.baseParticipationByStratum;if(n===void 0)throw Error(`PopulationConfig.baseParticipationByStratum is required for M4 labor supply planning`);let r=On(`PopulationConfig.minParticipation`,kn(`PopulationConfig.minParticipation`,e.population.minParticipation,t.minParticipation)),i=On(`PopulationConfig.maxParticipation`,kn(`PopulationConfig.maxParticipation`,e.population.maxParticipation,t.maxParticipation));if(r>i)throw Error(`PopulationConfig minParticipation must not exceed maxParticipation`);let a=Dn(`PopulationConfig.minHealthParticipationFactor`,kn(`PopulationConfig.minHealthParticipationFactor`,e.population.minHealthParticipationFactor,t.minHealthParticipationFactor)),o=Dn(`PopulationConfig.maxHealthParticipationFactor`,kn(`PopulationConfig.maxHealthParticipationFactor`,e.population.maxHealthParticipationFactor,t.maxHealthParticipationFactor));if(a>o)throw Error(`PopulationConfig minHealthParticipationFactor must not exceed maxHealthParticipationFactor`);let s=Dn(`PopulationConfig.minWeakOpportunityFactor`,kn(`PopulationConfig.minWeakOpportunityFactor`,e.population.minWeakOpportunityFactor,t.minWeakOpportunityFactor)),c=Dn(`PopulationConfig.maxWeakOpportunityFactor`,kn(`PopulationConfig.maxWeakOpportunityFactor`,e.population.maxWeakOpportunityFactor,t.maxWeakOpportunityFactor));if(s>c)throw Error(`PopulationConfig minWeakOpportunityFactor must not exceed maxWeakOpportunityFactor`);return{baseParticipationByStratum:n,minParticipation:r,maxParticipation:i,minHealthParticipationFactor:a,maxHealthParticipationFactor:o,minWeakOpportunityFactor:s,maxWeakOpportunityFactor:c}}function jn(e){let{tick:t,cohort:n,regionId:r,config:i}=e;if(!Number.isInteger(t)||t<0)throw Error(`Labor supply planning tick must be a non-negative integer, got ${String(t)}`);let a=Dn(`Cohort ${String(n.cohortId)} population`,n.seed.population);if(n.seed.ageBand!==`WORKING`||a===0)return null;let o=An(i),s=o.baseParticipationByStratum[n.seed.stratum];if(s===void 0)throw Error(`PopulationConfig.baseParticipationByStratum is missing stratum ${n.seed.stratum}`);On(`PopulationConfig.baseParticipationByStratum.${n.seed.stratum}`,s);let c=Tn(En(`Cohort ${String(n.cohortId)} healthIndex`,n.seed.healthIndex)),l=Tn(En(`Cohort ${String(n.cohortId)} employmentRateEma`,n.seed.employmentRateEma)),u=o.minHealthParticipationFactor+c*(o.maxHealthParticipationFactor-o.minHealthParticipationFactor),d=o.minWeakOpportunityFactor+l*(o.maxWeakOpportunityFactor-o.minWeakOpportunityFactor),f=wn(En(`availableWorkerEquivalents`,a*wn(s*u*d,o.minParticipation,o.maxParticipation)),0,a);if(n.seed.laborCategory.trim().length===0)throw Error(`Cohort ${String(n.cohortId)} laborCategory must be non-empty`);return{planId:`labor-supply:${t}:${String(n.cohortId)}`,cohortId:n.cohortId,regionId:r,laborCategory:n.seed.laborCategory,availableWorkerEquivalents:f}}function Mn(e,t){let n;for(let r of e.regions.values())if(r.seed.key===t){if(n!==void 0)throw Error(`Duplicate live RegionState seed key ${t}`);n=r.regionId}if(n===void 0)throw Error(`Cohort references missing live RegionState seed key ${t}`);return n}function Nn(e,t){let n=[],r=y([...e.cohorts.values()],e=>String(e.cohortId));for(let i of r){let r=jn({tick:t,cohort:i,regionId:Mn(e,i.seed.regionKey),config:e.simulationConfig});r!==null&&n.push(r)}return n}function Pn(){return(e,t,n)=>{if(t.phase!==2)return t;let r=Object.freeze(Nn(e,t.tick).map(e=>Object.freeze({...e})));return Sn.set(r,{tick:t.tick,world:e,laborSupplyPlans:r}),{...t,laborSupplyPlans:r}}}var Fn=[`ESSENTIAL_FOOD`,`BASIC_GOODS`,`SERVICES`,`COMFORT`],In=`HOUSEHOLD_CONSUMPTION`;function Ln(e){let t=Math.max(0,e.toString(2).length-53);return Number(e>>BigInt(t))*2**(t-1074)}function Rn(e,n){if(!t(n))throw Error(`${e} must be finite, got ${String(n)}`);return n}function zn(e,t){if(Rn(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function Bn(e,t){if(Rn(e,t),t<=0)throw Error(`${e} must be > 0, got ${String(t)}`);return t}function Vn(e){let t=w(),n=zn(`PopulationConfig.minHouseholdCashPerCapita`,e.simulationConfig.population.minHouseholdCashPerCapita??t.population.minHouseholdCashPerCapita??NaN),r=zn(`PopulationConfig.liquidityFloorShare`,e.simulationConfig.population.liquidityFloorShare??t.population.liquidityFloorShare??NaN);if(r>1)throw Error(`PopulationConfig.liquidityFloorShare must be in [0, 1], got ${r}`);return{minHouseholdCashPerCapita:n,liquidityFloorShare:r,moneyEpsilon:Bn(`NumericConfig.moneyEpsilon`,e.simulationConfig.numeric.moneyEpsilon??t.numeric.moneyEpsilon??NaN)}}function Hn(e){let t=e.definitionRegistry.needCategories;if(t===void 0)throw Error(`DefinitionRegistry.needCategories is required for M4 household consumption planning`);if(Object.keys(t).length!==Fn.length)throw Error(`DefinitionRegistry.needCategories must contain exactly ${Fn.join(`, `)}`);return Fn.map(e=>{let n=t[e];if(n===void 0||n.id!==e)throw Error(`DefinitionRegistry.needCategories is missing canonical category ${e}`);return n})}function Un(e,t){let n=[...e.regions.values()].filter(e=>e.seed.key===t.seed.regionKey);if(n.length!==1)throw Error(`Cohort ${String(t.cohortId)} regionKey ${t.seed.regionKey} must resolve to exactly one live RegionState, got ${n.length}`);return n[0]}function Wn(e,t){let n=[...e.markets.values()].filter(e=>e.seed.regionKey===t.seed.key);if(n.length!==1)throw Error(`Region ${String(t.regionId)} must resolve to exactly one prior-close LocalMarketState, got ${n.length}`);return n[0]}function Gn(e){let t=zn(`Prior-close price for ${String(e.goodId)}`,e.sellerNetPrice);if(e.region.controllerStateId===null)return Math.max(t,e.moneyEpsilon);if(e.taxPolicy===void 0)throw Error(`Controlled Region ${String(e.region.regionId)} requires an explicit TaxPolicyProvider for household gross-price planning`);let n=zn(`Consumption tax rate for ${String(e.goodId)}`,e.taxPolicy.getConsumptionTaxRate(e.region.controllerStateId,e.goodId));if(n>1)throw Error(`Consumption tax rate for ${String(e.goodId)} must be in [0, 1], got ${n}`);let r=zn(`Consumption tax collection efficiency for ${String(e.region.controllerStateId)}`,e.taxPolicy.getCollectionEfficiency(e.region.controllerStateId));if(r>1)throw Error(`Consumption tax collection efficiency for ${String(e.region.controllerStateId)} must be in [0, 1], got ${r}`);let i=zn(`Expected gross buyer price for ${String(e.goodId)}`,t*(1+n*r));return Math.max(i,e.moneyEpsilon)}function Kn(e){let{category:t,market:n,moneyEpsilon:r}=e;if(zn(`NeedCategory ${t.id} perCapitaTarget`,t.perCapitaTarget),Rn(`NeedCategory ${t.id} priority`,t.priority),zn(`NeedCategory ${t.id} priceSensitivity`,t.priceSensitivity),t.minimumBudgetShare!==void 0){let e=zn(`NeedCategory ${t.id} minimumBudgetShare`,t.minimumBudgetShare);if(e>1)throw Error(`NeedCategory ${t.id} minimumBudgetShare must be in [0, 1], got ${e}`)}if(t.substitutionGoods.length===0)throw Error(`NeedCategory ${t.id} must declare at least one substitution good`);let i=y(t.substitutionGoods,e=>String(e.goodId)).map(i=>{let a=Bn(`NeedCategory ${t.id} ${String(i.goodId)} basePreference`,i.basePreference),o=Bn(`NeedCategory ${t.id} ${String(i.goodId)} qualityFactor`,i.qualityFactor),s=n.priceByGood.get(i.goodId);if(s===void 0)throw Error(`NeedCategory ${t.id} good ${String(i.goodId)} has no prior-close market price`);let c=Gn({region:e.region,goodId:i.goodId,sellerNetPrice:s,moneyEpsilon:r,taxPolicy:e.taxPolicy}),l=Math.log(a)+Math.log(o)-t.priceSensitivity*Math.log(c);return Rn(`NeedCategory ${t.id} ${String(i.goodId)} log substitution weight`,l),{candidate:i,effectivePrice:c,logWeight:l}}),a=Math.max(...i.map(e=>e.logWeight)),o=i.map(e=>{let n=Math.exp(e.logWeight-a);return Rn(`NeedCategory ${t.id} scaled substitution weight`,n),{...e,weight:n}}),s=Bn(`NeedCategory ${t.id} substitution weight sum`,o.reduce((e,t)=>e+t.weight,0)),c=0;return o.map((e,t)=>{let n=t===o.length-1?Math.max(0,1-c):e.weight/s;return c+=n,{goodId:e.candidate.goodId,expectedGrossBuyerPrice:e.effectivePrice,share:n}})}function qn(e){let t=Kn(e),n=zn(`NeedCategory ${e.category.id} target useful consumption`,e.category.perCapitaTarget*e.population),r=zn(`NeedCategory ${e.category.id} expected unit cost`,t.reduce((e,t)=>e+t.share*t.expectedGrossBuyerPrice,0)),i=zn(`NeedCategory ${e.category.id} target cost`,n*r);return{definition:e.category,substitutionShares:t,targetUsefulConsumption:n,targetCost:i}}function Jn(e,t){let n=new Map(Fn.map(e=>[e,0])),r=t,i=(t,i)=>{if(r<=0||i<=0)return;let a=n.get(t)??0,o=e.get(t)?.targetCost??0,s=Math.min(r,Math.max(0,o-a),i);n.set(t,a+s),r-=s};i(`ESSENTIAL_FOOD`,e.get(`ESSENTIAL_FOOD`).targetCost);let a=[e.get(`BASIC_GOODS`),e.get(`SERVICES`)].sort((e,t)=>t.definition.priority-e.definition.priority||e.definition.id.localeCompare(t.definition.id));for(let e of a)i(e.definition.id,t*(e.definition.minimumBudgetShare??0));for(let e of a)i(e.definition.id,e.targetCost);return i(`COMFORT`,e.get(`COMFORT`).targetCost),n}function Yn(e){let{world:t,cohort:n,tick:r,categories:i}=e,a=zn(`Cohort ${String(n.cohortId)} population`,n.seed.population);if(a===0)return null;let o=Vn(t),s=Un(t,n),c=Wn(t,s),l=zn(`Cohort ${String(n.cohortId)} opening spendable cash`,n.wallet.get(s.settlementCurrencyId)??0),u=Math.max(o.minHouseholdCashPerCapita*a,o.liquidityFloorShare*l);zn(`Cohort ${String(n.cohortId)} liquidity floor`,u);let d=Math.max(0,l+0-u),f=new Map;for(let t of i)f.set(t.id,qn({category:t,population:a,market:c,region:s,moneyEpsilon:o.moneyEpsilon,taxPolicy:e.taxPolicy}));let p=Jn(f,d),m=`household-consumption:${r}:${String(n.cohortId)}`,h={type:`COHORT`,cohortId:n.cohortId},g=e.startingBudgetLedger,_=z(d),v=[],y={},b={},x=[];for(let e of Fn){let t=f.get(e),i=p.get(e)??0,a=i<=0?0:i>=t.targetCost?t.targetUsefulConsumption:t.targetUsefulConsumption*(i/t.targetCost),o=[],c=z(i);t.substitutionShares.forEach((a,l)=>{let u=l===t.substitutionShares.length-1,f=Ln(c),p=u?f:i*a.share,y=Math.min(p,f,Ln(_)),b=z(y);if(c-=b,_-=b,y<=0)return;let x=zn(`Household desired quantity ${e}/${String(a.goodId)}`,y/a.expectedGrossBuyerPrice),S={id:_e(`mi:household:${r}:${String(n.cohortId)}:${e}:${String(a.goodId)}`),actor:h,regionId:s.regionId,goodId:a.goodId,side:`BUY`,purpose:`CONSUMPTION`,desiredQuantity:x,maxSpend:y,sourcePlanId:m};ve(S);let C=xe(g,h,s.settlementCurrencyId,In,y,d);if(typeof C==`string`)throw Error(`Household budget overcommit for ${String(n.cohortId)}: ${C}`);g=C,v.push(S),o.push(S.id)}),y[e]=i,b[e]=a,x.push({categoryId:e,budget:i,targetUsefulConsumption:t.targetUsefulConsumption,intendedUsefulConsumption:a,substitutionShares:t.substitutionShares})}return{plan:{planId:m,cohortId:n.cohortId,tick:r,settlementCurrencyId:s.settlementCurrencyId,openingSpendableCash:l,expectedCurrentTickIncome:0,liquidityFloor:u,planningCashEnvelope:d,categoryBudgets:y,intendedUsefulConsumption:b,categoryDetails:x,marketIntentIds:v.map(e=>e.id)},intents:v,budgetLedger:g}}function Xn(e,t,n={}){if(!Number.isInteger(t)||t<0)throw Error(`Household consumption planning tick must be a non-negative integer, got ${String(t)}`);let r=Hn(e),i=y([...e.cohorts.values()],e=>String(e.cohortId)),a=[],o=[],s=n.startingBudgetLedger??be();for(let c of i){let i=Yn({world:e,cohort:c,tick:t,startingBudgetLedger:s,categories:r,taxPolicy:n.taxPolicy});i!==null&&(a.push(i.plan),o.push(...i.intents),s=i.budgetLedger)}return{plans:a,intents:o,budgetLedger:s}}function Zn(e){return(t,n,r)=>{if(n.phase!==2)return n;let i=Xn(t,n.tick,{startingBudgetLedger:n.budgetLedger,taxPolicy:e?.taxPolicy});return{...n,budgetLedger:i.budgetLedger,householdConsumptionPlans:i.plans,householdMarketIntents:i.intents}}}var Qn=new WeakMap,$n=(e,t,n)=>Math.min(n,Math.max(t,e));function er(e,n){if(!t(n))throw Error(`${e} must be finite, got ${String(n)}`);return n}function tr(e,t){if(er(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function nr(e,t){if(er(e,t),t<=0)throw Error(`${e} must be > 0, got ${String(t)}`);return t}function rr(e,t,n){let r=t??n;if(r===void 0)throw Error(`${e} is required for Phase-3 labor allocation`);return er(e,r)}function ir(e){let t=w(),n=nr(`SimulationConfig.numeric.quantityEpsilon`,e.numeric.quantityEpsilon??t.numeric.quantityEpsilon),r=nr(`SimulationConfig.numeric.moneyEpsilon`,e.numeric.moneyEpsilon??t.numeric.moneyEpsilon),i=tr(`LaborConfig.laborWageAttractivenessElasticity`,rr(`LaborConfig.laborWageAttractivenessElasticity`,e.labor.laborWageAttractivenessElasticity,t.labor.laborWageAttractivenessElasticity)),a=nr(`LaborConfig.minWageWeight`,rr(`LaborConfig.minWageWeight`,e.labor.minWageWeight,t.labor.minWageWeight)),o=nr(`LaborConfig.maxWageWeight`,rr(`LaborConfig.maxWageWeight`,e.labor.maxWageWeight,t.labor.maxWageWeight));if(a>o)throw Error(`LaborConfig minWageWeight must not exceed maxWageWeight`);return{quantityEpsilon:n,moneyEpsilon:r,laborWageAttractivenessElasticity:i,minWageWeight:a,maxWageWeight:o,startingReferenceWage:tr(`LaborConfig.startingReferenceWage`,rr(`LaborConfig.startingReferenceWage`,e.labor.startingReferenceWage,t.labor.startingReferenceWage))}}function ar(e,t){return`${String(e)}\\u0000${t}`}function or(e,n,r){let i=y(n,e=>String(e.id)),a=new Map(i.map(e=>[e.id,0])),o=new Map(i.map(e=>[e.id,e.capacity])),s=e,c=i.filter(e=>e.capacity>0);for(;s>0&&c.length>0;){let e=c.reduce((e,t)=>e+t.weight,0);if(!t(e)||e<=0)throw Error(`Phase-3 labor allocation requires positive finite active weight`);let n=[];for(let t of c){let i=a.get(t.id)??0,c=(o.get(t.id)??0)-i;s*t.weight/e>=c-r&&n.push(t)}if(n.length===0){for(let t of c){let n=a.get(t.id)??0;a.set(t.id,n+s*t.weight/e)}s=0;break}let i=new Set(n.map(e=>e.id));for(let e of y(n,e=>String(e.id))){let t=a.get(e.id)??0,n=Math.max(0,(o.get(e.id)??0)-t);a.set(e.id,t+n),s=Math.max(0,s-n)}c=c.filter(e=>!i.has(e.id))}let l=e-[...a.values()].reduce((e,t)=>e+t,0);if(l>0)for(let e of i){if(l<=0)break;let t=a.get(e.id)??0,n=Math.max(0,e.capacity-t),r=Math.min(n,l);a.set(e.id,t+r),l-=r}else if(l<0){let e=-l;for(let t of i){if(e<=0)break;let n=a.get(t.id)??0,r=Math.min(n,e);a.set(t.id,n-r),e-=r}}return a}function sr(e){let{tick:t,config:n,laborSupplyPlans:r,laborDemandPlans:i,wageSignalByCohort:a}=e;if(!Number.isInteger(t)||t<0)throw Error(`Phase-3 labor allocation tick must be a non-negative integer, got ${String(t)}`);let o=ir(n),s=new Set,c=new Set;for(let e of r){if(e.planId.trim().length===0)throw Error(`LaborSupplyPlan.planId must be non-empty`);if(s.has(e.planId))throw Error(`Duplicate LaborSupplyPlan.planId ${e.planId}`);if(c.has(e.cohortId))throw Error(`Duplicate LaborSupplyPlan cohort ${String(e.cohortId)}`);if(s.add(e.planId),c.add(e.cohortId),e.laborCategory.trim().length===0)throw Error(`LaborSupplyPlan ${e.planId} laborCategory must be non-empty`);tr(`LaborSupplyPlan ${e.planId} availableWorkerEquivalents`,e.availableWorkerEquivalents);let t=a.get(e.cohortId);t!==void 0&&tr(`Cohort ${String(e.cohortId)} wageSignal`,t)}let l=new Set,u=new Set;for(let e of i){if(e.planId.trim().length===0)throw Error(`LaborDemandPlan.planId must be non-empty`);if(l.has(e.planId))throw Error(`Duplicate LaborDemandPlan.planId ${e.planId}`);if(u.has(e.unitId))throw Error(`Duplicate LaborDemandPlan unit ${String(e.unitId)}`);if(l.add(e.planId),u.add(e.unitId),e.laborCategory.trim().length===0)throw Error(`LaborDemandPlan ${e.planId} laborCategory must be non-empty`);let t=tr(`LaborDemandPlan ${e.planId} requestedWorkerEquivalents`,e.requestedWorkerEquivalents),n=tr(`LaborDemandPlan ${e.planId} grossWageOffer`,e.grossWageOffer),r=tr(`LaborDemandPlan ${e.planId} grossPayrollCap`,e.grossPayrollCap),i=t*n;if(er(`LaborDemandPlan ${e.planId} requested payroll`,i),i>r+o.moneyEpsilon)throw Error(`LaborDemandPlan ${e.planId} requested payroll exceeds grossPayrollCap`)}let d=new Map,f=new Map,p=new Map;for(let e of r){let t=ar(e.regionId,e.laborCategory),n=d.get(t)??[];n.push(e),d.set(t,n),p.set(t,{regionId:e.regionId,laborCategory:e.laborCategory})}for(let e of i){let t=ar(e.regionId,e.laborCategory),n=f.get(t)??[];n.push(e),f.set(t,n),p.set(t,{regionId:e.regionId,laborCategory:e.laborCategory})}let m=[];for(let[e,n]of y(p.entries(),([e])=>e)){let r=y(d.get(e)??[],e=>String(e.cohortId)),i=y(f.get(e)??[],e=>String(e.unitId)),s=r.reduce((e,t)=>e+t.availableWorkerEquivalents,0),c=i.reduce((e,t)=>e+t.requestedWorkerEquivalents,0);tr(`Phase-3 total available ${e}`,s),tr(`Phase-3 total requested ${e}`,c);let l=Math.min(s,c);if(l<=0)continue;let u=0,p=0;for(let e of r){if(e.availableWorkerEquivalents<=0)continue;let t=a.get(e.cohortId)??o.startingReferenceWage;tr(`Cohort ${String(e.cohortId)} wageSignal`,t),u+=t*e.availableWorkerEquivalents,p+=e.availableWorkerEquivalents}let h=p>0?u/p:o.startingReferenceWage;tr(`regionalReferenceWage ${e}`,h);let g=or(l,i.filter(e=>e.requestedWorkerEquivalents>0).map(e=>{let t=(e.grossWageOffer/Math.max(h,o.moneyEpsilon))**+o.laborWageAttractivenessElasticity,n=$n(er(`LaborDemandPlan ${e.planId} wageWeight`,t),o.minWageWeight,o.maxWageWeight);return{id:e.unitId,capacity:e.requestedWorkerEquivalents,weight:e.requestedWorkerEquivalents*n}}),o.quantityEpsilon),_=or(l,r.filter(e=>e.availableWorkerEquivalents>0).map(e=>({id:e.cohortId,capacity:e.availableWorkerEquivalents,weight:e.availableWorkerEquivalents})),o.quantityEpsilon),v=y(r.map(e=>({plan:e,remaining:_.get(e.cohortId)??0})).filter(e=>e.remaining>0),e=>String(e.plan.cohortId)),b=y(i.map(e=>({plan:e,remaining:g.get(e.unitId)??0})).filter(e=>e.remaining>0),e=>String(e.plan.unitId)),x=0,S=0;for(;x<v.length&&S<b.length;){let r=v[x],i=b[S],a=Math.min(r.remaining,i.remaining);if(a<=0)throw Error(`Phase-3 two-pointer matcher stalled for ${e}`);let o=i.plan.grossWageOffer,s=tr(`LaborAllocation.grossWageObligation`,a*o);m.push({allocationId:`labor-allocation:${t}:${String(n.regionId)}:${n.laborCategory}:${String(r.plan.cohortId)}:${String(i.plan.unitId)}`,tick:t,regionId:n.regionId,laborCategory:n.laborCategory,cohortId:r.plan.cohortId,unitId:i.plan.unitId,workerEquivalents:a,grossWagePerWorker:o,grossWageObligation:s}),r.remaining=Math.max(0,r.remaining-a),i.remaining=Math.max(0,i.remaining-a),r.remaining===0&&(x+=1),i.remaining===0&&(S+=1)}let C=m.filter(e=>e.regionId===n.regionId&&e.laborCategory===n.laborCategory).reduce((e,t)=>e+t.workerEquivalents,0);if(Math.abs(C-l)>o.quantityEpsilon)throw Error(`Phase-3 labor allocation residual ${String(C-l)} exceeds quantityEpsilon for ${e}`)}return y(m,e=>`${String(e.regionId)}\\u0000${e.laborCategory}\\u0000${String(e.cohortId)}\\u0000${String(e.unitId)}`)}function cr(e,t,n){if(t.tick!==n)throw Error(`Phase-3 labor-allocation authority is for tick ${t.tick}, expected authoritative Phase-5 tick ${n}`);if(t.laborAllocations===void 0)throw Error(`Phase-5 wage persistence requires completed Phase-3 labor-allocation authority for tick ${n}`);if(!Number.isInteger(t.phase)||t.phase<3)throw Error(`Phase-3 labor-allocation authority for tick ${n} is incomplete before Phase 3`);let r=Qn.get(t.laborAllocations),i=r!==void 0&&(r.world===e||r.world.seed===e.seed&&r.world.scenarioId===e.scenarioId&&r.world.configVersion===e.configVersion&&r.world.definitionRegistry===e.definitionRegistry&&r.world.simulationConfig===e.simulationConfig&&r.world.regions===e.regions);if(r===void 0||r.tick!==n||!i||r.laborAllocations!==t.laborAllocations)throw Error(`Phase-3 labor-allocation authority for tick ${n} was not issued by the canonical Phase-3 handler`);return r.laborAllocations}function lr(e,n){let r=n.laborSupplyPlans,i=n.laborDemandPlans;if(r===void 0||i===void 0)throw Error(`Phase-3 labor-allocation authority for tick ${n.tick} requires complete Phase-2 labor supply and demand evidence`);let a=y([...e.cohorts.values()].filter(e=>{if(!t(e.seed.population)||e.seed.population<0)throw Error(`Cohort ${String(e.cohortId)} population must be finite and >= 0`);return e.seed.ageBand===`WORKING`&&e.seed.population>0}),e=>String(e.cohortId));if(r.length!==a.length)throw Error(`Phase-3 labor-allocation authority for tick ${n.tick} has incomplete Phase-2 labor-supply evidence: got ${r.length}, expected ${a.length}`);let o=new Map;for(let e of r){if(o.has(e.cohortId))throw Error(`Phase-2 labor-supply evidence duplicates Cohort ${String(e.cohortId)}`);o.set(e.cohortId,e)}for(let e of a){let t=o.get(e.cohortId);if(t===void 0)throw Error(`Phase-2 labor-supply evidence is missing Cohort ${String(e.cohortId)}`);let r=`labor-supply:${n.tick}:${String(e.cohortId)}`;if(t.planId!==r||t.laborCategory!==e.seed.laborCategory)throw Error(`Phase-2 labor-supply evidence for Cohort ${String(e.cohortId)} does not match canonical current-tick identity`)}let s=y([...e.productionUnits.values()],e=>String(e.productionUnitId));if(i.length!==s.length)throw Error(`Phase-3 labor-allocation authority for tick ${n.tick} has incomplete Phase-2 labor-demand evidence: got ${i.length}, expected ${s.length}`);let c=new Map;for(let e of i){if(c.has(e.unitId))throw Error(`Phase-2 labor-demand evidence duplicates ProductionUnit ${String(e.unitId)}`);c.set(e.unitId,e)}for(let e of s){let t=c.get(e.productionUnitId);if(t===void 0)throw Error(`Phase-2 labor-demand evidence is missing ProductionUnit ${String(e.productionUnitId)}`);let r=`labor-demand-plan:${n.tick}:${String(e.productionUnitId)}`,i=`production-plan:${n.tick}:${String(e.productionUnitId)}`;if(t.planId!==r||t.productionPlanId!==i)throw Error(`Phase-2 labor-demand evidence for ProductionUnit ${String(e.productionUnitId)} does not match canonical current-tick identity`)}return Cn(e,r,n.tick),rn(e,i,n.tick),{laborSupplyPlans:r,laborDemandPlans:i}}function ur(){return(e,t,n)=>{if(t.phase!==3)return t;let{laborSupplyPlans:r,laborDemandPlans:i}=lr(e,t),a=new Map;for(let t of e.cohorts.values())a.set(t.cohortId,t.seed.wageSignal);let o=Object.freeze(sr({tick:t.tick,config:e.simulationConfig,laborSupplyPlans:r,laborDemandPlans:i,wageSignalByCohort:a}).map(e=>Object.freeze({...e}))),s={...t,laborAllocations:o};return Qn.set(o,{tick:t.tick,world:e,laborAllocations:o}),s}}function dr(e,n){if(!t(n))throw Error(`${e} must be finite, got ${String(n)}`);return n}function fr(e,t){if(dr(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function pr(e,t){let n=e.productionUnits.get(t);if(!n)throw Error(`Phase-5 wage settlement references unknown ProductionUnit ${String(t)}`);let r=[...e.regions.values()].filter(e=>e.seed.key===n.seed.regionKey);if(r.length!==1)throw Error(`ProductionUnit ${String(t)} regionKey ${n.seed.regionKey} must resolve exactly once`);return r[0].regionId}function mr(e,t){let n=e.cohorts.get(t);if(!n)throw Error(`Phase-5 wage settlement references unknown Cohort ${String(t)}`);let r=[...e.regions.values()].filter(e=>e.seed.key===n.seed.regionKey);if(r.length!==1)throw Error(`Cohort ${String(t)} regionKey ${n.seed.regionKey} must resolve exactly once`);return r[0].regionId}function hr(e){return{type:`PRODUCTION_UNIT`,productionUnitId:e}}function gr(e){return{type:`COHORT`,cohortId:e}}function _r(e){return{type:`STATE`,stateId:e}}function vr(e){return`${String(e.unitId)}\\u0000${String(e.cohortId)}\\u0000${e.allocationId}`}function yr(e){let{tick:n,world:r,laborDemandPlans:i,laborAllocations:a,effectiveJurisdictionByRegion:o,taxPolicy:s}=e;if(!Number.isInteger(n)||n<0)throw Error(`Phase-5 wage settlement tick must be a non-negative integer, got ${String(n)}`);let c=r.simulationConfig.numeric.moneyEpsilon??1e-9;if(!t(c)||c<=0)throw Error(`SimulationConfig.numeric.moneyEpsilon must be finite and > 0, got ${String(c)}`);let l=r.simulationConfig.numeric.quantityEpsilon??1e-9;if(!t(l)||l<=0)throw Error(`SimulationConfig.numeric.quantityEpsilon must be finite and > 0, got ${String(l)}`);let u=new Map,d=new Set;for(let e of i){if(e.planId.trim().length===0)throw Error(`LaborDemandPlan.planId must be non-empty`);if(d.has(e.planId))throw Error(`Duplicate LaborDemandPlan.planId ${e.planId}`);if(u.has(e.unitId))throw Error(`Duplicate LaborDemandPlan unit ${String(e.unitId)}`);d.add(e.planId);let t=r.productionUnits.get(e.unitId);if(!t)throw Error(`LaborDemandPlan ${e.planId} references unknown ProductionUnit ${String(e.unitId)}`);if(pr(r,e.unitId)!==e.regionId)throw Error(`LaborDemandPlan ${e.planId} region does not match its ProductionUnit`);let n=fr(`LaborDemandPlan ${e.planId} requestedWorkerEquivalents`,e.requestedWorkerEquivalents),i=fr(`LaborDemandPlan ${e.planId} grossWageOffer`,e.grossWageOffer),a=fr(`LaborDemandPlan ${e.planId} grossPayrollCap`,e.grossPayrollCap);if(fr(`LaborDemandPlan ${e.planId} requested payroll`,n*i)>a+c)throw Error(`LaborDemandPlan ${e.planId} requested payroll exceeds grossPayrollCap`);if(t.status!==`ACTIVE`&&n>0)throw Error(`LaborDemandPlan ${e.planId} requests positive labor for non-ACTIVE ProductionUnit ${String(e.unitId)}`);u.set(e.unitId,e)}let f=[],p=new Set,m=new Map,h=new Map;for(let e of y(a,vr)){if(e.allocationId.trim().length===0)throw Error(`LaborAllocation.allocationId must be non-empty`);if(p.has(e.allocationId))throw Error(`Duplicate LaborAllocation.allocationId ${e.allocationId}`);if(p.add(e.allocationId),e.tick!==n)throw Error(`LaborAllocation ${e.allocationId} tick ${e.tick} does not match Phase-5 tick ${n}`);let t=u.get(e.unitId);if(!t)throw Error(`LaborAllocation ${e.allocationId} references unknown demand unit ${String(e.unitId)}`);if(r.productionUnits.get(e.unitId).status!==`ACTIVE`)throw Error(`LaborAllocation ${e.allocationId} targets non-ACTIVE ProductionUnit ${String(e.unitId)}`);if(t.regionId!==e.regionId||t.laborCategory!==e.laborCategory)throw Error(`LaborAllocation ${e.allocationId} crosses its demand region/laborCategory group`);if(pr(r,e.unitId)!==e.regionId)throw Error(`LaborAllocation ${e.allocationId} region does not match its ProductionUnit`);if(mr(r,e.cohortId)!==e.regionId)throw Error(`LaborAllocation ${e.allocationId} region does not match its Cohort`);let i=fr(`LaborAllocation ${e.allocationId} workerEquivalents`,e.workerEquivalents),a=fr(`Phase-5 allocated workers ${String(e.unitId)}`,(m.get(e.unitId)??0)+i);if(m.set(e.unitId,a),a>t.requestedWorkerEquivalents+l)throw Error(`Phase-5 allocated workers for ${String(e.unitId)} exceed LaborDemandPlan requestedWorkerEquivalents`);let d=fr(`LaborAllocation ${e.allocationId} grossWagePerWorker`,e.grossWagePerWorker),g=fr(`LaborAllocation ${e.allocationId} grossWageObligation`,e.grossWageObligation),_=fr(`LaborAllocation ${e.allocationId} recomputed gross`,i*d);if(Math.abs(_-g)>c)throw Error(`LaborAllocation ${e.allocationId} grossWageObligation does not equal workers × wage`);if(Math.abs(d-t.grossWageOffer)>c)throw Error(`LaborAllocation ${e.allocationId} wage does not match its LaborDemandPlan`);let v=fr(`Phase-5 gross payroll ${String(e.unitId)}`,(h.get(e.unitId)??0)+g);if(h.set(e.unitId,v),v>t.grossPayrollCap+c)throw Error(`Phase-5 gross payroll for ${String(e.unitId)} exceeds grossPayrollCap`);let y=r.regions.get(e.regionId);if(!y)throw Error(`LaborAllocation ${e.allocationId} references unknown Region ${String(e.regionId)}`);if(!o.has(e.regionId))throw Error(`Missing Phase-1 effective jurisdiction for Region ${String(e.regionId)}`);let b=o.get(e.regionId)??null,x=0,S=0;if(b!==null){if(!r.states.has(b))throw Error(`Effective controller ${String(b)} has no StateState`);if(x=fr(`assessed wage tax ${e.allocationId}`,s.assessWageIncomeTax(b,e.cohortId,g)),x>g+c)throw Error(`Assessed wage tax for ${e.allocationId} exceeds gross wage`);if(S=dr(`wage tax collection efficiency ${String(b)}`,s.getCollectionEfficiency(b)),S<0||S>1)throw Error(`Wage tax collection efficiency must be in [0, 1], got ${S}`)}let C=fr(`collected wage tax ${e.allocationId}`,x*S),w=fr(`net wage ${e.allocationId}`,g-C),T=fr(`uncollected assessed wage tax ${e.allocationId}`,x-C);if(Math.abs(g-(w+C))>c)throw Error(`Wage bundle ${e.allocationId} violates gross = net + collected tax`);let E=we(`tb:${n}:5:wage:${e.allocationId}`),D=Ce(`tx:${n}:5:wage-payment:${e.allocationId}`),O={tick:n,phase:5,type:`WAGE_PAYMENT`,transactionId:D,bundleId:E,source:hr(e.unitId),destination:gr(e.cohortId),currencyId:y.settlementCurrencyId,moneyAmount:w,grossMoneyAmount:g,assessedTaxAmount:x,taxAmount:C,sourceRegionId:e.regionId,destinationRegionId:e.regionId,amount:w,reason:e.allocationId},k;b!==null&&C>0&&(k={tick:n,phase:5,type:`WAGE_TAX_WITHHELD`,transactionId:Ce(`tx:${n}:5:wage-tax:${e.allocationId}`),bundleId:E,originatingTransactionId:D,source:hr(e.unitId),destination:_r(b),currencyId:y.settlementCurrencyId,moneyAmount:C,grossMoneyAmount:g,assessedTaxAmount:x,taxAmount:C,sourceRegionId:e.regionId,destinationRegionId:e.regionId,amount:C,reason:e.allocationId}),f.push({settlementId:`wage-settlement:${n}:${e.allocationId}`,allocationId:e.allocationId,tick:n,regionId:e.regionId,cohortId:e.cohortId,unitId:e.unitId,currencyId:y.settlementCurrencyId,controllerStateId:b,grossWage:g,assessedTax:x,collectedTax:C,uncollectedAssessedTax:T,netWage:w,bundleId:E,wagePaymentTransaction:O,wageTaxWithheldTransaction:k})}for(let[e,t]of h){let n=u.get(e),i=r.regions.get(n.regionId),a=$e(r,hr(e)).get(i.settlementCurrencyId)??0;if(fr(`ProductionUnit ${String(e)} available payroll cash`,a),t>a+c)throw Error(`Phase-5 gross payroll for ${String(e)} exceeds available settlement-currency cash`)}return f}function br(e){let t=[{actor:hr(e.unitId),currencyId:e.currencyId,delta:-e.grossWage},{actor:gr(e.cohortId),currencyId:e.currencyId,delta:e.netWage}];return e.controllerStateId!==null&&e.collectedTax>0&&t.push({actor:_r(e.controllerStateId),currencyId:e.currencyId,delta:e.collectedTax}),t}function xr(e,n,r,i){if(!Number.isInteger(r)||r<0)throw Error(`Phase-5 wage settlement transition tick must be a non-negative integer, got ${String(r)}`);let a=e.lastWageSettlementTransitionTick??-1;if(!Number.isInteger(a)||a<-1)throw Error(`WorldState.lastWageSettlementTransitionTick must be an integer >= -1, got ${String(a)}`);if(a>=r)throw Error(`Phase-5 wage settlement transition for tick ${r} cannot persist after tick ${a}; each canonical tick may persist wages once`);let o=e.simulationConfig.numeric.moneyEpsilon??1e-9;if(!t(o)||o<=0)throw Error(`SimulationConfig.numeric.moneyEpsilon must be finite and > 0, got ${String(o)}`);let s=cr(e,i,r),c=new Map;for(let e of s){if(e.tick!==r)throw Error(`LaborAllocation ${e.allocationId} is for tick ${e.tick}, expected authoritative Phase-5 tick ${r}`);if(c.has(e.allocationId))throw Error(`Duplicate canonical LaborAllocation ${e.allocationId} at Phase-5 persistence`);fr(`LaborAllocation ${e.allocationId} grossWageObligation`,e.grossWageObligation),c.set(e.allocationId,e)}let l=new Set;for(let e of n){if(e.tick!==r)throw Error(`WageSettlement ${e.settlementId} is for tick ${e.tick}, expected ${r}`);if(l.has(e.allocationId))throw Error(`Duplicate WageSettlement for LaborAllocation ${e.allocationId}`);let t=c.get(e.allocationId);if(!t)throw Error(`WageSettlement ${e.settlementId} has no canonical current-tick LaborAllocation ${e.allocationId}`);if(e.unitId!==t.unitId||e.cohortId!==t.cohortId||e.regionId!==t.regionId)throw Error(`WageSettlement ${e.settlementId} identity does not match canonical LaborAllocation ${t.allocationId}`);if(Math.abs(e.grossWage-t.grossWageObligation)>o)throw Error(`WageSettlement ${e.settlementId} gross wage does not match canonical LaborAllocation ${t.allocationId}`);l.add(e.allocationId)}for(let e of c.values())if(e.grossWageObligation>0&&!l.has(e.allocationId))throw Error(`Phase-5 wage settlement batch is missing canonical LaborAllocation ${e.allocationId} with gross wage obligation ${e.grossWageObligation}`);return{...et(e,n.flatMap(e=>br(e)),`Phase-5 wage settlement`),lastWageSettlementTransitionTick:r}}function Sr(e){return(t,n,r)=>{if(n.phase!==5)return n;let i=yr({tick:n.tick,world:t,laborDemandPlans:n.laborDemandPlans??[],laborAllocations:n.laborAllocations??[],effectiveJurisdictionByRegion:n.effectiveJurisdictionByRegion,taxPolicy:e.taxPolicy}),a=[];for(let e of i)a.push(e.wagePaymentTransaction),e.wageTaxWithheldTransaction&&a.push(e.wageTaxWithheldTransaction);return{...n,wageSettlements:i,transactions:[...n.transactions,...a]}}}function Cr(e,n){if(!t(n))throw Error(`${e} must be finite, got ${String(n)}`);return n}function V(e,t){if(Cr(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function wr(e,t){if(Cr(e,t),t<=0)throw Error(`${e} must be > 0, got ${String(t)}`);return t}function Tr(e){let t={};for(let[n,r]of y(e,([e])=>String(e)))t[n]=r;return t}function Er(e,t){let n=y([...e.regions.values()].filter(e=>e.seed.key===t.seed.regionKey),e=>String(e.regionId));if(n.length!==1)throw Error(`ProductionUnit ${String(t.productionUnitId)} region ${t.seed.regionKey} must resolve exactly once, got ${n.length}`);return n[0]}function Dr(e){let t=new Map;for(let[n,r]of y([...e.resourceDeposits.entries()],([e])=>e))t.set(n,V(`Region ${String(e.regionId)} resource ${n}`,r));return t}function Or(e,t,n,r){if(e.tick!==r)throw Error(`ProductionPlan ${e.planId} is for tick ${e.tick}, expected ${r}`);if(e.unitId!==t.productionUnitId)throw Error(`ProductionPlan ${e.planId} unit provenance mismatch`);if(e.recipeId!==t.seed.recipeId||e.recipeId!==n.id)throw Error(`ProductionPlan ${e.planId} recipe provenance mismatch`);V(`ProductionPlan ${e.planId} plannedBatches`,e.plannedBatches),V(`ProductionPlan ${e.planId} effectiveCapacityBatches`,e.effectiveCapacityBatches)}function kr(e,t,n,r,i){if(e.tick!==t)throw Error(`LaborAllocation ${e.allocationId} is for tick ${e.tick}, expected ${t}`);if(e.unitId!==n.unitId)throw Error(`LaborAllocation ${e.allocationId} unit provenance mismatch`);if(e.regionId!==r.regionId)throw Error(`LaborAllocation ${e.allocationId} region provenance mismatch`);if(e.laborCategory!==i.laborCategory)throw Error(`LaborAllocation ${e.allocationId} labor-category provenance mismatch`);return V(`LaborAllocation ${e.allocationId} workerEquivalents`,e.workerEquivalents)}function Ar(e,t){let n=y(Object.entries(t.inputsPerBatch),([e])=>String(e));if(n.length===0)return null;let r=1/0;for(let[i,a]of n){wr(`Recipe ${t.id} inputsPerBatch[${String(i)}]`,a);let n=V(`ProductionUnit ${String(e.productionUnitId)} INPUT ${String(i)}`,e.inputInventory.get(i)??0);r=Math.min(r,n/a)}return V(`ProductionUnit ${String(e.productionUnitId)} input bound`,r)}function jr(e){let t=e.filter(e=>e!==null);return t.length===0?0:Math.max(0,Math.min(...t))}function Mr(e){let{world:t,tick:n}=e;if(!Number.isInteger(n)||n<0)throw Error(`Phase-5 production tick must be a non-negative integer, got ${String(n)}`);let r=wr(`SimulationConfig.numeric.quantityEpsilon`,t.simulationConfig.numeric.quantityEpsilon??w().numeric.quantityEpsilon),i=new Map,a=new Set;for(let t of e.productionPlans){if(a.has(t.planId))throw Error(`Duplicate ProductionPlan id ${t.planId}`);if(i.has(t.unitId))throw Error(`Duplicate ProductionPlan for unit ${String(t.unitId)}`);a.add(t.planId),i.set(t.unitId,t)}let o=new Set,s=new Map;for(let t of e.laborAllocations){if(o.has(t.allocationId))throw Error(`Duplicate LaborAllocation id ${t.allocationId}`);if(o.add(t.allocationId),!i.has(t.unitId))throw Error(`LaborAllocation ${t.allocationId} references unit without current ProductionPlan`);let e=s.get(t.unitId)??[];e.push(t),s.set(t.unitId,e)}let c=new Map,l=[];for(let i of y(e.productionPlans,e=>String(e.unitId))){let e=t.productionUnits.get(i.unitId);if(!e)throw Error(`ProductionPlan ${i.planId} references unknown ProductionUnit ${String(i.unitId)}`);let a=t.definitionRegistry.recipes[e.seed.recipeId];if(!a)throw Error(`ProductionUnit ${String(e.productionUnitId)} references missing recipe ${e.seed.recipeId}`);let o=Er(t,e);Or(i,e,a,n);let u=y(s.get(e.productionUnitId)??[],e=>e.allocationId),d=0;for(let e of u)d+=kr(e,n,i,o,a);V(`ProductionUnit ${String(e.productionUnitId)} allocated labor`,d);let f=a.outputGoodId,p=V(`ProductionUnit ${String(e.productionUnitId)} OUTPUT ${String(f)}`,e.outputInventory.get(f)??0);if(e.status!==`ACTIVE`){if(d>r)throw Error(`Non-ACTIVE ProductionUnit ${String(e.productionUnitId)} received positive Phase-3 labor allocation`);l.push({tick:n,productionPlanId:i.planId,unitId:e.productionUnitId,regionId:o.regionId,recipeId:a.id,plannedBatches:i.plannedBatches,inputBoundBatches:0,laborBoundBatches:0,capitalBoundBatches:0,resourceBoundBatches:a.extractionResourceId===void 0?null:0,realizedBatches:0,inputConsumedByGood:Tr([]),outputGoodId:f,outputProducedQuantity:0,postProductionOutputQuantity:p,allocatedWorkerEquivalents:d});continue}let m=Ar(e,a),h=V(`Recipe ${a.id} laborPerBatch`,a.laborPerBatch),g=h===0?null:V(`ProductionUnit ${String(e.productionUnitId)} labor bound`,d/Math.max(h,r)),_=V(`ProductionPlan ${i.planId} effectiveCapacityBatches`,i.effectiveCapacityBatches),v=null,b,x;if(a.extractionResourceId!==void 0){b=a.extractionResourceId,x=wr(`Recipe ${a.id} extractedResourcePerBatch`,a.extractedResourcePerBatch??NaN);let e=c.get(o.regionId);e||(e=new Map(Dr(o)),c.set(o.regionId,e)),v=V(`Region ${String(o.regionId)} resource ${b}`,e.get(b)??0)/x}else if(a.extractedResourcePerBatch!==void 0)throw Error(`Recipe ${a.id} has extractedResourcePerBatch without extractionResourceId`);let S=jr([V(`ProductionPlan ${i.planId} plannedBatches`,i.plannedBatches),m,g,_,v]),C=[];for(let[t,n]of y(Object.entries(a.inputsPerBatch),([e])=>String(e))){let i=V(`ProductionUnit ${String(e.productionUnitId)} consumed ${String(t)}`,wr(`Recipe ${a.id} inputsPerBatch[${String(t)}]`,n)*S);if(i>V(`ProductionUnit ${String(e.productionUnitId)} INPUT ${String(t)}`,e.inputInventory.get(t)??0)+r)throw Error(`ProductionUnit ${String(e.productionUnitId)} input consumption exceeds live stock for ${String(t)}`);C.push([t,i])}let w;if(b!==void 0&&x!==void 0){let t=x*S,n=c.get(o.regionId),i=n.get(b)??0;if(t>i+r)throw Error(`ProductionUnit ${String(e.productionUnitId)} resource consumption exceeds remaining deposit ${b}`);n.set(b,Math.max(0,i-t)),w={resourceId:b,quantity:t}}let T=V(`ProductionUnit ${String(e.productionUnitId)} output produced`,wr(`Recipe ${a.id} outputPerBatch`,a.outputPerBatch)*S);l.push({tick:n,productionPlanId:i.planId,unitId:e.productionUnitId,regionId:o.regionId,recipeId:a.id,plannedBatches:i.plannedBatches,inputBoundBatches:m,laborBoundBatches:g,capitalBoundBatches:_,resourceBoundBatches:v,realizedBatches:S,inputConsumedByGood:Tr(C),outputGoodId:f,outputProducedQuantity:T,postProductionOutputQuantity:p+T,allocatedWorkerEquivalents:d,...w===void 0?{}:{resourceConsumption:w}})}return{executions:l}}function Nr(e,t,n,r){let i=V(`ProductionExecution.realizedBatches`,e.realizedBatches);if(i>V(`ProductionExecution.plannedBatches`,e.plannedBatches)+r)throw Error(`ProductionExecution realized batches exceed planned batches for ${String(e.unitId)}`);let a=[[`input`,e.inputBoundBatches],[`labor`,e.laborBoundBatches],[`capital`,e.capitalBoundBatches],[`resource`,e.resourceBoundBatches]];for(let[t,n]of a)if(n!==null&&i>V(`ProductionExecution ${t} bound`,n)+r)throw Error(`ProductionExecution realized batches exceed ${t} bound for ${String(e.unitId)}`);if(t.status!==`ACTIVE`&&i>r)throw Error(`Non-ACTIVE ProductionUnit ${String(e.unitId)} cannot realize production`);if(e.outputGoodId!==n.outputGoodId)throw Error(`ProductionExecution output good provenance mismatch for ${String(e.unitId)}`);let o=wr(`Recipe ${n.id} outputPerBatch`,n.outputPerBatch)*i,s=V(`ProductionExecution.outputProducedQuantity`,e.outputProducedQuantity);if(Math.abs(s-o)>r)throw Error(`ProductionExecution output quantity does not equal recipe output × realized batches`);let c=y(Object.keys(e.inputConsumedByGood),String),l=y(Object.keys(n.inputsPerBatch),String);if(t.status===`ACTIVE`){if(c.length!==l.length||c.some((e,t)=>e!==l[t]))throw Error(`ProductionExecution input-good set does not match recipe ${n.id}`);for(let t of l){let a=t,o=wr(`Recipe ${n.id} inputsPerBatch[${t}]`,n.inputsPerBatch[a]??NaN),s=V(`ProductionExecution consumed ${t}`,e.inputConsumedByGood[a]??NaN),c=o*i;if(Math.abs(s-c)>r)throw Error(`ProductionExecution input quantity for ${t} does not equal recipe input × realized batches`)}}else if(c.length!==0)throw Error(`Non-ACTIVE ProductionUnit ${String(e.unitId)} cannot consume production inputs`);if(n.extractionResourceId===void 0){if(e.resourceConsumption!==void 0)throw Error(`Non-extraction recipe ${n.id} cannot consume a finite resource deposit`)}else{let a=wr(`Recipe ${n.id} extractedResourcePerBatch`,n.extractedResourcePerBatch??NaN),o=e.resourceConsumption;if(t.status===`ACTIVE`){if(o===void 0||o.resourceId!==n.extractionResourceId)throw Error(`ProductionExecution extraction resource provenance mismatch for ${String(e.unitId)}`);let t=V(`ProductionExecution resource ${o.resourceId}`,o.quantity),s=a*i;if(Math.abs(t-s)>r)throw Error(`ProductionExecution resource quantity does not equal recipe extraction × realized batches`)}else if(o!==void 0)throw Error(`Non-ACTIVE ProductionUnit ${String(e.unitId)} cannot deplete a resource deposit`)}}function Pr(e,t,n){let r=y([...e.productionUnits.values()].filter(e=>e.status===`ACTIVE`).map(e=>e.productionUnitId),String),i=new Set,a=new Set;for(let r of t){if(r.tick!==n)throw Error(`ProductionExecution for ${String(r.unitId)} is for tick ${r.tick}, expected ${n}`);if(a.has(r.unitId))throw Error(`Duplicate ProductionExecution for unit ${String(r.unitId)}`);a.add(r.unitId);let t=e.productionUnits.get(r.unitId);if(!t)throw Error(`ProductionExecution references unknown unit ${String(r.unitId)}`);let o=`production-plan:${n}:${String(r.unitId)}`;if(r.productionPlanId!==o)throw Error(`ProductionExecution plan provenance mismatch for ${String(r.unitId)}: expected ${o}`);t.status===`ACTIVE`&&i.add(r.unitId)}let o=r.filter(e=>!i.has(e));if(o.length>0)throw Error(`Phase-5 production execution coverage is incomplete for tick ${n}; missing ACTIVE units: ${o.map(String).join(`, `)}`)}function Fr(e,t,n,r,i){let a=Mr({world:e,tick:n,productionPlans:r.productionPlans,laborAllocations:r.laborAllocations}).executions,o=new Map(a.map(e=>[e.unitId,e]));for(let e of y(t,e=>String(e.unitId))){let t=o.get(e.unitId);if(!t)throw Error(`ProductionExecution for ${String(e.unitId)} has no authoritative current-tick ProductionPlan`);if(e.productionPlanId!==t.productionPlanId)throw Error(`ProductionExecution plan identity for ${String(e.unitId)} does not match authoritative ProductionPlan`);let n=V(`ProductionExecution planned batches for ${String(e.unitId)}`,e.plannedBatches);if(Math.abs(n-t.plannedBatches)>i)throw Error(`ProductionExecution planned batches for ${String(e.unitId)} do not match authoritative ProductionPlan`);let r=V(`ProductionExecution capital bound for ${String(e.unitId)}`,e.capitalBoundBatches);if(Math.abs(r-t.capitalBoundBatches)>i)throw Error(`ProductionExecution capital bound for ${String(e.unitId)} does not match authoritative ProductionPlan`);if(t.laborBoundBatches===null){if(e.laborBoundBatches!==null)throw Error(`ProductionExecution labor bound for ${String(e.unitId)} does not match authoritative Phase-3 labor evidence`)}else{if(e.laborBoundBatches===null)throw Error(`ProductionExecution labor bound for ${String(e.unitId)} does not match authoritative Phase-3 labor evidence`);let n=V(`ProductionExecution labor bound for ${String(e.unitId)}`,e.laborBoundBatches);if(Math.abs(n-t.laborBoundBatches)>i)throw Error(`ProductionExecution labor bound for ${String(e.unitId)} does not match authoritative Phase-3 labor evidence`)}let a=V(`ProductionExecution allocated labor for ${String(e.unitId)}`,e.allocatedWorkerEquivalents);if(Math.abs(a-t.allocatedWorkerEquivalents)>i)throw Error(`ProductionExecution allocated labor for ${String(e.unitId)} does not match authoritative Phase-3 labor evidence`);let s=V(`ProductionExecution realized batches for ${String(e.unitId)}`,e.realizedBatches);if(Math.abs(s-t.realizedBatches)>i)throw Error(`ProductionExecution realized batches for ${String(e.unitId)} do not match authoritative Phase-5 recomputation`)}}function Ir(e,t,n,r){if(!Number.isInteger(n)||n<0)throw Error(`Phase-5 production transition tick must be a non-negative integer, got ${String(n)}`);let i=e.lastProductionExecutionTransitionTick;if(!Number.isInteger(i)||i<-1)throw Error(`WorldState.lastProductionExecutionTransitionTick must be an integer >= -1, got ${String(i)}`);if(i>=n)throw Error(`Phase-5 production transition for tick ${n} cannot persist after tick ${i}; each canonical tick may persist Phase 5 once`);Pr(e,t,n);let a=wr(`SimulationConfig.numeric.quantityEpsilon`,e.simulationConfig.numeric.quantityEpsilon??w().numeric.quantityEpsilon);Fr(e,t,n,r,a);let o=new Map(e.productionUnits),s=new Map(e.regions),c=new Set;for(let r of y(t,e=>String(e.unitId))){if(r.tick!==n)throw Error(`ProductionExecution for ${String(r.unitId)} is for tick ${r.tick}, expected ${n}`);if(c.has(r.unitId))throw Error(`Duplicate ProductionExecution for unit ${String(r.unitId)}`);c.add(r.unitId);let t=o.get(r.unitId);if(!t)throw Error(`ProductionExecution references unknown unit ${String(r.unitId)}`);let i=s.get(r.regionId);if(!i)throw Error(`ProductionExecution references unknown region ${String(r.regionId)}`);if(i.seed.key!==t.seed.regionKey)throw Error(`ProductionExecution region provenance mismatch for ${String(r.unitId)}`);if(t.seed.recipeId!==r.recipeId)throw Error(`ProductionExecution recipe provenance mismatch for ${String(r.unitId)}`);let l=e.definitionRegistry.recipes[r.recipeId];if(!l)throw Error(`ProductionExecution references missing recipe ${r.recipeId}`);Nr(r,t,l,a);let u=new Map(t.inputInventory);for(let[e,n]of y(Object.entries(r.inputConsumedByGood),([e])=>String(e))){let r=V(`ProductionExecution consumed ${String(e)}`,n),i=V(`ProductionUnit ${String(t.productionUnitId)} INPUT ${String(e)}`,u.get(e)??0);if(r>i+a)throw Error(`ProductionExecution would overdraw INPUT ${String(e)} for ${String(t.productionUnitId)}`);u.set(e,Math.max(0,i-r))}let d=new Map(t.outputInventory),f=V(`ProductionUnit ${String(t.productionUnitId)} OUTPUT ${String(r.outputGoodId)}`,d.get(r.outputGoodId)??0)+V(`ProductionExecution outputProducedQuantity`,r.outputProducedQuantity),p=V(`ProductionExecution.postProductionOutputQuantity`,r.postProductionOutputQuantity);if(Math.abs(p-f)>a)throw Error(`ProductionExecution post-production OUTPUT does not match opening + produced quantity`);if(d.set(r.outputGoodId,f),o.set(r.unitId,{...t,inputInventory:u,outputInventory:d}),r.resourceConsumption!==void 0){let e=new Map(Dr(i)),t=V(`Region ${String(i.regionId)} resource ${r.resourceConsumption.resourceId}`,e.get(r.resourceConsumption.resourceId)??0),n=V(`ProductionExecution resource ${r.resourceConsumption.resourceId}`,r.resourceConsumption.quantity);if(n>t+a)throw Error(`ProductionExecution would overdraw resource ${r.resourceConsumption.resourceId}`);e.set(r.resourceConsumption.resourceId,Math.max(0,t-n)),s.set(r.regionId,{...i,resourceDeposits:e})}}return{...e,productionUnits:o,regions:s,lastProductionExecutionTransitionTick:n}}function Lr(e,t){let n=w(),r=V(`ProductionConfig.outputCoverageTicks`,e.simulationConfig.production.outputCoverageTicks??n.production.outputCoverageTicks),i=[];for(let n of y(t,e=>String(e.unitId))){let t=e.productionUnits.get(n.unitId);if(!t)throw Error(`ProductionExecution references unknown unit ${String(n.unitId)}`);if(t.status!==`ACTIVE`&&t.status!==`CLOSING`)continue;if(!e.regions.get(n.regionId))throw Error(`ProductionExecution references unknown region ${String(n.regionId)}`);let a=V(`ProductionUnit ${String(t.productionUnitId)} post-production OUTPUT`,t.outputInventory.get(n.outputGoodId)??0),o=t.status===`CLOSING`?0:V(`ProductionUnit ${String(t.productionUnitId)} target output reserve`,t.signals.outputSalesEma*r),s={id:_e(`mi:output:${n.tick}:${String(n.unitId)}`),actor:{type:`PRODUCTION_UNIT`,productionUnitId:n.unitId},regionId:n.regionId,goodId:n.outputGoodId,side:`SELL`,purpose:`INVENTORY_REBALANCE`,desiredQuantity:Math.max(0,a-o),minimumReserveQuantity:o,sourcePlanId:n.productionPlanId,inventoryBucket:`OUTPUT`};ve(s),i.push(s)}return i}function Rr(){return(e,t)=>{if(t.phase!==5)return t;let n=t.productionPlans??[],r=t.laborAllocations??[],{executions:i}=Mr({world:e,tick:t.tick,productionPlans:n,laborAllocations:r}),a=Lr(Ir(e,i,t.tick,{productionPlans:n,laborAllocations:r}),i);return{...t,productionExecutions:i,productionOutputIntents:a,productionMarketIntents:[...t.productionMarketIntents??[],...a]}}}function zr(e,t,n=1e-8){return t<=n?0:e/t}function Br(e,t,n=1e-8){return t<=n?0:e/t}var Vr=class{marketId;regionId;goodId;pass;quantityEpsilon;desiredDemandQuantity=0;effectiveDemandQuantity=0;offeredQuantity=0;clearedQuantity=0;sellerNetPrice=0;householdGrossPrice=0;unmetDemandQuantity=0;unsoldOfferQuantity=0;consumptionTaxCollected=0;constructor(e,t,n,r,i=1e-9){this.marketId=e,this.regionId=t,this.goodId=n,this.pass=r,this.quantityEpsilon=i}setClearingQuantities(e,t,r,i){n(e,`desiredDemandQuantity`),n(t,`effectiveDemandQuantity`),n(r,`offeredQuantity`),n(i,`clearedQuantity`),this.desiredDemandQuantity=e,this.effectiveDemandQuantity=t,this.offeredQuantity=r,this.clearedQuantity=i,this.unmetDemandQuantity=Math.max(0,this.effectiveDemandQuantity-this.clearedQuantity),this.unsoldOfferQuantity=Math.max(0,this.offeredQuantity-this.clearedQuantity)}setPrices(e,t){n(e,`sellerNetPrice`),n(t,`householdGrossPrice`),this.sellerNetPrice=e,this.householdGrossPrice=t}addConsumptionTax(e){n(e,`taxAmount`),this.consumptionTaxCollected+=e}build(){let e=zr(this.unmetDemandQuantity,this.effectiveDemandQuantity,this.quantityEpsilon),t=Br(this.unsoldOfferQuantity,this.offeredQuantity,this.quantityEpsilon);return{marketId:this.marketId,regionId:this.regionId,goodId:this.goodId,pass:this.pass,desiredDemandQuantity:this.desiredDemandQuantity,effectiveDemandQuantity:this.effectiveDemandQuantity,offeredQuantity:this.offeredQuantity,clearedQuantity:this.clearedQuantity,sellerNetPrice:this.sellerNetPrice,householdGrossPrice:this.householdGrossPrice,unmetDemandQuantity:this.unmetDemandQuantity,unsoldOfferQuantity:this.unsoldOfferQuantity,shortageRate:e,surplusRate:t,consumptionTaxCollected:this.consumptionTaxCollected}}};function Hr(e){if(e===0n)return 0;let t=Math.max(0,e.toString(2).length-53);return Number(e>>BigInt(t))*2**(t-1074)}var Ur=(e,t,n)=>{if(t===null)return{assessedTaxRate:0,collectionEfficiency:0};let r=e.getConsumptionTaxRate(t,n),i=e.getCollectionEfficiency(t);if(!Number.isFinite(r)||r<0||r>1)throw Error(`Phase-8 taxPolicy.getConsumptionTaxRate(${t}, ${n}) must be a finite number in [0, 1], got ${r}`);if(!Number.isFinite(i)||i<0||i>1)throw Error(`Phase-8 taxPolicy.getCollectionEfficiency(${t}) must be a finite number in [0, 1], got ${i}`);return{assessedTaxRate:r,collectionEfficiency:i}},Wr=e=>{let t=e?.collectTelemetry!==!1,n=e?.getFixtureIntents,r=e?.getFixtureMarketIds,i=e?.taxPolicy,a=e?.enforceLiveWalletBudgets===!0;if(n!==void 0&&i===void 0)throw Error(`createPhase8Handler: getFixtureIntents requires an explicit taxPolicy. M3 local-market fixtures must inject an immutable tax-policy provider with explicit finite rate and collectionEfficiency values (Handoff/04 section 2, REQ-MARKET-004).`);return(e,o,s)=>{if(o.phase!==8||!n||!i)return o;let c=n(e,o),l=r?.(e),u=e.simulationConfig.numeric.quantityEpsilon??1e-9,d=new Map;if(a){let t=new Set;for(let n of c){if(n.side!==`BUY`)continue;if(t.has(n.id))throw Error(`M5 Phase-8 duplicate BUY intent ${n.id}`);if(t.add(n.id),n.maxSpend===void 0||!Number.isFinite(n.maxSpend)||n.maxSpend<0)throw Error(`M5 Phase-8 BUY intent ${n.id} requires finite nonnegative maxSpend`);let r=e.regions.get(n.regionId);if(r===void 0)throw Error(`M5 Phase-8 BUY intent ${n.id} references missing Region ${n.regionId}`);let i=r.settlementCurrencyId,a=JSON.stringify([R(n.actor),i]);if(!d.has(a)){let t=$e(e,n.actor).get(i)??0;if(!Number.isFinite(t)||t<0)throw Error(`M5 Phase-8 BUY wallet ${a} must have finite nonnegative funds`);d.set(a,z(t))}}}let f=new Map;for(let t of c){let n=e.regions.get(t.regionId);if(n===void 0)throw Error(`Phase-8 intent ${t.id} references missing Region ${t.regionId}`);let r=l?.get(t.regionId),i;if(r!==void 0){let a=e.markets.get(r);if(a===void 0)throw Error(`Phase-8 fixture maps Region ${t.regionId} to missing LocalMarket ${r}`);if(a.seed.regionKey!==n.seed.key)throw Error(`Phase-8 LocalMarket ${r} does not belong to Region ${t.regionId}`);i=r}else{let r=y(Array.from(e.markets.values()).filter(e=>e.seed.regionKey===n.seed.key),e=>e.marketId);if(r.length!==1)throw Error(`Phase-8 Region ${t.regionId} must resolve to exactly one live LocalMarket; found ${r.length}`);i=r[0].marketId}let a=`${t.regionId}|${i}|${t.goodId}|MAIN`;f.has(a)||f.set(a,{buyers:[],sellers:[],marketId:i,regionId:t.regionId,goodId:t.goodId});let o=f.get(a);t.side===`BUY`?o.buyers.push(t):o.sellers.push(t)}let p=[],m=[],h=new Map(o.marketClearingAggregates),g={value:0},_=e,v=e=>`${R(e.actor)}|${e.inventoryBucket??`GENERAL`}|${e.goodId}`,b=y(c.filter(e=>e.side===`SELL`),e=>`${R(e.actor)}|${e.id}`),x=new Map;for(let e of b){let t=v(e);x.set(t,Math.max(x.get(t)??0,e.minimumReserveQuantity??0))}let S=new Set;for(let e of f.values())if(e.buyers.length!==0&&e.sellers.length!==0)for(let t of e.sellers)S.add(t.id);let C=new Map,w=new Map;for(let t of b){if(!S.has(t.id))continue;let n=t.inventoryBucket??`GENERAL`,r=He(e,t.actor,n,`seller`).get(t.goodId)??0,i=v(t),a=C.get(i)??0,o=Nt(t,r,x.get(i)??0,a);C.set(i,a+o),w.set(t.id,o)}for(let[,n]of y(f.entries(),([e])=>e)){if(n.buyers.length===0||n.sellers.length===0)continue;let r=e.markets.get(n.marketId);if(r===void 0)throw Error(`Phase-8 LocalMarket ${n.marketId} disappeared before clearing`);let s=o.marketPrices.get(qt(n.marketId,n.goodId)),c=r.priceByGood.get(n.goodId),l=s??c;if(l===void 0||!Number.isFinite(l)||l<=0)throw Error(`Phase-8 requires a finite positive canonical price for ${n.marketId}/${n.goodId}`);let f=e.regions.get(n.regionId);if(f===void 0)throw Error(`Phase-8 Region ${n.regionId} disappeared before clearing`);if(r.seed.regionKey!==f.seed.key)throw Error(`Phase-8 LocalMarket ${n.marketId} does not belong to Region ${n.regionId}`);let v=f.settlementCurrencyId;if(!e.currencies.has(v))throw Error(`Phase-8 Region ${n.regionId} settlement currency ${v} is missing from WorldState`);let b=f.controllerStateId,{assessedTaxRate:x,collectionEfficiency:S}=Ur(i,b,n.goodId),C=e=>b!==null&&e.side===`BUY`&&e.actor.type===`STATE`&&e.actor.stateId===b&&e.purpose===`PUBLIC_PROCUREMENT`?{destinationStateId:b,assessedTaxRate:0,collectionEfficiency:0}:{destinationStateId:b,assessedTaxRate:x,collectionEfficiency:S},T=(e,t)=>{let n=C(e);return t*(1+n.assessedTaxRate*n.collectionEfficiency)},E=l*(1+x*S),D=y(n.sellers,e=>`${R(e.actor)}|${e.id}`),O=y(n.buyers,e=>`${R(e.actor)}|${e.id}`),k=new Map,A=a?O.map(e=>{let t=JSON.stringify([R(e.actor),v]),n=k.get(t)??d.get(t);if(n===void 0)throw Error(`M5 Phase-8 missing live BUY wallet ${t}`);let r=e.desiredQuantity*T(e,l);if(!Number.isFinite(r)||r<0)throw Error(`M5 Phase-8 BUY intent ${e.id} has invalid gross demand`);let i=$e(_,e.actor).get(v)??0,a=Math.min(Hr(n),i,e.maxSpend,r);return k.set(t,n-z(a)),{...e,maxSpend:a}}):O,j=Ft({marketId:n.marketId,regionId:n.regionId,goodId:n.goodId,pass:`MAIN`,marketCurrencyId:v,buyerIntents:A,sellerIntents:D,computeEffectiveDemand:(e,t)=>{if(e.side!==`BUY`)return 0;let n=e.maxSpend===void 0?e.desiredQuantity:e.maxSpend/t;return Math.min(e.desiredQuantity,Math.max(0,n))},computeSellableQuantity:e=>{if(e.side!==`SELL`)return 0;let t=w.get(e.id);if(t===void 0)throw Error(`Phase-8 SELL intent ${e.id} has no sellable-stock evidence`);return t},computeGrossUnitPrice:(e,t)=>T(e,t),getTaxationInfo:e=>C(e),acceptLiveAllocation:a?e=>{let t=$e(_,e.buyer).get(v)??0;if(e.quantity*e.buyerGrossUnitPrice>t)return!1;try{return _=tt(_,o,e),!0}catch(e){if(e instanceof Le&&/(goods|money) (transfer lost to binary64 rounding|endpoint rounded away from requested posting)/.test(e.message))return!1;throw e}}:void 0},new Map,l,u,g);if(m.push(...j),a){let e=new Map;for(let t of j){let n=JSON.stringify([R(t.buyer),v]),r=t.quantity*t.buyerGrossUnitPrice;e.set(n,(e.get(n)??0n)+z(r))}for(let[t,n]of e){let e=d.get(t);if(e===void 0||n<0n||n>e)throw Error(`M5 Phase-8 buyer wallet ${t} overcommitted by clearing`);d.set(t,e-n)}}let M=D.reduce((e,t)=>e+(w.get(t.id)??0),0),N=0;for(let e of A){let t=T(e,l),n=e.maxSpend??e.desiredQuantity*t;N+=Math.min(e.desiredQuantity,n/t)}let P=j.reduce((e,t)=>e+t.quantity,0);if(h.set(qt(n.marketId,n.goodId),{effectiveDemandQuantity:N,offeredQuantity:M,clearedQuantity:P}),!t)continue;let F=new Vr(n.marketId,n.regionId,n.goodId,`MAIN`,u),I=O.reduce((e,t)=>e+t.desiredQuantity,0),L=j.reduce((e,t)=>e+t.consumptionTaxAmount,0);F.setClearingQuantities(I,N,M,P),F.setPrices(l,E),F.addConsumptionTax(L),p.push(F.build())}return{...o,marketTelemetry:[...o.marketTelemetry,...p],marketAllocations:[...o.marketAllocations,...m],marketClearingAggregates:h}}};Wr({collectTelemetry:!1});function Gr(e,n){if(!t(n))throw Error(`${e} must be finite, got ${String(n)}`);return n}function H(e,t){if(Gr(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function Kr(e,t){if(Gr(e,t),t<=0)throw Error(`${e} must be > 0, got ${String(t)}`);return t}function qr(e,t){if(Gr(e,t),t<0||t>1)throw Error(`${e} must be in [0, 1], got ${String(t)}`);return t}function Jr(e){let t=w();return{quantityEpsilon:Kr(`NumericConfig.quantityEpsilon`,e.simulationConfig.numeric.quantityEpsilon??t.numeric.quantityEpsilon??NaN),moneyEpsilon:Kr(`NumericConfig.moneyEpsilon`,e.simulationConfig.numeric.moneyEpsilon??t.numeric.moneyEpsilon??NaN)}}function Yr(e){let t={};for(let[n,r]of y([...e.entries()],([e])=>String(e)))t[n]=r;return t}function Xr(e,t,n){e.set(t,(e.get(t)??0)+n)}function Zr(e){let t=e.definitionRegistry.needCategories;if(t===void 0)throw Error(`DefinitionRegistry.needCategories is required for Phase-9 household consumption`);if(Object.keys(t).length!==Fn.length)throw Error(`DefinitionRegistry.needCategories must contain exactly ${Fn.join(`, `)}`);return[...Fn.map(n=>{let r=t[n];if(r===void 0||r.id!==n)throw Error(`DefinitionRegistry.needCategories is missing canonical category ${n}`);if(H(`NeedCategory ${n} perCapitaTarget`,r.perCapitaTarget),Gr(`NeedCategory ${n} priority`,r.priority),H(`NeedCategory ${n} inventoryCarryoverTicks`,r.inventoryCarryoverTicks),r.substitutionGoods.length===0)throw Error(`NeedCategory ${n} must declare at least one substitution good`);let i=new Set;return{definition:r,candidates:y(r.substitutionGoods,e=>String(e.goodId)).map(t=>{if(i.has(t.goodId))throw Error(`NeedCategory ${n} declares duplicate substitution good ${String(t.goodId)}`);i.add(t.goodId);let r=e.definitionRegistry.goods[t.goodId];if(r===void 0)throw Error(`NeedCategory ${n} references unknown good ${String(t.goodId)}`);return{goodId:t.goodId,qualityFactor:Kr(`NeedCategory ${n} ${String(t.goodId)} qualityFactor`,t.qualityFactor),spoilageRatePerTick:qr(`GoodDefinition ${String(t.goodId)} spoilageRatePerTick`,r.spoilageRatePerTick)}})}})].sort((e,t)=>t.definition.priority-e.definition.priority||e.definition.id.localeCompare(t.definition.id))}function Qr(e,t){let n=y([...e.regions.values()].filter(e=>e.seed.key===t.seed.regionKey),e=>String(e.regionId));if(n.length!==1)throw Error(`Cohort ${String(t.cohortId)} regionKey ${t.seed.regionKey} must resolve exactly once, got ${n.length}`);return n[0].regionId}function $r(e,t){let n=new Map;for(let[t,r]of y([...e.householdInventory.entries()],([e])=>String(e)))n.set(t,H(`Cohort ${String(e.cohortId)} householdInventory ${String(t)}`,r));for(let r of y(t,e=>String(e.id))){if(r.pass!==`MAIN`)continue;let t=H(`MarketAllocation ${String(r.id)} quantity`,r.quantity);if(r.seller.type===`COHORT`&&r.seller.cohortId===e.cohortId&&t>0)throw Error(`MarketAllocation ${String(r.id)} attempts household resale from Cohort ${String(e.cohortId)}; REQ-POPULATION-003 forbids a household resale loop`);if(r.buyer.type===`COHORT`&&r.buyer.cohortId===e.cohortId&&t!==0){if(r.buyerInventoryBucket!==`GENERAL`)throw Error(`MarketAllocation ${String(r.id)} buyer Cohort ${String(e.cohortId)} must settle to GENERAL/householdInventory`);Xr(n,r.goodId,t)}}return n}function ei(e){let{cohort:t,tick:n,controls:r}=e,i=Qr(e.world,t),a=e.world.regions.get(i);if(a===void 0)throw Error(`Resolved Region ${String(i)} is missing from WorldState`);let o=e.laborSupplyPlans.filter(e=>e.cohortId===t.cohortId),s=y(e.laborAllocations.filter(e=>e.cohortId===t.cohortId),e=>e.allocationId);if(t.seed.ageBand!==`WORKING`){let n=e.wageSettlements.filter(e=>e.cohortId===t.cohortId),r=e.transactions.filter(e=>e.type===`WAGE_PAYMENT`&&e.destination?.type===`COHORT`&&e.destination.cohortId===t.cohortId);if(o.length!==0||s.length!==0||n.length!==0||r.length!==0)throw Error(`Non-WORKING Cohort ${String(t.cohortId)} must not have LaborSupplyPlan, LaborAllocation, WageSettlement, or WAGE_PAYMENT evidence`);return{cohortId:t.cohortId,availableWorkerEquivalents:0,employedWorkerEquivalents:0,employmentRate:0,grossWageIncome:0,netWageReceipt:0,wageTaxWithheld:0}}if(o.length!==1)throw Error(`Cohort ${String(t.cohortId)} must have exactly one current LaborSupplyPlan, got ${o.length}`);let c=o[0],l=`labor-supply:${n}:${String(t.cohortId)}`;if(c.planId!==l)throw Error(`LaborSupplyPlan ${c.planId} is not the canonical current plan ${l}`);if(c.regionId!==i)throw Error(`LaborSupplyPlan ${c.planId} region does not match Cohort ${String(t.cohortId)}`);if(c.laborCategory!==t.seed.laborCategory)throw Error(`LaborSupplyPlan ${c.planId} labor category does not match Cohort ${String(t.cohortId)}`);let u=H(`LaborSupplyPlan ${c.planId} availableWorkerEquivalents`,c.availableWorkerEquivalents),d=new Set,f=0,p=0;for(let e of s){if(d.has(e.allocationId))throw Error(`Duplicate LaborAllocation ${e.allocationId} for Cohort ${String(t.cohortId)}`);if(d.add(e.allocationId),e.tick!==n||e.regionId!==i)throw Error(`LaborAllocation ${e.allocationId} tick/region provenance mismatch`);if(e.laborCategory!==c.laborCategory)throw Error(`LaborAllocation ${e.allocationId} labor category does not match LaborSupplyPlan ${c.planId}`);f+=H(`LaborAllocation ${e.allocationId} workerEquivalents`,e.workerEquivalents),p+=H(`LaborAllocation ${e.allocationId} grossWageObligation`,e.grossWageObligation)}if(f>u+r.quantityEpsilon)throw Error(`Cohort ${String(t.cohortId)} employed workers exceed available workers`);let m=y(e.wageSettlements.filter(e=>e.cohortId===t.cohortId),e=>e.allocationId),h=new Map;for(let e of m){if(e.tick!==n||e.regionId!==i)throw Error(`WageSettlement ${e.settlementId} tick/region provenance mismatch`);if(h.has(e.allocationId))throw Error(`Duplicate WageSettlement for allocation ${e.allocationId}`);h.set(e.allocationId,e)}if(h.size!==d.size)throw Error(`Cohort ${String(t.cohortId)} wage settlements do not match its Phase-3 allocations`);let g=0,_=0,v=0,b=0;for(let t of s){let n=h.get(t.allocationId);if(n===void 0)throw Error(`Missing WageSettlement for LaborAllocation ${t.allocationId}`);if(n.unitId!==t.unitId)throw Error(`WageSettlement ${n.settlementId} employer does not match Phase-3 allocation`);if(n.currencyId!==a.settlementCurrencyId)throw Error(`WageSettlement ${n.settlementId} currency does not match Region settlement currency`);let i=H(`WageSettlement ${n.settlementId} grossWage`,n.grossWage),o=H(`WageSettlement ${n.settlementId} netWage`,n.netWage),s=H(`WageSettlement ${n.settlementId} assessedTax`,n.assessedTax),c=H(`WageSettlement ${n.settlementId} collectedTax`,n.collectedTax);if(Math.abs(i-t.grossWageObligation)>r.moneyEpsilon)throw Error(`WageSettlement ${n.settlementId} gross wage does not match Phase-3 obligation`);if(Math.abs(i-(o+c))>r.moneyEpsilon)throw Error(`WageSettlement ${n.settlementId} violates gross = net + collected tax`);let l=e.transactions.filter(e=>e.transactionId===n.wagePaymentTransaction.transactionId);if(l.length!==1)throw Error(`WageSettlement ${n.settlementId} must have exactly one matching WAGE_PAYMENT transaction, got ${l.length}`);let u=n.wagePaymentTransaction;if(u.type!==`WAGE_PAYMENT`||u.tick!==n.tick||u.phase!==5||u.bundleId!==n.bundleId||u.source?.type!==`PRODUCTION_UNIT`||u.source.productionUnitId!==n.unitId||u.destination?.type!==`COHORT`||u.destination.cohortId!==n.cohortId||u.currencyId!==n.currencyId||u.sourceRegionId!==n.regionId||u.destinationRegionId!==n.regionId||u.reason!==n.allocationId)throw Error(`WageSettlement ${n.settlementId} canonical WAGE_PAYMENT provenance mismatch`);let d=l[0];if(d.type!==`WAGE_PAYMENT`||d.tick!==n.tick||d.phase!==5||d.bundleId!==n.bundleId||d.source?.type!==`PRODUCTION_UNIT`||d.source.productionUnitId!==n.unitId||d.destination?.type!==`COHORT`||d.destination.cohortId!==n.cohortId||d.currencyId!==n.currencyId||d.sourceRegionId!==n.regionId||d.destinationRegionId!==n.regionId||d.reason!==n.allocationId)throw Error(`WAGE_PAYMENT ${String(d.transactionId)} provenance mismatch`);let f=H(`canonical WAGE_PAYMENT ${String(u.transactionId)} moneyAmount`,u.moneyAmount??NaN),p=H(`canonical WAGE_PAYMENT ${String(u.transactionId)} grossMoneyAmount`,u.grossMoneyAmount),m=H(`canonical WAGE_PAYMENT ${String(u.transactionId)} assessedTaxAmount`,u.assessedTaxAmount),y=H(`canonical WAGE_PAYMENT ${String(u.transactionId)} taxAmount`,u.taxAmount??NaN),x=H(`canonical WAGE_PAYMENT ${String(u.transactionId)} amount`,u.amount);if(Math.abs(f-o)>r.moneyEpsilon||Math.abs(p-i)>r.moneyEpsilon||Math.abs(m-s)>r.moneyEpsilon||Math.abs(y-c)>r.moneyEpsilon||Math.abs(x-o)>r.moneyEpsilon)throw Error(`WageSettlement ${n.settlementId} canonical WAGE_PAYMENT does not match settlement evidence`);let S=H(`WAGE_PAYMENT ${String(d.transactionId)} moneyAmount`,d.moneyAmount??NaN),C=H(`WAGE_PAYMENT ${String(d.transactionId)} grossMoneyAmount`,d.grossMoneyAmount??NaN),w=H(`WAGE_PAYMENT ${String(d.transactionId)} assessedTaxAmount`,d.assessedTaxAmount??NaN),T=H(`WAGE_PAYMENT ${String(d.transactionId)} taxAmount`,d.taxAmount??NaN),E=H(`WAGE_PAYMENT ${String(d.transactionId)} amount`,d.amount);if(Math.abs(S-f)>r.moneyEpsilon||Math.abs(C-p)>r.moneyEpsilon||Math.abs(w-m)>r.moneyEpsilon||Math.abs(T-y)>r.moneyEpsilon||Math.abs(E-x)>r.moneyEpsilon)throw Error(`WAGE_PAYMENT ${String(d.transactionId)} does not match Phase-5 settlement evidence`);let D=e.transactions.filter(e=>e.type===`WAGE_TAX_WITHHELD`&&(e.bundleId===n.bundleId||e.originatingTransactionId===u.transactionId||e.reason===n.allocationId));if(c>0){if(n.controllerStateId===null)throw Error(`WageSettlement ${n.settlementId} collected tax without a controlling State`);let e=n.wageTaxWithheldTransaction;if(e===void 0)throw Error(`WageSettlement ${n.settlementId} with positive collected tax must include canonical WAGE_TAX_WITHHELD evidence`);if(D.length!==1)throw Error(`WageSettlement ${n.settlementId} must have exactly one actual WAGE_TAX_WITHHELD transaction attributable to its wage bundle/allocation, got ${D.length}`);let t=D[0];if(t.transactionId!==e.transactionId)throw Error(`WageSettlement ${n.settlementId} actual WAGE_TAX_WITHHELD transaction does not match canonical transaction id`);if(e.type!==`WAGE_TAX_WITHHELD`||e.tick!==n.tick||e.phase!==5||e.bundleId!==n.bundleId||e.originatingTransactionId!==u.transactionId||e.source?.type!==`PRODUCTION_UNIT`||e.source.productionUnitId!==n.unitId||e.destination?.type!==`STATE`||e.destination.stateId!==n.controllerStateId||e.currencyId!==n.currencyId||e.sourceRegionId!==n.regionId||e.destinationRegionId!==n.regionId||e.reason!==n.allocationId)throw Error(`WageSettlement ${n.settlementId} canonical WAGE_TAX_WITHHELD provenance mismatch`);if(t.type!==`WAGE_TAX_WITHHELD`||t.tick!==n.tick||t.phase!==5||t.bundleId!==n.bundleId||t.originatingTransactionId!==u.transactionId||t.source?.type!==`PRODUCTION_UNIT`||t.source.productionUnitId!==n.unitId||t.destination?.type!==`STATE`||t.destination.stateId!==n.controllerStateId||t.currencyId!==n.currencyId||t.sourceRegionId!==n.regionId||t.destinationRegionId!==n.regionId||t.reason!==n.allocationId)throw Error(`WAGE_TAX_WITHHELD ${String(t.transactionId)} provenance mismatch`);let a=H(`canonical WAGE_TAX_WITHHELD ${String(e.transactionId)} moneyAmount`,e.moneyAmount??NaN),o=H(`canonical WAGE_TAX_WITHHELD ${String(e.transactionId)} grossMoneyAmount`,e.grossMoneyAmount),l=H(`canonical WAGE_TAX_WITHHELD ${String(e.transactionId)} assessedTaxAmount`,e.assessedTaxAmount),d=H(`canonical WAGE_TAX_WITHHELD ${String(e.transactionId)} taxAmount`,e.taxAmount??NaN),f=H(`canonical WAGE_TAX_WITHHELD ${String(e.transactionId)} amount`,e.amount);if(Math.abs(a-c)>r.moneyEpsilon||Math.abs(o-i)>r.moneyEpsilon||Math.abs(l-s)>r.moneyEpsilon||Math.abs(d-c)>r.moneyEpsilon||Math.abs(f-c)>r.moneyEpsilon)throw Error(`WageSettlement ${n.settlementId} canonical WAGE_TAX_WITHHELD does not match settlement evidence`);let p=H(`WAGE_TAX_WITHHELD ${String(t.transactionId)} moneyAmount`,t.moneyAmount??NaN),m=H(`WAGE_TAX_WITHHELD ${String(t.transactionId)} grossMoneyAmount`,t.grossMoneyAmount??NaN),h=H(`WAGE_TAX_WITHHELD ${String(t.transactionId)} assessedTaxAmount`,t.assessedTaxAmount??NaN),g=H(`WAGE_TAX_WITHHELD ${String(t.transactionId)} taxAmount`,t.taxAmount??NaN),_=H(`WAGE_TAX_WITHHELD ${String(t.transactionId)} amount`,t.amount);if(Math.abs(p-a)>r.moneyEpsilon||Math.abs(m-o)>r.moneyEpsilon||Math.abs(h-l)>r.moneyEpsilon||Math.abs(g-d)>r.moneyEpsilon||Math.abs(_-f)>r.moneyEpsilon)throw Error(`WAGE_TAX_WITHHELD ${String(t.transactionId)} does not match Phase-5 settlement evidence`)}else{if(n.wageTaxWithheldTransaction!==void 0)throw Error(`WageSettlement ${n.settlementId} must not include WAGE_TAX_WITHHELD when collected tax is zero`);if(D.length!==0)throw Error(`WageSettlement ${n.settlementId} with zero collected tax must have zero actual WAGE_TAX_WITHHELD transactions attributable to its wage bundle/allocation`)}g+=i,_+=o,v+=c,b+=S}if(Math.abs(g-p)>r.moneyEpsilon)throw Error(`Cohort ${String(t.cohortId)} gross wage evidence does not reconcile to Phase-3 allocations`);if(Math.abs(b-_)>r.moneyEpsilon)throw Error(`Cohort ${String(t.cohortId)} net wage receipt does not reconcile to Phase-5 transaction evidence`);if(Math.abs(p-b-v)>r.moneyEpsilon)throw Error(`Cohort ${String(t.cohortId)} wage withholding does not reconcile to Phase-5 settlement evidence`);let x=u<=r.quantityEpsilon?0:Math.min(1,Math.max(0,f/u));return{cohortId:t.cohortId,availableWorkerEquivalents:u,employedWorkerEquivalents:f,employmentRate:x,grossWageIncome:p,netWageReceipt:b,wageTaxWithheld:p-b}}function ti(e){let t=H(`NeedCategory ${e.runtime.definition.id} required useful consumption`,e.population*e.runtime.definition.perCapitaTarget),n=e.runtime.candidates.reduce((t,n)=>t+H(`Cohort ${String(e.cohortId)} ${String(n.goodId)} working inventory`,e.workingInventory.get(n.goodId)??0)*n.qualityFactor,0),r=Math.min(t,n),i=n<=e.quantityEpsilon?0:r/n,a=new Map,o=0;for(let t of e.runtime.candidates){let n=H(`Cohort ${String(e.cohortId)} ${String(t.goodId)} working inventory`,e.workingInventory.get(t.goodId)??0),r=Math.min(n,Math.max(0,n*i));r>e.quantityEpsilon&&(a.set(t.goodId,r),e.workingInventory.set(t.goodId,Math.max(0,n-r)),o+=r*t.qualityFactor)}let s=Math.min(1,o/Math.max(t,e.quantityEpsilon));return qr(`NeedCategory ${e.runtime.definition.id} coverage`,s),{required:t,realized:o,coverage:s,consumed:a}}function ni(e){let t=e.runtime.candidates.filter(t=>!e.claimedGoods.has(t.goodId));for(let n of t)e.claimedGoods.add(n.goodId);let n=H(`NeedCategory ${e.runtime.definition.id} max useful carryover`,e.required*e.runtime.definition.inventoryCarryoverTicks),r=t.reduce((t,n)=>t+(e.workingInventory.get(n.goodId)??0)*n.qualityFactor,0),i=Math.max(0,r-n);if(i<=e.quantityEpsilon)return new Map;let a=t.filter(e=>e.spoilageRatePerTick>0),o=a.reduce((t,n)=>t+(e.workingInventory.get(n.goodId)??0)*n.qualityFactor,0),s=Math.min(i,o);if(s<=e.quantityEpsilon||o<=e.quantityEpsilon)return new Map;let c=s/o,l=new Map;for(let t of a){let n=H(`Cohort ${String(e.cohortId)} ${String(t.goodId)} carryover inventory`,e.workingInventory.get(t.goodId)??0),r=Math.min(n,Math.max(0,n*c));r<=e.quantityEpsilon||(l.set(t.goodId,r),e.workingInventory.set(t.goodId,Math.max(0,n-r)))}return l}function ri(e){let t=[],n=[];for(let[r,i]of y([...e.quantities.entries()],([e])=>String(e))){if(i<=0)continue;let a=e.kind===`CONSUMPTION`?`HOUSEHOLD_CONSUMPTION`:`HOUSEHOLD_SPOILAGE`;t.push({tick:e.tick,phase:9,type:a,transactionId:Ce(`tx:${e.tick}:9:${a.toLowerCase()}:${String(e.cohortId)}:${e.categoryId}:${String(r)}`),source:{type:`COHORT`,cohortId:e.cohortId},goodId:r,quantity:i,amount:i,reason:e.categoryId}),n.push({tick:e.tick,phase:9,type:`PHYSICAL_LOSS`,resourceType:`good`,resourceId:String(r),locationKey:e.cohortId,amount:i,cause:e.kind===`CONSUMPTION`?`consumption`:`spoilage`,reason:`${a}:${e.categoryId}`,causalPhase:9})}return{transactions:t,losses:n}}function ii(e){if(!Number.isInteger(e.tick)||e.tick<0)throw Error(`Phase-9 household consumption tick must be a non-negative integer, got ${String(e.tick)}`);let t=Jr(e.world),n=Zr(e.world),r=[],i=[],a=[];for(let o of y([...e.world.cohorts.values()],e=>String(e.cohortId))){let s=H(`Cohort ${String(o.cohortId)} population`,o.seed.population);if(s===0)continue;let c=$r(o,e.marketAllocations),l=Yr(c),u=ei({world:e.world,cohort:o,tick:e.tick,laborSupplyPlans:e.laborSupplyPlans,laborAllocations:e.laborAllocations,wageSettlements:e.wageSettlements,transactions:e.transactions,controls:t}),d=[];for(let e of n){let n=ti({cohortId:o.cohortId,runtime:e,population:s,workingInventory:c,quantityEpsilon:t.quantityEpsilon});d.push({runtime:e,...n,spoiled:new Map})}let f=new Set;for(let e of d)e.spoiled=ni({cohortId:o.cohortId,runtime:e.runtime,required:e.required,workingInventory:c,claimedGoods:f,quantityEpsilon:t.quantityEpsilon});let p=new Map,m=new Map,h=[];for(let t of d){for(let[e,n]of t.consumed)Xr(p,e,n);for(let[e,n]of t.spoiled)Xr(m,e,n);h.push({categoryId:t.runtime.definition.id,requiredUsefulConsumption:t.required,realizedUsefulConsumption:t.realized,coverage:t.coverage,consumedByGood:Yr(t.consumed),spoiledByGood:Yr(t.spoiled)});let n=ri({tick:e.tick,cohortId:o.cohortId,categoryId:t.runtime.definition.id,kind:`CONSUMPTION`,quantities:t.consumed});i.push(...n.transactions),a.push(...n.losses);let r=ri({tick:e.tick,cohortId:o.cohortId,categoryId:t.runtime.definition.id,kind:`SPOILAGE`,quantities:t.spoiled});i.push(...r.transactions),a.push(...r.losses)}let g=new Map(h.map(e=>[e.categoryId,e.coverage])),_=g.get(`ESSENTIAL_FOOD`)??0,v=g.get(`BASIC_GOODS`)??0,y=Math.min(_,.5*_+.5*v);qr(`Cohort ${String(o.cohortId)} essentialCoverage`,y),r.push({tick:e.tick,cohortId:o.cohortId,postMarketInventoryByGood:l,endingInventoryByGood:Yr(c),categories:h,essentialCoverage:y,consumedByGood:Yr(p),spoiledByGood:Yr(m),economic:u})}return{executions:r,transactions:i,physicalLosses:a}}function ai(e,t,n){let r=H(`Cohort ${String(t.cohortId)} population`,t.seed.population),i=new Map;for(let[e,n]of y([...t.householdInventory.entries()],([e])=>String(e)))i.set(e,H(`Cohort ${String(t.cohortId)} settled householdInventory ${String(e)}`,n));let a=[];for(let o of Zr(e)){let e=ti({cohortId:t.cohortId,runtime:o,population:r,workingInventory:i,quantityEpsilon:n});a.push({runtime:o,...e,spoiled:new Map})}let o=new Set;for(let e of a)e.spoiled=ni({cohortId:t.cohortId,runtime:e.runtime,required:e.required,workingInventory:i,claimedGoods:o,quantityEpsilon:n});let s=new Map,c=new Map,l=[];for(let e of a){for(let[t,n]of e.consumed)Xr(s,t,n);for(let[t,n]of e.spoiled)Xr(c,t,n);l.push({categoryId:e.runtime.definition.id,requiredUsefulConsumption:e.required,realizedUsefulConsumption:e.realized,coverage:e.coverage,consumedByGood:Yr(e.consumed),spoiledByGood:Yr(e.spoiled)})}let u=new Map(l.map(e=>[e.categoryId,e.coverage])),d=u.get(`ESSENTIAL_FOOD`)??0,f=u.get(`BASIC_GOODS`)??0,p=Math.min(d,.5*d+.5*f);return qr(`Cohort ${String(t.cohortId)} essentialCoverage`,p),{categories:l,essentialCoverage:p,consumedByGood:Yr(s),spoiledByGood:Yr(c),endingInventoryByGood:Yr(i)}}function oi(e,t,n,r){let i=new Map(Object.entries(t)),a=new Map(Object.entries(n)),o=new Set([...i.keys(),...a.keys()]);for(let t of y([...o],String)){let n=H(`${e} ${String(t)}`,i.get(t)??0),o=H(`canonical ${e} ${String(t)}`,a.get(t)??0);if(Math.abs(n-o)>r)throw Error(`${e} for ${String(t)} does not match canonical Phase-9 need realization: actual=${n} expected=${o}`)}}function si(e,t,n,r){let i=ai(e,t,r);if(n.categories.length!==i.categories.length)throw Error(`Cohort ${String(t.cohortId)} Phase-9 category count does not match canonical Phase-9 need realization`);for(let e=0;e<i.categories.length;e+=1){let a=n.categories[e],o=i.categories[e];if(a.categoryId!==o.categoryId)throw Error(`Cohort ${String(t.cohortId)} Phase-9 category order does not match canonical Phase-9 need realization`);let s=[[`requiredUsefulConsumption`,a.requiredUsefulConsumption,o.requiredUsefulConsumption],[`realizedUsefulConsumption`,a.realizedUsefulConsumption,o.realizedUsefulConsumption],[`coverage`,a.coverage,o.coverage]];for(let[e,t,n]of s)if(H(`HouseholdNeedRealization ${a.categoryId} ${e}`,t),Math.abs(t-n)>r)throw Error(`HouseholdNeedRealization ${a.categoryId} ${e} does not match canonical Phase-9 need realization`);oi(`HouseholdNeedRealization ${a.categoryId} consumedByGood`,a.consumedByGood,o.consumedByGood,r),oi(`HouseholdNeedRealization ${a.categoryId} spoiledByGood`,a.spoiledByGood,o.spoiledByGood,r)}if(qr(`Cohort ${String(t.cohortId)} submitted essentialCoverage`,n.essentialCoverage),Math.abs(n.essentialCoverage-i.essentialCoverage)>r)throw Error(`Cohort ${String(t.cohortId)} essentialCoverage does not match canonical Phase-9 need realization`);oi(`Cohort ${String(t.cohortId)} consumedByGood`,n.consumedByGood,i.consumedByGood,r),oi(`Cohort ${String(t.cohortId)} spoiledByGood`,n.spoiledByGood,i.spoiledByGood,r),oi(`Cohort ${String(t.cohortId)} endingInventoryByGood`,n.endingInventoryByGood,i.endingInventoryByGood,r)}function ci(e,t,n){if(!Number.isInteger(n)||n<0)throw Error(`Phase-9 household transition tick must be a non-negative integer, got ${String(n)}`);let r=e.lastHouseholdConsumptionTransitionTick??-1;if(!Number.isInteger(r)||r<-1)throw Error(`WorldState.lastHouseholdConsumptionTransitionTick must be an integer >= -1, got ${String(r)}`);if(r>=n)throw Error(`Phase-9 household transition for tick ${n} cannot persist after tick ${r}; each canonical tick may persist Phase 9 once`);let i=y([...e.cohorts.values()].filter(e=>H(`Cohort ${String(e.cohortId)} population`,e.seed.population)>0).map(e=>e.cohortId),String),a=new Set(i),o=new Map;for(let r of t){if(r.tick!==n)throw Error(`HouseholdConsumptionExecution for Cohort ${String(r.cohortId)} execution tick ${r.tick} does not match authoritative tick ${n}`);if(o.has(r.cohortId))throw Error(`Duplicate HouseholdConsumptionExecution for Cohort ${String(r.cohortId)}`);if(e.cohorts.get(r.cohortId)===void 0)throw Error(`HouseholdConsumptionExecution references unknown Cohort ${String(r.cohortId)}`);if(!a.has(r.cohortId))throw Error(`HouseholdConsumptionExecution references non-positive-population Cohort ${String(r.cohortId)}`);o.set(r.cohortId,r)}if(o.size!==i.length)throw Error(`Phase-9 household transition must cover every positive-population Cohort exactly once: expected ${i.length}, got ${o.size}`);for(let e of i)if(!o.has(e))throw Error(`Phase-9 household transition must cover every positive-population Cohort exactly once; missing ${String(e)}`);let s=Jr(e).quantityEpsilon,c=new Map(e.cohorts);for(let n of y(t,e=>String(e.cohortId))){let t=c.get(n.cohortId),r=new Map(Object.entries(n.postMarketInventoryByGood)),i=new Set([...t.householdInventory.keys(),...r.keys()]);for(let e of y([...i],String)){let n=H(`Cohort ${String(t.cohortId)} settled householdInventory ${String(e)}`,t.householdInventory.get(e)??0),i=H(`HouseholdConsumptionExecution postMarketInventory ${String(e)}`,r.get(e)??0);if(Math.abs(n-i)>s)throw Error(`Cohort ${String(t.cohortId)} Phase-9 transition requires canonical Phase-8 settlement first; ${String(e)} live=${n} projected=${i}`)}let a=new Map(Object.entries(n.endingInventoryByGood)),o=new Map(Object.entries(n.consumedByGood)),l=new Map(Object.entries(n.spoiledByGood)),u=new Set([...r.keys(),...a.keys(),...o.keys(),...l.keys()]);for(let e of y([...u],String)){let n=H(`HouseholdConsumptionExecution postMarketInventory ${String(e)}`,r.get(e)??0),i=H(`HouseholdConsumptionExecution consumedByGood ${String(e)}`,o.get(e)??0),c=H(`HouseholdConsumptionExecution spoiledByGood ${String(e)}`,l.get(e)??0),u=H(`HouseholdConsumptionExecution endingInventory ${String(e)}`,a.get(e)??0),d=n-i-c;if(d<-s)throw Error(`Cohort ${String(t.cohortId)} Phase-9 declared losses exceed settled inventory for ${String(e)}: opening=${n} consumed=${i} spoiled=${c}`);let f=Math.max(0,d);if(Math.abs(u-f)>s)throw Error(`Cohort ${String(t.cohortId)} Phase-9 ending inventory does not match declared consumption/spoilage for ${String(e)}: ending=${u} expected=${f}`)}si(e,t,n,s);let d=new Map;for(let[e,t]of y([...a.entries()],([e])=>String(e)))d.set(e,t);c.set(n.cohortId,{...t,householdInventory:d})}return{...e,cohorts:c,lastHouseholdConsumptionTransitionTick:n}}function li(){return{jurisdictionChanges:[],stateCreations:[],policyChanges:[],monetaryPolicyChanges:[],productionUnitLifecycleChanges:[]}}function ui(e,t,n,r,i,a){let o=e,s=De(t,e.seed),c=[],l=e.simulationConfig.numeric.reconciliationRelativeTolerance;for(let e=0;e<16;e+=1){s=Oe(e,n,o,s,o.pendingTransitions),c.push(e);let u=ke(s,l);if(u!==null)return{world:o,context:s,phaseTrace:c,phaseBoundaryError:{phase:e,errors:u},reconciliationErrors:u};let d=o,f=r(e,d,s),p=a===void 0?{world:f,context:s}:a(e,f,s);if(p.context.tick!==t||p.context.phase!==e)throw Error(`Phase close cannot change the canonical tick or phase`);let m=ke(p.context,l);if(m!==null)return{world:d,context:s,phaseTrace:c,phaseBoundaryError:{phase:e,errors:m},reconciliationErrors:m};o=p.world,s=p.context,i?.(e,d,o,s)}return{world:o,context:s,phaseTrace:c,reconciliationErrors:null}}function di(e){if(e.regions.size!==1)throw Error(`REQ-PRODUCTION-008 M4 closed-economy runner requires exactly one live Region, got ${e.regions.size}`);return[...e.regions.values()][0]}function fi(e,t){let n=y([...e.markets.values()].filter(e=>e.seed.regionKey===t.seed.key),e=>String(e.marketId));if(n.length!==1)throw Error(`REQ-PRODUCTION-008 requires exactly one local market for Region ${String(t.regionId)}, got ${n.length}`);return n[0]}function pi(e,t){let n=t.goodId,r=t.inventoryBucket??`GENERAL`;switch(t.actor.type){case`PRODUCTION_UNIT`:{let i=e.productionUnits.get(t.actor.productionUnitId);if(i===void 0)throw Error(`MarketIntent ${String(t.id)} references missing ProductionUnit`);if(r===`INPUT`)return i.inputInventory.get(n)??0;if(r===`OUTPUT`)return i.outputInventory.get(n)??0;if(r===`INVESTMENT`)return i.investmentInventory.get(n)??0;throw Error(`ProductionUnit MarketIntent ${String(t.id)} must name an explicit inventory bucket`)}case`COHORT`:{let i=e.cohorts.get(t.actor.cohortId);if(i===void 0)throw Error(`MarketIntent ${String(t.id)} references missing Cohort`);if(r!==`GENERAL`)throw Error(`Cohort MarketIntent ${String(t.id)} must use GENERAL inventory`);return i.householdInventory.get(n)??0}case`STATE`:{let i=e.states.get(t.actor.stateId);if(i===void 0)throw Error(`MarketIntent ${String(t.id)} references missing State`);if(r!==`GENERAL`)throw Error(`State MarketIntent ${String(t.id)} must use GENERAL inventory`);return i.publicInventory.get(n)??0}case`CLAN`:throw Error(`MarketIntent ${String(t.id)} cannot sell goods from a Clan without physical inventory`);case`MONETARY_AUTHORITY`:throw Error(`MarketIntent ${String(t.id)} cannot use a MonetaryAuthority as a goods actor`)}}function mi(e,t,n){let r=e.controllerStateId;if(r===null)return{destinationStateId:null,assessedTaxRate:0,collectionEfficiency:0};let i=n.getConsumptionTaxRate(r,t),a=n.getCollectionEfficiency(r);if(!Number.isFinite(i)||i<0||i>1)throw Error(`M4 consumption-tax rate for ${String(t)} must be finite in [0,1]`);if(!Number.isFinite(a)||a<0||a>1)throw Error(`M4 consumption-tax collection efficiency must be finite in [0,1]`);return{destinationStateId:r,assessedTaxRate:i,collectionEfficiency:a}}function hi(e,t=`SINGLE_REGION`){return(n,r)=>{if(r.phase!==4)return r;let i=t===`MULTI_REGION`?y(n.regions.values(),e=>String(e.regionId)):[di(n)],a=r.productionMarketIntents??[];if(t===`MULTI_REGION`){let e=new Set;for(let t of a){if(ve(t),e.has(t.id))throw Error(`M5 Phase-4 duplicate MarketIntent ID`);e.add(t.id);let r=n.regions.get(t.regionId);if(!r)throw Error(`M5 Phase-4 intent references missing Region`);if(t.actor.type===`PRODUCTION_UNIT`){let e=n.productionUnits.get(t.actor.productionUnitId);if(!e||e.seed.regionKey!==r.seed.key)throw Error(`M5 Phase-4 ProductionUnit ownership/Region mismatch`)}if(t.actor.type===`COHORT`){let e=n.cohorts.get(t.actor.cohortId);if(!e||e.seed.regionKey!==r.seed.key)throw Error(`M5 Phase-4 Cohort ownership/Region mismatch`)}}}let o=[],s={value:0},c=new Map,l=n.simulationConfig.numeric.quantityEpsilon??1e-9,u=n.simulationConfig.numeric.moneyEpsilon??1e-9;for(let t of i){let r=a.filter(e=>e.side===`BUY`&&e.purpose===`INPUT`&&e.regionId===t.regionId),i=a.filter(e=>e.side===`SELL`&&e.regionId===t.regionId);if(r.length===0&&i.length===0)continue;let d=fi(n,t),f=y([...new Set([...r.map(e=>e.goodId),...i.map(e=>e.goodId)])],String);for(let a of f){let f=r.filter(e=>e.goodId===a),p=i.filter(e=>e.goodId===a);if(f.length===0||p.length===0)continue;let m=d.priceByGood.get(a);if(m===void 0||!Number.isFinite(m)||m<=0)throw Error(`Phase-4 prior-close price for ${String(a)} must be finite and > 0`);let h=mi(t,a,e.taxPolicy),g={marketId:d.marketId,regionId:t.regionId,goodId:a,pass:`PRE_PRODUCTION`,marketCurrencyId:t.settlementCurrencyId,buyerIntents:f,sellerIntents:p,computeEffectiveDemand:(e,t)=>Pt(e,t,u),computeSellableQuantity:(e,t)=>{let r=`${R(e.actor)}|${String(e.goodId)}|${e.inventoryBucket??`GENERAL`}`,i=t.get(r)??0,a=Nt(e,pi(n,e),e.minimumReserveQuantity??0,i);return t.set(r,i+a),a},computeGrossUnitPrice:(e,t)=>t+t*h.assessedTaxRate*h.collectionEfficiency,getTaxationInfo:()=>h};o.push(...Ft(g,c,m,l,s))}}let d=new Map;for(let e of o){let t=JSON.stringify([R(e.buyer),e.marketCurrencyId]),r=d.get(t)??z($e(n,e.buyer).get(e.marketCurrencyId)??0),i=z(e.quantity*e.buyerGrossUnitPrice);if(i>r)throw Error(`Phase-4 aggregate gross procurement exceeds opening wallet ${t}`);d.set(t,r-i)}let f={value:0},p=o.flatMap(e=>{let t=Ie(e,r.tick,4,f);return t.consumptionTaxTransaction===null||t.consumptionTaxTransaction===void 0?[t.marketSaleTransaction]:[t.marketSaleTransaction,t.consumptionTaxTransaction]});return{...r,phase4MarketAllocations:o,transactions:[...r.transactions,...p]}}}function gi(){return(e,t)=>{if(t.phase!==9)return t;let n=ii({world:e,tick:t.tick,marketAllocations:[],laborSupplyPlans:t.laborSupplyPlans??[],laborAllocations:t.laborAllocations??[],wageSettlements:t.wageSettlements??[],transactions:t.transactions}),r=t.currentLedger;for(let e of n.physicalLosses)r=ce(r,e);return{...t,householdConsumptionExecutions:n.executions,transactions:[...t.transactions,...n.transactions],currentLedger:r}}}function _i(e,t,n,r=`SINGLE_REGION`){let i=hi(n,r);return{handler:(t,n,r)=>{let a=e(t,n,r);if(n.phase!==4)return a;if(a.phase4MarketAllocations!==void 0)throw Error(`M5 settled Phase-4 forbids caller-provided allocations`);return i(t,a,r)},applyPhaseTransition:(e,n,r)=>{if(e!==4)return t(e,n,r);if(!Array.isArray(r.phase4MarketAllocations))throw Error(`M5 settled Phase-4 requires canonical allocation evidence`);let i=n;for(let e of r.phase4MarketAllocations)i=tt(i,r,e);return i}}}function vi(e,t,n){let r=xn();return _i((t,n,i)=>{let a=e(t,n,i);if(n.phase!==2)return a;if(n.productionPlans!==void 0||n.laborDemandPlans!==void 0||n.productionMarketIntents!==void 0||a.productionPlans!==void 0||a.laborDemandPlans!==void 0||a.productionMarketIntents!==void 0)throw Error(`M5 canonical regional Phase-2 forbids externally supplied production plans/intents`);return r(t,a,i)},t,n,`MULTI_REGION`)}function yi(e,t){if(Object.is(e,t))return!0;if(Array.isArray(e)||Array.isArray(t))return Array.isArray(e)&&Array.isArray(t)&&e.length===t.length&&e.every((e,n)=>yi(e,t[n]));if(e===null||t===null||typeof e!=`object`||typeof t!=`object`)return!1;let n=e,r=t,i=Object.keys(n);return i.length===Object.keys(r).length&&i.every(e=>Object.prototype.hasOwnProperty.call(r,e)&&yi(n[e],r[e]))}function bi(e){return Object.freeze({...e,seller:Object.freeze({...e.seller}),buyer:Object.freeze({...e.buyer}),beneficialOwner:Object.freeze({...e.beneficialOwner}),routeLinkIds:Object.freeze([...e.routeLinkIds])})}function xi(e,t){return yi(e,t)}function Si(e,t){if(t!==void 0||e.size!==0){if(!(t instanceof Map)||t.size!==e.size)throw Error(`M5 shipment registry differs from paid cargo in transit`);for(let[n,r]of e){let e=t.get(n);if(!e)throw Error(`M5 shipment registry missing `+n);if(!xi(r,e))throw Error(`M5 shipment changed paid terms for `+n)}}}function Ci(e,t){if(typeof e!=`string`||e.trim().length===0)throw Error(`Shipment `+t+` must be a nonempty ID`)}function wi(e,t,n=!1){if(!Number.isFinite(e)||e<0||n&&e===0)throw Error(`Shipment `+t+` must be finite and `+(n?`positive`:`nonnegative`))}function Ti(e,t){if(!Number.isSafeInteger(e)||e<0)throw Error(`Shipment `+t+` must be a nonnegative safe tick`)}function Ei(e,t,n){if(!t||typeof t!=`object`)throw Error(`Shipment `+n+` actor is missing`);switch(t.type){case`COHORT`:if(e.cohorts.has(t.cohortId))return;break;case`PRODUCTION_UNIT`:if(e.productionUnits.has(t.productionUnitId))return;break;case`STATE`:if(e.states.has(t.stateId))return;break;case`CLAN`:case`MONETARY_AUTHORITY`:throw Error(`Shipment `+n+` has no canonical goods inventory`);default:throw Error(`Shipment `+n+` uses an unknown actor kind`)}throw Error(`Shipment `+n+` references a missing actor`)}function Di(e,t,n,r){let i=e.regions.get(n).seed.key;if(t.type===`COHORT`&&e.cohorts.get(t.cohortId).seed.regionKey!==i)throw Error(`Shipment `+r+` region contradicts Cohort stock location`);if(t.type===`PRODUCTION_UNIT`&&e.productionUnits.get(t.productionUnitId).seed.regionKey!==i)throw Error(`Shipment `+r+` region contradicts ProductionUnit stock location`)}function Oi(e,t){if(!t||typeof t!=`object`)throw Error(`Shipment record is missing`);if(Ci(t.id,`id`),!t.id.startsWith(`sh:`)||t.id.slice(3).trim().length===0)throw Error(`Shipment id must carry the sh: prefix`);if(Ci(t.goodId,`goodId`),!Object.prototype.hasOwnProperty.call(e.definitionRegistry.goods,t.goodId))throw Error(`Shipment goodId references an unknown GoodDefinition`);if(!e.definitionRegistry.goods[t.goodId]?.tradable)throw Error(`Shipment goodId must reference a tradable GoodDefinition`);Ci(t.originRegionId,`originRegionId`),Ci(t.destinationRegionId,`destinationRegionId`),Ci(t.transportLinkId,`transportLinkId`),Ci(t.invoiceCurrencyId,`invoiceCurrencyId`),Ci(t.buyerPaymentCurrencyId,`buyerPaymentCurrencyId`),wi(t.quantity,`quantity`,!0);let n=e.simulationConfig.numeric.quantityEpsilon??1e-9;if(!Number.isFinite(n)||n<=0||t.quantity<=n)throw Error(`Shipment quantity must exceed canonical quantity epsilon`);if(wi(t.sellerNetUnitPrice,`sellerNetUnitPrice`),wi(t.buyerGoodsPaymentAmount,`buyerGoodsPaymentAmount`),wi(t.transportFeeAmount,`transportFeeAmount`),wi(t.tariffAmount,`tariffAmount`),wi(t.consumptionTaxAmount,`consumptionTaxAmount`),Ti(t.departureTick,`departureTick`),Ti(t.arrivalTick,`arrivalTick`),t.status!==`IN_TRANSIT`)throw Error(`Shipment registry retains only IN_TRANSIT stock`);if(t.originRegionId===t.destinationRegionId||!e.regions.has(t.originRegionId)||!e.regions.has(t.destinationRegionId))throw Error(`Shipment needs two existing distinct regions`);if(!e.currencies.has(t.invoiceCurrencyId)||!e.currencies.has(t.buyerPaymentCurrencyId))throw Error(`Shipment references a missing invoice/payment currency`);if(!Array.isArray(t.routeLinkIds)||t.routeLinkIds.length!==1||t.routeLinkIds[0]!==t.transportLinkId)throw Error(`Shipment core-v1 route must contain its one directed link`);let r=e.transportLinks.get(t.transportLinkId);if(!r||r.fromRegionId!==t.originRegionId||r.toRegionId!==t.destinationRegionId)throw Error(`Shipment route does not connect its dispatched regions`);let i=t.travelTicksAtDispatch??r.travelTicks;if(i===void 0||!Number.isSafeInteger(i)||i<0||!Number.isSafeInteger(t.departureTick+i)||t.arrivalTick!==t.departureTick+i)throw Error(`Shipment arrival tick contradicts its directed link`);if(Ei(e,t.seller,`seller`),Ei(e,t.buyer,`buyer`),Ei(e,t.beneficialOwner,`beneficialOwner`),Di(e,t.seller,t.originRegionId,`seller`),Di(e,t.buyer,t.destinationRegionId,`buyer`),R(t.seller)===R(t.buyer))throw Error(`Shipment seller and buyer must be distinct goods owners`);if(R(t.beneficialOwner)!==R(t.buyer))throw Error(`Shipment core-v1 beneficial owner must be its paid buyer`);if(t.buyer.type===`PRODUCTION_UNIT`?![`INPUT`,`OUTPUT`,`INVESTMENT`].includes(t.destinationInventoryBucket):t.destinationInventoryBucket!==`GENERAL`)throw Error(`Shipment destination inventory bucket contradicts buyer ownership`);if(t.invoiceCurrencyId===t.buyerPaymentCurrencyId){if(t.fxSettlementId!==void 0)throw Error(`Shipment same-currency payment must not record FX`)}else if(Ci(t.fxSettlementId,`fxSettlementId`),!t.fxSettlementId.startsWith(`fxs:`)||t.fxSettlementId.slice(4).trim().length===0)throw Error(`Shipment FX settlement id must carry fxs: prefix`)}function ki(e){if(!(e.shipments instanceof Map))throw Error(`Canonical shipment registry is missing`);let t=new Set;for(let[n,r]of e.shipments){if(n!==r.id)throw Error(`Shipment registry key differs from persistent id`);if(Oi(e,r),r.fxSettlementId!==void 0){if(t.has(r.fxSettlementId))throw Error(`Shipment registry reuses an FX settlement ID`);t.add(r.fxSettlementId)}}}function Ai(e,t){return e<t?-1:+(e>t)}function ji(e,t,n){let r=e.get(t)??{sum:0,correction:0},i=r.sum+n,a=Math.abs(r.sum)>=Math.abs(n)?r.sum-i+n:n-i+r.sum,o=r.correction+a;if(!Number.isFinite(i)||!Number.isFinite(o))throw Error(`Phase-7 intake Phase-4 allocation total lost precision`);e.set(t,{sum:i,correction:o})}function Mi(e,t,n,r){if(t===void 0)return e;let i=e-t.sum,a=i-t.correction;if(!Number.isFinite(i)||!Number.isFinite(a)||a<0||a>e)throw Error(`Phase-7 intake `+r+` exceeds committed envelope`);if(t.sum===0&&t.correction===0)return e;if(a===e||t.sum!==0&&i===e||t.correction!==0&&a===i&&Math.abs(t.correction)>n||Math.abs(e-i-t.sum)>n||Math.abs(i-a-t.correction)>n)throw Error(`Phase-7 intake `+r+` lost observable debit precision`);return a}function Ni(e,t,n){if(t===void 0||t===0n)return e;let r=z(e)-t;if(r<0n)throw Error(`Phase-7 intake remaining buyer spend exceeds committed envelope`);let i=Math.max(0,r.toString(2).length-53),a=Number(r>>BigInt(i))*2**(i-1074);if(r-z(a)>z(n))throw Error(`Phase-7 intake remaining buyer spend lost observable debit precision`);return a}function Pi(e,t){let n=e.regions.get(t.regionId);if(!n)throw Error(`Phase-7 intake intent references unknown Region`);if(t.actor.type===`PRODUCTION_UNIT`){let r=e.productionUnits.get(t.actor.productionUnitId);if(!r||r.seed.regionKey!==n.seed.key)throw Error(`Phase-7 intake ProductionUnit ownership/Region mismatch`)}else if(t.actor.type===`COHORT`){let r=e.cohorts.get(t.actor.cohortId);if(!r||r.seed.regionKey!==n.seed.key)throw Error(`Phase-7 intake Cohort ownership/Region mismatch`)}else if(t.actor.type===`STATE`&&!e.states.has(t.actor.stateId))throw Error(`Phase-7 intake missing State actor`)}function Fi(e,t,n){let r=n.get(t.buyerIntentId),i=n.get(t.sellerIntentId),a=e.regions.get(t.regionId),o=e.markets.get(t.marketId);if(t.pass!==`PRE_PRODUCTION`||!r||!i||r.side!==`BUY`||r.purpose!==`INPUT`||i.side!==`SELL`||!a||!o||o.seed.regionKey!==a.seed.key||r.regionId!==a.regionId||i.regionId!==a.regionId||r.goodId!==t.goodId||i.goodId!==t.goodId||R(r.actor)!==R(t.buyer)||R(i.actor)!==R(t.seller)||(r.inventoryBucket??`GENERAL`)!==t.buyerInventoryBucket||(i.inventoryBucket??`GENERAL`)!==t.sellerInventoryBucket||t.marketCurrencyId!==a.settlementCurrencyId)throw Error(`Phase-7 intake Phase-4 allocation lacks matching original owner/market evidence`);if(!Number.isFinite(t.quantity)||t.quantity<=0||!Number.isFinite(t.buyerGrossUnitPrice)||t.buyerGrossUnitPrice<0)throw Error(`Phase-7 intake Phase-4 allocation has invalid quantity or gross price`)}function Ii(e,t,n=7){if(t.phase!==n||!Number.isSafeInteger(t.tick)||t.tick<0||!Array.isArray(t.productionMarketIntents)||!Array.isArray(t.householdMarketIntents)||!Array.isArray(t.phase4MarketAllocations))throw Error(`Phase-${n} intake requires complete same-tick Phase-2/4/5 evidence at Phase ${n}`);let r=e.simulationConfig.numeric.quantityEpsilon,i=e.simulationConfig.numeric.moneyEpsilon;if(r===void 0||i===void 0||!Number.isFinite(r)||r<0||!Number.isFinite(i)||i<0)throw Error(`Phase-7 intake requires finite nonnegative numeric tolerances`);let a=new Map,o=[...t.productionMarketIntents,...t.householdMarketIntents].sort((e,t)=>Ai(e.id,t.id));for(let t of o){if(ve(t),Pi(e,t),a.has(t.id))throw Error(`Phase-7 intake duplicate Phase-2/5 MarketIntent ID`);a.set(t.id,t)}let s=new Map,c=new Map,l=new Set,u=[...t.phase4MarketAllocations].sort((e,t)=>Ai(e.id,t.id));for(let t of u){if(l.has(t.id))throw Error(`Phase-7 intake duplicate realized Phase-4 allocation ID`);l.add(t.id),Fi(e,t,a);let n=t.quantity*t.buyerGrossUnitPrice;if(!Number.isFinite(n)||t.buyerGrossUnitPrice>0&&n===0)throw Error(`Phase-7 intake Phase-4 gross spend is not representable`);ji(s,t.sellerIntentId,t.quantity),ji(s,t.buyerIntentId,t.quantity),c.set(t.buyerIntentId,(c.get(t.buyerIntentId)??0n)+z(n))}let d=[],f=[];for(let e of o){let t=Mi(e.desiredQuantity,s.get(e.id),r,`remaining quantity`);if(t<=r){if(e.side===`BUY`&&(c.get(e.id)??0n)>z(e.maxSpend))throw Error(`Phase-7 intake remaining buyer spend exceeds committed envelope`)}else if(e.side===`BUY`){let n=Ni(e.maxSpend,c.get(e.id),i);if(n<=i)continue;d.push({intent:e,residualQuantity:t,remainingBuyerSpend:n}),f.push({...e,desiredQuantity:t,maxSpend:n})}else d.push({intent:e,residualQuantity:t}),f.push({...e,desiredQuantity:t})}return{residualIntents:d,phase8MainIntents:f}}function Li(e){let t=new Map;for(let n of e.regions.values()){let r=[...e.markets.values()].filter(e=>e.seed.regionKey===n.seed.key);if(r.length>1)throw Error(`Phase-6 canonical intake requires one LocalMarket per Region`);r.length===1&&t.set(String(n.regionId),r[0].marketId)}return t}function Ri(e){return Yt({priceConfig:e,getFixtureIntents:(e,t)=>{let n=Ii(e,t,6).phase8MainIntents,r=Li(e);for(let t of n){let n=r.get(String(t.regionId)),i=n===void 0?void 0:e.markets.get(n);if(!i)throw Error(`Phase-6 canonical intake requires a persisted market for each intent Region`);let a=i.priceByGood.get(t.goodId);if(a===void 0||!Number.isFinite(a)||a<=0)throw Error(`Phase-6 canonical intake requires a finite positive prior-close net price`)}return[...n]},getFixtureMarketIds:Li})}var U=Object.freeze({coefficient:0n,exponent:0}),zi=(1n<<52n)-1n,Bi=2047n,Vi=Object.freeze({coefficient:(1n<<53n)-1n,exponent:971}),Hi=2048,Ui=4096;function Wi(e,t){if(!Number.isSafeInteger(t))throw Error(`exact stock exponent must be a safe integer`);if(e===0n)return U;let n=e,r=t;for(;(n&1n)==0n;)n>>=1n,r++;if(!Number.isSafeInteger(r))throw Error(`exact stock normalized exponent exceeds safe integer range`);return Object.freeze({coefficient:n,exponent:r})}function Gi(e){if(typeof e!=`object`||!e||typeof e.coefficient!=`bigint`||!Number.isSafeInteger(e.exponent)||e.exponent<-1074||e.exponent>Hi||e.coefficient!==0n&&e.coefficient.toString(2).length>Ui||e.coefficient===0n&&e.exponent!==0||e.coefficient!==0n&&(e.coefficient&1n)==0n)throw Error(`exact stock amount must be a normalized BigInt dyad`)}function W(e){if(typeof e!=`number`||!Number.isFinite(e))throw Error(`exact stock input must be a finite number`);if(e===0)return U;let t=new DataView(new ArrayBuffer(8));t.setFloat64(0,e,!1);let n=t.getBigUint64(0,!1),r=(n&1n<<63n)!=0n,i=Number(n>>52n&Bi),a=n&zi,o=i===0?a:1n<<52n|a;return Wi(r?-o:o,i===0?-1074:i-1075)}function Ki(e,t){Gi(e),Gi(t);let n=Math.min(e.exponent,t.exponent),r=BigInt(e.exponent-n),i=BigInt(t.exponent-n);return Wi((e.coefficient<<r)+(t.coefficient<<i),n)}function qi(e){return Gi(e),e.coefficient===0n?U:Object.freeze({coefficient:-e.coefficient,exponent:e.exponent})}function G(e,t){return Ki(e,qi(t))}function K(e,t){Gi(e),Gi(t);let n=Math.min(e.exponent,t.exponent),r=e.coefficient<<BigInt(e.exponent-n),i=t.coefficient<<BigInt(t.exponent-n);return r<i?-1:+(r>i)}function Ji(e){Gi(e);let t=e.coefficient<0n?qi(e):e;if(t.exponent<-1074||K(t,Vi)>0)throw Error(`exact stock amount is outside the finite binary64 storage range`)}function Yi(e){if(Ji(e),e.coefficient===0n)return 0;let t=e.coefficient<0n,n=t?-e.coefficient:e.coefficient,r=n.toString(2).length,i=n,a=e.exponent;if(r>53){let e=BigInt(r-53),t=n&(1n<<e)-1n;i=n>>e;let o=1n<<e-1n;(t>o||t===o&&(i&1n)==1n)&&i++,a+=Number(e),i===1n<<53n&&(i>>=1n,a++)}let o=Number(i)*2**a;if(!Number.isFinite(o))throw Error(`exact stock projection unexpectedly overflowed`);return t?-o:o}function Xi(e,t){if(!Number.isFinite(e)||e<0)throw Error(`${t} must be non-negative and finite`)}function Zi(e,t){let{baseCapacity:n,condition:r}=e.seed;if(Xi(n,`TransportLink.baseCapacity`),!Number.isFinite(r)||r<0||r>1)throw Error(`TransportLink.condition must be finite in [0,1]`);Xi(t,`externalInfrastructureCapacityFactor`);let i=Math.max(0,n*Math.min(1,Math.max(0,r))*t);return Xi(i,`effectiveTransportLinkCapacity`),i}function Qi(e,t,n){let r=t.trade.transportConditionMinimum,i=t.numeric.quantityEpsilon;if(r===void 0||!Number.isFinite(r)||r<0||r>1)throw Error(`resolved TradeConfig.transportConditionMinimum must be finite in [0,1]`);if(i===void 0||!Number.isFinite(i)||i<0)throw Error(`NumericConfig.quantityEpsilon must be non-negative and finite`);let a=Zi(e,n);return e.seed.condition>=r&&a>i}function $i(e,t){if(Xi(e,`cargo quantity`),!Number.isFinite(t)||t<=0)throw Error(`cargoWeightPerUnit must be positive and finite`);let n=e*t;return Xi(n,`cargo capacity use`),n}function ea(e,t){if(!Number.isFinite(e)||e<0)throw Error(`${t} must be non-negative and finite`)}function ta(e,t){if(!Number.isFinite(e)||e<=0)throw Error(`${t} must be positive and finite`)}function na(e,t){return e<t?-1:+(e>t)}function ra(e,t){return na(e.originRegionId,t.originRegionId)||na(e.destinationRegionId,t.destinationRegionId)||na(e.goodId,t.goodId)||na(e.linkId,t.linkId)||na(e.tradePlanId,t.tradePlanId)}function ia(e,t){let n=[...e].sort((e,t)=>t.score-e.score||ra(e,t)),r=[];for(let e=0;e<n.length;){let i=e+1;for(;i<n.length&&n[e].score-n[i].score<=t;)i++;r.push(...n.slice(e,i).sort(ra)),e=i}return r}function aa(e,t,n,r,i,a,o){if(!r||!i)throw Error(`Phase-7 candidate selection requires explicit route factors and Phase-1 eligibility`);if(ea(a.tradeProfitWeight,`tradeProfitWeight`),ea(a.shortageWeight,`shortageWeight`),ea(a.maximumShortagePremiumShare,`maximumShortagePremiumShare`),!Number.isFinite(a.minimumTradeScore))throw Error(`minimumTradeScore must be finite`);let s=t.numeric.quantityEpsilon,c=t.numeric.moneyEpsilon,l=t.numeric.rateEpsilon,u=t.trade.shipmentMinimumQuantity;if(s===void 0||c===void 0||l===void 0||u===void 0)throw Error(`Phase-7 requires resolved numeric and shipment minimum config`);ea(s,`quantityEpsilon`),ta(c,`moneyEpsilon`),ta(l,`rateEpsilon`),ta(u,`shipmentMinimumQuantity`);let d=new Set,f=new Set,p=n.map(n=>{if(typeof n.planId!=`string`||!n.planId.trim()||d.has(n.planId))throw Error(`Phase-7 candidate planId must be unique and nonempty`);if(d.add(n.planId),typeof n.goodId!=`string`||!n.goodId)throw Error(`Phase-7 candidate requires a GoodId`);let i=JSON.stringify([n.linkId,n.goodId]);if(f.has(i))throw Error(`duplicate aggregate Phase-7 candidate for directed link and good`);if(f.add(i),typeof n.authorizedAtPhase1!=`boolean`)throw Error(`Phase-7 requires a frozen Phase-1 authorization decision`);for(let e of[`exportableQuantity`,`residualImportDemandQuantity`,`buyerRemainingBudgetDest`,`destinationReferenceGrossUnitPrice`,`landedGrossUnitCostDest`,`sourceSellerNetUnitPrice`,`destinationReferenceNetUnitPrice`,`estimatedTransportUnitCostDest`,`estimatedTariffRate`,`shortageRateDestination`])ea(n[e],e);if(ta(n.cargoWeightPerUnit,`cargoWeightPerUnit`),ta(n.estimatedFxInputPerSourceCurrency,`estimatedFxInputPerSourceCurrency`),n.estimatedTariffRate>1||n.shortageRateDestination>1)throw Error(`tariff and shortage rates must be within [0,1]`);n.legalQuantityCap!==void 0&&ea(n.legalQuantityCap,`legalQuantityCap`),n.fxFeasibleQuantity!==void 0&&ea(n.fxFeasibleQuantity,`fxFeasibleQuantity`);let s=e.transportLinks.get(n.linkId);if(!s||s.fromRegionId!==n.originRegionId||s.toRegionId!==n.destinationRegionId)throw Error(`Phase-7 candidate references an unknown/mismatched directed link`);let l=e.regions.get(n.originRegionId),u=e.regions.get(n.destinationRegionId);if(!l||!u)throw Error(`Phase-7 candidate references an unknown region`);if(!r.has(n.linkId))throw Error(`Phase-7 candidate missing explicit infrastructure factor`);let p=r.get(n.linkId),m=Zi(s,p),h=Qi(s,t,p),g=l.settlementCurrencyId===u.settlementCurrencyId;if(!g&&n.fxFeasibleQuantity===void 0)throw Error(`cross-currency trade requires an explicit FX feasible quantity bound`);if(g&&n.fxFeasibleQuantity!==void 0)throw Error(`same-currency candidate must not consume an FX capacity quote`);if(g&&n.estimatedFxInputPerSourceCurrency!==1)throw Error(`same-currency candidate FX conversion factor must equal 1`);let _=(n.destinationReferenceGrossUnitPrice-n.landedGrossUnitCostDest)/Math.max(n.destinationReferenceGrossUnitPrice,c),v=a.tradeProfitWeight*_+a.shortageWeight*n.shortageRateDestination;if(!Number.isFinite(v))throw Error(`Phase-7 candidate score is not finite`);let y=n.landedGrossUnitCostDest>0?n.buyerRemainingBudgetDest/n.landedGrossUnitCostDest:1/0,b=Math.min(n.exportableQuantity,n.residualImportDemandQuantity,m/n.cargoWeightPerUnit,y,n.legalQuantityCap??1/0,o?1/0:n.fxFeasibleQuantity??1/0);if(!Number.isFinite(b)||b<0)throw Error(`Phase-7 own-bound quantity is not finite`);return{request:n,origin:l,destination:u,score:v,maximumOwnQuantity:b,physical:h,withinPremium:n.landedGrossUnitCostDest<=n.destinationReferenceGrossUnitPrice||n.destinationReferenceGrossUnitPrice>0&&n.landedGrossUnitCostDest/n.destinationReferenceGrossUnitPrice<=1+a.maximumShortagePremiumShare}}),m=[];for(let{request:e,origin:t,destination:n,score:r,maximumOwnQuantity:o,physical:c,withinPremium:l}of p)!e.authorizedAtPhase1||!i.has(e.linkId)||!c||r<=a.minimumTradeScore||!l||o<=s||o<u||m.push({tradePlanId:e.planId,linkId:e.linkId,originRegionId:e.originRegionId,destinationRegionId:e.destinationRegionId,goodId:e.goodId,sourceCurrencyId:t.settlementCurrencyId,destinationCurrencyId:n.settlementCurrencyId,sourceSellerNetUnitPrice:e.sourceSellerNetUnitPrice,destinationReferenceNetUnitPrice:e.destinationReferenceNetUnitPrice,estimatedTransportUnitCostDest:e.estimatedTransportUnitCostDest,estimatedTariffRate:e.estimatedTariffRate,estimatedFxInputPerSourceCurrency:e.estimatedFxInputPerSourceCurrency,shortageRateDestination:e.shortageRateDestination,score:r,maximumOwnQuantity:o});return ia(m,l)}function oa(e,t,n,r,i,a){return aa(e,t,n,r,i,a,!1)}function sa(e,t,n,r,i,a){return aa(e,t,n,r,i,a,!0).map(({maximumOwnQuantity:e,...t})=>Object.freeze({...t,desiredOwnQuantity:e}))}function ca(e,t){return e<t?-1:+(e>t)}function la(e,t){if(!Number.isFinite(e)||e<0)throw Error(t+` must be finite and non-negative`)}function ua(e,t,n){if(!e.has(t))throw Error(`missing explicit `+n+` for `+t);let r=e.get(t);return la(r,n),r}function da(e,t,n,r){if(la(e,r+` balance`),la(t,r+` use`),t>e)throw Error(r+` overdraw`);if(t===0)return e;let i=e-t;if(!Number.isFinite(i)||i<0||i===e||Math.abs(e-i-t)>n)throw Error(r+` lost numeric precision`);return i}function fa(e,t,n){let r=0;for(let i of[...t.keys()].sort(ca)){if(!e.has(i))throw Error(n+` introduced an unknown owner`);let a=e.get(i)-t.get(i);la(a,n+` observed debit`),r+=a}if(!Number.isFinite(r))throw Error(n+` observed debit total not finite`);return r}function pa(e,t,n){let r=U;for(let[i,a]of t){let t=e.get(i);if(t===void 0)throw Error(n+` introduced an unknown owner`);if(la(t,n+` opening`),la(a,n+` closing`),a>t)throw Error(n+` observed debit must be non-negative`);r=Ki(r,G(W(t),W(a)))}return r}function ma(e,t,n){let r=G(e,t),i=W(n);return K(r,i)>0||K(r,qi(i))<0}function ha(e,t,n,r,i){for(let a of new Set([...t.keys(),...n.keys()])){let o=n.get(a)??U,s=W(ua(e,a,i)),c=W(ua(t,a,i));if(K(o,s)>0)throw Error(`Phase-7 concrete `+i+` exceeds exact opening budget`);if(ma(G(s,c),o,r))throw Error(`Phase-7 concrete `+i+` cannot reconcile owner residual`)}}var ga=class extends Error{tradePlanId;intentId;budgetKind;constructor(e,t,n){super(`Phase-7 concrete `+n+` exceeds exact opening budget`),this.name=`Phase7ConcreteIntentBudgetError`,this.tradePlanId=e,this.intentId=t,this.budgetKind=n}};function _a(e,t,n,r,i,a){let o=e.get(r);if(o===void 0||!Number.isFinite(o)||o<0)throw Error(`Phase-7 concrete `+a+` missing opening authority`);let s=Ki(t.get(r)??U,W(i));if(K(s,W(o))>0)throw new ga(n,r,a);t.set(r,s)}function va(e,t,n,r,i){let a=W(r),o=qi(a);for(let r of new Set([...t.keys(),...n.keys()])){let s=n.get(r)??U,c=e.get(r),l=t.get(r);if(c===void 0||l===void 0||!Number.isFinite(c)||!Number.isFinite(l))throw Error(`Phase-7 cumulative observable `+i+` debits cannot reconcile allocations`);if(K(s,W(c))>0)throw Error(`Phase-7 concrete `+i+` exceeds exact opening budget`);let u=G(G(W(c),W(l)),s);if(K(u,a)>0||K(u,o)<0)throw Error(`Phase-7 cumulative observable `+i+` debits cannot reconcile allocations`)}}function ya(e){return e.inventoryBucket??`GENERAL`}function ba(e){return JSON.stringify([R(e.actor),e.goodId,ya(e)])}function xa(e,t){return JSON.stringify([R(e),t])}function Sa(e){return[...e].sort((e,t)=>ca(R(e.intent.actor),R(t.intent.actor))||ca(e.intent.id,t.intent.id))}function Ca(e){let t=e.intent;return JSON.stringify([R(t.actor),t.id,t.regionId,t.goodId,t.side,t.purpose,t.desiredQuantity,t.maxSpend??null,t.minimumReserveQuantity??null,t.sourcePlanId,ya(t),e.residualQuantity,e.remainingBuyerSpend??null])}function wa(e,t,n){let r=[],i=0,a=0,o=t[0]?.fill??0,s=n[0]?.fill??0;for(;i<t.length&&a<n.length;){if(o===0){i++,o=t[i]?.fill??0;continue}if(s===0){a++,s=n[a]?.fill??0;continue}let c=Math.min(o,s);if(!Number.isFinite(c)||c<=0)throw Error(`Phase-7 invalid matched lot`);let l=t[i].evidence.intent,u=n[a].evidence.intent;r.push({tradePlanId:e,sellerIntentId:l.id,buyerIntentId:u.id,seller:l.actor,buyer:u.actor,sellerInventoryBucket:ya(l),buyerInventoryBucket:ya(u),quantity:c}),o-=c,s-=c}return r}function Ta(e,t,n,r,i,a,o,s,c,l,u,d){let f=(e,t,n,r,i,a,o)=>{let s=Ki(t.get(n)??U,W(r));if(K(s,W(ua(e,n,o)))>0)throw new ga(i.tradePlanId,a,o);t.set(n,s)};for(let p of e){let e=p.quantity*t;if(!Number.isFinite(e)||t>0&&e===0)throw Error(`Phase-7 concrete buyer payment lost numeric precision`);f(l.sellerExportableByEndpoint,u,JSON.stringify([R(p.seller),c.goodId,p.sellerInventoryBucket]),p.quantity,p,p.sellerIntentId,`seller endpoint`),f(l.buyerCashByActorCurrency,d,xa(p.buyer,c.destinationCurrencyId),e,p,p.buyerIntentId,`buyer wallet`),_a(n,a,p.tradePlanId,p.sellerIntentId,p.quantity,`seller intent`),_a(r,o,p.tradePlanId,p.buyerIntentId,p.quantity,`buyer intent`),_a(i,s,p.tradePlanId,p.buyerIntentId,e,`buyer intent spend`)}}function Ea(e,t,n){let r=e.reduce((e,t)=>e+t.cap,0);if(!Number.isFinite(r)||t>r)throw Error(`Phase-7 actor residual cannot cover aggregate reservation`);let i=e.map(e=>({...e,fill:t===r?e.cap:Math.min(e.cap,t*(e.cap/r))})),a=t-i.reduce((e,t)=>e+t.fill,0);if(!Number.isFinite(a))throw Error(`Phase-7 actor fill sum not finite`);for(let e of i){if(a===0)break;let t=a>0?Math.min(a,Math.max(0,e.cap-e.fill)):Math.max(a,-e.fill),n=e.fill+t;if(t!==0&&n===e.fill)throw Error(`Phase-7 actor share lost numeric precision`);e.fill=n,a-=t}if(Math.abs(a)>n)throw Error(`Phase-7 actor share cannot reconcile requested quantity`);return i}function Da(e,t,n,r){let i=new Map;for(let n of e){let e=t(n.evidence),r=i.get(e)??[];r.push(n),i.set(e,r)}let a=new Map;for(let[e,t]of i){let i=n(e);if(Number.isNaN(i)||i<0)throw Error(`Phase-7 shared actor capacity invalid`);let o=t.reduce((e,t)=>e+t.cap,0);if(!Number.isFinite(o))throw Error(`Phase-7 shared actor intent capacity not finite`);for(let e of Ea(t,Math.min(o,i),r))a.set(e.evidence.intent.id,e.fill)}return e.map(e=>({...e,cap:a.get(e.evidence.intent.id)}))}function Oa(e,t,n,r,i,a,o,s){if(!Number.isFinite(n)||n<=0||!Number.isFinite(r)||r<0||!Number.isFinite(i)||i<0)throw Error(`Phase-7 actor matcher requires resolved numeric epsilons`);let c=new Map(t.sellerExportableByEndpoint),l=new Map(t.buyerCashByActorCurrency);for(let[e,t]of[...c,...l])la(t,e);let u=new Map,d=new Map,f=new Map,p=new Map,m=new Map,h=(e,t,n)=>{if(ve(e.intent),la(e.residualQuantity,`Phase-7 actor residual`),e.intent.side!==t||e.intent.goodId!==n.goodId||e.intent.regionId!==(t===`SELL`?n.originRegionId:n.destinationRegionId)||e.residualQuantity>e.intent.desiredQuantity)throw Error(`Phase-7 actor intent side, region, good or residual mismatch`);let r=Ca(e),i=p.get(e.intent.id);if(i!==void 0&&i!==r)throw Error(`Phase-7 intent ID reused with conflicting ownership or quantities`);p.set(e.intent.id,r);let a=t===`SELL`?u:d;if(a.has(e.intent.id)||a.set(e.intent.id,e.residualQuantity),t===`BUY`){if(e.remainingBuyerSpend===void 0)throw Error(`Phase-7 BUY intent missing verified remaining spend`);if(la(e.remainingBuyerSpend,`Phase-7 BUY remaining spend`),e.remainingBuyerSpend>e.intent.maxSpend)throw Error(`Phase-7 BUY remaining spend exceeds original commitment`);f.has(e.intent.id)||f.set(e.intent.id,e.remainingBuyerSpend)}};for(let t of e){let e=t.candidate,n=t.reservation;if(typeof e.tradePlanId!=`string`||!e.tradePlanId||m.has(e.tradePlanId)||!Number.isFinite(e.score))throw Error(`Phase-7 actor matcher requires unique plan IDs and finite scores`);if(la(n.allocatedQuantity,`Phase-7 reserved quantity`),la(n.buyerCashReservedDest,`Phase-7 reserved buyer cash`),la(e.maximumOwnQuantity,`Phase-7 candidate own bound`),la(t.landedGrossUnitCostDest,`Phase-7 landed quote`),n.tradePlanId!==e.tradePlanId||n.linkId!==e.linkId||n.goodId!==e.goodId||n.allocatedQuantity>e.maximumOwnQuantity||n.refusal!==null&&n.allocatedQuantity!==0)throw Error(`Phase-7 actor request does not match accepted aggregate reservation`);let r=n.allocatedQuantity*t.landedGrossUnitCostDest;if(!Number.isFinite(r)||n.allocatedQuantity===0&&n.buyerCashReservedDest!==0||n.allocatedQuantity>0&&t.landedGrossUnitCostDest>0&&r===0||Math.abs(r-n.buyerCashReservedDest)>i)throw Error(`Phase-7 actor buyer cash does not match accepted aggregate reservation`);let a=new Set;for(let n of t.sellers){if(a.has(n.intent.id))throw Error(`duplicate Phase-7 actor intent in plan`);a.add(n.intent.id),h(n,`SELL`,e),ua(c,ba(n.intent),`seller endpoint`)}for(let n of t.buyers){if(a.has(n.intent.id))throw Error(`duplicate Phase-7 actor intent in plan`);a.add(n.intent.id),h(n,`BUY`,e),ua(l,xa(n.intent.actor,e.destinationCurrencyId),`buyer actor cash`)}m.set(e.tradePlanId,t)}let g=new Map(u),_=new Map(d),v=new Map(f),y=new Map,b=new Map,x=new Map,S=new Map,C=new Map,w=[],T=ia(e.map(e=>e.candidate),n),E=e=>{s?.requested.has(e)&&s.snapshots.set(e,{lots:Object.freeze(w.map(e=>Object.freeze({...e}))),remainingSellerByIntent:new Map(u),remainingBuyerByIntent:new Map(d),remainingSellerByEndpoint:new Map(c),remainingBuyerCashByActorCurrency:new Map(l),remainingBuyerSpendByIntent:new Map(f)})};s!==void 0&&s.order.push(...T.map(e=>e.tradePlanId));let D=0,O=0,k=U,A=U;for(let[e,n]of T.entries()){E(e);let s=m.get(n.tradePlanId),p=s.reservation.allocatedQuantity,h=o===void 0?p:o.resolveRegionalCeiling(n.tradePlanId,p);if(la(h,`Phase-7 feedback regional ceiling`),h>p)throw Error(`Phase-7 feedback regional ceiling exceeds original bound`);if(h===0){o?.recordMatchedQuantity(n.tradePlanId,0);continue}let T=s.landedGrossUnitCostDest,j=Da(Sa(s.sellers).map(e=>({evidence:e,cap:u.get(e.intent.id)})),e=>ba(e.intent),e=>c.get(e),r),M=Da(Sa(s.buyers).map(e=>{let t=Math.min(d.get(e.intent.id),T>0?f.get(e.intent.id)/T:1/0);if(!Number.isFinite(t)||t<0)throw Error(`Phase-7 buyer quantity bound invalid`);return{evidence:e,cap:t}}),e=>xa(e.intent.actor,n.destinationCurrencyId),e=>T>0?l.get(e)/T:1/0,r),N=h,P=s.reservation.buyerCashReservedDest,F,I;if(a!==void 0){let e=j.reduce((e,t)=>e+t.cap,0),i=M.reduce((e,t)=>e+t.cap,0);if(!Number.isFinite(e)||!Number.isFinite(i))throw Error(`Phase-7 preview actor capacity not finite`);N=Math.min(N,e,i);for(let e=0;e<8&&!(N<=r||N<a);e++){let i=Ea(j,N,r),o=new Map,s=new Map,p=!0;for(let e of i){let t=e.evidence.intent.id,n=ba(e.evidence.intent),r=c.get(n),i=o.get(n)??r,a=(s.get(n)??0)+e.fill;if(e.fill>u.get(t)||e.fill>i||a>r){p=!1;break}o.set(n,i-e.fill),s.set(n,a)}if(!p){N*=1-2**-52;continue}let m=Ea(M,N,r),h=new Map,w=new Map;for(let e of m){let t=e.evidence.intent.id,r=xa(e.evidence.intent.actor,n.destinationCurrencyId),i=e.fill*T;if(!Number.isFinite(i)||e.fill>0&&T>0&&i===0)throw Error(`Phase-7 preview buyer cash lost numeric precision`);let a=l.get(r),o=h.get(r)??a,s=(w.get(r)??0)+i;if(e.fill>d.get(t)||i>f.get(t)||i>o||s>a){p=!1;break}h.set(r,o-i),w.set(r,s)}if(p){try{Ta(wa(n.tradePlanId,i,m),T,g,_,v,new Map(y),new Map(b),new Map(x),n,t,new Map(S),new Map(C))}catch(t){if(!(t instanceof ga)||(N*=1-2**-52,N<=r||N<a||e===7))throw t;continue}F=i,I=m;break}N*=1-2**-52}if(N<=r||N<a){o?.recordMatchedQuantity(n.tradePlanId,0);continue}if(!F||!I)throw Error(`Phase-7 preview cannot safely round actor debits`);if(P=N*T,!Number.isFinite(P)||T>0&&P===0)throw Error(`Phase-7 preview buyer cash lost numeric precision`)}F??=Ea(j,N,r),I??=Ea(M,N,r);let L=new Map,ee=new Map,te=new Map,ne=new Map,re=new Map,ie=0;for(let e of F){let t=e.evidence.intent.id,n=ba(e.evidence.intent);te.set(t,da(te.get(t)??u.get(t),e.fill,r,`seller intent`)),L.set(n,da(L.get(n)??c.get(n),e.fill,r,`seller physical endpoint`))}for(let e of I){let t=e.evidence.intent.id,a=xa(e.evidence.intent.actor,n.destinationCurrencyId),o=e.fill*T;if(!Number.isFinite(o)||e.fill>0&&T>0&&o===0)throw Error(`Phase-7 buyer payment lost numeric precision`);ne.set(t,da(ne.get(t)??d.get(t),e.fill,r,`buyer intent`)),re.set(t,da(re.get(t)??f.get(t),o,i,`buyer intent spend`)),ee.set(a,da(ee.get(a)??l.get(a),o,i,`buyer actor cash`)),ie+=o}if(!Number.isFinite(ie)||Math.abs(ie-P)>i)throw Error(`Phase-7 actor payments cannot reconcile accepted buyer cash reservation`);if(Math.abs(fa(c,L,`seller endpoint`)-N)>r||Math.abs(fa(l,ee,`buyer wallet`)-P)>i)throw Error(`Phase-7 observable actor debits cannot reconcile aggregate reservation`);let R=wa(n.tradePlanId,F,I);Ta(R,T,g,_,v,y,b,x,n,t,S,C);let ae=R.reduce((e,t)=>e+t.quantity,0);if(!Number.isFinite(ae)||Math.abs(ae-N)>r)throw Error(`Phase-7 concrete lots cannot reconcile accepted reservation`);w.push(...R);for(let[e,t]of te)u.set(e,t);for(let[e,t]of ne)d.set(e,t);for(let[e,t]of re)f.set(e,t);for(let[e,t]of L)c.set(e,t);for(let[e,t]of ee)l.set(e,t);D+=N,O+=P,k=Ki(k,W(N)),A=Ki(A,W(P)),o?.recordMatchedQuantity(n.tradePlanId,N)}if(!Number.isFinite(D)||!Number.isFinite(O)||ma(pa(t.sellerExportableByEndpoint,c,`seller endpoint`),k,r)||ma(pa(t.buyerCashByActorCurrency,l,`buyer wallet`),A,i))throw Error(`Phase-7 cumulative observable actor debits cannot reconcile reservations`);return va(g,u,y,r,`seller intent`),va(_,d,b,r,`buyer intent`),va(v,f,x,i,`buyer intent spend`),ha(t.sellerExportableByEndpoint,c,S,r,`seller endpoint`),ha(t.buyerCashByActorCurrency,l,C,i,`buyer wallet`),E(T.length),{lots:w,remainingSellerByIntent:u,remainingBuyerByIntent:d,remainingSellerByEndpoint:c,remainingBuyerCashByActorCurrency:l,remainingBuyerSpendByIntent:f}}function ka(e,t,n,r,i){return Oa(e,t,n,r,i)}function Aa(e,t,n,r,i,a){let o=new Set(a);for(let t of o)if(!Number.isSafeInteger(t)||t<0||t>e.length)throw Error(`Phase-7 invalid actual actor prefix length`);let s=new Map,c=[];return{result:Oa(e,t,n,r,i,void 0,void 0,{requested:o,snapshots:s,order:c}),actualPlanOrder:Object.freeze(c),prefixes:s}}function ja(e,t,n,r,i,a,o){if(!Number.isFinite(a)||a<=0)throw Error(`Phase-7 preview requires positive finite minimum shipment`);let s=Oa(e.map(({desiredRegionalQuantity:e,...t})=>({...t,reservation:{tradePlanId:t.candidate.tradePlanId,linkId:t.candidate.linkId,goodId:t.candidate.goodId,allocatedQuantity:e,buyerCashReservedDest:e*t.landedGrossUnitCostDest,cargoWeightReserved:0,fxPoolOutputReservedSource:0,refusal:null}})),t,n,r,i,a,o),c=new Map(e.map(e=>[e.candidate.tradePlanId,e.candidate]));return Object.freeze(s.lots.flatMap(e=>{let t=c.get(e.tradePlanId);return t.sourceCurrencyId===t.destinationCurrencyId?[]:[Object.freeze({tradePlanId:e.tradePlanId,sellerIntentId:e.sellerIntentId,buyerIntentId:e.buyerIntentId,sourceCurrencyId:t.sourceCurrencyId,destinationCurrencyId:t.destinationCurrencyId,desiredQuantity:e.quantity})]}))}function Ma(e,t){return JSON.stringify([e,t])}function Na(e,t){return JSON.stringify([e,t])}function Pa(e,t){return JSON.stringify([e,t])}function Fa(e,t){return e<t?-1:+(e>t)}function Ia(e,t){if(!Number.isFinite(e)||e<0)throw Error(t+` must be non-negative and finite`)}function La(e,t){if(!Number.isFinite(e)||e<=0)throw Error(t+` must be positive and finite`)}function Ra(e){return new Map([...e].sort(([e],[t])=>Fa(e,t)))}function za(e,t,n){if(!e.has(t))throw Error(`missing explicit Phase-7 `+n+` budget for `+t);let r=e.get(t);return Ia(r,n),r}function Ba(e,t,n,r){if(t===0)return e;if(La(t,n+` use`),t>e)throw Error(n+` reservation would overdraw shared budget`);let i=e-t,a=e-i;if(i===e||i<0||!Number.isFinite(i)||!Number.isFinite(a)||Math.abs(a-t)>r)throw Error(n+` reservation lost numeric precision`);return i}function Va(e,t,n){n!==0&&e.set(t,Ki(e.get(t)??U,W(n)))}function Ha(e,t,n,r,i){let a=W(i),o=qi(a);for(let[i,s]of n){let n=W(za(e,i,r)),c=G(G(n,W(za(t,i,r))),s);if(K(c,a)>0||K(c,o)<0)throw Error(r+` cumulative reservation lost numeric precision`);if(K(s,n)>0)throw Error(r+` exact reservation exceeds opening budget`)}}function Ua(e,t){let n=new Map(t.map((e,t)=>[e,t])),r=new Map,i=0;for(let t of e){let e=t.tradePlanId,a=n.get(e);a===void 0?r.set(e,i):(r.set(e,a),i=Math.max(i,a+1))}return r}function*Wa(e,t,n,r,i,a,o,s,c=!1,l){if(!r||!i||!a)throw Error(`Phase-7 requires explicit shared budgets, infrastructure and frozen Phase-1 eligibility`);let u=t.numeric.rateEpsilon,d=t.numeric.quantityEpsilon,f=t.numeric.moneyEpsilon,p=t.trade.shipmentMinimumQuantity;if(u===void 0||d===void 0||f===void 0||p===void 0)throw Error(`Phase-7 requires resolved score, quantity and shipment minimum thresholds`);La(u,`rateEpsilon`),Ia(d,`quantityEpsilon`),Ia(f,`moneyEpsilon`),La(p,`shipmentMinimumQuantity`);let m=Ra(r.exportableByOriginGood),h=Ra(r.importDemandByDestinationGood),g=Ra(r.buyerCashByDestinationCurrency),_=Ra(r.fxOutputByPairCurrency),v=new Map,y=new Map,b=new Set,x=new Set,S=n.map(n=>{let r=n.candidate;if(!r||typeof r.tradePlanId!=`string`||!r.tradePlanId.trim()||b.has(r.tradePlanId))throw Error(`Phase-7 aggregate planId must be unique and nonempty`);if(b.add(r.tradePlanId),typeof r.goodId!=`string`||!r.goodId||!Number.isFinite(r.score))throw Error(`Phase-7 aggregate candidate good/score is invalid`);let a=JSON.stringify([r.linkId,r.goodId]);if(x.has(a))throw Error(`duplicate aggregate Phase-7 candidate for directed link and good`);if(x.add(a),La(r.maximumOwnQuantity,`maximumOwnQuantity`),l!==void 0){let e=za(l.fxLimitedOwnQuantityByPlan,r.tradePlanId,`FX-limited own quantity`);if(e>r.maximumOwnQuantity||r.sourceCurrencyId===r.destinationCurrencyId&&e!==r.maximumOwnQuantity)throw Error(`Phase-7 attempt own bound contradicts eligible candidate`)}La(n.cargoWeightPerUnit,`cargoWeightPerUnit`),Ia(n.landedGrossUnitCostDest,`landedGrossUnitCostDest`);let s=e.transportLinks.get(r.linkId),c=e.regions.get(r.originRegionId),u=e.regions.get(r.destinationRegionId);if(!s||!c||!u||s.fromRegionId!==r.originRegionId||s.toRegionId!==r.destinationRegionId||c.settlementCurrencyId!==r.sourceCurrencyId||u.settlementCurrencyId!==r.destinationCurrencyId)throw Error(`Phase-7 aggregate candidate has stale region, currency or directed link`);if(!i.has(r.linkId))throw Error(`Phase-7 aggregate missing infrastructure factor`);if(!v.has(r.linkId)){let e=i.get(r.linkId);v.set(r.linkId,Zi(s,e)),y.set(r.linkId,Qi(s,t,e))}let d=Ma(r.originRegionId,r.goodId),f=Ma(r.destinationRegionId,r.goodId),p=Na(r.destinationRegionId,r.destinationCurrencyId);za(m,d,`export stock`),za(h,f,`import demand`),za(g,p,`buyer cash`);let S=null;if(r.sourceCurrencyId!==r.destinationCurrencyId){if(!n.fxPoolPairId||!String(n.fxPoolPairId).trim())throw Error(`cross-currency trade requires an explicit FX pair`);La(r.sourceSellerNetUnitPrice,`cross-currency seller invoice per unit`),S=Pa(n.fxPoolPairId,r.sourceCurrencyId),za(_,S,`FX pool output`),o&&(S=null)}else if(n.fxPoolPairId!==void 0)throw Error(`same-currency trade must not reserve an FX pool`);return{request:n,stockKey:d,demandKey:f,cashKey:p,fxKey:S}}),C=new Map(S.map(e=>[e.request.candidate.tradePlanId,e])),w=new Map(m),T=new Map(h),E=new Map(g),D=new Map(_),O=new Map(v),k=new Map,A=new Map,j=new Map,M=new Map,N=new Map,P=[],F=n.map(e=>e.candidate),I=ia(F,u),L=I;if(l!==void 0){let e=e=>{let t=l.fxLimitedOwnQuantityByPlan.get(e.tradePlanId);return t>d&&t>=p},t=ia(F.filter(e),u);l.actualPlanOrder.push(...t.map(e=>e.tradePlanId)),l.hasRankConflict=I.filter(e).some((e,n)=>e.tradePlanId!==t[n].tradePlanId);let n=Ua(I,l.actualPlanOrder),r=Array.from({length:t.length+1},()=>[]);for(let t of I)e(t)||r[n.get(t.tradePlanId)].push(t);L=[];for(let[e,n]of t.entries()){for(let t of r[e])L.push(t);L.push(n)}for(let e of r[t.length])L.push(e)}let ee=0;for(let e of L){let t=C.get(e.tradePlanId),n=e.linkId,r=m.get(t.stockKey),i=h.get(t.demandKey),o=g.get(t.cashKey),u=v.get(n),b=t.fxKey===null?1/0:_.get(t.fxKey),x=t.request.cargoWeightPerUnit,S=t.request.landedGrossUnitCostDest,w=t.fxKey===null?0:e.sourceSellerNetUnitPrice,T=a.has(n),E=y.get(n),D=0,O=0,F=0,I=0,L=T?E?null:`LINK_UNUSABLE`:`LINK_NOT_ELIGIBLE`;if(L===null){let n=l===void 0?e.maximumOwnQuantity:l.fxLimitedOwnQuantityByPlan.get(e.tradePlanId);if(l!==void 0&&t.fxKey!==null){let t=Math.min(e.maximumOwnQuantity,r,i,u/x,S>0?o/S:1/0);Ia(t,`Phase-7 pre-FX regional attempt`),t>d&&t>=p&&l.attempts.push(Object.freeze({tradePlanId:e.tradePlanId,sourceCurrencyId:e.sourceCurrencyId,destinationCurrencyId:e.destinationCurrencyId,desiredRegionalQuantity:t,actualPrefixLength:ee}))}if(D=Math.min(n,r,i,u/x,s?.get(e.tradePlanId)??1/0,S>0?o/S:1/0,w>0?b/w:1/0),!Number.isFinite(D)||D<0)throw Error(`Phase-7 aggregate allocated quantity must be finite and non-negative`);if(D<=d||D<p)L=`INSUFFICIENT_SHARED_RESIDUAL`,D=0;else{let e=!1;for(let n=0;n<8;n++){if(O=$i(D,x),F=D*S,I=D*w,O===0||S>0&&F===0||t.fxKey!==null&&I===0)throw Error(`Phase-7 aggregate required positive resource use lost numeric precision`);if(Number.isFinite(F)&&Number.isFinite(I)&&O<=u&&F<=o&&I<=b){e=!0;break}D*=1-2**-52}if(!e)throw Error(`Phase-7 aggregate cannot safely round a shared reservation`);(D<=d||D<p)&&(L=`INSUFFICIENT_SHARED_RESIDUAL`,D=O=F=I=0)}}if(c){let n=D;if(D=yield{tradePlanId:e.tradePlanId,quantity:n},Ia(D,`Phase-7 joint matched quantity`),D>n||D>0&&(D<=d||D<p))throw Error(`Phase-7 joint matched quantity exceeds regional ceiling or violates minimum`);if(O=D===0?0:$i(D,x),F=D*S,I=D*w,D>0&&(O===0||S>0&&F===0||O>u||F>o||t.fxKey!==null&&(I===0||!Number.isFinite(I)||I>b)||!Number.isFinite(F)))throw Error(`Phase-7 joint matched quantity cannot safely debit regional resources`);D===0&&L===null&&(L=`INSUFFICIENT_SHARED_RESIDUAL`)}if(D>0){let e=Ba(r,D,`export stock`,d),a=Ba(i,D,`import demand`,d),s=Ba(o,F,`buyer cash`,f),c=Ba(u,O,`cargo weight`,d),l=t.fxKey===null?null:Ba(b,I,`FX pool output`,f);m.set(t.stockKey,e),h.set(t.demandKey,a),g.set(t.cashKey,s),v.set(n,c),t.fxKey!==null&&_.set(t.fxKey,l),Va(k,t.stockKey,D),Va(A,t.demandKey,D),Va(j,t.cashKey,F),Va(M,n,O),t.fxKey!==null&&Va(N,t.fxKey,I)}P.push({tradePlanId:e.tradePlanId,linkId:n,goodId:e.goodId,allocatedQuantity:D,cargoWeightReserved:O,buyerCashReservedDest:F,fxPoolOutputReservedSource:I,refusal:L}),l!==void 0&&l.actualPlanOrder[ee]===e.tradePlanId&&ee++}return Ha(w,m,k,`export stock`,d),Ha(T,h,A,`import demand`,d),Ha(E,g,j,`buyer cash`,f),Ha(O,v,M,`cargo weight`,d),Ha(D,_,N,`FX pool output`,f),{reservations:P,remainingExportableByOriginGood:m,remainingImportDemandByDestinationGood:h,remainingBuyerCashByDestinationCurrency:g,remainingFxOutputByPairCurrency:_,remainingCargoWeightByLink:new Map([...v].sort(([e],[t])=>Fa(e,t)))}}function Ga(...e){let t=Wa(...e).next();if(!t.done)throw Error(`unexpected suspended Phase-7 regional allocation`);return t.value}function Ka(e,t,n,r,i,a){return Ga(e,t,n,r,i,a,!1)}function qa(e,t,n,r,i,a,o,s,c){let l=new Set(n.map(e=>e.candidate.tradePlanId));for(let e of o.keys())if(!l.has(e))throw Error(`Phase-7 attempt bound for unknown plan`);let u=new Map(c);for(let[e,n]of u){let r=o.get(e);if(!l.has(e)||r===void 0||!Number.isFinite(n)||n<=t.numeric.quantityEpsilon||n<t.trade.shipmentMinimumQuantity||n>r)throw Error(`Phase-7 invalid actual attempt concrete quantity ceiling`)}let d=[],f={fxLimitedOwnQuantityByPlan:new Map(o),attempts:d,actualPlanOrder:[],hasRankConflict:!1},p;if(s===void 0)p=Ga(e,t,n,r,i,a,!1,u,!1,f);else{for(let e of s.actorsByPlan.keys())if(!l.has(e))throw Error(`Phase-7 joint actor inputs for unknown plan`);let o=Wa(e,t,n,r,i,a,!1,u,!0,f),c=o.next(),d=new Set(f.actualPlanOrder),m=()=>{for(;!c.done&&!d.has(c.value.tradePlanId);){if(c.value.quantity!==0)throw Error(`Phase-7 excluded attempt has a finite regional ceiling`);c=o.next(0)}};if(m(),ja(n.filter(e=>d.has(e.candidate.tradePlanId)).map(e=>{let t=e.candidate.tradePlanId,n=s.actorsByPlan.get(t);if(!n)throw Error(`missing Phase-7 finite actor inputs for `+t);return{candidate:e.candidate,sellers:n.sellers,buyers:n.buyers,landedGrossUnitCostDest:e.landedGrossUnitCostDest,desiredRegionalQuantity:u.get(t)??f.fxLimitedOwnQuantityByPlan.get(t)}}),s.budgets,t.numeric.rateEpsilon,t.numeric.quantityEpsilon,t.numeric.moneyEpsilon,t.trade.shipmentMinimumQuantity,{resolveRegionalCeiling(e,t){if(c.done||c.value.tradePlanId!==e||c.value.quantity>t)throw Error(`Phase-7 finite joint regional and actor rank mismatch`);return c.value.quantity},recordMatchedQuantity(e,t){if(c.done||c.value.tradePlanId!==e)throw Error(`Phase-7 finite joint regional and actor record mismatch`);c=o.next(t),m()}}),!c.done)throw Error(`Phase-7 finite joint allocation did not finish`);p=c.value}return{aggregate:p,attempts:Object.freeze(d),actualPlanOrder:Object.freeze(f.actualPlanOrder),hasRankConflict:f.hasRankConflict}}function Ja(e,t,n){let{rateEpsilon:r,quantityEpsilon:i,moneyEpsilon:a}=n.numeric,o=n.trade.shipmentMinimumQuantity;if(r===void 0||i===void 0||a===void 0||o===void 0)throw Error(`Phase-7 actual-prefix preview requires resolved tolerances`);function s(e,t){Ia(e,`Phase-7 actual-prefix opening intent residual`);let n=t??e;if(Ia(n,`Phase-7 actual-prefix intent residual`),n>e)throw Error(`Phase-7 actual-prefix intent residual increased`);return n}return ja([{...e,sellers:e.sellers.map(e=>({...e,residualQuantity:s(e.residualQuantity,t.remainingSellerByIntent.get(e.intent.id))})),buyers:e.buyers.map(e=>{if(e.remainingBuyerSpend===void 0)throw Error(`Phase-7 actual-prefix preview missing opening buyer spend`);return{...e,residualQuantity:s(e.residualQuantity,t.remainingBuyerByIntent.get(e.intent.id)),remainingBuyerSpend:s(e.remainingBuyerSpend,t.remainingBuyerSpendByIntent.get(e.intent.id))}})}],{sellerExportableByEndpoint:t.remainingSellerByEndpoint,buyerCashByActorCurrency:t.remainingBuyerCashByActorCurrency},r,i,a,o)}function Ya(e,t,n,r,i){let{rateEpsilon:a,quantityEpsilon:o,moneyEpsilon:s}=i.numeric;if(a===void 0||o===void 0||s===void 0)throw Error(`Phase-7 actual attempts require resolved tolerances`);let c=new Map(t.map(e=>[e.candidate.tradePlanId,e])),l=new Map(n.map(e=>[e.candidate.tradePlanId,e])),u=new Map(e.aggregate.reservations.map(e=>[e.tradePlanId,e]));if(c.size!==t.length||l.size!==n.length||u.size!==e.aggregate.reservations.length||e.actualPlanOrder.length!==t.length||new Set(e.actualPlanOrder).size!==t.length)throw Error(`Phase-7 actual attempt plan identity mismatch`);for(let t of e.actualPlanOrder){let e=c.get(t)?.reservation,n=u.get(t);if(!e||!n||e.tradePlanId!==n.tradePlanId||e.linkId!==n.linkId||e.goodId!==n.goodId||e.allocatedQuantity!==n.allocatedQuantity||e.cargoWeightReserved!==n.cargoWeightReserved||e.buyerCashReservedDest!==n.buyerCashReservedDest||e.fxPoolOutputReservedSource!==n.fxPoolOutputReservedSource||e.refusal!==n.refusal)throw Error(`Phase-7 actual attempt reservation mismatch`)}for(let t of e.aggregate.reservations)if(!c.has(t.tradePlanId)&&t.allocatedQuantity!==0)throw Error(`Phase-7 excluded attempt has an actual reservation`);let d=ia(n.map(e=>e.candidate),a),f=d.filter(e=>c.has(e.tradePlanId));if(f.length!==t.length||e.hasRankConflict!==f.some((t,n)=>t.tradePlanId!==e.actualPlanOrder[n]))throw Error(`Phase-7 actual attempt rank conflict evidence mismatch`);let p=Ua(d,e.actualPlanOrder),m=Aa(t,r,a,o,s,new Set(e.attempts.map(e=>e.actualPrefixLength)));if(m.actualPlanOrder.some((t,n)=>t!==e.actualPlanOrder[n]))throw Error(`Phase-7 actual attempt actor order mismatch`);let h=new Set,g=[];for(let t of e.attempts){let e=l.get(t.tradePlanId),n=m.prefixes.get(t.actualPrefixLength);if(!e||!n||h.has(t.tradePlanId)||p.get(t.tradePlanId)!==t.actualPrefixLength||e.candidate.sourceCurrencyId!==t.sourceCurrencyId||e.candidate.destinationCurrencyId!==t.destinationCurrencyId||t.sourceCurrencyId===t.destinationCurrencyId||t.desiredRegionalQuantity>e.desiredRegionalQuantity)throw Error(`Phase-7 actual attempt identity or prefix mismatch`);h.add(t.tradePlanId),g.push(...Ja({...e,desiredRegionalQuantity:t.desiredRegionalQuantity},n,i))}return Object.freeze(g)}function Xa(e,t){if(!Number.isFinite(e)||e<0)throw Error(t+` must be finite and non-negative`)}function Za(e,t,n){let r=new Map,i=new Map;for(let[,n]of[...t].sort(([e],[t])=>e<t?-1:+(e>t))){for(let t of n.sellers){if(ve(t.intent),t.intent.side!==`SELL`||!e.regions.has(t.intent.regionId))throw Error(`Phase-7 live seller must reference a known SELL region`);r.set(ba(t.intent),t.intent)}for(let t of n.buyers){ve(t.intent);let n=e.regions.get(t.intent.regionId);if(t.intent.side!==`BUY`||!n)throw Error(`Phase-7 live buyer must reference a known BUY region`);let r=n.settlementCurrencyId;i.set(xa(t.intent.actor,r),{actor:t.intent.actor,currencyId:r})}}let a=e.simulationConfig.numeric.quantityEpsilon;if(a===void 0||!Number.isFinite(a)||a<0)throw Error(`Phase-7 live seller requires resolved quantity epsilon`);let o=new Map;for(let[t,i]of[...r].sort(([e],[t])=>e<t?-1:+(e>t))){if(!n.has(t))throw Error(`Phase-7 live seller missing explicit protected stock for `+t);let r=He(e,i.actor,i.inventoryBucket??`GENERAL`,`seller`).get(i.goodId)??0,s=n.get(t);if(Xa(r,`live seller stock`),Xa(s,`protected seller stock`),s>r)throw Error(`Phase-7 protected seller stock exceeds live inventory`);let c=r-s,l=r-c;if(!Number.isFinite(c)||s>0&&(c===r||Math.abs(l-s)>a))throw Error(`Phase-7 seller exportable quantity lost numeric precision`);o.set(t,c)}let s=new Map;for(let[t,n]of[...i].sort(([e],[t])=>e<t?-1:+(e>t))){let r=$e(e,n.actor).get(n.currencyId)??0;Xa(r,`live buyer cash`),s.set(t,r)}return{sellerExportableByEndpoint:o,buyerCashByActorCurrency:s}}function Qa(e,t,n){let r=oa(e,t,n.opportunities,n.infrastructureFactors,n.eligibleDirectedLinkIdsAtPhase1,n.scorePolicy),i=new Map(n.opportunities.map(e=>[e.planId,e])),a=n.concreteQuantityCeilings,o=new Map(r.map(e=>[e.tradePlanId,e]));for(let[e,n]of a??[]){let r=o.get(e);if(!r||!Number.isFinite(n)||n<=t.numeric.quantityEpsilon||n<t.trade.shipmentMinimumQuantity||n>r.maximumOwnQuantity)throw Error(`Phase-7 invalid concrete quantity ceiling`)}let s=r.map(e=>{let t=i.get(e.tradePlanId);if(!t)throw Error(`Phase-7 selected candidate has no original quote`);let r=a?.get(e.tradePlanId);return{candidate:r===void 0?e:{...e,maximumOwnQuantity:r},cargoWeightPerUnit:t.cargoWeightPerUnit,landedGrossUnitCostDest:t.landedGrossUnitCostDest,...n.fxPairIdByTradePlanId?.has(e.tradePlanId)?{fxPoolPairId:n.fxPairIdByTradePlanId.get(e.tradePlanId)}:{}}}),c=Ka(e,t,s,n.aggregateBudgets,n.infrastructureFactors,n.eligibleDirectedLinkIdsAtPhase1),l=new Map(c.reservations.map(e=>[e.tradePlanId,e])),u=s.map(({candidate:e,landedGrossUnitCostDest:t})=>{let r=l.get(e.tradePlanId),i=n.actorsByTradePlanId.get(e.tradePlanId);if(!r||!i)throw Error(`Phase-7 selected trade lacks reservation or actor residual evidence`);return{candidate:e,reservation:r,sellers:i.sellers,buyers:i.buyers,landedGrossUnitCostDest:t}}),{rateEpsilon:d,quantityEpsilon:f,moneyEpsilon:p}=t.numeric;if(d===void 0||f===void 0||p===void 0)throw Error(`Phase-7 prepared trade plan requires resolved numeric tolerances`);try{return{rankedCandidates:r,aggregate:c,actorMatches:ka(u,n.actorBudgets,d,f,p)}}catch(e){if(a!==void 0&&e instanceof ga){let t=l.get(e.tradePlanId);if(t&&t.allocatedQuantity>0)throw new $a(e,t.allocatedQuantity)}throw e}}var $a=class extends ga{attemptedQuantity;constructor(e,t){super(e.tradePlanId,e.intentId,e.budgetKind),this.attemptedQuantity=t}},eo=class extends Error{tradePlanId;constructor(e,t){super(`Phase-7 actual lot `+t+` lost numeric precision`),this.tradePlanId=e,this.name=`Phase7UnobservableQuotedDebitError`}},to=class extends Error{tradePlanId;constructor(e,t){super(`Phase-7 resized FX quote cannot replay: `+t),this.tradePlanId=e,this.name=`Phase7QuotedFxReplayError`}};function no(e){let t=new DataView(new ArrayBuffer(8));return t.setFloat64(0,e),t.setBigUint64(0,t.getBigUint64(0)-1n),t.getFloat64(0)}function ro(e,t,n,r){if(n.concreteQuantityCeilings!==void 0)throw Error(`Phase-7 quotation sizing requires original opening evidence`);let i=new Map,a=new Map;for(;;){let o;try{o=Qa(e,t,{...n,concreteQuantityCeilings:i});let a=r(o,i);return{preparedPlan:o,preflightResult:a,concreteQuantityCeilings:new Map(i)}}catch(e){let n,r;if(e instanceof $a)n=e.tradePlanId,r=e.attemptedQuantity;else if((e instanceof eo||e instanceof to)&&i.has(e.tradePlanId))n=e.tradePlanId,r=o?.aggregate.reservations.find(e=>e.tradePlanId===n)?.allocatedQuantity;else throw e;let s=a.get(n)??0;if(s>=24||r===void 0||!Number.isFinite(r)||r<=0)throw e;let c=no(r);if(!(c<(i.get(n)??1/0))||c<=t.numeric.quantityEpsilon||c<t.trade.shipmentMinimumQuantity)throw e;i.set(n,c),a.set(n,s+1)}}}function io(e,t){return JSON.stringify([e,t])}var ao=1e-9;function oo(e,t,n,r,i,a){let o=r-n,s=-(n-(r-o)+(i-o));if(!Number.isFinite(s)||Math.abs(s)>ao)throw Error(`FX ${a} reservation cannot reconcile at money precision`);let c=e.get(t)??{sum:0,correction:0},l=c.sum+s,u=c.correction+(Math.abs(c.sum)>=Math.abs(s)?c.sum-l+s:s-l+c.sum);if(!Number.isFinite(l)||!Number.isFinite(u)||Math.abs(l+u)>ao)throw Error(`FX ${a} cumulative reservation cannot reconcile at money precision`);e.set(t,{sum:l,correction:u})}function so(e,t,n){let r=n+t;if(!Number.isFinite(r)||r>e)return!1;if(r<e)return!0;let i=r-n;return n-(r-i)+(t-i)<=0}function co(e){if(!(e>0)||!Number.isFinite(e))throw Error(`FX output budget must be finite and positive`);let t=new DataView(new ArrayBuffer(8));return t.setFloat64(0,e,!1),t.setBigUint64(0,t.getBigUint64(0,!1)-1n,!1),t.getFloat64(0,!1)}function lo(e,t){let n=e-t;if(n>0&&!so(e,t,n)&&(n=co(n)),!Number.isFinite(n)||n<0||!so(e,t,n))throw Error(`FX output budget cannot preserve pool reserve floor at numeric precision`);return n}function uo(e,t){if(!Number.isFinite(e)||e<0)throw Error(t+` must be finite and non-negative`)}function fo(e,t){if(!Number.isFinite(e)||e<=0)throw Error(t+` must be finite and positive`)}function po(e,t){return e<t?-1:+(e>t)}function mo(e){if(!e||typeof e.pairId!=`string`||!e.pairId.trim())throw Error(`FX pool requires a nonempty pairId`);if(!e.baseCurrencyId||!e.quoteCurrencyId||e.baseCurrencyId===e.quoteCurrencyId)throw Error(`FX pool requires distinct explicit base/quote currencies`);if(!(e.cash instanceof Map)||e.cash.size!==2||!e.cash.has(e.baseCurrencyId)||!e.cash.has(e.quoteCurrencyId))throw Error(`FX pool cash must contain exactly its base and quote currency`);if(fo(e.spotRateQuotePerBase,`FX spot`),uo(e.transactionSpread,`FX spread`),e.transactionSpread>=1)throw Error(`FX spread must be less than one`);uo(e.minOperationalReserveBase,`FX base floor`),uo(e.minOperationalReserveQuote,`FX quote floor`);for(let t of[e.baseCurrencyId,e.quoteCurrencyId])uo(e.cash.get(t),`FX cash`);if(e.cash.get(e.baseCurrencyId)<e.minOperationalReserveBase||e.cash.get(e.quoteCurrencyId)<e.minOperationalReserveQuote)throw Error(`FX pool starts below an operational reserve floor`)}function ho(e,t,n){if(t===e.baseCurrencyId&&n===e.quoteCurrencyId)return`BASE_TO_QUOTE`;if(t===e.quoteCurrencyId&&n===e.baseCurrencyId)return`QUOTE_TO_BASE`;throw Error(`FX quote currencies do not match the explicit pool pair/direction`)}function go(e,t,n,r,i={}){mo(e);let a=ho(e,t,n);uo(r,`desired FX output`),i.maxInputAmount!==void 0&&uo(i.maxInputAmount,`FX max input`);let o=i.reservedOutputAmount??0;uo(o,`prior FX output reservation`);let s=a===`BASE_TO_QUOTE`?e.minOperationalReserveQuote:e.minOperationalReserveBase,c=e.cash.get(n),l=lo(c,s);if(o>l||!so(c,s,o))throw Error(`prior FX reservations exceed the operational pool output`);let u=l-o;if(o>0&&u===l)throw Error(`FX reservation cannot be represented at pool precision`);let d=lo(l,o),f=a===`BASE_TO_QUOTE`?1/(e.spotRateQuotePerBase*(1-e.transactionSpread)):e.spotRateQuotePerBase*(1+e.transactionSpread);fo(f,`FX input per output`);let p=r*f;uo(p,`required desired FX input`);let m=i.maxInputAmount===void 0?null:i.maxInputAmount/f;m!==null&&uo(m,`input-limited FX output`);let h=Math.min(r,d,m??1/0),g=h*f;if(uo(g,`required feasible FX input`),i.maxInputAmount!==void 0&&g>i.maxInputAmount&&(h*=1-2**-52,g=h*f),!Number.isFinite(h)||h<0||!Number.isFinite(g)||g<0||h>d||!so(c,s,o+h)||i.maxInputAmount!==void 0&&g>i.maxInputAmount)throw Error(`FX quote would exceed cash/reserve or lose numeric precision`);if(h>0&&g===0)throw Error(`FX positive output has unrepresentable zero input cost`);return{pairId:e.pairId,direction:a,spotRate:e.spotRateQuotePerBase,spread:e.transactionSpread,desiredOutputAmount:r,requiredInputAmountAtDesiredOutput:p,maxOutputByPoolReserve:d,maxOutputByProvidedInput:m,feasibleOutputAmount:h,requiredInputForFeasibleOutput:g,reserveLimited:d<r}}function _o(e,t,n,r){if(!Number.isSafeInteger(r)||r<0)throw Error(`FX reservation tick must be a nonnegative safe integer`);if(mo(e),!(n instanceof Map))throw Error(`FX reservation requires explicit actor input cash budgets`);let i=new Set;for(let r of t){if(typeof r.requestId!=`string`||!r.requestId.trim()||i.has(r.requestId)||typeof r.payerKey!=`string`||!r.payerKey.trim())throw Error(`FX request IDs must be unique; payer keys must be nonempty`);if(i.add(r.requestId),!Number.isFinite(r.priority))throw Error(`FX priority must be finite`);fo(r.desiredOutputAmount,`FX request desired output`),uo(r.maxInputAmount,`FX request max input`),ho(e,r.fromCurrencyId,r.toCurrencyId);let t=io(r.payerKey,r.fromCurrencyId);if(!n.has(t))throw Error(`missing FX payer cash budget for `+t);uo(n.get(t),`FX payer cash`)}let a=new Map,o=new Map,s=new Map,c=new Map,l=new Map,u=(e,t,n)=>{let r=t+n;return oo(l,e,t,r,n,`pressure ${e}`),r},d=[],f=0,p=0,m=0,h=0;for(let i of[...t].sort((e,t)=>t.priority-e.priority||po(e.requestId,t.requestId))){let t=io(i.payerKey,i.fromCurrencyId),l=n.get(t),g=o.get(t)??0,_=l-g;if(_<0)throw Error(`FX payer reservation overdraw`);let v=go(e,i.fromCurrencyId,i.toCurrencyId,i.desiredOutputAmount,{maxInputAmount:Math.min(i.maxInputAmount,_),reservedOutputAmount:a.get(i.toCurrencyId)??0}),y=g+v.requiredInputForFeasibleOutput,b=a.get(i.toCurrencyId)??0,x=b+v.feasibleOutputAmount,S=i.toCurrencyId===e.baseCurrencyId?e.minOperationalReserveBase:e.minOperationalReserveQuote,C=e.cash.get(i.toCurrencyId),w=lo(C,S);if(y>l||x>w||!so(C,S,x)||!Number.isFinite(y)||!Number.isFinite(x)||v.feasibleOutputAmount>0&&!(v.requiredInputForFeasibleOutput>0)||v.requiredInputForFeasibleOutput>0&&y===g||v.feasibleOutputAmount>0&&x===b)throw Error(`FX reservation would overdraw or disappear at budget precision`);oo(s,t,g,y,v.requiredInputForFeasibleOutput,`payer input`),oo(c,i.toCurrencyId,b,x,v.feasibleOutputAmount,`pool output`),o.set(t,y),a.set(i.toCurrencyId,x),d.push({tick:r,requestId:i.requestId,payerKey:i.payerKey,quote:v}),v.direction===`BASE_TO_QUOTE`?(p=u(`desired supply of base`,p,v.requiredInputAmountAtDesiredOutput),h=u(`filled supply of base`,h,v.requiredInputForFeasibleOutput)):(f=u(`desired demand for base`,f,i.desiredOutputAmount),m=u(`filled demand for base`,m,v.feasibleOutputAmount))}for(let e of[f,p,m,h])uo(e,`FX pressure`);return{reservations:d,reservedOutputByCurrency:a,reservedInputByPayerCurrency:o,pressure:{desiredDemandForBase:f,desiredSupplyOfBase:p,filledDemandForBase:m,filledSupplyOfBase:h}}}function vo(e,t){if(typeof t!=`string`||!t.trim())throw Error(`FX pairId must be a nonempty string`);let n;for(let[r,i]of e.monetaryAuthorities){let a=i.fxPools.get(t);if(a){if(n)throw Error(`FX pair ${t} has duplicate canonical pool owners`);if(a.pairId!==t||i.authorityId!==r||i.currencyId!==a.baseCurrencyId||e.currencies.get(a.baseCurrencyId)?.issuerAuthorityId!==r)throw Error(`FX pair ${t} is not owned by the base-currency issuer`);n={owningAuthorityId:r,pool:a}}}if(!n)throw Error(`Unknown canonical FX pair: ${t}`);return n}function yo(e,t,n,r,i,a={}){let{pool:o}=vo(e,t);return go(o,n,r,i,a)}function bo(e,t){if(!Number.isFinite(e)||e<0)throw Error(`${t} must be non-negative and finite`)}function xo(e,t,n,r,i,a){let o=i.trade.transportConditionMinimum;if(o===void 0||!Number.isFinite(o)||o<0||o>1)throw Error(`TradeConfig.transportConditionMinimum must be resolved in [0,1]`);let{minimumConditionForCost:s,maximumConditionCostMultiplier:c}=a;if(!Number.isFinite(s)||s<=0||s>1)throw Error(`minimumConditionForCost must be finite in (0,1]`);if(!Number.isFinite(c)||c<1)throw Error(`maximumConditionCostMultiplier must be finite and >= 1`);let{condition:l,baseTransportCost:u}=t.seed;if(!Number.isFinite(l)||l<0||l>1)throw Error(`TransportLink.condition must be finite in [0,1]`);if(l<o)throw Error(`transport link is below the operational condition threshold`);bo(u,`TransportLink.baseTransportCost`);let d=e.regions.get(t.toRegionId);if(!d)throw Error(`transport link destination region is missing`);let f=$i(n,r);if(n>0&&f===0)throw Error(`positive cargo capacity use is not representable`);let p=Math.min(1/Math.max(l,s),c),m=f*u*p;if(bo(m,`transport fee`),f>0&&u>0&&m===0)throw Error(`positive transport fee is not representable`);let h=t.feeReceiver??null;if(m>0&&h===null)throw Error(`positive transport fee requires an explicit feeReceiver`);return{destinationCurrencyId:d.settlementCurrencyId,receiver:h,cargoCapacityUsed:f,conditionCostMultiplier:p,amount:m}}function So(e,t){return JSON.stringify([e,t])}function Co(e,t){return JSON.stringify([e,t])}function q(e,t){return e<t?-1:+(e>t)}function wo(e,t){if(!Number.isFinite(e)||e<0)throw Error(`Phase-7 live opportunity `+t+` must be finite and non-negative`)}function To(e,t,n,r){let i=e+t;if(!Number.isFinite(i)||t>0&&(i===e||Math.abs(i-e-t)>n))throw Error(`Phase-7 live opportunity `+r+` lost numeric precision`);return i}function Eo(e,t,n,r,i){e.set(t,To(e.get(t)??0,n,r,i))}function Do(e){return[...e].sort((e,t)=>q(R(e.intent.actor),R(t.intent.actor))||q(e.intent.id,t.intent.id))}function Oo(e,t,n){let r=t.effectiveJurisdictionByRegion;if(t.phase!==7||!(r instanceof Map))throw Error(`Phase-7 live legal quote requires current Phase-1 jurisdiction evidence`);for(let t of[...n].sort((e,t)=>q(e.linkId,t.linkId)||q(e.goodId,t.goodId)||q(e.planId,t.planId))){let n=e.regions.get(t.originRegionId),i=e.regions.get(t.destinationRegionId);if(!n||!i)throw Error(`Phase-7 live legal quote references an unknown Region`);if(!r.has(n.regionId)||!r.has(i.regionId))throw Error(`Phase-7 live legal quote missing current Phase-1 jurisdiction`);let a=r.get(n.regionId),o=r.get(i.regionId);if(a!==n.controllerStateId||o!==i.controllerStateId)throw Error(`Phase-7 live legal quote disagrees with activated Phase-1 jurisdiction`);if(a!==null&&!e.states.has(a)||o!==null&&!e.states.has(o))throw Error(`Phase-7 live legal quote references an unknown controlling State`);if((a===o||o===null)&&t.estimatedTariffRate!==0)throw Error(`Phase-7 live legal quote cannot charge a tariff without a destination-State border`)}if(r.size!==e.regions.size||[...e.regions].some(([t,n])=>!r.has(t)||r.get(t)!==n.controllerStateId||n.controllerStateId!==null&&!e.states.has(n.controllerStateId)))throw Error(`Phase-7 live legal quote has incomplete/stale world-wide Phase-1 jurisdiction`)}function ko(e,t,n){Oo(e,t,n);let r=t.phase1ImportTariffs;if(r!==void 0&&(!Number.isSafeInteger(t.tick)||t.tick<0||r.tick!==t.tick||!(r.ratesByDestinationStateGood instanceof Map)))throw Error(`Phase-7 import tariff requires a current-tick frozen Phase-1 policy snapshot`);return[...n].sort((e,t)=>q(e.linkId,t.linkId)||q(e.goodId,t.goodId)||q(e.planId,t.planId)).map(t=>{let n=e.regions.get(t.originRegionId),i=e.regions.get(t.destinationRegionId),a=0;if(i.controllerStateId!==null&&i.controllerStateId!==n.controllerStateId){if(!r)throw Error(`Phase-7 cross-border import tariff requires frozen Phase-1 policy evidence`);let e=Co(i.controllerStateId,t.goodId);if(!r.ratesByDestinationStateGood.has(e))throw Error(`Phase-7 cross-border import tariff missing destination State/good policy rate`);if(a=r.ratesByDestinationStateGood.get(e),!Number.isFinite(a)||a<0)throw Error(`Phase-7 cross-border import tariff policy rate must be finite and non-negative`)}return{...t,estimatedTariffRate:a}})}function Ao(e,t,n,r){if(t.phase!==7||!(t.effectiveJurisdictionByRegion instanceof Map))throw Error(`Phase-7 gross reference requires current Phase-1 jurisdiction`);let i=t.phase1ConsumptionTaxes;if(i!==void 0&&(!Number.isSafeInteger(t.tick)||t.tick<0||i.tick!==t.tick||!(i.ratesByDestinationStateGood instanceof Map)||!(i.collectionEfficiencyByState instanceof Map)))throw Error(`Phase-7 gross reference requires a current-tick frozen tax-policy snapshot`);let a=new Map;for(let{intent:n,residualQuantity:i}of Do(r)){if(n.side!==`BUY`||i<=0)continue;let r=e.regions.get(n.regionId);if(!r||!t.effectiveJurisdictionByRegion.has(n.regionId)||t.effectiveJurisdictionByRegion.get(n.regionId)!==r.controllerStateId)throw Error(`Phase-7 gross reference requires activated destination jurisdiction`);let o=r.controllerStateId,s=o!==null&&n.actor.type===`STATE`&&n.actor.stateId===o&&n.purpose===`PUBLIC_PROCUREMENT`,c=Ma(n.regionId,n.goodId),l=a.get(c)??new Set;l.add(s?`EXEMPT`:`TAXED`),a.set(c,l)}return[...n].sort((e,t)=>q(e.linkId,t.linkId)||q(e.goodId,t.goodId)||q(e.planId,t.planId)).map(n=>{let r=e.regions.get(n.destinationRegionId);if(!r||!t.effectiveJurisdictionByRegion.has(r.regionId)||t.effectiveJurisdictionByRegion.get(r.regionId)!==r.controllerStateId)throw Error(`Phase-7 gross reference requires activated destination jurisdiction`);let o=n.destinationReferenceNetUnitPrice;if(!Number.isFinite(o)||o<=0)throw Error(`Phase-7 gross reference requires a positive finite Phase-6 net price`);let s=r.controllerStateId;if(s===null)return{...n,destinationReferenceGrossUnitPrice:o};if(!e.states.has(s))throw Error(`Phase-7 gross reference references an unknown destination State`);let c=a.get(Ma(n.destinationRegionId,n.goodId));if(c?.size===2)throw Error(`Phase-7 gross reference cannot mix taxable and exempt buyer classes`);if(!i)throw Error(`Phase-7 gross reference requires frozen Phase-1 consumption-tax policy`);let l=So(s,n.goodId);if(!i.ratesByDestinationStateGood.has(l)||!i.collectionEfficiencyByState.has(s))throw Error(`Phase-7 gross reference missing destination State tax-policy evidence`);let u=i.ratesByDestinationStateGood.get(l),d=i.collectionEfficiencyByState.get(s);if(!Number.isFinite(u)||u<0||u>1||!Number.isFinite(d)||d<0||d>1)throw Error(`Phase-7 gross reference tax policy must be finite in [0, 1]`);let f=c?.has(`EXEMPT`)?0:o*u*d,p=o+f;if(!Number.isFinite(p)||p<o||f>0&&p===o)throw Error(`Phase-7 gross reference tax-inclusive price lost money precision`);return{...n,destinationReferenceGrossUnitPrice:p}})}function jo(e,t,n,r){if(!(r instanceof Map)||n!==void 0&&!(n instanceof Map))throw Error(`Phase-7 live FX requires explicit tick-local budgets and pair IDs`);let i=new Map;for(let a of[...t].sort((e,t)=>q(e.planId,t.planId)||q(e.linkId,t.linkId))){let t=e.regions.get(a.originRegionId),o=e.regions.get(a.destinationRegionId);if(!t||!o)throw Error(`Phase-7 live FX quote references unknown Regions`);let s=n?.get(a.planId);if(t.settlementCurrencyId===o.settlementCurrencyId){if(s!==void 0)throw Error(`Phase-7 live same-currency quote must not reserve FX`);continue}if(!s||!s.trim())throw Error(`Phase-7 live cross-currency quote requires an explicit FX pair`);let c=Pa(s,t.settlementCurrencyId);if(!r.has(c))throw Error(`Phase-7 live FX quote missing explicit tick-local output budget`);let l=r.get(c);wo(l,`FX available output`);let u=yo(e,s,o.settlementCurrencyId,t.settlementCurrencyId,0).maxOutputByPoolReserve;i.set(c,Math.min(l,u))}return i}function Mo(e,t,n){let r=t.transportFeeCostPolicy;if(t.phase!==7||r===void 0)throw Error(`Phase-7 transport fee requires live Phase-7 and explicit cost policy`);return[...n].sort((e,t)=>q(e.linkId,t.linkId)||q(e.goodId,t.goodId)||q(e.planId,t.planId)).map(t=>{let n=e.transportLinks.get(t.linkId);if(!n||n.fromRegionId!==t.originRegionId||n.toRegionId!==t.destinationRegionId)throw Error(`Phase-7 transport fee quote references a mismatched directed link`);let i=e.definitionRegistry.goods[t.goodId];if(!i||!i.tradable||!Number.isFinite(i.cargoWeightPerUnit)||i.cargoWeightPerUnit<=0)throw Error(`Phase-7 transport fee requires a tradable GoodDefinition with positive cargo weight`);let a=xo(e,n,1,i.cargoWeightPerUnit,e.simulationConfig,r);return{...t,cargoWeightPerUnit:i.cargoWeightPerUnit,estimatedTransportUnitCostDest:a.amount}})}function No(e,t,n,r,i,a){if(t.phase!==7||!(t.effectiveJurisdictionByRegion instanceof Map)||!(a instanceof Map)||i!==void 0&&!(i instanceof Map))throw Error(`Phase-7 landed quote requires current Phase-1/7 and FX budget evidence`);let o=t.phase1ConsumptionTaxes,s=new Map;for(let{intent:n,residualQuantity:i}of Do(r)){if(n.side!==`BUY`||i<=0)continue;let r=e.regions.get(n.regionId);if(!r||t.effectiveJurisdictionByRegion.get(n.regionId)!==r.controllerStateId||!t.effectiveJurisdictionByRegion.has(n.regionId))throw Error(`Phase-7 landed quote requires activated destination jurisdiction`);let a=r.controllerStateId,o=a!==null&&n.actor.type===`STATE`&&n.actor.stateId===a&&n.purpose===`PUBLIC_PROCUREMENT`,c=Ma(n.regionId,n.goodId),l=s.get(c)??new Set;l.add(o?`EXEMPT`:`TAXED`),s.set(c,l)}return[...n].sort((e,t)=>q(e.linkId,t.linkId)||q(e.goodId,t.goodId)||q(e.planId,t.planId)).map(n=>{let r=e.regions.get(n.originRegionId),c=e.regions.get(n.destinationRegionId);if(!r||!c||!t.effectiveJurisdictionByRegion.has(r.regionId)||!t.effectiveJurisdictionByRegion.has(c.regionId)||t.effectiveJurisdictionByRegion.get(r.regionId)!==r.controllerStateId||t.effectiveJurisdictionByRegion.get(c.regionId)!==c.controllerStateId)throw Error(`Phase-7 landed quote requires current activated jurisdiction`);let l=n.sourceSellerNetUnitPrice,u=n.estimatedTransportUnitCostDest,d=n.estimatedTariffRate;if(!Number.isFinite(l)||l<=0||!Number.isFinite(u)||u<0||!Number.isFinite(d)||d<0||d>1)throw Error(`Phase-7 landed quote requires valid source invoice, fee and tariff`);let f=r.settlementCurrencyId,p=c.settlementCurrencyId,m=l,h=l,g=1,_,v=i?.get(n.planId);if(f===p){if(v!==void 0)throw Error(`Phase-7 landed same-currency quote must not consume FX`)}else{if(!v||!v.trim())throw Error(`Phase-7 landed cross-currency quote requires explicit FX pair`);let t=Pa(v,f);if(!a.has(t))throw Error(`Phase-7 landed FX quote requires explicit tick-local output budget`);let n=a.get(t);wo(n,`landed FX output budget`);let r=yo(e,v,p,f,l),i=vo(e,v).pool;if(i.baseCurrencyId===f&&i.quoteCurrencyId===p)h=l*i.spotRateQuotePerBase;else if(i.quoteCurrencyId===f&&i.baseCurrencyId===p)h=l/i.spotRateQuotePerBase;else throw Error(`Phase-7 landed FX pair does not match route currencies`);if(m=r.requiredInputAmountAtDesiredOutput,g=m/l,_=Math.min(n,r.maxOutputByPoolReserve)/l,!Number.isFinite(_)||_<0)throw Error(`Phase-7 landed FX quantity bound is invalid`)}let y=0,b=0,x=c.controllerStateId;if(x!==null){if(!e.states.has(x)||!o||o.tick!==t.tick||!(o.ratesByDestinationStateGood instanceof Map)||!(o.collectionEfficiencyByState instanceof Map))throw Error(`Phase-7 landed quote requires frozen destination tax policy`);let r=So(x,n.goodId);if(!o.ratesByDestinationStateGood.has(r)||!o.collectionEfficiencyByState.has(x))throw Error(`Phase-7 landed quote missing destination tax-policy evidence`);let i=o.ratesByDestinationStateGood.get(r),a=o.collectionEfficiencyByState.get(x);if(!Number.isFinite(i)||i<0||i>1||!Number.isFinite(a)||a<0||a>1)throw Error(`Phase-7 landed quote tax rates must be finite in [0, 1]`);let l=s.get(Ma(c.regionId,n.goodId));if(l?.size===2)throw Error(`Phase-7 landed quote cannot mix taxable and exempt buyers`);y=(h+u)*d*a,b=l?.has(`EXEMPT`)?0:h*i*a}else if(d!==0)throw Error(`Phase-7 landed quote cannot charge tariff without State treasury`);let S=u+y+b,C=m+S;if(![m,h,g,S,C].every(Number.isFinite)||m<=0||h<=0||g<=0||S<0||C<m||S>0&&C===m)throw Error(`Phase-7 landed quote lost money precision`);let{fxFeasibleQuantity:w,...T}=n;return{...T,landedGrossUnitCostDest:C,estimatedFxInputPerSourceCurrency:g,..._===void 0?{}:{fxFeasibleQuantity:_}}})}function Po(e,t,n){let r=No(e,t,Ao(e,t,Io(e,t,Fo(e,t,ko(e,t,Mo(e,t,n.opportunityQuotes)))),n.residualIntents),n.residualIntents,n.fxPairIdByTradePlanId,n.fxOutputByPairCurrency),i=e.simulationConfig.numeric.quantityEpsilon,a=e.simulationConfig.numeric.moneyEpsilon;if(i===void 0||a===void 0||!Number.isFinite(i)||i<0||!Number.isFinite(a)||a<0)throw Error(`Phase-7 live opportunity requires resolved numeric tolerances`);let o=new Set,s=new Map,c=new Map,l=new Map,u=new Map,d=new Map,f=new Map;for(let t of Do(n.residualIntents)){let n=t.intent;if(ve(n),o.has(n.id))throw Error(`Phase-7 live opportunity duplicate residual intent ID`);if(o.add(n.id),!e.regions.has(n.regionId))throw Error(`Phase-7 live opportunity references an unknown intent Region`);if(wo(t.residualQuantity,`residual quantity`),t.residualQuantity>n.desiredQuantity)throw Error(`Phase-7 live opportunity residual exceeds original intent`);let r=Ma(n.regionId,n.goodId);if(n.side===`SELL`){if(t.remainingBuyerSpend!==void 0)throw Error(`Phase-7 live SELL must not carry buyer spend`);let e=ba(n);l.set(e,Math.max(l.get(e)??0,n.minimumReserveQuantity??0));let a=s.get(r)??[];a.push(t),s.set(r,a);let o=f.get(r)??new Map;Eo(o,e,t.residualQuantity,i,`seller residual`),f.set(r,o)}else{if(t.remainingBuyerSpend===void 0)throw Error(`Phase-7 live BUY requires post-Phase-4 remaining spend`);if(wo(t.remainingBuyerSpend,`buyer remaining spend`),t.remainingBuyerSpend>(n.maxSpend??0))throw Error(`Phase-7 live BUY spend exceeds original maxSpend`);let o=c.get(r)??[];o.push(t),c.set(r,o),Eo(u,r,t.residualQuantity,i,`import demand`);let s=e.regions.get(n.regionId).settlementCurrencyId,l=Na(n.regionId,s),f=xa(n.actor,s),p=d.get(l)??new Map;Eo(p,f,t.remainingBuyerSpend,a,`actor spend`),d.set(l,p)}}let p=new Map,m=new Set,h=new Set;for(let t of[...r].sort((e,t)=>q(e.linkId,t.linkId)||q(e.goodId,t.goodId)||q(e.planId,t.planId))){if(m.has(t.planId)||h.has(JSON.stringify([t.linkId,t.goodId])))throw Error(`Phase-7 live opportunity duplicate plan or link/good`);m.add(t.planId),h.add(JSON.stringify([t.linkId,t.goodId]));let n=e.transportLinks.get(t.linkId);if(!n||n.fromRegionId!==t.originRegionId||n.toRegionId!==t.destinationRegionId)throw Error(`Phase-7 live opportunity references a mismatched directed link`);p.set(t.planId,{sellers:s.get(Ma(t.originRegionId,t.goodId))??[],buyers:c.get(Ma(t.destinationRegionId,t.goodId))??[]})}let g=Za(e,p,l),_=new Map;for(let[e,t]of[...f].sort(([e],[t])=>q(e,t))){let n=0;for(let[e,r]of[...t].sort(([e],[t])=>q(e,t))){let t=g.sellerExportableByEndpoint.get(e);t!==void 0&&(n=To(n,Math.min(r,t),i,`export supply`))}_.set(e,n)}let v=new Map;for(let[e,t]of[...d].sort(([e],[t])=>q(e,t))){let n=0;for(let[e,r]of[...t].sort(([e],[t])=>q(e,t))){let t=g.buyerCashByActorCurrency.get(e);t!==void 0&&(n=To(n,Math.min(r,t),a,`regional buyer cash`))}v.set(e,n)}let y={exportableByOriginGood:_,importDemandByDestinationGood:u,buyerCashByDestinationCurrency:v,fxOutputByPairCurrency:jo(e,r,n.fxPairIdByTradePlanId,n.fxOutputByPairCurrency)};return{opportunities:r.map(t=>{let n=Ma(t.originRegionId,t.goodId),r=Ma(t.destinationRegionId,t.goodId),i=e.regions.get(t.destinationRegionId)?.settlementCurrencyId;if(!i)throw Error(`Phase-7 live opportunity destination currency missing`);return{...t,exportableQuantity:_.get(n)??0,residualImportDemandQuantity:u.get(r)??0,buyerRemainingBudgetDest:v.get(Na(t.destinationRegionId,i))??0}}),scorePolicy:n.scorePolicy,infrastructureFactors:n.infrastructureFactors,eligibleDirectedLinkIdsAtPhase1:n.eligibleDirectedLinkIdsAtPhase1,aggregateBudgets:y,actorBudgets:g,actorsByTradePlanId:p,...n.fxPairIdByTradePlanId===void 0?{}:{fxPairIdByTradePlanId:n.fxPairIdByTradePlanId}}}function Fo(e,t,n){if(t.phase!==7||!(t.marketPrices instanceof Map))throw Error(`Phase-7 source net price requires live Phase-7 market prices`);let r=new Map;for(let t of e.markets.values()){let e=r.get(t.seed.regionKey)??[];e.push(t),r.set(t.seed.regionKey,e)}return[...n].sort((e,t)=>q(e.linkId,t.linkId)||q(e.goodId,t.goodId)||q(e.planId,t.planId)).map(n=>{let i=e.regions.get(n.originRegionId),a=e.transportLinks.get(n.linkId);if(!i||!a||a.fromRegionId!==n.originRegionId||a.toRegionId!==n.destinationRegionId)throw Error(`Phase-7 source net price quote references a mismatched directed link or Region`);let o=r.get(i.seed.key)??[];if(o.length!==1)throw Error(`Phase-7 source net price quote requires exactly one origin LocalMarket`);let s=o[0],c=qt(s.marketId,n.goodId),l=t.marketPrices.get(c)??s.priceByGood.get(n.goodId);if(l===void 0||!Number.isFinite(l)||l<=0)throw Error(`Phase-7 source net price quote requires a finite positive canonical market price`);return{...n,sourceSellerNetUnitPrice:l}})}function Io(e,t,n){if(t.phase!==7||!(t.marketPrices instanceof Map))throw Error(`Phase-7 net price evidence requires live Phase-7 market prices`);let r=new Map;for(let t of e.markets.values()){let e=r.get(t.seed.regionKey)??[];e.push(t),r.set(t.seed.regionKey,e)}return[...n].sort((e,t)=>q(e.linkId,t.linkId)||q(e.goodId,t.goodId)||q(e.planId,t.planId)).map(n=>{let i=e.regions.get(n.destinationRegionId),a=e.transportLinks.get(n.linkId);if(!i||!a||a.fromRegionId!==n.originRegionId||a.toRegionId!==n.destinationRegionId)throw Error(`Phase-7 net price quote references a mismatched directed link or Region`);let o=r.get(i.seed.key)??[];if(o.length!==1)throw Error(`Phase-7 net price quote requires exactly one destination LocalMarket`);let s=o[0],c=qt(s.marketId,n.goodId),l=t.marketPrices.get(c)??s.priceByGood.get(n.goodId);if(l===void 0||!Number.isFinite(l)||l<=0)throw Error(`Phase-7 net price quote requires a finite positive canonical market price`);return{...n,destinationReferenceNetUnitPrice:l}})}function Lo(e,t){if(!Number.isFinite(e)||e<0)throw Error(`Phase-7 actual lot `+t+` must be finite and non-negative`);return e}function Ro(e,t){if(Lo(e,t)===0)throw Error(`Phase-7 actual lot `+t+` must be positive`);return e}function zo(e,t,n,r,i){if(Lo(e,r+` balance`),Lo(t,r+` debit`),t>e)throw Error(`Phase-7 actual lot `+r+` budget exceeded`);if(t===0)return e;let a=e-t;if(a===e)throw new eo(i,r);if(a<0||!Number.isFinite(a)||Math.abs(e-a-t)>n)throw Error(`Phase-7 actual lot `+r+` lost numeric precision`);return a}function Bo(e,t,n,r,i,a,o,s){let c=e.get(r),l=t.get(r);if(c===void 0||l===void 0)throw Error(`Phase-7 actual lot missing `+o+` authority`);Lo(c,o+` opening balance`);let u=zo(l,i,a,o,s),d=n.get(r),f=d?.projected??0,p=f+i;if(!Number.isFinite(p)||i>0&&p===f||Math.abs(p-f-i)>a||Math.abs(c-u-p)>a)throw Error(`Phase-7 actual lot cumulative observable `+o+` debits cannot reconcile quoted lots`);let m=Ki(d?.exact??U,W(i)),h=W(c),g=W(a),_=qi(g),v=G(G(h,W(u)),m),y=G(W(p),m);if(K(m,h)>0||K(v,g)>0||K(v,_)<0||K(y,g)>0||K(y,_)<0)throw Error(`Phase-7 actual lot cumulative observable `+o+` debits cannot reconcile quoted lots`);t.set(r,u),n.set(r,{projected:p,exact:m})}function Vo(e,t,n){let r=Po(e,t,n),{preparedPlan:i,preflightResult:a,concreteQuantityCeilings:o}=ro(e,e.simulationConfig,r,(i,a)=>Ho(e,t,n,r,i,a));return{preparedPlan:i,quotes:a,concreteQuantityCeilings:o}}function Ho(e,t,n,r,i,a){let o=new Map(r.opportunities.map(e=>[e.planId,e])),s=new Map(r.actorBudgets.buyerCashByActorCurrency),c=new Map(n.residualIntents.filter(e=>e.intent.side===`BUY`).map(e=>[e.intent.id,e.remainingBuyerSpend])),l=new Map(n.residualIntents.filter(e=>e.intent.side===`BUY`).map(e=>[e.intent.id,e.intent])),u=new Map(r.aggregateBudgets.fxOutputByPairCurrency),d=new Map(s),f=new Map(c),p=new Map(u),m=new Map,h=new Map,g=new Map,_=new Map,v=e.simulationConfig.numeric.moneyEpsilon,y=e.simulationConfig.numeric.quantityEpsilon;if(v===void 0||!Number.isFinite(v)||v<0||y===void 0||!Number.isFinite(y)||y<0)throw Error(`Phase-7 actual lot requires resolved money and quantity epsilons`);let b=[];for(let n of i.actorMatches.lots){let i=o.get(n.tradePlanId),x=l.get(n.buyerIntentId);if(!i||!x||x.actor.type!==n.buyer.type||x.regionId!==i.destinationRegionId||x.goodId!==i.goodId)throw Error(`Phase-7 actual lot lacks owner-matched route or buyer intent`);let S=e.regions.get(i.originRegionId),C=e.regions.get(i.destinationRegionId),w=e.transportLinks.get(i.linkId);if(!S||!C||!w||w.fromRegionId!==S.regionId||w.toRegionId!==C.regionId)throw Error(`Phase-7 actual lot has no canonical directed transport link`);let T=Ro(n.quantity,`quantity`),E=Ro(T*i.sourceSellerNetUnitPrice,`seller invoice`),D=xo(e,w,T,i.cargoWeightPerUnit,e.simulationConfig,t.transportFeeCostPolicy);if(D.destinationCurrencyId!==C.settlementCurrencyId)throw Error(`Phase-7 actual lot transport fee currency mismatch`);let O=Lo(D.amount,`transport fee`),k=S.settlementCurrencyId,A=C.settlementCurrencyId,j=E,M=E,N=null;if(k!==A){let t=r.fxPairIdByTradePlanId?.get(n.tradePlanId);if(!t)throw Error(`Phase-7 actual lot missing canonical FX pair`);let o=Pa(t,k),s=u.get(o);if(s===void 0)throw Error(`Phase-7 actual lot missing canonical FX output budget`);let c=g.get(o)?.projected??0,l=yo(e,t,A,k,E,{reservedOutputAmount:c});if(l.feasibleOutputAmount<E||E>s)throw Error(`Phase-7 actual lot requires FX quantity shrink before dispatch`);if(j=Ro(l.requiredInputAmountAtDesiredOutput,`FX input`),a.has(n.tradePlanId)){let r=e.simulationConfig.trade.shipmentMinimumQuantity??0;if(T<=y||T<r)throw new to(n.tradePlanId,`matched quantity below dispatch minimum`);let a=yo(e,t,A,k,E,{reservedOutputAmount:c,maxInputAmount:j});if(a.feasibleOutputAmount<E||a.requiredInputForFeasibleOutput!==j||E/i.sourceSellerNetUnitPrice<T)throw new to(n.tradePlanId,`invoice does not survive strict FX caps`)}let d=vo(e,t).pool;M=d.baseCurrencyId===k?E*d.spotRateQuotePerBase:E/d.spotRateQuotePerBase,Ro(M,`MID invoice`),Bo(p,u,g,o,E,v,`FX output`,n.tradePlanId),N=t}let P=C.controllerStateId,F=0,I=0;if(P!==null){let e=t.phase1ConsumptionTaxes,n=e?.ratesByDestinationStateGood.get(So(P,i.goodId)),r=e?.collectionEfficiencyByState.get(P);if(e?.tick!==t.tick||n===void 0||r===void 0||!Number.isFinite(n)||n<0||n>1||!Number.isFinite(r)||r<0||r>1)throw Error(`Phase-7 actual lot missing current destination tax policy`);F=Lo((M+O)*i.estimatedTariffRate*r,`import tariff`),I=x.actor.type===`STATE`&&x.actor.stateId===P&&x.purpose===`PUBLIC_PROCUREMENT`?0:Lo(M*n*r,`consumption tax`)}else if(i.estimatedTariffRate!==0)throw Error(`Phase-7 actual lot cannot charge a tariff without treasury`);let L=Ro(j+O+F+I,`buyer debit`);if(O+F+I>0&&L===j||Math.abs(L-i.landedGrossUnitCostDest*T)>v)throw Error(`Phase-7 actual lot does not reconcile reserved landed cash`);let ee=xa(n.buyer,A),te=s.get(ee),ne=c.get(n.buyerIntentId);if(te===void 0||ne===void 0)throw Error(`Phase-7 actual lot missing buyer money authority`);Bo(d,s,m,ee,L,v,`buyer wallet`,n.tradePlanId),Bo(f,c,h,n.buyerIntentId,L,v,`buyer intent spend`,n.tradePlanId);let re=_.get(n.tradePlanId)??{quantity:0,buyerDebit:0};_.set(n.tradePlanId,{quantity:re.quantity+T,buyerDebit:re.buyerDebit+L}),b.push({lot:n,originCurrencyId:k,destinationCurrencyId:A,destinationTreasuryStateId:P,transportFeeReceiver:D.receiver,fxPairId:N,sourceSellerNetUnitPrice:i.sourceSellerNetUnitPrice,sellerInvoiceSource:E,goodsPaymentDest:j,invoiceMidDest:M,transportFeeDest:O,importTariffDest:F,consumptionTaxDest:I,buyerDebitDest:L})}for(let e of i.aggregate.reservations){let t=_.get(e.tradePlanId)??{quantity:0,buyerDebit:0};if(!Number.isFinite(t.quantity)||!Number.isFinite(t.buyerDebit)||Math.abs(t.quantity-e.allocatedQuantity)>y||Math.abs(t.buyerDebit-e.buyerCashReservedDest)>v)throw Error(`Phase-7 actual lot bundle cannot reconcile aggregate reservation`)}return b}function Uo(e,t){if(!Number.isFinite(e)||e<=0)throw Error(`Phase-7 committed residual ${t} must be finite and positive`)}function Wo(e,t,n,r,i,a=W(t)){if(t>e&&K(a,i)>0)throw Error(`Phase-7 committed residual ${n} exceeds remaining intent budget`);let o=Math.max(0,e-t),s=e-o;if(!Number.isFinite(o)||o<0||o>=e||!Number.isFinite(s)||Math.abs(s-t)>r)throw Error(`Phase-7 committed residual ${n} loses binary64 debit precision`);return o}function Go(e,t){Uo(e.buyerTotalDebitDest,`buyerTotalDebitDest`);let n=W(e.buyerTotalDebitDest),r=e.buyerDebitAmountsDest;if(r===void 0)return n;if(!Array.isArray(r)||r.length===0)throw Error(`Phase-7 committed residual requires named buyer debit amounts`);let i=U;for(let e of r)Uo(e,`buyerDebitAmountsDest`),i=Ki(i,W(e));let a=G(i,n),o=W(t);if(K(a,o)>0||K(a,qi(o))<0)throw Error(`Phase-7 committed residual named buyer debit differs from observed gross`);return i}function Ko(e,t,n){e.set(t,Ki(e.get(t)??U,W(n)))}function qo(e,t,n,r){if(![e,t,r].every(Number.isFinite)||e<0||t<0||r<0||K(n,U)<0)throw Error(`Phase-7 invalid exact dispatch quantity envelope`);let i=G(W(t),n);if(K(i,U)<0)throw Error(`Phase-7 prior dispatch exceeds exact intent quantity`);let a=W(e);if(K(a,i)<=0)return e;if(K(G(a,i),W(r))>0)throw Error(`Phase-7 prepared lot materially exceeds exact remaining intent quantity`);return Jo(i)}function Jo(e){let t=Yi(e);if(K(W(t),e)>0){let e=new DataView(new ArrayBuffer(8));e.setFloat64(0,t),e.setBigUint64(0,e.getBigUint64(0)-1n),t=e.getFloat64(0)}return t}function Yo(e,t,n,r){let i=G(W(e),n);if(K(i,U)<0)return t;let a=G(i,W(t));return K(a,U)>=0&&K(a,W(r))<=0?t:Jo(i)}function Xo(e,t,n,r,i,a,o){let s=W(e);if(K(n,s)>0){let r=e=>({coefficient:e.coefficient.toString(),exponent:e.exponent}),c=o.filter(e=>i===`seller quantity`?e.sellerIntentId===a:e.buyerIntentId===a),l={intentId:a,opening:e,roundedResidual:t,exactOpening:r(s),exactCommitted:r(n),exactExcess:r(G(n,s)),receipts:c.map(e=>({shipmentId:e.shipmentId,dispatchedQuantity:e.dispatchedQuantity,buyerTotalDebitDest:e.buyerTotalDebitDest}))};throw Error(`Phase-7 committed residual ${i} exceeds exact opening intent budget: ${JSON.stringify(l)}`)}let c=G(G(s,W(t)),n),l=W(r);if(K(c,l)>0||K(c,qi(l))<0)throw Error(`Phase-7 committed residual ${i} cumulative binary64 debit precision`)}function Zo(e,t,n){if(!n||!Number.isFinite(n.quantityEpsilon)||n.quantityEpsilon<0||!Number.isFinite(n.moneyEpsilon)||n.moneyEpsilon<0)throw Error(`Phase-7 committed residual requires finite nonnegative quantity and money precision`);let r=new Map;for(let t of e){if(ve(t),r.has(t.id))throw Error(`Phase-7 committed residual duplicate MarketIntent ${t.id}`);r.set(t.id,{...t})}let i=new Map(r),a=new Map,o=new Map,s=new Set,c=y(t,e=>e.shipmentId);for(let e of c){if(typeof e.shipmentId!=`string`||!e.shipmentId.startsWith(`sh:`)||s.has(e.shipmentId))throw Error(`Phase-7 committed residual requires unique persistent shipment IDs`);s.add(e.shipmentId),Uo(e.dispatchedQuantity,`dispatchedQuantity`);let t=Go(e,n.moneyEpsilon),c=r.get(e.sellerIntentId),l=r.get(e.buyerIntentId);if(!c||!l||c.side!==`SELL`||l.side!==`BUY`||c.goodId!==e.goodId||l.goodId!==e.goodId||c.regionId!==e.originRegionId||l.regionId!==e.destinationRegionId||e.originRegionId===e.destinationRegionId)throw Error(`Phase-7 committed residual shipment ${e.shipmentId} has stale intent, good or region evidence`);if(l.maxSpend===void 0)throw Error(`Phase-7 committed residual BUY intent is missing maxSpend`);let u=Wo(c.desiredQuantity,e.dispatchedQuantity,`seller quantity`,n.quantityEpsilon,G(W(i.get(c.id).desiredQuantity),a.get(c.id)??U)),d=Wo(l.desiredQuantity,e.dispatchedQuantity,`buyer quantity`,n.quantityEpsilon,G(W(i.get(l.id).desiredQuantity),a.get(l.id)??U)),f=Wo(l.maxSpend,e.buyerTotalDebitDest,`buyer destination-currency spend`,n.moneyEpsilon,G(W(i.get(l.id).maxSpend),o.get(l.id)??U),t);r.set(c.id,{...c,desiredQuantity:u}),r.set(l.id,{...l,desiredQuantity:d,maxSpend:f}),Ko(a,c.id,e.dispatchedQuantity),Ko(a,l.id,e.dispatchedQuantity),o.set(l.id,Ki(o.get(l.id)??U,t))}for(let[e,t]of a){let a=i.get(e),o=r.get(e);if(!a||!o)throw Error(`Phase-7 committed residual lost intent during reconciliation`);let s=Yo(a.desiredQuantity,o.desiredQuantity,t,n.quantityEpsilon);Xo(a.desiredQuantity,s,t,n.quantityEpsilon,a.side===`SELL`?`seller quantity`:`buyer quantity`,e,c),r.set(e,{...o,desiredQuantity:s})}for(let[e,t]of o){let a=i.get(e),o=r.get(e);if(!a||!o||a.maxSpend===void 0||o.maxSpend===void 0)throw Error(`Phase-7 committed residual lost BUY cash during reconciliation`);let s=Yo(a.maxSpend,o.maxSpend,t,n.moneyEpsilon);Xo(a.maxSpend,s,t,n.moneyEpsilon,`buyer destination-currency spend`,e,c),r.set(e,{...o,maxSpend:s})}return y(r.values(),e=>e.id)}function Qo(e){throw Error(`Phase-7 cross-currency lot sizing: `+e)}function $o(e,t){(!Number.isFinite(e)||e<0)&&Qo(t+` must be finite and nonnegative`)}function es(e,t){(!Number.isFinite(e)||e<=0)&&Qo(t+` must be finite and positive`)}function ts(e){if(!(e>0)||!Number.isFinite(e))return 0;let t=new DataView(new ArrayBuffer(8));return t.setFloat64(0,e),t.setBigUint64(0,t.getBigUint64(0)-1n),t.getFloat64(0)}function ns(e,t){if(!Number.isSafeInteger(t.tick)||t.tick<0)return Qo(`tick must be a nonnegative safe integer`);for(let e of[`plannedQuantity`,`sellerAvailableQuantity`,`remainingCargoWeight`,`transportFeePerUnitDest`,`tariffPerUnitDest`,`consumptionTaxPerUnitDest`])$o(t[e],e);es(t.cargoWeightPerUnit,`cargoWeightPerUnit`),es(t.sourceSellerNetUnitPrice,`sourceSellerNetUnitPrice`);let n=e.regions.get(t.originRegionId),r=e.regions.get(t.destinationRegionId);if(!n||!r||t.originRegionId===t.destinationRegionId)return Qo(`two distinct live regions are required`);let i=n.settlementCurrencyId,a=r.settlementCurrencyId;if(i===a)return Qo(`same-currency lots must bypass FX`);let{pool:o}=vo(e,t.pairId),s=a===o.baseCurrencyId&&i===o.quoteCurrencyId?`BASE_TO_QUOTE`:a===o.quoteCurrencyId&&i===o.baseCurrencyId?`QUOTE_TO_BASE`:null;if(!s)return Qo(`FX pair does not match live regional currencies`);let c=t.reservation;if(!c||c.tick!==t.tick||!c.requestId?.trim()||c.payerKey!==R(t.buyer)||c.quote.pairId!==t.pairId||c.quote.direction!==s||c.quote.spotRate!==o.spotRateQuotePerBase||c.quote.spread!==o.transactionSpread)return Qo(`stale or mismatched Phase-7 FX reservation`);if($o(c.quote.feasibleOutputAmount,`reserved FX output`),$o(c.quote.requiredInputForFeasibleOutput,`reserved FX input`),c.quote.feasibleOutputAmount>c.quote.desiredOutputAmount||c.quote.feasibleOutputAmount>0&&c.quote.requiredInputForFeasibleOutput===0)return Qo(`invalid FX reservation bound`);let l=$e(e,t.buyer).get(a)??0;$o(l,`buyer opening destination cash`);let u=e.simulationConfig.numeric.quantityEpsilon??1e-9,d=e.simulationConfig.trade.shipmentMinimumQuantity??0;es(u,`quantityEpsilon`),$o(d,`shipmentMinimumQuantity`);let f=Math.min(t.plannedQuantity,t.sellerAvailableQuantity,t.remainingCargoWeight/t.cargoWeightPerUnit,c.quote.feasibleOutputAmount/t.sourceSellerNetUnitPrice);if(!Number.isFinite(f)||f<0)return Qo(`quantity cap is not representable`);let p=e.simulationConfig.numeric.moneyEpsilon??1e-9;es(p,`moneyEpsilon`);let m=go(o,a,i,t.sourceSellerNetUnitPrice).requiredInputAmountAtDesiredOutput,h=ht([m,t.transportFeePerUnitDest,t.tariffPerUnitDest,t.consumptionTaxPerUnitDest],p);es(h,`destination unit gross`);let g=Math.min(f,l/h);for(let e=0;e<24;e++){if(g<=u||g<d)return null;let e=g*t.sourceSellerNetUnitPrice,n=g*t.transportFeePerUnitDest,r=g*t.tariffPerUnitDest,s=g*t.consumptionTaxPerUnitDest;es(e,`source invoice`);for(let[e,t]of[[`transport fee`,n],[`tariff`,r],[`consumption tax`,s]])$o(t,e);if(t.transportFeePerUnitDest>0&&n===0||t.tariffPerUnitDest>0&&r===0||t.consumptionTaxPerUnitDest>0&&s===0)return Qo(`positive per-unit charge vanished at numeric precision`);let f=go(o,a,i,e,{maxInputAmount:Math.min(l,c.quote.requiredInputForFeasibleOutput)});if(f.feasibleOutputAmount<e){if(f.feasibleOutputAmount<=0)return null;g=ts(Math.min(g,f.feasibleOutputAmount/t.sourceSellerNetUnitPrice));continue}if(f.requiredInputForFeasibleOutput>c.quote.requiredInputForFeasibleOutput||f.feasibleOutputAmount>c.quote.feasibleOutputAmount)return Qo(`live quote exceeds the tick-local FX reservation`);let m=ht([f.requiredInputForFeasibleOutput,n,r,s],p);if(m>l)g=ts(l/m*g);else return{quantity:g,sourceInvoiceAmount:e,destinationGoodsFxInputAmount:f.requiredInputForFeasibleOutput,transportFeeAmountDest:n,tariffAmountDest:r,consumptionTaxAmountDest:s,buyerGrossDebitDest:m,inputCurrencyId:a,outputCurrencyId:i,quote:f,reservationRequestId:c.requestId}}return Qo(`numerically unstable FX/fee quantity boundary`)}function rs(e,t,n=!1){if(!Number.isFinite(e)||e<0||n&&e===0)throw Error(`settleFx: `+t+` must be finite and `+(n?`positive`:`nonnegative`))}function is(e,t,n){if(typeof e!=`string`||!e.trim()||n!==void 0&&!e.startsWith(n))throw Error(`settleFx: invalid `+t)}function as(e,t,n,r){if(rs(e,r+` opening`),!Number.isFinite(t))throw Error(`settleFx: nonfinite `+r+` delta`);let i=e+t;if(!Number.isFinite(i)||i<0||Math.abs(i-e-t)>n)throw Error(`settleFx: `+r+` cannot post at money precision`);return i}function os(e,t,n){if(is(t.settlementId,`settlementId`,`fxs:`),is(t.pairId,`pairId`),is(t.originatingBundleId,`originatingBundleId`,`tb:`),!Number.isSafeInteger(n.tick)||n.tick<0)throw Error(`settleFx: tick must be a nonnegative safe integer`);if(!n.recipientAcceptsOutputCurrency)throw Error(`settleFx: recipient does not accept output currency`);if(t.inputCurrencyId===t.outputCurrencyId)throw Error(`settleFx: same-currency payment must use direct settlement`);if(![`TRADE_GOODS`,`FOREIGN_BOND`,`OWNER_TRANSFER`,`OTHER_EXPLICIT_PAYMENT`].includes(t.purpose))throw Error(`settleFx: unsupported payment purpose`);if(rs(t.desiredOutputAmount,`desiredOutputAmount`,!0),rs(t.maxInputAmount,`maxInputAmount`),!Array.isArray(n.priorTransactions))throw Error(`settleFx: priorTransactions must be a committed journal`);let r=Ce(`tx:fx:`+t.settlementId+`:input`),i=Ce(`tx:fx:`+t.settlementId+`:output`);if(n.priorTransactions.some(e=>e.fxSettlementId===t.settlementId||e.transactionId===r||e.transactionId===i))throw Error(`settleFx: duplicate settlement or transaction identity`);let a=R(t.payer),o=n.reservation;if(!o||!Number.isSafeInteger(o.tick)||o.tick!==n.tick)throw Error(`settleFx: expired or mismatched Phase-7 reservation tick`);let{owningAuthorityId:s,pool:c}=vo(e,t.pairId),l=t.inputCurrencyId===c.baseCurrencyId&&t.outputCurrencyId===c.quoteCurrencyId?`BASE_TO_QUOTE`:t.inputCurrencyId===c.quoteCurrencyId&&t.outputCurrencyId===c.baseCurrencyId?`QUOTE_TO_BASE`:null;if(!l)throw Error(`settleFx: currencies do not match FX pair`);if(!o||!o.requestId?.trim()||o.payerKey!==a||o.quote.pairId!==t.pairId||o.quote.direction!==l||o.quote.spotRate!==c.spotRateQuotePerBase||o.quote.spread!==c.transactionSpread)throw Error(`settleFx: missing, mismatched or stale Phase-7 reservation`);if(n.priorTransactions.some(e=>e.tick===n.tick&&e.fxReservationRequestId===o.requestId))throw Error(`settleFx: Phase-7 reservation already redeemed in this tick`);if(rs(o.quote.desiredOutputAmount,`reserved desired output`),rs(o.quote.feasibleOutputAmount,`reserved output`),rs(o.quote.requiredInputForFeasibleOutput,`reserved input`),o.quote.feasibleOutputAmount>o.quote.desiredOutputAmount||o.quote.feasibleOutputAmount===0!=(o.quote.requiredInputForFeasibleOutput===0))throw Error(`settleFx: invalid reserved amount`);let u=o.quote,d=e=>go(c,t.inputCurrencyId,t.outputCurrencyId,e,{maxInputAmount:0}).requiredInputAmountAtDesiredOutput;if(u.requiredInputForFeasibleOutput!==d(u.feasibleOutputAmount)||u.requiredInputAmountAtDesiredOutput!==d(u.desiredOutputAmount))throw Error(`settleFx: reservation input differs from canonical quote`);let f=$e(e,t.payer).get(t.inputCurrencyId)??0,p=$e(e,t.recipient).get(t.outputCurrencyId)??0;rs(f,`payer input cash`),rs(p,`recipient output cash`);let m=Math.min(t.maxInputAmount,o.quote.requiredInputForFeasibleOutput,f),h=Math.min(t.desiredOutputAmount,o.quote.feasibleOutputAmount),g=go(c,t.inputCurrencyId,t.outputCurrencyId,h,{maxInputAmount:m}),_=g.requiredInputForFeasibleOutput,v=g.feasibleOutputAmount;if(v===0)return null;if(_===0||_>m||_>o.quote.requiredInputForFeasibleOutput||v>o.quote.feasibleOutputAmount)throw Error(`settleFx: settlement exceeds its reservation`);let y=e.simulationConfig.numeric.moneyEpsilon??1e-9;rs(y,`moneyEpsilon`,!0);let b=c.cash.get(t.inputCurrencyId),x=c.cash.get(t.outputCurrencyId);if(b===void 0||x===void 0)throw Error(`settleFx: missing live FX reserve`);let S=as(f,-_,y,`payer debit`),C=as(b,_,y,`pool input credit`),w=as(x,-v,y,`pool output debit`),T=as(p,v,y,`recipient credit`);if(w<(l===`BASE_TO_QUOTE`?c.minOperationalReserveQuote:c.minOperationalReserveBase))throw Error(`settleFx: pool output would violate operational floor`);if(Math.abs(S-f+(C-b))>y||Math.abs(w-x+(T-p))>y)throw Error(`settleFx: non-conserving observed currency transfer`);let E=et(e,[{actor:t.payer,currencyId:t.inputCurrencyId,delta:-_},{actor:t.recipient,currencyId:t.outputCurrencyId,delta:v}],`settleFx`),D=E.monetaryAuthorities.get(s);if(!D)throw Error(`settleFx: canonical owning authority disappeared`);let O=new Map(c.cash);O.set(t.inputCurrencyId,C),O.set(t.outputCurrencyId,w);let k=new Map(E.monetaryAuthorities);k.set(s,{...D,fxPools:new Map(D.fxPools).set(t.pairId,{...c,cash:O})});let A={...E,monetaryAuthorities:k},j={type:`ACTOR`,actor:t.payer},M={type:`ACTOR`,actor:t.recipient},N={type:`FX_POOL`,owningAuthorityId:s,pairId:t.pairId},P={tick:n.tick,phase:7,type:`FX_INPUT`,transactionId:r,bundleId:t.originatingBundleId,fxSettlementId:t.settlementId,fxReservationRequestId:o.requestId,source:t.payer,currencyId:t.inputCurrencyId,moneyAmount:_,amount:_,fromAccount:j,toAccount:N,reason:t.purpose},F={tick:n.tick,phase:7,type:`FX_OUTPUT`,transactionId:i,bundleId:t.originatingBundleId,fxSettlementId:t.settlementId,fxReservationRequestId:o.requestId,destination:t.recipient,currencyId:t.outputCurrencyId,moneyAmount:v,amount:v,fromAccount:N,toAccount:M,reason:t.purpose};return{world:A,receipt:{settlementId:t.settlementId,pairId:t.pairId,inputCurrencyId:t.inputCurrencyId,outputCurrencyId:t.outputCurrencyId,inputAmount:_,outputAmount:v,desiredOutputAmount:t.desiredOutputAmount,fillRatio:v/t.desiredOutputAmount,spotRate:c.spotRateQuotePerBase,spread:c.transactionSpread,reserveLimited:g.reserveLimited},ledgerLegs:[P,F],transactions:[...n.priorTransactions,P,F]}}function ss(e,t,n){let r=e.transportLinks.get(t.transportLinkId);if(!r)throw Error(`M5 routine loss: missing directed transport link`);let i=r.seed.routinePhysicalLossRate??e.simulationConfig.trade.shipmentLossFromOrdinaryTrade??0;if(!Number.isFinite(i)||i<0||i>=1)throw Error(`M5 routine loss: rate must be finite in [0,1)`);if(i===0)return{survivingShipment:t,destroyedQuantity:0,destruction:null};let a=e.simulationConfig.numeric.quantityEpsilon??1e-9,o=t.quantity;if(!Number.isFinite(a)||a<=0||!Number.isFinite(o)||o<=a)throw Error(`M5 routine loss: invalid physical quantity precision`);let s=o*i,c=o-s,l=o-c;if(!Number.isFinite(s)||!Number.isFinite(c)||!Number.isFinite(l)||c<=a||c>=o||l<=0||Math.abs(c+l-o)>a||Math.abs(l-s)>Math.max(a,2*2**-52*Math.max(1,Math.abs(o))))throw Error(`M5 routine loss: unrepresentable surviving/destroyed split`);return{survivingShipment:{...t,quantity:c},destroyedQuantity:l,destruction:{tick:t.departureTick,phase:7,type:`GOODS_TRANSPORT_LOSS`,transactionId:Ce(`tx:`+n+`:loss`),bundleId:n,source:t.beneficialOwner,goodId:t.goodId,quantity:l,amount:l,sourceRegionId:t.originRegionId,destinationRegionId:t.destinationRegionId,reason:`DISPATCH_ROUTINE_PHYSICAL_LOSS:`+t.id}}}function J(e){throw Error(`Phase-7 same-currency dispatch: `+e)}function cs(e,t){(!Number.isFinite(e)||e<0)&&J(t+` must be finite and nonnegative`)}function ls(e){let t=(e,t)=>e!==void 0&&(typeof e!=`string`||!e.startsWith(t)||e.slice(t.length).trim().length===0);return t(e.bundleId,`tb:`)||t(e.originatingTransactionId,`tx:`)||t(e.fxSettlementId,`fxs:`)}function us(e,t){return t.currencyId!==void 0&&!e.currencies.has(t.currencyId)||t.goodId!==void 0&&!Object.prototype.hasOwnProperty.call(e.definitionRegistry.goods,t.goodId)}function ds(e,t){let n=t=>{if(t===void 0)return!1;if(typeof t!=`object`||!t)return!0;switch(t.type){case`COHORT`:return!e.cohorts.has(t.cohortId);case`CLAN`:return!e.clans.has(t.clanId);case`STATE`:return!e.states.has(t.stateId);case`PRODUCTION_UNIT`:return!e.productionUnits.has(t.productionUnitId);case`MONETARY_AUTHORITY`:return!e.monetaryAuthorities.has(t.authorityId);default:return!0}};return n(t.source)||n(t.destination)||t.sourceRegionId!==void 0&&!e.regions.has(t.sourceRegionId)||t.destinationRegionId!==void 0&&!e.regions.has(t.destinationRegionId)}function fs(e,t,n,r,i){let a=e.regions.get(n);if(a||J(i+` region missing`),t.type===`COHORT`){if(e.cohorts.get(t.cohortId)?.seed.regionKey===a.seed.key)return}else if(t.type===`PRODUCTION_UNIT`){if(e.productionUnits.get(t.productionUnitId)?.seed.regionKey===a.seed.key)return}else if(t.type===`STATE`&&e.states.has(t.stateId)&&r.get(n)===t.stateId)return;J(i+` cannot use goods located in the specified region`)}function ps(e,t,n,r,i){if(t.type===`COHORT`){let a=e.cohorts.get(t.cohortId);return!a||n!==`GENERAL`?J(`invalid cohort goods endpoint`):{...e,cohorts:new Map(e.cohorts).set(t.cohortId,{...a,householdInventory:new Map(a.householdInventory).set(r,i)})}}if(t.type===`STATE`){let a=e.states.get(t.stateId);return!a||n!==`GENERAL`?J(`invalid State goods endpoint`):{...e,states:new Map(e.states).set(t.stateId,{...a,publicInventory:new Map(a.publicInventory).set(r,i)})}}if(t.type===`PRODUCTION_UNIT`){let a=e.productionUnits.get(t.productionUnitId);if(!a||n===`GENERAL`)return J(`invalid ProductionUnit goods endpoint`);let o=n===`INPUT`?`inputInventory`:n===`OUTPUT`?`outputInventory`:`investmentInventory`;return{...e,productionUnits:new Map(e.productionUnits).set(t.productionUnitId,{...a,[o]:new Map(a[o]).set(r,i)})}}return J(`seller has no physical inventory`)}function ms(e,t){let{shipment:n,tick:r,bundleId:i}=t;if(!Number.isSafeInteger(r)||r<0||n.departureTick!==r)return J(`shipment departure tick differs from current Phase-7 tick`);if(typeof i!=`string`||!i.startsWith(`tb:`)||i.slice(3).trim().length===0)return J(`invalid transaction bundle ID`);if(!Array.isArray(t.priorTransactions))return J(`priorTransactions must be the committed journal`);if(!(e.shipments instanceof Map))return J(`canonical shipment registry missing`);ki(e),Oi(e,n);let a=e.definitionRegistry.goods[n.goodId];if(!a||!a.tradable||!Number.isFinite(a.cargoWeightPerUnit)||a.cargoWeightPerUnit<=0||t.cargoWeightPerUnit!==a.cargoWeightPerUnit)return J(`cargo weight must equal canonical tradable GoodDefinition`);let o=ss(e,n,i);if(Oi(e,o.survivingShipment),e.shipments.has(n.id))return J(`duplicate shipment identity`);if(R(n.seller)===R(n.buyer))return J(`seller and buyer must be distinct goods owners`);let s=e.regions.get(n.originRegionId),c=e.regions.get(n.destinationRegionId),l=s.settlementCurrencyId;if(c.settlementCurrencyId!==l||n.invoiceCurrencyId!==l||n.buyerPaymentCurrencyId!==l||n.fxSettlementId!==void 0)return J(`same-currency dispatch must use both regions' live settlement currency and no FX`);if(!(t.phase1EligibleDirectedLinkIds instanceof Set)||!t.phase1EligibleDirectedLinkIds.has(n.transportLinkId))return J(`directed link not authorized by current Phase-1 law`);if(!(t.effectiveJurisdictionByRegion instanceof Map)||!t.effectiveJurisdictionByRegion.has(n.originRegionId)||!t.effectiveJurisdictionByRegion.has(n.destinationRegionId))return J(`current-tick effective jurisdiction is missing`);fs(e,n.seller,n.originRegionId,t.effectiveJurisdictionByRegion,`seller`),fs(e,n.buyer,n.destinationRegionId,t.effectiveJurisdictionByRegion,`buyer`);let u=e.simulationConfig.numeric.quantityEpsilon??1e-9,d=e.simulationConfig.numeric.moneyEpsilon??1e-9;if(!Number.isFinite(u)||u<=0||!Number.isFinite(d)||d<=0)return J(`canonical quantity/money epsilon must be finite and positive`);if(n.quantity<=u)return J(`shipment below quantity epsilon`);let f=He(e,n.seller,t.sellerInventoryBucket,`seller`).get(n.goodId)??0;if(cs(f,`seller opening goods`),n.quantity>f)return J(`insufficient seller goods`);let p=f-n.quantity;if(p<0||p===f||Math.abs(f-p-n.quantity)>u)return J(`seller goods removal loses physical quantity precision`);let m=n.quantity*n.sellerNetUnitPrice,h=Math.abs(m-n.buyerGoodsPaymentAmount),g=Math.min(d,2**-52*Math.max(Math.abs(m),Math.abs(n.buyerGoodsPaymentAmount)));if(!Number.isFinite(m)||n.sellerNetUnitPrice>0&&(m===0||n.buyerGoodsPaymentAmount===0)||h>g)return J(`buyer goods payment contradicts the seller invoice`);if(!(t.remainingCargoWeightByLink instanceof Map))return J(`missing current residual cargo-capacity map`);let _=t.remainingCargoWeightByLink.get(n.transportLinkId);if(_===void 0)return J(`missing link residual capacity`);cs(_,`available cargo capacity`);let v=$i(n.quantity,t.cargoWeightPerUnit);if(v<=0||v>_)return J(`insufficient transport capacity`);let y=_-v;if(y<0||y===_||Math.abs(_-y-v)>u)return J(`cargo use loses physical capacity precision`);let b=t.effectiveJurisdictionByRegion.get(n.originRegionId),x=t.effectiveJurisdictionByRegion.get(n.destinationRegionId);if(b!==null&&!e.states.has(b))return J(`origin jurisdiction State is missing`);if(x!==null&&!e.states.has(x))return J(`destination jurisdiction State is missing`);if(t.effectiveJurisdictionByRegion.size!==e.regions.size||[...e.regions.keys()].some(n=>{if(!t.effectiveJurisdictionByRegion.has(n))return!0;let r=t.effectiveJurisdictionByRegion.get(n);return r!==null&&(r===void 0||!e.states.has(r))}))return J(`current-tick jurisdiction snapshot is incomplete or references an unknown State`);if(b===x&&n.tariffAmount!==0)return J(`same-State route cannot charge an import tariff`);if(x===null&&(n.tariffAmount!==0||n.consumptionTaxAmount!==0))return J(`uncontrolled destination cannot collect State tariff or tax`);let S=x===null?null:{type:`STATE`,stateId:x},C=e.transportLinks.get(n.transportLinkId);if(C.travelTicks===void 0||!Number.isSafeInteger(C.travelTicks)||C.travelTicks<0||!Number.isSafeInteger(r+C.travelTicks)||n.arrivalTick!==r+C.travelTicks)return J(`shipment arrival tick must match current directed link travel duration`);let w=C.feeReceiver??null;if(n.transportFeeAmount>0&&w===null)return J(`positive transport fee has no explicit recipient`);let T=[{suffix:`goods`,type:`TRADE_GOODS_SALE`,amount:n.buyerGoodsPaymentAmount,receiver:n.seller},{suffix:`transport`,type:`TRANSPORT_FEE`,amount:n.transportFeeAmount,receiver:w},{suffix:`tariff`,type:`IMPORT_TARIFF`,amount:n.tariffAmount,receiver:S},{suffix:`tax`,type:`CONSUMPTION_TAX`,amount:n.consumptionTaxAmount,receiver:S}],E=e=>Ce(`tx:`+i+`:`+e),D=T.filter(e=>e.amount>0).map(e=>E(e.suffix));if(D.push(E(`dispatch`)),o.destruction&&D.push(o.destruction.transactionId),D.includes(E(`goods`))||D.push(E(`goods`)),t.priorTransactions.some(e=>!e||typeof e.transactionId!=`string`||!e.transactionId.startsWith(`tx:`)||e.transactionId.slice(3).trim().length===0))return J(`malformed committed journal transaction identity`);if(t.priorTransactions.some(ls))return J(`malformed committed journal reference identity`);if(t.priorTransactions.some(t=>us(e,t)))return J(`committed journal references unknown good or currency`);if(t.priorTransactions.some(t=>ds(e,t)))return J(`committed journal references unknown actor or region`);if(t.priorTransactions.some(e=>e.tick!==r||!Number.isSafeInteger(e.phase)||e.phase<0||e.phase>7))return J(`committed journal contains an out-of-tick or future-phase transaction`);if(t.priorTransactions.some(e=>!Number.isFinite(e.amount)||[e.quantity,e.unitPrice,e.moneyAmount,e.grossMoneyAmount,e.assessedTaxAmount,e.taxAmount].some(e=>e!==void 0&&!Number.isFinite(e))))return J(`committed journal contains non-finite economic amount`);let O=new Set(t.priorTransactions.map(e=>e.transactionId));if(O.size!==t.priorTransactions.length)return J(`duplicate committed journal transaction identity`);if(t.priorTransactions.some(e=>e.bundleId===i)||D.some(e=>O.has(e)))return J(`reused bundle or transaction identity`);let k=T.filter(e=>e.amount>0).map(e=>e.receiver?{legId:E(e.suffix),from:n.buyer,to:e.receiver,currencyId:l,amount:e.amount}:J(`positive money amount missing recipient`)),A=ps(k.length===0?e:gt(e,k),n.seller,t.sellerInventoryBucket,n.goodId,p),j=Object.freeze({...o.survivingShipment,travelTicksAtDispatch:C.travelTicks,routeLinkIds:Object.freeze([...n.routeLinkIds]),seller:Object.freeze({...n.seller}),buyer:Object.freeze({...n.buyer}),beneficialOwner:Object.freeze({...n.beneficialOwner})}),M={...A,shipments:new Map(A.shipments).set(n.id,j)},N=T.filter(e=>e.amount>0||e.suffix===`goods`).map(e=>({tick:r,phase:7,type:e.type,transactionId:E(e.suffix),bundleId:i,source:n.buyer,...e.receiver?{destination:e.receiver}:{},currencyId:l,...e.suffix===`goods`?{goodId:n.goodId,quantity:n.quantity,unitPrice:n.sellerNetUnitPrice}:{},sourceRegionId:n.originRegionId,destinationRegionId:n.destinationRegionId,moneyAmount:e.amount,amount:e.amount,reason:`PHASE7_PREPRICED_TRADE`}));return N.push({tick:r,phase:7,type:`SHIPMENT_DISPATCH`,transactionId:E(`dispatch`),bundleId:i,source:n.seller,destination:n.buyer,goodId:n.goodId,quantity:j.quantity,amount:j.quantity,sourceRegionId:n.originRegionId,destinationRegionId:n.destinationRegionId,reason:`PHASE7_TRANSFER_TO_IN_TRANSIT_STOCK`}),o.destruction&&N.push(o.destruction),{world:M,remainingCargoWeightByLink:new Map(t.remainingCargoWeightByLink).set(n.transportLinkId,y),newTransactions:N,transactions:[...t.priorTransactions,...N]}}function Y(e){throw Error(`Phase-7 cross-currency dispatch: `+e)}function hs(e,t){(!Number.isFinite(e)||e<0)&&Y(t+` must be finite and nonnegative`)}function gs(e,t,n){typeof e==`string`&&e.startsWith(t)&&e.slice(t.length).trim().length!==0||Y(`invalid `+n)}function _s(e,t){if(!Number.isSafeInteger(t.tick)||t.tick<0)return Y(`tick must be a nonnegative safe integer`);if(gs(t.bundleId,`tb:`,`bundle ID`),gs(t.settlementId,`fxs:`,`FX settlement ID`),gs(t.shipmentId,`sh:`,`shipment ID`),!Array.isArray(t.priorTransactions))return Y(`priorTransactions must be the committed journal`);if(!(e.shipments instanceof Map))return Y(`persistent shipment registry missing`);if(ki(e),e.shipments.has(t.shipmentId)||t.priorTransactions.some(e=>e.bundleId===t.bundleId||e.fxSettlementId===t.settlementId))return Y(`replayed shipment, bundle or FX settlement`);if([...e.shipments.values()].some(e=>e.fxSettlementId===t.settlementId))return Y(`FX settlement ID already belongs to in-transit shipment`);if(R(t.seller)===R(t.buyer))return Y(`buyer and seller must be distinct goods owners`);let n=e.regions.get(t.originRegionId),r=e.regions.get(t.destinationRegionId);if(!n||!r||t.originRegionId===t.destinationRegionId||n.settlementCurrencyId===r.settlementCurrencyId)return Y(`two distinct regions with different live currencies are required`);if(!(t.phase1EligibleDirectedLinkIds instanceof Set)||!t.phase1EligibleDirectedLinkIds.has(t.transportLinkId))return Y(`directed transport link is not eligible under current Phase-1 law`);if(!(t.effectiveJurisdictionByRegion instanceof Map)||!t.effectiveJurisdictionByRegion.has(t.originRegionId)||!t.effectiveJurisdictionByRegion.has(t.destinationRegionId))return Y(`current-tick jurisdiction is missing`);fs(e,t.seller,t.originRegionId,t.effectiveJurisdictionByRegion,`seller`),fs(e,t.buyer,t.destinationRegionId,t.effectiveJurisdictionByRegion,`buyer`);let i=e.transportLinks.get(t.transportLinkId);if(!i||i.fromRegionId!==t.originRegionId||i.toRegionId!==t.destinationRegionId)return Y(`directed link endpoints contradict the shipment regions`);if(!(t.remainingCargoWeightByLink instanceof Map))return Y(`missing current cargo residuals`);let a=t.remainingCargoWeightByLink.get(t.transportLinkId);if(a===void 0)return Y(`missing directed link cargo residual`);hs(a,`available cargo`);let o=e.definitionRegistry.goods[t.goodId];if(!o||!o.tradable||!Number.isFinite(o.cargoWeightPerUnit)||o.cargoWeightPerUnit<=0||t.cargoWeightPerUnit!==o.cargoWeightPerUnit)return Y(`cargo weight must equal canonical tradable GoodDefinition`);let s=He(e,t.seller,t.sellerInventoryBucket,`seller`).get(t.goodId)??0;hs(s,`seller opening goods`);let c=t.effectiveJurisdictionByRegion.get(t.originRegionId),l=t.effectiveJurisdictionByRegion.get(t.destinationRegionId);if(c!==null&&!e.states.has(c))return Y(`current origin controller State is missing`);if(l!==null&&!e.states.has(l))return Y(`current destination controller State is missing`);if(t.effectiveJurisdictionByRegion.size!==e.regions.size||[...e.regions.keys()].some(n=>{if(!t.effectiveJurisdictionByRegion.has(n))return!0;let r=t.effectiveJurisdictionByRegion.get(n);return r!==null&&(r===void 0||!e.states.has(r))}))return Y(`incomplete or invalid world-wide Phase-1 jurisdiction`);if(l===null&&(t.tariffPerUnitDest!==0||t.consumptionTaxPerUnitDest!==0))return Y(`uncontrolled destination cannot charge State taxes`);if(c===l&&t.tariffPerUnitDest!==0)return Y(`same-State cross-currency route cannot charge an import tariff`);let u=ns(e,{tick:t.tick,originRegionId:t.originRegionId,destinationRegionId:t.destinationRegionId,buyer:t.buyer,pairId:t.fxPairId,plannedQuantity:t.plannedQuantity,sellerAvailableQuantity:s,remainingCargoWeight:a,cargoWeightPerUnit:t.cargoWeightPerUnit,sourceSellerNetUnitPrice:t.sourceSellerNetUnitPrice,transportFeePerUnitDest:t.transportFeePerUnitDest,tariffPerUnitDest:t.tariffPerUnitDest,consumptionTaxPerUnitDest:t.consumptionTaxPerUnitDest,reservation:t.reservation});if(u===null)return null;let d=e.simulationConfig.numeric.quantityEpsilon??1e-9,f=e.simulationConfig.numeric.moneyEpsilon??1e-9,p=s-u.quantity;if(!Number.isFinite(p)||p<0||p===s||Math.abs(s-p-u.quantity)>d)return Y(`seller goods debit loses physical precision`);let m=$i(u.quantity,t.cargoWeightPerUnit),h=a-m;if(!Number.isFinite(h)||h<0||m<=0||h===a||Math.abs(a-h-m)>d)return Y(`transport capacity debit loses physical precision`);if(i.travelTicks===void 0||!Number.isSafeInteger(i.travelTicks)||i.travelTicks<0||!Number.isSafeInteger(t.tick+i.travelTicks))return Y(`invalid current link travel time`);let g={id:t.shipmentId,goodId:t.goodId,quantity:u.quantity,originRegionId:t.originRegionId,destinationRegionId:t.destinationRegionId,seller:t.seller,buyer:t.buyer,beneficialOwner:t.buyer,routeLinkIds:[t.transportLinkId],transportLinkId:t.transportLinkId,departureTick:t.tick,arrivalTick:t.tick+i.travelTicks,travelTicksAtDispatch:i.travelTicks,status:`IN_TRANSIT`,invoiceCurrencyId:u.outputCurrencyId,buyerPaymentCurrencyId:u.inputCurrencyId,sellerNetUnitPrice:t.sourceSellerNetUnitPrice,buyerGoodsPaymentAmount:u.destinationGoodsFxInputAmount,transportFeeAmount:u.transportFeeAmountDest,tariffAmount:u.tariffAmountDest,consumptionTaxAmount:u.consumptionTaxAmountDest,fxSettlementId:t.settlementId,destinationInventoryBucket:t.destinationInventoryBucket};Oi(e,g);let _=ss(e,g,t.bundleId);Oi(e,_.survivingShipment);let v=l===null?null:{type:`STATE`,stateId:l},y=i.feeReceiver??null;if(u.transportFeeAmountDest>0&&y===null)return Y(`positive transport fee has no explicit recipient`);let b=e=>Ce(`tx:`+t.bundleId+`:`+e),x=b(`goods`),S=b(`dispatch`),C=[{suffix:`transport`,type:`TRANSPORT_FEE`,amount:u.transportFeeAmountDest,receiver:y},{suffix:`tariff`,type:`IMPORT_TARIFF`,amount:u.tariffAmountDest,receiver:v},{suffix:`tax`,type:`CONSUMPTION_TAX`,amount:u.consumptionTaxAmountDest,receiver:v}],w=[x,S,...C.map(e=>b(e.suffix)),..._.destruction?[_.destruction.transactionId]:[]];if(t.priorTransactions.some(e=>!e||typeof e.transactionId!=`string`||!e.transactionId.startsWith(`tx:`)||e.transactionId.slice(3).trim().length===0))return Y(`malformed committed journal transaction identity`);if(t.priorTransactions.some(ls))return Y(`malformed committed journal reference identity`);if(t.priorTransactions.some(t=>us(e,t)))return Y(`committed journal references unknown good or currency`);if(t.priorTransactions.some(t=>ds(e,t)))return Y(`committed journal references unknown actor or region`);if(t.priorTransactions.some(e=>e.tick!==t.tick||!Number.isSafeInteger(e.phase)||e.phase<0||e.phase>7))return Y(`committed journal contains an out-of-tick or future-phase transaction`);if(t.priorTransactions.some(e=>!Number.isFinite(e.amount)||[e.quantity,e.unitPrice,e.moneyAmount,e.grossMoneyAmount,e.assessedTaxAmount,e.taxAmount].some(e=>e!==void 0&&!Number.isFinite(e))))return Y(`committed journal contains non-finite economic amount`);let T=new Set(t.priorTransactions.map(e=>e.transactionId));if(T.size!==t.priorTransactions.length)return Y(`duplicate committed journal transaction identity`);if(w.some(e=>T.has(e)))return Y(`reused journal transaction identity`);let E=C.filter(e=>e.amount>0).map(e=>e.receiver?{legId:b(e.suffix),from:t.buyer,to:e.receiver,currencyId:u.inputCurrencyId,amount:e.amount}:Y(`positive destination charge lacks a recipient`));if(ht([u.destinationGoodsFxInputAmount,...C.map(e=>e.amount)],f)!==u.buyerGrossDebitDest)return Y(`staged destination debits contradict approved FX sizing`);let D=os(e,{settlementId:t.settlementId,payer:t.buyer,recipient:t.seller,pairId:t.fxPairId,inputCurrencyId:u.inputCurrencyId,outputCurrencyId:u.outputCurrencyId,desiredOutputAmount:u.sourceInvoiceAmount,maxInputAmount:u.destinationGoodsFxInputAmount,purpose:`TRADE_GOODS`,originatingBundleId:t.bundleId},{tick:t.tick,reservation:t.reservation,recipientAcceptsOutputCurrency:!0,priorTransactions:t.priorTransactions});if(D===null)return null;if(D.receipt.outputAmount!==u.sourceInvoiceAmount||D.receipt.inputAmount!==u.destinationGoodsFxInputAmount)return Y(`FX underfill or re-quote changed the full seller payment`);let O=$e(D.world,t.buyer).get(u.inputCurrencyId)??0;if(ht(C.map(e=>e.amount),f)>O)return Y(`FX leaves insufficient actual cash for destination fees`);let k=ps(E.length?gt(D.world,E):D.world,t.seller,t.sellerInventoryBucket,t.goodId,p),A=Object.freeze({..._.survivingShipment,seller:Object.freeze({...g.seller}),buyer:Object.freeze({...g.buyer}),beneficialOwner:Object.freeze({...g.beneficialOwner}),routeLinkIds:Object.freeze([...g.routeLinkIds])}),j={...k,shipments:new Map(k.shipments).set(g.id,A)},M={tick:t.tick,phase:7,type:`TRADE_GOODS_SALE`,transactionId:x,bundleId:t.bundleId,source:t.buyer,destination:t.seller,currencyId:u.outputCurrencyId,goodId:g.goodId,quantity:g.quantity,unitPrice:g.sellerNetUnitPrice,moneyAmount:u.sourceInvoiceAmount,amount:u.sourceInvoiceAmount,sourceRegionId:g.originRegionId,destinationRegionId:g.destinationRegionId,fxSettlementId:t.settlementId,reason:`PHASE7_FX_INVOICE_REFERENCE_NONPOSTING`},N=C.filter(e=>e.amount>0).map(e=>({tick:t.tick,phase:7,type:e.type,transactionId:b(e.suffix),bundleId:t.bundleId,source:t.buyer,...e.receiver?{destination:e.receiver}:{},currencyId:u.inputCurrencyId,moneyAmount:e.amount,amount:e.amount,...e.suffix===`tax`?{originatingTransactionId:x}:{},sourceRegionId:g.originRegionId,destinationRegionId:g.destinationRegionId,reason:`PHASE7_PREPRICED_DESTINATION_CHARGE`})),P={tick:t.tick,phase:7,type:`SHIPMENT_DISPATCH`,transactionId:S,bundleId:t.bundleId,source:t.seller,destination:t.buyer,goodId:g.goodId,quantity:A.quantity,amount:A.quantity,sourceRegionId:g.originRegionId,destinationRegionId:g.destinationRegionId,reason:`PHASE7_TRANSFER_TO_IN_TRANSIT_STOCK`},F=[M,...D.ledgerLegs,...N,P,..._.destruction?[_.destruction]:[]];return{world:j,shipment:A,sizing:u,fxReceipt:D.receipt,remainingCargoWeightByLink:new Map(t.remainingCargoWeightByLink).set(t.transportLinkId,h),newTransactions:F,transactions:[...t.priorTransactions,...F]}}function X(e){throw Error(`Phase-7 prepared FX execution: `+e)}function vs(e,t){return e===void 0||t===void 0?e===t:R(e)===R(t)}function ys(e,t){return e===void 0||t===void 0?e===t:e.type===`ACTOR`&&t.type===`ACTOR`?vs(e.actor,t.actor):e.type===`FX_POOL`&&t.type===`FX_POOL`&&e.owningAuthorityId===t.owningAuthorityId&&e.pairId===t.pairId}function bs(e,t,n,r,i,a){let o=t.newTransactions;(t.transactions.length!==e.length+o.length||e.some((e,n)=>t.transactions[n]!==e)||o.some((n,r)=>t.transactions[e.length+r]!==n))&&X(a+`: committed journal is not the exact prior prefix plus new dispatch rows`);let s=[`TRADE_GOODS_SALE`,`FX_INPUT`,`FX_OUTPUT`,`TRANSPORT_FEE`,`IMPORT_TARIFF`,`CONSUMPTION_TAX`],c=o.filter(e=>s.includes(e.type)),l=new Set(e.map(e=>e.transactionId));return(o.some(e=>l.has(e.transactionId)?!0:(l.add(e.transactionId),e.bundleId!==r||e.tick!==n||e.phase!==7||!s.includes(e.type)&&(e.type!==`SHIPMENT_DISPATCH`&&e.type!==`GOODS_TRANSPORT_LOSS`||e.moneyAmount!==void 0||e.currencyId!==void 0||e.grossMoneyAmount!==void 0||e.assessedTaxAmount!==void 0||e.taxAmount!==void 0)))||c.length!==i.length||i.some(e=>{let t=c.filter(t=>t.type===e.type),n=t[0];if(t.length!==1||!n)return!0;let r=n;return n.transactionId!==e.id||n.currencyId!==e.currencyId||n.moneyAmount!==e.amount||n.amount!==e.amount||!Number.isFinite(e.amount)||e.amount<0||!vs(n.source,e.source)||!vs(n.destination,e.destination)||n.sourceRegionId!==e.sourceRegionId||n.destinationRegionId!==e.destinationRegionId||n.fxSettlementId!==e.fxSettlementId||r.fxReservationRequestId!==e.fxReservationRequestId||!ys(r.fromAccount,e.fromAccount)||!ys(r.toAccount,e.toAccount)||n.goodId!==e.goodId||n.quantity!==e.quantity||n.unitPrice!==e.unitPrice||n.originatingTransactionId!==e.originatingTransactionId||n.grossMoneyAmount!==void 0||n.assessedTaxAmount!==void 0||n.taxAmount!==void 0}))&&X(a+`: committed named payment does not match frozen dispatch leg`),c.filter(e=>i.some(t=>t.type===e.type&&t.buyerDebit)).map(e=>e.moneyAmount)}function xs(e,t,n,r,i,a){let o=e.transportLinks.get(t.transportLinkId);o&&o.travelTicks!==void 0||X(`physical receipt lacks frozen travel time`);let s=ss(e,{...t,travelTicksAtDispatch:o.travelTicks},n),c=s.survivingShipment,l=[`id`,`goodId`,`quantity`,`originRegionId`,`destinationRegionId`,`transportLinkId`,`departureTick`,`arrivalTick`,`travelTicksAtDispatch`,`status`,`invoiceCurrencyId`,`buyerPaymentCurrencyId`,`sellerNetUnitPrice`,`buyerGoodsPaymentAmount`,`transportFeeAmount`,`tariffAmount`,`consumptionTaxAmount`,`fxSettlementId`,`destinationInventoryBucket`],u=e=>!!e&&l.every(t=>e[t]===c[t])&&vs(e.seller,c.seller)&&vs(e.buyer,c.buyer)&&vs(e.beneficialOwner,c.beneficialOwner)&&Array.isArray(e.routeLinkIds)&&e.routeLinkIds.length===c.routeLinkIds.length&&c.routeLinkIds.every((t,n)=>e.routeLinkIds[n]===t);(!u(a.world.shipments?.get(t.id))||t.fxSettlementId!==void 0&&!u(a.shipment))&&X(`committed physical shipment does not match frozen dispatch`);let d=i.get(t.transportLinkId),f=a.remainingCargoWeightByLink;(d===void 0||!(f instanceof Map)||f.size!==i.size||f.get(t.transportLinkId)!==d-$i(t.quantity,r)||[...i].some(([e,n])=>e!==t.transportLinkId&&(!f.has(e)||!Object.is(f.get(e),n))))&&X(`committed cargo capacity does not match frozen dispatch`);let p=(e,t)=>{let n=e;return e.type===t.type&&e.transactionId===t.transactionId&&e.bundleId===t.bundleId&&e.tick===t.tick&&e.phase===t.phase&&e.goodId===t.goodId&&e.quantity===t.quantity&&e.amount===t.amount&&e.reason===t.reason&&e.sourceRegionId===t.sourceRegionId&&e.destinationRegionId===t.destinationRegionId&&vs(e.source,t.source)&&vs(e.destination,t.destination)&&e.currencyId===void 0&&e.moneyAmount===void 0&&e.grossMoneyAmount===void 0&&e.assessedTaxAmount===void 0&&e.taxAmount===void 0&&e.unitPrice===void 0&&e.fxSettlementId===void 0&&e.originatingTransactionId===void 0&&n.fxReservationRequestId===void 0&&n.fromAccount===void 0&&n.toAccount===void 0},m=a.newTransactions.filter(e=>e.type===`SHIPMENT_DISPATCH`),h=a.newTransactions.filter(e=>e.type===`GOODS_TRANSPORT_LOSS`),g={type:`SHIPMENT_DISPATCH`,transactionId:Ce(`tx:${n}:dispatch`),bundleId:n,tick:t.departureTick,phase:7,goodId:t.goodId,quantity:c.quantity,amount:c.quantity,source:t.seller,destination:t.buyer,sourceRegionId:t.originRegionId,destinationRegionId:t.destinationRegionId,reason:`PHASE7_TRANSFER_TO_IN_TRANSIT_STOCK`};(m.length!==1||!p(m[0],g)||h.length!==+!!s.destruction||s.destruction&&!p(h[0],s.destruction))&&X(`committed physical journal does not match frozen dispatch`)}function Ss(e,t){(!Number.isFinite(e)||e<0)&&X(t+` must be finite and nonnegative`)}function Cs(e,t,n){return Number.isFinite(e)&&Number.isFinite(t)&&Math.abs(e-t)<=n}function ws(e,t){return Ts(e,t,!0)}function Ts(e,t,n){(!Number.isSafeInteger(t.tick)||t.tick<0)&&X(`invalid tick`);let r=n?t.sameCurrencyTermsByTradePlanId:void 0;n&&!(r instanceof Map)&&X(`mixed plan requires explicit same-currency frozen quotes`);let i=t.quotedFxTermsByLotOrdinal,a=n?t.quotedSameCurrencyTermsByLotOrdinal:void 0;(i!==void 0&&!(i instanceof Map)||a!==void 0&&!(a instanceof Map))&&X(`lot-specific quotes must be keyed by matched ordinal`),Array.isArray(t.priorTransactions)&&t.termsByTradePlanId instanceof Map&&t.fxReservationByLotOrdinal instanceof Map&&t.effectiveJurisdictionByRegion instanceof Map&&t.remainingCargoWeightByLink instanceof Map||X(`missing frozen quote, FX reservations, jurisdiction, capacity or journal`);let o=Qa(e,e.simulationConfig,t.planInput),s=new Map(o.rankedCandidates.map(e=>[e.tradePlanId,e])),c=new Map(t.planInput.opportunities.map(e=>[e.planId,e])),l=new Map(o.aggregate.reservations.map(e=>[e.tradePlanId,e])),u=e.simulationConfig.numeric.quantityEpsilon,d=e.simulationConfig.numeric.moneyEpsilon;(u===void 0||d===void 0||!Number.isFinite(u)||u<0||!Number.isFinite(d)||d<0)&&X(`unresolved canonical numeric tolerances`);for(let e of o.aggregate.reservations){if(e.allocatedQuantity<=0)continue;let t=s.get(e.tradePlanId);(!t||!n&&t.sourceCurrencyId===t.destinationCurrencyId)&&X(`reserved domestic lot requires the mixed-currency coordinator`)}let f=new Map(t.phase8MainIntents.map(e=>[e.id,e])),p=new Set,m=new Set;for(let[e,n]of o.actorMatches.lots.entries()){let r=f.get(n.sellerIntentId),i=f.get(n.buyerIntentId);r&&i&&R(r.actor)===R(n.seller)&&R(i.actor)===R(n.buyer)&&(r.inventoryBucket??`GENERAL`)===n.sellerInventoryBucket&&(i.inventoryBucket??`GENERAL`)===n.buyerInventoryBucket||X(`stale Phase-8 MAIN intent actor/owner or inventory bucket`);let a=s.get(n.tradePlanId);if(a||X(`matched lot lacks a ranked candidate`),a.sourceCurrencyId!==a.destinationCurrencyId){m.add(e);let n=t.fxReservationByLotOrdinal.get(e);(!n||p.has(n.requestId))&&X(`missing or duplicated lot-specific FX reservation`),p.add(n.requestId)}}[...t.fxReservationByLotOrdinal.keys()].some(e=>!Number.isSafeInteger(e)||e<0||!m.has(e))&&X(`orphan or domestic-bound FX lot reservation`);let h=o.actorMatches.lots.length;i&&(i.size!==m.size||[...i.keys()].some(e=>!m.has(e)))&&X(`lot-specific FX quotes must cover every FX match, with no orphans`),a&&(a.size!==h-m.size||[...a.keys()].some(e=>!Number.isSafeInteger(e)||e<0||e>=h||m.has(e)))&&X(`lot-specific domestic quotes must cover every domestic match, with no orphans`);for(let e of[...i?.values()??[],...a?.values()??[]])(!e||!Number.isFinite(e.buyerDebitDest)||e.buyerDebitDest<=0)&&X(`lot-specific quoted buyer debit must be positive and finite`);if(i||a){let e=new Map,n=new Map;for(let[r,s]of o.actorMatches.lots.entries()){let o=m.has(r)?i?.get(r):a?.get(r),l=c.get(s.tradePlanId);l||X(`lot-specific quote lacks prepared opportunity`);let u=o?.buyerDebitDest??s.quantity*l.landedGrossUnitCostDest,f=e.get(s.tradePlanId)??0,p=f+u;(!Number.isFinite(p)||u>0&&p===f)&&X(`lot-specific aggregate buyer debit loses money precision`),e.set(s.tradePlanId,p);let h=t.planInput.actorsByTradePlanId.get(s.tradePlanId)?.buyers.find(e=>e.intent.id===s.buyerIntentId)?.remainingBuyerSpend;(h===void 0||!Number.isFinite(h)||h<0)&&X(`lot-specific BUY intent lacks verified remaining spend`);let g=n.get(s.buyerIntentId)??0,_=g+u;(!Number.isFinite(_)||u>0&&_===g||Math.abs(_-g-u)>d)&&X(`lot-specific cumulative BUY intent debit loses money precision`),_>h&&!Cs(_,h,d)&&X(`lot-specific buyer debit exceeds matched BUY intent remaining spend`),n.set(s.buyerIntentId,_)}for(let t of o.aggregate.reservations)Cs(e.get(t.tradePlanId)??0,t.buyerCashReservedDest,d)||X(`lot-specific buyer debits disagree with accepted aggregate reservation`)}let g=e,_=t.priorTransactions,v=t.remainingCargoWeightByLink,y=[],b=new Map,x=new Map,S=(e,n)=>{let r=Go(e,d),i=Ki(x.get(e.buyerIntentId)??U,r),a=t.planInput.actorsByTradePlanId.get(n)?.buyers.find(t=>t.intent.id===e.buyerIntentId)?.remainingBuyerSpend;(a===void 0||!Number.isFinite(a)||a<0||K(i,W(a))>0)&&X(`buyer destination-currency spend exceeds exact matched BUY intent budget`),x.set(e.buyerIntentId,i),y.push(e);let o=W(e.dispatchedQuantity);for(let t of[e.sellerIntentId,e.buyerIntentId])b.set(t,Ki(b.get(t)??U,o))},C=[];for(let[e,p]of o.actorMatches.lots.entries()){let o=s.get(p.tradePlanId),m=c.get(p.tradePlanId),h=l.get(p.tradePlanId);if(o&&m&&h||X(`matched lot lacks an authorized candidate or opportunity`),o.sourceCurrencyId===o.destinationCurrencyId){n||X(`domestic lot requires mixed coordinator`);let i=a?.get(e),s=i?.terms??r.get(p.tradePlanId);s||X(`matched domestic lot lacks frozen price terms`);for(let[e,t]of Object.entries(s))typeof t!=`number`&&X(e+` must be numeric`),Ss(t,e);s.sellerNetUnitPrice!==o.sourceSellerNetUnitPrice&&X(`domestic seller invoice differs from ranked candidate`);let c=s.sellerNetUnitPrice+s.transportFeePerUnitDest+s.tariffPerUnitDest+s.consumptionTaxPerUnitDest,l=i?.buyerDebitDest??p.quantity*m.landedGrossUnitCostDest,u=l/p.quantity,f=Math.min(d,2**-52*Math.max(1,c,u));(!Number.isFinite(c)||c<=0||!Cs(c,u,f))&&X(`domestic charges disagree with planner's gross quote`);let h=g.transportLinks.get(o.linkId);h&&h.travelTicks!==void 0||X(`domestic trade lacks travel-time evidence`);let y=p.quantity*s.sellerNetUnitPrice,b=p.quantity*s.transportFeePerUnitDest,x=p.quantity*s.tariffPerUnitDest,C=p.quantity*s.consumptionTaxPerUnitDest,w=y+b+x+C,T=l;(![y,b,x,C,w,T].every(Number.isFinite)||w<=0||!Cs(w,T,d))&&X(`domestic buyer debit loses numeric precision`);let E=`sh:m5:${t.tick}:${o.tradePlanId}:${e}`,D=we(`tb:m5:${t.tick}:${o.tradePlanId}:${e}`),O={id:E,originRegionId:o.originRegionId,destinationRegionId:o.destinationRegionId,transportLinkId:o.linkId,routeLinkIds:[o.linkId],goodId:o.goodId,quantity:p.quantity,seller:p.seller,buyer:p.buyer,beneficialOwner:p.buyer,destinationInventoryBucket:p.buyerInventoryBucket,departureTick:t.tick,arrivalTick:t.tick+h.travelTicks,status:`IN_TRANSIT`,invoiceCurrencyId:o.sourceCurrencyId,buyerPaymentCurrencyId:o.destinationCurrencyId,sellerNetUnitPrice:s.sellerNetUnitPrice,buyerGoodsPaymentAmount:y,transportFeeAmount:b,tariffAmount:x,consumptionTaxAmount:C},k=ms(g,{tick:t.tick,bundleId:D,shipment:O,sellerInventoryBucket:p.sellerInventoryBucket,cargoWeightPerUnit:m.cargoWeightPerUnit,phase1EligibleDirectedLinkIds:t.planInput.eligibleDirectedLinkIdsAtPhase1,effectiveJurisdictionByRegion:t.effectiveJurisdictionByRegion,remainingCargoWeightByLink:v,priorTransactions:_}),A=k.world.shipments?.get(E),j=k.newTransactions.filter(e=>e.bundleId===D&&e.type===`TRADE_GOODS_SALE`),M=k.newTransactions.filter(e=>e.bundleId===D&&e.type===`SHIPMENT_DISPATCH`);A&&j.length===1&&M.length===1&&j[0].quantity===p.quantity&&j[0].goodId===o.goodId&&R(j[0].source)===R(p.buyer)&&R(j[0].destination)===R(p.seller)&&M[0].quantity===A.quantity&&R(A.seller)===R(p.seller)&&R(A.buyer)===R(p.buyer)&&R(A.beneficialOwner)===R(p.buyer)&&A.destinationInventoryBucket===p.buyerInventoryBucket&&R(M[0].source)===R(p.seller)&&R(M[0].destination)===R(p.buyer)||X(`committed domestic shipment, owner or journal does not match prepared lot`),xs(g,O,D,m.cargoWeightPerUnit,v,k);let N=t.effectiveJurisdictionByRegion.get(o.destinationRegionId),P=N==null?void 0:{type:`STATE`,stateId:N},F={source:p.buyer,currencyId:o.destinationCurrencyId,sourceRegionId:o.originRegionId,destinationRegionId:o.destinationRegionId,buyerDebit:!0},I=[{...F,type:`TRADE_GOODS_SALE`,id:`tx:${D}:goods`,destination:p.seller,amount:y,goodId:o.goodId,quantity:p.quantity,unitPrice:s.sellerNetUnitPrice},{...F,type:`TRANSPORT_FEE`,id:`tx:${D}:transport`,destination:h.feeReceiver??void 0,amount:b},{...F,type:`IMPORT_TARIFF`,id:`tx:${D}:tariff`,destination:P,amount:x},{...F,type:`CONSUMPTION_TAX`,id:`tx:${D}:tax`,destination:P,amount:C}],L=bs(_,k,t.tick,D,I.filter(e=>e.type===`TRADE_GOODS_SALE`||e.amount>0),`actual domestic buyer debit contradicts gross quote`),ee=L.reduce((e,t)=>e+t,0);Cs(ee,w,d)||X(`actual domestic buyer debit contradicts gross quote`),S({shipmentId:E,sellerIntentId:p.sellerIntentId,buyerIntentId:p.buyerIntentId,originRegionId:o.originRegionId,destinationRegionId:o.destinationRegionId,goodId:o.goodId,dispatchedQuantity:p.quantity,buyerTotalDebitDest:ee,buyerDebitAmountsDest:L},p.tradePlanId),g=k.world,_=k.transactions,v=k.remainingCargoWeightByLink;continue}let y=i?.get(e),x=y?.terms??t.termsByTradePlanId.get(p.tradePlanId),w=t.planInput.fxPairIdByTradePlanId?.get(p.tradePlanId),T=t.fxReservationByLotOrdinal.get(e);x&&w&&T||X(`matched FX lot lacks a pair, FX promise or frozen quote`);for(let[e,t]of Object.entries(x))typeof t!=`number`&&X(e+` must be numeric`),Ss(t,e);(x.sourceSellerNetUnitPrice<=0||x.sourceSellerNetUnitPrice!==o.sourceSellerNetUnitPrice)&&X(`seller invoice differs from ranked candidate`);let{pool:E,owningAuthorityId:D}=vo(g,w),O=go(E,o.destinationCurrencyId,o.sourceCurrencyId,x.sourceSellerNetUnitPrice).requiredInputAmountAtDesiredOutput+x.transportFeePerUnitDest+x.tariffPerUnitDest+x.consumptionTaxPerUnitDest;(!Number.isFinite(O)||O<=0||!Cs(O,(y?.buyerDebitDest??p.quantity*m.landedGrossUnitCostDest)/p.quantity,d))&&X(`actual FX charges disagree with planner's gross quote`);let k=`sh:m5fx:${t.tick}:${o.tradePlanId}:${e}`,A=we(`tb:m5fx:${t.tick}:${o.tradePlanId}:${e}`),j=Te(`fxs:m5fx:${t.tick}:${o.tradePlanId}:${e}`),M=qo(p.quantity,f.get(p.sellerIntentId).desiredQuantity,b.get(p.sellerIntentId)??U,u),N=qo(p.quantity,f.get(p.buyerIntentId).desiredQuantity,b.get(p.buyerIntentId)??U,u),P=Math.min(M,N),F=_s(g,{tick:t.tick,bundleId:A,settlementId:j,shipmentId:k,originRegionId:o.originRegionId,destinationRegionId:o.destinationRegionId,transportLinkId:o.linkId,goodId:o.goodId,seller:p.seller,buyer:p.buyer,sellerInventoryBucket:p.sellerInventoryBucket,destinationInventoryBucket:p.buyerInventoryBucket,plannedQuantity:P,sourceSellerNetUnitPrice:x.sourceSellerNetUnitPrice,cargoWeightPerUnit:m.cargoWeightPerUnit,transportFeePerUnitDest:x.transportFeePerUnitDest,tariffPerUnitDest:x.tariffPerUnitDest,consumptionTaxPerUnitDest:x.consumptionTaxPerUnitDest,fxPairId:w,reservation:T,phase1EligibleDirectedLinkIds:t.planInput.eligibleDirectedLinkIdsAtPhase1,effectiveJurisdictionByRegion:t.effectiveJurisdictionByRegion,remainingCargoWeightByLink:v,priorTransactions:_});if(F===null){C.push(e);continue}let I=F.newTransactions.filter(e=>e.type===`TRADE_GOODS_SALE`),L=F.newTransactions.filter(e=>e.type===`FX_INPUT`),ee=F.newTransactions.filter(e=>e.type===`FX_OUTPUT`),te=F.newTransactions.filter(e=>e.type===`SHIPMENT_DISPATCH`),ne=F.world.shipments?.get(F.shipment.id),re=F.sizing.quantity;(I.length!==1||L.length!==1||ee.length!==1||te.length!==1||!ne||re<=0||re>P||I[0].quantity!==re||I[0].goodId!==o.goodId||R(I[0].source)!==R(p.buyer)||R(I[0].destination)!==R(p.seller)||R(L[0].source)!==R(p.buyer)||R(ee[0].destination)!==R(p.seller)||L[0].fxSettlementId!==j||ee[0].fxSettlementId!==j||R(ne.seller)!==R(p.seller)||R(ne.buyer)!==R(p.buyer)||R(ne.beneficialOwner)!==R(p.buyer)||ne.destinationInventoryBucket!==p.buyerInventoryBucket||te[0].quantity!==ne.quantity||R(te[0].source)!==R(p.seller)||R(te[0].destination)!==R(p.buyer))&&X(`committed FX shipment, owner or journal does not match prepared lot`);let ie=g.transportLinks.get(o.linkId);ie||X(`committed FX shipment lacks directed link`);let ae=t.effectiveJurisdictionByRegion.get(o.destinationRegionId),oe=ae==null?void 0:{type:`STATE`,stateId:ae},se=re*x.sourceSellerNetUnitPrice,ce=go(E,o.destinationCurrencyId,o.sourceCurrencyId,se).requiredInputAmountAtDesiredOutput,le=re*x.transportFeePerUnitDest,ue=re*x.tariffPerUnitDest,de=re*x.consumptionTaxPerUnitDest;ie.travelTicks===void 0&&X(`committed FX shipment lacks travel-time evidence`);let fe={id:k,goodId:o.goodId,quantity:re,originRegionId:o.originRegionId,destinationRegionId:o.destinationRegionId,seller:p.seller,buyer:p.buyer,beneficialOwner:p.buyer,routeLinkIds:[o.linkId],transportLinkId:o.linkId,departureTick:t.tick,arrivalTick:t.tick+ie.travelTicks,travelTicksAtDispatch:ie.travelTicks,status:`IN_TRANSIT`,invoiceCurrencyId:o.sourceCurrencyId,buyerPaymentCurrencyId:o.destinationCurrencyId,sellerNetUnitPrice:x.sourceSellerNetUnitPrice,buyerGoodsPaymentAmount:ce,transportFeeAmount:le,tariffAmount:ue,consumptionTaxAmount:de,fxSettlementId:j,destinationInventoryBucket:p.buyerInventoryBucket};xs(g,fe,A,m.cargoWeightPerUnit,v,F);let pe={type:`FX_POOL`,owningAuthorityId:D,pairId:w},me={source:p.buyer,currencyId:o.destinationCurrencyId,sourceRegionId:o.originRegionId,destinationRegionId:o.destinationRegionId,buyerDebit:!0},he=[{...me,type:`TRADE_GOODS_SALE`,id:`tx:${A}:goods`,destination:p.seller,currencyId:o.sourceCurrencyId,amount:se,goodId:o.goodId,quantity:re,unitPrice:x.sourceSellerNetUnitPrice,fxSettlementId:j,buyerDebit:!1},{type:`FX_INPUT`,id:`tx:fx:${j}:input`,amount:ce,source:p.buyer,currencyId:o.destinationCurrencyId,fxSettlementId:j,fxReservationRequestId:T.requestId,fromAccount:{type:`ACTOR`,actor:p.buyer},toAccount:pe,buyerDebit:!0},{type:`FX_OUTPUT`,id:`tx:fx:${j}:output`,amount:se,destination:p.seller,currencyId:o.sourceCurrencyId,fxSettlementId:j,fxReservationRequestId:T.requestId,fromAccount:pe,toAccount:{type:`ACTOR`,actor:p.seller},buyerDebit:!1},{...me,type:`TRANSPORT_FEE`,id:`tx:${A}:transport`,destination:ie.feeReceiver??void 0,amount:le},{...me,type:`IMPORT_TARIFF`,id:`tx:${A}:tariff`,destination:oe,amount:ue},{...me,type:`CONSUMPTION_TAX`,id:`tx:${A}:tax`,destination:oe,amount:de,originatingTransactionId:`tx:${A}:goods`}],ge=bs(_,F,t.tick,A,he.filter(e=>![`TRANSPORT_FEE`,`IMPORT_TARIFF`,`CONSUMPTION_TAX`].includes(e.type)||e.amount>0),`actual destination buyer cash debit contradicts FX receipt`),z=ge.reduce((e,t)=>e+t,0);(!Cs(z,F.sizing.buyerGrossDebitDest,d)||y&&re===p.quantity&&!Cs(z,y.buyerDebitDest,d))&&X(`actual destination buyer cash debit contradicts FX receipt`),S({shipmentId:F.shipment.id,sellerIntentId:p.sellerIntentId,buyerIntentId:p.buyerIntentId,originRegionId:o.originRegionId,destinationRegionId:o.destinationRegionId,goodId:o.goodId,dispatchedQuantity:re,buyerTotalDebitDest:z,buyerDebitAmountsDest:ge},p.tradePlanId),g=F.world,_=F.transactions,v=F.remainingCargoWeightByLink}let w=Zo(t.phase8MainIntents,y,{quantityEpsilon:u,moneyEpsilon:d});return{world:g,prepared:o,transactions:_,remainingCargoWeightByLink:v,committedLots:y,unfilledLotOrdinals:C,phase8MainIntents:w}}function Es(e,t,n){return Number.isFinite(e)&&Number.isFinite(t)&&Math.abs(e-t)<=Math.min(n,8*2**-52*Math.max(1,Math.abs(e),Math.abs(t)))}function Ds(e,t,n,r){if(!Number.isSafeInteger(t.tick)||t.tick<0||t.phase!==7||!(t.effectiveJurisdictionByRegion instanceof Map))throw Error(`Phase-7 live actual-lot execution requires current tick and jurisdiction`);let i=t.effectiveJurisdictionByRegion,a=r.effectiveJurisdictionByRegion;if(!(a instanceof Map)||a.size!==i.size||[...i].some(([e,t])=>!a.has(e)||a.get(e)!==t))throw Error(`Phase-7 live actual-lot execution cannot replace current Phase-1 jurisdiction`);let o=Vo(e,t,n),s=Po(e,t,n),c=new Map(o.preparedPlan.rankedCandidates.map(e=>[e.tradePlanId,e])),l=e.simulationConfig.numeric.moneyEpsilon;if(l===void 0||!Number.isFinite(l)||l<0)throw Error(`Phase-7 live actual-lot execution needs resolved money precision`);let u=new Map,d=new Map,f=new Map,p=new Map;for(let[e,t]of o.quotes.entries()){let n=c.get(t.lot.tradePlanId),r=t.lot.quantity;if(!n||!Number.isFinite(r)||r<=0||!Es(r*n.sourceSellerNetUnitPrice,t.sellerInvoiceSource,l))throw Error(`Phase-7 live actual-lot invoice disagrees with matched seller`);let i={transportFeePerUnitDest:t.transportFeeDest/r,tariffPerUnitDest:t.importTariffDest/r,consumptionTaxPerUnitDest:t.consumptionTaxDest/r};if(!Object.values(i).every(e=>Number.isFinite(e)&&e>=0))throw Error(`Phase-7 live actual-lot charges cannot be represented per unit`);if(t.fxPairId===null){if(t.originCurrencyId!==t.destinationCurrencyId)throw Error(`Phase-7 live actual-lot cross-currency quote lacks FX`);let r={sellerNetUnitPrice:n.sourceSellerNetUnitPrice,...i};u.set(t.lot.tradePlanId,r),f.set(e,{terms:r,buyerDebitDest:t.buyerDebitDest})}else{if(t.originCurrencyId===t.destinationCurrencyId)throw Error(`Phase-7 live actual-lot same-currency route cannot use FX`);let r={sourceSellerNetUnitPrice:n.sourceSellerNetUnitPrice,...i};d.set(t.lot.tradePlanId,r),p.set(e,{terms:r,buyerDebitDest:t.buyerDebitDest})}}return ws(e,{...r,tick:t.tick,planInput:{...s,concreteQuantityCeilings:o.concreteQuantityCeilings},termsByTradePlanId:d,sameCurrencyTermsByTradePlanId:u,quotedFxTermsByLotOrdinal:p,quotedSameCurrencyTermsByLotOrdinal:f})}function Z(e){throw Error(`M5 shipment delivery: `+e)}function Os(e,t,n){let r=t.beneficialOwner,i=t.destinationInventoryBucket,a=He(e,r,i,`buyer`),o=a.get(t.goodId)??0,s=o+t.quantity,c=s-o;if(!Number.isFinite(o)||o<0||!Number.isFinite(s)||s<=o||!Number.isFinite(c)||Math.abs(c-t.quantity)>n)return Z(`destination goods credit loses quantity precision or overflows`);let l=new Map(a).set(t.goodId,s);switch(r.type){case`COHORT`:{if(i!==`GENERAL`)return Z(`cohort requires GENERAL destination stock`);let t=e.cohorts.get(r.cohortId);return t?{...e,cohorts:new Map(e.cohorts).set(r.cohortId,{...t,householdInventory:l})}:Z(`missing destination cohort`)}case`STATE`:{if(i!==`GENERAL`)return Z(`State requires GENERAL destination stock`);let t=e.states.get(r.stateId);return t?{...e,states:new Map(e.states).set(r.stateId,{...t,publicInventory:l})}:Z(`missing destination State`)}case`PRODUCTION_UNIT`:{let t=e.productionUnits.get(r.productionUnitId);if(!t)return Z(`missing destination ProductionUnit`);if(i===`GENERAL`)return Z(`ProductionUnit requires named stock bucket`);let n=i===`INPUT`?`inputInventory`:i===`OUTPUT`?`outputInventory`:`investmentInventory`;return{...e,productionUnits:new Map(e.productionUnits).set(r.productionUnitId,{...t,[n]:l})}}default:return Z(`beneficial owner has no goods inventory`)}}function ks(e,t){if(!Number.isSafeInteger(t.tick)||t.tick<0||t.phase!==1&&t.phase!==7||!Array.isArray(t.priorTransactions))return Z(`invalid tick, phase or committed journal`);let n=e.simulationConfig.numeric.quantityEpsilon??1e-9;if(!Number.isFinite(n)||n<=0)return Z(`invalid canonical quantity precision`);let r=e.shipments;if(!(r instanceof Map))return Z(`missing canonical shipment registry`);ki(e);let i=[];for(let e of r.values()){if(e.departureTick>t.tick||t.phase===1&&e.departureTick===t.tick)return Z(`shipment exists before its dispatch phase (Phase-7 close)`);if(e.arrivalTick<t.tick)return Z(`overdue shipment was not delivered`);if(e.arrivalTick===t.tick){if(t.phase===1&&e.departureTick>=t.tick)return Z(`same-tick shipment must be delivered in Phase-7 close`);if(t.phase===7&&e.departureTick!==t.tick)return Z(`earlier-tick shipment must be delivered in Phase 1`);i.push(e)}}i.sort((e,t)=>e.arrivalTick-t.arrivalTick||(e.id<t.id?-1:+(e.id>t.id)));let a=new Set;for(let e of t.priorTransactions){if(!e||typeof e.transactionId!=`string`||!e.transactionId.startsWith(`tx:`)||e.transactionId.slice(3).trim().length===0)return Z(`malformed prior transaction identity`);if(a.has(e.transactionId))return Z(`duplicate prior transaction identity`);if(!Number.isSafeInteger(e.tick)||e.tick<0||e.tick>t.tick||!Number.isSafeInteger(e.phase)||e.phase<0||e.phase>15||e.tick===t.tick&&e.phase>t.phase||typeof e.type!=`string`||e.type.trim().length===0||typeof e.amount!=`number`||!Number.isFinite(e.amount)||e.amount<0)return Z(`malformed prior transaction record`);for(let t of[`quantity`,`unitPrice`,`moneyAmount`,`grossMoneyAmount`,`assessedTaxAmount`,`taxAmount`]){let n=e[t];if(n!==void 0&&(typeof n!=`number`||!Number.isFinite(n)||n<0))return Z(`malformed prior transaction flow amount: `+t)}if(e.bundleId!==void 0&&(typeof e.bundleId!=`string`||!e.bundleId.startsWith(`tb:`)||e.bundleId.slice(3).trim().length===0))return Z(`malformed prior transaction bundle identity`);for(let[t,n]of[[`originatingTransactionId`,`tx:`],[`fxSettlementId`,`fxs:`]]){let r=e[t];if(r!==void 0&&(typeof r!=`string`||!r.startsWith(n)||r.slice(n.length).trim().length===0))return Z(`malformed prior transaction linked identity: `+t)}a.add(e.transactionId)}let o=new Set(t.priorTransactions.map(e=>e.bundleId)),s=W(n),c=qi(s),l=new Map,u=e,d=[];for(let e of i){let r=Ce(`tx:delivery:`+e.id),i=we(`tb:delivery:`+e.id);if(a.has(r)||o.has(i))return Z(`duplicate delivery transaction or bundle identity`);let s=R(e.beneficialOwner)+`|`+e.destinationInventoryBucket+`|`+e.goodId,c=He(u,e.beneficialOwner,e.destinationInventoryBucket,`buyer`).get(e.goodId)??0,f=l.get(s)??{goodId:e.goodId,first:c,sum:U,last:c};u=Os(u,e,n);let p=He(u,e.beneficialOwner,e.destinationInventoryBucket,`buyer`).get(e.goodId)??0;l.set(s,{goodId:e.goodId,first:f.first,sum:Ki(f.sum,W(e.quantity)),last:p}),d.push({tick:t.tick,phase:t.phase,type:`SHIPMENT_DELIVERY`,transactionId:r,bundleId:i,destination:e.beneficialOwner,goodId:e.goodId,quantity:e.quantity,amount:e.quantity,sourceRegionId:e.originRegionId,destinationRegionId:e.destinationRegionId,reason:`IN_TRANSIT_TO_`+e.destinationInventoryBucket+`_STOCK:`+e.id})}let f=new Map;for(let{goodId:e,first:t,last:n,sum:r}of l.values()){let i=G(G(W(n),W(t)),r);if(K(i,s)>0||K(i,c)<0)return Z(`cumulative destination goods credit loses quantity precision`);f.set(e,Ki(f.get(e)??U,i))}for(let e of f.values())if(K(e,s)>0||K(e,c)<0)return Z(`aggregate destination goods credit loses quantity precision`);if(i.length>0){let e=new Map(u.shipments);for(let t of i)e.delete(t.id);u={...u,shipments:e},ki(u)}return{world:u,deliveredShipmentIds:i.map(e=>e.id),newTransactions:d,transactions:[...t.priorTransactions,...d]}}function As(e){throw Error(`Phase-7 automatic FX reservation: `+e)}function js(e,t,n,r){if(!Number.isSafeInteger(t)||t<0||!Array.isArray(n))return As(`invalid tick or matched quotes`);let i=e.simulationConfig.numeric.moneyEpsilon;if(i===void 0||!Number.isFinite(i)||i<0)return As(`unresolved money precision`);let a=new Map,o=new Map;for(let[r,i]of n.entries()){if(!i||!i.lot)return As(`missing matched lot evidence`);if(i.fxPairId===null){if(i.originCurrencyId!==i.destinationCurrencyId)return As(`cross-currency lot lacks canonical FX pair`);continue}if(!i.fxPairId||i.originCurrencyId===i.destinationCurrencyId||!Number.isFinite(i.sellerInvoiceSource)||i.sellerInvoiceSource<=0||!Number.isFinite(i.goodsPaymentDest)||i.goodsPaymentDest<=0||!Number.isFinite(i.buyerDebitDest)||i.buyerDebitDest<i.goodsPaymentDest)return As(`invalid cross-currency invoice or FX pair`);let n=vo(e,i.fxPairId).pool;if(![n.baseCurrencyId,n.quoteCurrencyId].includes(i.originCurrencyId)||![n.baseCurrencyId,n.quoteCurrencyId].includes(i.destinationCurrencyId))return As(`matched lot currencies differ from canonical FX pool`);let s=R(i.lot.buyer),c=i.destinationCurrencyId,l=io(s,c),u=$e(e,i.lot.buyer).get(c)??0;if(!Number.isFinite(u)||u<0||i.buyerDebitDest>u)return As(`buyer lacks live destination cash for quoted lot`);if(o.has(l)&&o.get(l)!==u)return As(`inconsistent opening buyer cash authority`);o.set(l,u);let d={requestId:`fx:req:m5:`+t+`:`+r,payerKey:s,priority:-r,fromCurrencyId:c,toCurrencyId:i.originCurrencyId,desiredOutputAmount:i.sellerInvoiceSource,maxInputAmount:u},f=a.get(i.fxPairId)??[];f.push({ordinal:r,quote:i,request:d}),a.set(i.fxPairId,f)}let s=new Map,c=new Map,l=new Map;for(let n of[...a.keys()].sort()){let u=a.get(n),d=new Map;for(let{request:e}of u){let t=io(e.payerKey,e.fromCurrencyId),n=o.get(t),r=s.get(t)??0,i=n-r;if(!Number.isFinite(i)||i<0||r>0&&i===n)return As(`buyer input cash budget loses precision across FX pools`);d.set(t,i)}let f=_o(vo(e,n).pool,u.map(e=>e.request),d,t),p=new Map(u.map(e=>[e.request.requestId,e]));for(let e of f.reservations){let t=p.get(e.requestId);if(!t)return As(`reservation has no matched lot`);if(!r&&(e.quote.feasibleOutputAmount!==t.quote.sellerInvoiceSource||Math.abs(e.quote.requiredInputForFeasibleOutput-t.quote.goodsPaymentDest)>i))return As(`FX liquidity requires quantity shrink and re-quote before dispatch`);l.set(t.ordinal,e)}for(let[e,t]of f.reservedInputByPayerCurrency){let n=s.get(e)??0,r=n+t,a=o.get(e),l=r-n,u=-(n-(r-l)+(t-l)),d=c.get(e)??{sum:0,correction:0},f=d.sum+u,p=d.correction+(Math.abs(d.sum)>=Math.abs(u)?d.sum-f+u:u-f+d.sum);if(a===void 0||!Number.isFinite(r)||r>a||t>0&&r===n||!Number.isFinite(u)||Math.abs(u)>i||!Number.isFinite(f)||!Number.isFinite(p)||Math.abs(f+p)>i)return As(`cumulative FX payer reservation cannot reconcile across pools`);c.set(e,{sum:f,correction:p}),s.set(e,r)}}return new Map([...l].sort(([e],[t])=>e-t))}function Ms(e,t,n){return js(e,t,n,!1)}function Ns(e,t){if(!Number.isFinite(e)||e<=0)throw Error(`Phase-7 desired FX `+t+` must be finite and positive`);return e}function Ps(e,t,n,r,i){if(!Number.isSafeInteger(t)||t<0)throw Error(`Phase-7 desired FX invalid tick`);let a=new Map;for(let e of r){if(!e.tradePlanId||a.has(e.tradePlanId))throw Error(`Phase-7 desired FX duplicate or missing candidate ID`);a.set(e.tradePlanId,e)}let o=e.simulationConfig.numeric.quantityEpsilon;if(o===void 0||!Number.isFinite(o)||o<0)throw Error(`Phase-7 desired FX requires resolved quantity epsilon`);let s=z(o),c=new Map,l=new Set;return Object.freeze(n.map(n=>{let r=a.get(n.tradePlanId),o=i.get(n.tradePlanId);if(!r||!o||!n.sellerIntentId||!n.buyerIntentId||n.sourceCurrencyId===n.destinationCurrencyId||n.sourceCurrencyId!==r.sourceCurrencyId||n.destinationCurrencyId!==r.destinationCurrencyId)throw Error(`Phase-7 desired FX missing or mismatched route evidence`);let u=JSON.stringify([n.tradePlanId,n.sellerIntentId,n.buyerIntentId]);if(l.has(u))throw Error(`Phase-7 desired FX duplicate lot provenance`);l.add(u);let d=Ns(n.desiredQuantity,`quantity`),f=Ns(r.desiredOwnQuantity,`candidate bound`),p=(c.get(n.tradePlanId)??0n)+z(d);if(p>z(f)+s)throw Error(`Phase-7 desired FX aggregate lots exceed candidate bound`);c.set(n.tradePlanId,p);let m=Ns(d*Ns(r.sourceSellerNetUnitPrice,`source NET price`),`invoice`),h=yo(e,o,n.destinationCurrencyId,n.sourceCurrencyId,m,{maxInputAmount:0}),g=Ns(h.requiredInputAmountAtDesiredOutput,`required input`);return Object.freeze({tradePlanId:n.tradePlanId,sellerIntentId:n.sellerIntentId,buyerIntentId:n.buyerIntentId,sourceCurrencyId:n.sourceCurrencyId,destinationCurrencyId:n.destinationCurrencyId,desiredQuantity:d,tick:t,pairId:h.pairId,direction:h.direction,desiredOutputAmount:m,requiredInputAmountAtDesiredOutput:g})}))}function Fs(e,t,n){let r=t.effectiveJurisdictionByRegion;if(!Number.isSafeInteger(t.tick)||t.tick<0||t.phase!==1||!(r instanceof Map)||typeof n!=`function`)throw Error(`Phase-1 trade permission capture requires current Phase-1 law authority`);if(r.size!==e.regions.size)throw Error(`Phase-1 trade permission capture has incomplete jurisdiction`);for(let[t,n]of[...e.regions].sort(([e],[t])=>Is(e,t)))if(!r.has(t)||r.get(t)!==n.controllerStateId||n.controllerStateId!==null&&!e.states.has(n.controllerStateId))throw Error(`Phase-1 trade permission capture has stale jurisdiction`);let i=Object.entries(e.definitionRegistry.goods).filter(([,e])=>e.tradable).sort(([e],[t])=>Is(e,t)),a=new Map;for(let[r,o]of[...e.transportLinks].sort(([e],[t])=>Is(e,t))){let s=e.regions.get(o.fromRegionId),c=e.regions.get(o.toRegionId);if(o.linkId!==r||!s||!c)throw Error(`Phase-1 trade permission capture references an invalid directed link`);let l=new Map;for(let[e]of i){let i=e,a=n(Object.freeze({tick:t.tick,linkId:r,originRegionId:s.regionId,destinationRegionId:c.regionId,originControllerStateId:s.controllerStateId,destinationControllerStateId:c.controllerStateId,goodId:i}));if(a!==void 0){if(a!==null&&(typeof a!=`number`||!Number.isFinite(a)||a<0))throw Error(`Phase-1 trade permission capture requires a finite nonnegative legal cap`);l.set(i,a)}}l.size>0&&a.set(r,l)}return{tick:t.tick,permittedGoodsByDirectedLink:a}}function Is(e,t){return e<t?-1:+(e>t)}function Ls(e,t){if(!Number.isFinite(e)||e<0)throw Error(`Phase-7 route discovery `+t+` must be finite and non-negative`)}function Rs(e,t,n,r){let i=e+t;if(!Number.isFinite(i)||t>0&&(i===e||Math.abs(i-e-t)>n))throw Error(`Phase-7 route discovery `+r+` lost numeric precision`);return i}function zs(e,t){return JSON.stringify([e,t])}function Bs(e,t){let{actor:n,regionId:r}=t.intent,i=e.regions.get(r);if(!i)throw Error(`Phase-7 route discovery intent references an unknown Region`);if(n.type===`COHORT`){let t=e.cohorts.get(n.cohortId);if(!t||t.seed.regionKey!==i.seed.key)throw Error(`Phase-7 route discovery Cohort/Region ownership mismatch`)}else if(n.type===`PRODUCTION_UNIT`){let t=e.productionUnits.get(n.productionUnitId);if(!t||t.seed.regionKey!==i.seed.key)throw Error(`Phase-7 route discovery ProductionUnit/Region ownership mismatch`)}else if(n.type===`STATE`&&!e.states.has(n.stateId))throw Error(`Phase-7 route discovery references an unknown State actor`)}function Vs(e,t,n,r,i){if(!Number.isSafeInteger(t.tick)||t.tick<0||t.phase!==7||!(t.effectiveJurisdictionByRegion instanceof Map)||!r||r.tick!==t.tick||!(r.permittedGoodsByDirectedLink instanceof Map)||!(i instanceof Map))throw Error(`Phase-7 route discovery requires current frozen Phase-1 legal and capacity evidence`);let a=t.effectiveJurisdictionByRegion;if(a.size!==e.regions.size||[...e.regions].some(([t,n])=>!a.has(t)||a.get(t)!==n.controllerStateId||n.controllerStateId!==null&&!e.states.has(n.controllerStateId)))throw Error(`Phase-7 route discovery has stale/invalid Phase-1 jurisdiction`);let o=e.simulationConfig.numeric.quantityEpsilon,s=e.simulationConfig.numeric.moneyEpsilon,c=e.simulationConfig.trade.shipmentMinimumQuantity;if(o===void 0||s===void 0||c===void 0||!Number.isFinite(o)||o<0||!Number.isFinite(s)||s<0||!Number.isFinite(c)||c<=0)throw Error(`Phase-7 route discovery needs resolved numeric/shipment config`);let l=new Map,u=new Map,d=new Map,f=new Set,p=[...n].sort((e,t)=>Is(e.intent.regionId,t.intent.regionId)||Is(e.intent.goodId,t.intent.goodId)||Is(e.intent.side,t.intent.side)||Is(R(e.intent.actor),R(t.intent.actor))||Is(e.intent.id,t.intent.id));for(let t of p){let{intent:n,residualQuantity:r}=t;if(ve(n),Bs(e,t),f.has(n.id))throw Error(`Phase-7 route discovery duplicate residual intent ID`);if(f.add(n.id),Ls(r,`residual quantity`),r>n.desiredQuantity)throw Error(`Phase-7 route discovery residual quantity exceeds original intent`);let i=zs(n.regionId,n.goodId);if(n.side===`SELL`){if(t.remainingBuyerSpend!==void 0)throw Error(`Phase-7 route discovery SELL cannot carry buyer spend`);r>o&&l.set(i,Rs(l.get(i)??0,r,o,`seller quantity`))}else{if(t.remainingBuyerSpend===void 0)throw Error(`Phase-7 route discovery BUY missing committed remaining spend`);if(Ls(t.remainingBuyerSpend,`remaining buyer spend`),t.remainingBuyerSpend>n.maxSpend)throw Error(`Phase-7 route discovery remaining spend exceeds original BUY budget`);r>o&&t.remainingBuyerSpend>s&&(u.set(i,Rs(u.get(i)??0,r,o,`buyer quantity`)),d.set(i,Rs(d.get(i)??0,t.remainingBuyerSpend,s,`buyer spend`)))}}let m=[];for(let[n,a]of[...r.permittedGoodsByDirectedLink].sort(([e],[t])=>Is(e,t))){let r=e.transportLinks.get(n);if(!r||!(a instanceof Map))throw Error(`Phase-7 route discovery permission references an invalid directed link`);let f=e.regions.get(r.fromRegionId),p=e.regions.get(r.toRegionId);if(!f||!p||!t.effectiveJurisdictionByRegion.has(f.regionId)||!t.effectiveJurisdictionByRegion.has(p.regionId)||t.effectiveJurisdictionByRegion.get(f.regionId)!==f.controllerStateId||t.effectiveJurisdictionByRegion.get(p.regionId)!==p.controllerStateId||f.controllerStateId!==null&&!e.states.has(f.controllerStateId)||p.controllerStateId!==null&&!e.states.has(p.controllerStateId))throw Error(`Phase-7 route discovery has stale/invalid Phase-1 jurisdiction`);if(!i.has(n))throw Error(`Phase-7 route discovery missing independently owned infrastructure factor`);let h=i.get(n),g=Qi(r,e.simulationConfig,h),_=Zi(r,h);for(let[t,r]of[...a].sort(([e],[t])=>Is(e,t))){r!==null&&Ls(r,`legal quantity cap`);let i=e.definitionRegistry.goods[t];if(!i)throw Error(`Phase-7 route discovery permission references unknown GoodDefinition`);if(!i.tradable)continue;if(!Number.isFinite(i.cargoWeightPerUnit)||i.cargoWeightPerUnit<=0)throw Error(`Phase-7 route discovery requires positive canonical cargo weight`);let a=l.get(zs(f.regionId,t))??0,h=u.get(zs(p.regionId,t))??0,v=d.get(zs(p.regionId,t))??0,y=l.get(zs(p.regionId,t))??0;if(!g||a<=o||h<=o||v<=s)continue;let b=Math.min(a,h,_/i.cargoWeightPerUnit,r??1/0);if(!Number.isFinite(b)||b<0)throw Error(`Phase-7 route discovery invalid candidate physical cap`);if(b<=o||b<c)continue;let x=(h-Math.min(h,y))/h;if(!Number.isFinite(x)||x<0||x>1)throw Error(`Phase-7 route discovery invalid projected shortage rate`);m.push({planId:JSON.stringify([`m5:route`,n,t]),linkId:n,originRegionId:f.regionId,destinationRegionId:p.regionId,goodId:t,sourceResidualQuantity:a,destinationResidualQuantity:h,destinationRemainingBuyerSpend:v,shortageRateDestination:x,cargoWeightPerUnit:i.cargoWeightPerUnit,physicalQuantityCap:b,...r===null?{}:{legalQuantityCap:r}})}}return m.sort((e,t)=>Is(e.originRegionId,t.originRegionId)||Is(e.destinationRegionId,t.destinationRegionId)||Is(e.goodId,t.goodId)||Is(e.linkId,t.linkId))}function Hs(e,t,n,r){if(!(t instanceof Map)||!(n instanceof Set)||!(r instanceof Map))throw Error(`Phase-7 discovered cargo capacity requires explicit Map/Set evidence`);let i=new Map;for(let a of[...n].sort()){let n=e.transportLinks.get(a);if(!n||!t.has(a)||!r.has(a))throw Error(`Phase-7 discovered route missing current-tick capacity evidence`);let o=r.get(a);if(!Number.isFinite(o)||o<0)throw Error(`Phase-7 discovered remaining cargo must be finite and non-negative`);let s=Zi(n,t.get(a));i.set(a,Math.min(o,s))}return i}function Us(e,t,n,r,i,a){let o=Vs(e,t,n,r,i),s=a===null?o.map(e=>({planId:e.planId,linkId:e.linkId,originRegionId:e.originRegionId,destinationRegionId:e.destinationRegionId,goodId:e.goodId,authorizedAtPhase1:!0,cargoWeightPerUnit:e.cargoWeightPerUnit,shortageRateDestination:e.shortageRateDestination,destinationReferenceGrossUnitPrice:NaN,landedGrossUnitCostDest:NaN,estimatedTransportUnitCostDest:NaN,estimatedTariffRate:0,estimatedFxInputPerSourceCurrency:NaN})):a;if(!Array.isArray(s))throw Error(`Phase-7 route bridge requires explicit quotes or canonical auto-generation`);let c=new Map;for(let e of s){if(!e||typeof e.planId!=`string`||!e.planId||c.has(e.planId))throw Error(`Phase-7 route bridge duplicate or malformed route quote identity`);c.set(e.planId,e)}if(c.size!==o.length)throw Error(`Phase-7 route bridge requires complete discovered route/good quote coverage`);let l=new Set;return{opportunityQuotes:o.map(e=>{let t=c.get(e.planId);if(!t||t.linkId!==e.linkId||t.originRegionId!==e.originRegionId||t.destinationRegionId!==e.destinationRegionId||t.goodId!==e.goodId)throw Error(`Phase-7 route bridge quote does not match authorized directed route/good`);l.add(e.linkId);let{legalQuantityCap:n,shortageRateDestination:r,...i}=t;return{...i,planId:e.planId,linkId:e.linkId,originRegionId:e.originRegionId,destinationRegionId:e.destinationRegionId,goodId:e.goodId,authorizedAtPhase1:!0,cargoWeightPerUnit:e.cargoWeightPerUnit,shortageRateDestination:e.shortageRateDestination,...e.legalQuantityCap===void 0?{}:{legalQuantityCap:e.legalQuantityCap}}}),eligibleDirectedLinkIdsAtPhase1:l}}function Ws(e,t,n,r){if(!Number.isSafeInteger(t.tick)||t.tick<0||t.phase!==7||!Array.isArray(t.transactions))throw Error(`Phase-7 canonical cargo requires a live current-tick Phase-7 journal`);if(!(e.shipments instanceof Map))throw Error(`Phase-7 canonical cargo requires a persistent shipment registry`);if(!(n instanceof Map)||!(r instanceof Set))throw Error(`Phase-7 canonical cargo requires explicit infrastructure and Phase-1 eligibility`);if(t.transactions.some(e=>!e||e.tick!==t.tick||!Number.isSafeInteger(e.phase)||e.phase<0||e.phase>t.phase))throw Error(`Phase-7 canonical cargo requires current-tick chronological journal evidence`);if(t.transactions.some(e=>e.type===`SHIPMENT_DISPATCH`))throw Error(`Phase-7 canonical cargo cannot infer earlier same-tick dispatch capacity use`);for(let n of e.shipments.values()){if(!Number.isSafeInteger(n.departureTick)||n.departureTick<0||n.departureTick>t.tick)throw Error(`Phase-7 canonical cargo cannot trust invalid or future shipment departure tick`);if(n.departureTick===t.tick)throw Error(`Phase-7 canonical cargo cannot infer earlier same-tick shipment capacity use`)}let i=new Map;for(let t of[...r].sort()){let r=e.transportLinks.get(t);if(!r||!n.has(t))throw Error(`Phase-7 canonical cargo missing directed link or infrastructure factor`);i.set(t,Zi(r,n.get(t)))}return i}function Gs(e,t){return e<t?-1:+(e>t)}function Ks(e,t,n){let r=t.effectiveJurisdictionByRegion;if(!Number.isSafeInteger(t.tick)||t.tick<0||t.phase!==1||!(r instanceof Map)||typeof n!=`function`)throw Error(`Phase-1 tariff capture requires current Phase-1 law authority`);if(r.size!==e.regions.size||[...e.regions].some(([t,n])=>!r.has(t)||r.get(t)!==n.controllerStateId||n.controllerStateId!==null&&!e.states.has(n.controllerStateId)))throw Error(`Phase-1 tariff capture has incomplete/stale jurisdiction`);let i=new Set;for(let[t,n]of[...e.transportLinks].sort(([e],[t])=>Gs(e,t))){let r=e.regions.get(n.fromRegionId),a=e.regions.get(n.toRegionId);if(n.linkId!==t||!r||!a)throw Error(`Phase-1 tariff capture references an invalid directed link`);let o=a.controllerStateId;o!==null&&o!==r.controllerStateId&&i.add(o)}let a=Object.entries(e.definitionRegistry.goods).filter(([,e])=>e.tradable).map(([e])=>e).sort(Gs),o=new Map;for(let e of[...i].sort(Gs))for(let r of a){let i=n(Object.freeze({tick:t.tick,destinationStateId:e,goodId:r}));if(i!==void 0){if(typeof i!=`number`||!Number.isFinite(i)||i<0||i>1)throw Error(`Phase-1 tariff capture requires a finite statutory rate in [0, 1]`);o.set(Co(e,r),i)}}return{tick:t.tick,ratesByDestinationStateGood:o}}function qs(e,t){return e<t?-1:+(e>t)}function Js(e,t,n){if(!Number.isSafeInteger(t.tick)||t.tick<0||t.phase!==1||!(t.effectiveJurisdictionByRegion instanceof Map)||!n||typeof n.getConsumptionTaxRate!=`function`||typeof n.getCollectionEfficiency!=`function`)throw Error(`Phase-1 consumption-tax capture requires explicit current-tick policy`);let r=t.effectiveJurisdictionByRegion;if(r.size!==e.regions.size||[...e.regions].some(([t,n])=>!r.has(t)||r.get(t)!==n.controllerStateId||n.controllerStateId!==null&&!e.states.has(n.controllerStateId)))throw Error(`Phase-1 consumption-tax capture has incomplete/stale jurisdiction`);let i=new Set;for(let[t,n]of[...e.transportLinks].sort(([e],[t])=>qs(e,t))){let r=e.regions.get(n.fromRegionId),a=e.regions.get(n.toRegionId);if(n.linkId!==t||!r||!a)throw Error(`Phase-1 consumption-tax capture references an invalid directed link`);a.controllerStateId!==null&&i.add(a.controllerStateId)}let a=Object.entries(e.definitionRegistry.goods).filter(([,e])=>e.tradable).map(([e])=>e).sort(qs),o=new Map,s=new Map;for(let e of[...i].sort(qs)){let t=n.getCollectionEfficiency(e);if(typeof t!=`number`||!Number.isFinite(t)||t<0||t>1)throw Error(`Phase-1 consumption-tax capture needs explicit finite collection efficiency in [0, 1]`);s.set(e,t);for(let t of a){let r=n.getConsumptionTaxRate(e,t);if(typeof r!=`number`||!Number.isFinite(r)||r<0||r>1)throw Error(`Phase-1 consumption-tax capture needs explicit finite statutory rate in [0, 1]`);o.set(So(e,t),r)}}return{tick:t.tick,ratesByDestinationStateGood:o,collectionEfficiencyByState:s}}function Ys(e,t){return JSON.stringify([e,t].sort())}function Xs(e,t){return e<t?-1:+(e>t)}function Zs(e,t){if(!Array.isArray(t))throw Error(`Phase-7 canonical FX pair lookup needs discovered routes`);let n=new Map;for(let[t,r]of[...e.monetaryAuthorities].sort(([e],[t])=>Xs(e,t)))for(let[i,a]of[...r.fxPools].sort(([e],[t])=>Xs(e,t))){let o=Ys(a.baseCurrencyId,a.quoteCurrencyId),s=n.get(o)??[];if(s.push(i),n.set(o,s),a.baseCurrencyId===a.quoteCurrencyId||!e.currencies.has(a.baseCurrencyId)||!e.currencies.has(a.quoteCurrencyId)||!t||!r.authorityId)throw Error(`Phase-7 canonical FX pair registry has invalid currencies or owner`)}let r=new Map,i=new Set;for(let a of[...t].sort((e,t)=>Xs(e.planId,t.planId))){if(!a||typeof a.planId!=`string`||!a.planId||i.has(a.planId))throw Error(`Phase-7 canonical FX pair lookup duplicate or missing plan ID`);i.add(a.planId);let t=e.regions.get(a.originRegionId),o=e.regions.get(a.destinationRegionId);if(!t||!o)throw Error(`Phase-7 canonical FX pair lookup references an unknown Region`);let s=t.settlementCurrencyId,c=o.settlementCurrencyId;if(s===c)continue;let l=n.get(Ys(s,c))??[];if(l.length!==1)throw Error(`Phase-7 canonical FX pair lookup requires exactly one live pool per currency pair`);let u=l[0];vo(e,u),yo(e,u,c,s,0),r.set(a.planId,u)}return r}function Qs(e,t,n){if(!Array.isArray(t)||!(n instanceof Map))throw Error(`Phase-7 canonical FX output requires discovered routes and pair identities`);let r=new Map,i=new Set,a=0;for(let o of[...t].sort((e,t)=>Xs(e.planId,t.planId))){if(!o||typeof o.planId!=`string`||!o.planId||i.has(o.planId))throw Error(`Phase-7 canonical FX output duplicate or missing plan ID`);i.add(o.planId);let t=e.regions.get(o.originRegionId),s=e.regions.get(o.destinationRegionId);if(!t||!s)throw Error(`Phase-7 canonical FX output references an unknown Region`);let c=t.settlementCurrencyId,l=s.settlementCurrencyId,u=n.get(o.planId);if(c===l){if(u!==void 0)throw Error(`Phase-7 canonical same-currency route must not reserve FX`);continue}if(a++,typeof u!=`string`||!u.trim())throw Error(`Phase-7 canonical FX output requires a resolved live pool`);let d=yo(e,u,l,c,0).maxOutputByPoolReserve;if(!Number.isFinite(d)||d<0)throw Error(`Phase-7 canonical FX output pool ceiling is invalid`);let f=Pa(u,c);if(r.has(f)&&r.get(f)!==d)throw Error(`Phase-7 canonical FX output inconsistent shared pool ceiling`);r.set(f,d)}if(n.size!==a)throw Error(`Phase-7 canonical FX output contains surplus pair identities`);return r}function $s(e,t,n,r,i){let a=e.simulationConfig,o=Po(e,t,n),s=sa(e,a,o.opportunities,o.infrastructureFactors,o.eligibleDirectedLinkIdsAtPhase1,o.scorePolicy),c=new Map(o.opportunities.map(e=>[e.planId,e])),l=new Map(r.rankedCandidates.map(e=>[e.tradePlanId,e])),u=new Map(r.aggregate.reservations.map(e=>[e.tradePlanId,e])),d=o.fxPairIdByTradePlanId??new Map,f=s.map(({desiredOwnQuantity:e,...t})=>{let n=c.get(t.tradePlanId);if(!n)throw Error(`Phase-7 actual demand lacks frozen quote`);let r=d.get(t.tradePlanId);return{candidate:{...t,maximumOwnQuantity:e},cargoWeightPerUnit:n.cargoWeightPerUnit,landedGrossUnitCostDest:n.landedGrossUnitCostDest,...r===void 0?{}:{fxPoolPairId:r}}}),p=Ya(qa(e,a,f,o.aggregateBudgets,o.infrastructureFactors,o.eligibleDirectedLinkIdsAtPhase1,new Map(s.map(e=>[e.tradePlanId,l.get(e.tradePlanId)?.maximumOwnQuantity??0])),void 0,i),r.rankedCandidates.map(e=>{let t=e.tradePlanId,n=o.actorsByTradePlanId.get(t),r=c.get(t),a=u.get(t);if(!n||!r||!a)throw Error(`Phase-7 actual demand lacks finite owner evidence`);let s=i.get(t);return{candidate:s===void 0?e:{...e,maximumOwnQuantity:s},reservation:a,...n,landedGrossUnitCostDest:r.landedGrossUnitCostDest}}),f.map(e=>{let t=o.actorsByTradePlanId.get(e.candidate.tradePlanId);if(!t)throw Error(`Phase-7 actual demand lacks pre-FX actor evidence`);return{candidate:e.candidate,...t,landedGrossUnitCostDest:e.landedGrossUnitCostDest,desiredRegionalQuantity:e.candidate.maximumOwnQuantity}}),o.actorBudgets,a);return Ps(e,t.tick,p,s,d)}function ec(e,t,n){return e!==void 0&&t!==void 0&&e.tick===n&&t.tick===n&&t.ratesByDestinationStateGood instanceof Map&&e.ratesByDestinationStateGood.size===t.ratesByDestinationStateGood.size&&[...e.ratesByDestinationStateGood].every(([e,n])=>t.ratesByDestinationStateGood.get(e)===n)}function tc(e){return{tick:e.tick,ratesByDestinationStateGood:new Map(e.ratesByDestinationStateGood)}}function nc(e){return{tick:e.tick,ratesByDestinationStateGood:new Map(e.ratesByDestinationStateGood),collectionEfficiencyByState:new Map(e.collectionEfficiencyByState)}}function rc(e,t,n){return e!==void 0&&t!==void 0&&e.tick===n&&t.tick===n&&t.ratesByDestinationStateGood instanceof Map&&t.collectionEfficiencyByState instanceof Map&&e.ratesByDestinationStateGood.size===t.ratesByDestinationStateGood.size&&e.collectionEfficiencyByState.size===t.collectionEfficiencyByState.size&&[...e.ratesByDestinationStateGood].every(([e,n])=>t.ratesByDestinationStateGood.has(e)&&Object.is(t.ratesByDestinationStateGood.get(e),n))&&[...e.collectionEfficiencyByState].every(([e,n])=>t.collectionEfficiencyByState.has(e)&&Object.is(t.collectionEfficiencyByState.get(e),n))}function ic(e,t){return e===void 0||t===void 0?e===t:rc(e,t,e.tick)}function ac(e){return{tick:e.tick,permittedGoodsByDirectedLink:new Map([...e.permittedGoodsByDirectedLink].map(([e,t])=>[e,new Map(t)]))}}function oc(e,t,n){return e!==void 0&&t!==void 0&&e.tick===n&&t.tick===n&&t.permittedGoodsByDirectedLink instanceof Map&&e.permittedGoodsByDirectedLink.size===t.permittedGoodsByDirectedLink.size&&[...e.permittedGoodsByDirectedLink].every(([e,n])=>{let r=t.permittedGoodsByDirectedLink.get(e);return r instanceof Map&&r.size===n.size&&[...n].every(([e,t])=>r.has(e)&&r.get(e)===t)})}function sc(e,t){return e===void 0||t===void 0?e===t:ec(e,t,e.tick)}function cc(e,t){return e===void 0||t===void 0?e===t:oc(e,t,e.tick)}function lc(e,t){if(!Array.isArray(e.plan.opportunityQuotes))throw Error(`Phase-7 captured trade law requires explicit route quotes`);for(let n of e.plan.opportunityQuotes){let e=t.permittedGoodsByDirectedLink.get(n.linkId);if(!(e instanceof Map)||!e.has(n.goodId))throw Error(`Phase-7 quote lacks captured Phase-1 directed trade permission`);let r=e.get(n.goodId);if(n.legalQuantityCap!==(r===null?void 0:r))throw Error(`Phase-7 quote cannot override captured Phase-1 legal quantity cap`)}}function uc(e,t){return t instanceof Map&&e.size===t.size&&[...e].every(([e,n])=>t.has(e)&&Object.is(t.get(e),n))}function dc(e,t){return t instanceof Map&&e.size===t.size&&[...e].every(([e,n])=>t.has(e)&&Object.is(t.get(e),n))}function fc(e){return{...e.productionMarketIntents===void 0?{}:{productionMarketIntents:e.productionMarketIntents.map(e=>({...e,actor:{...e.actor}}))},...e.householdMarketIntents===void 0?{}:{householdMarketIntents:e.householdMarketIntents.map(e=>({...e,actor:{...e.actor}}))},...e.phase4MarketAllocations===void 0?{}:{phase4MarketAllocations:e.phase4MarketAllocations.map(e=>({...e,seller:{...e.seller},buyer:{...e.buyer}}))}}}function pc(e,t){return yi(e.productionMarketIntents,t.productionMarketIntents)&&yi(e.householdMarketIntents,t.householdMarketIntents)&&yi(e.phase4MarketAllocations,t.phase4MarketAllocations)}function mc(e,t,n,r,i,a,o,s,c,l){let u,d,f,p=new Map;for(let[t,n]of e.shipments??[])p.set(t,bi(n));let m=[],h=[],g=e.shipments===void 0?e:{...e,shipments:new Map(p)},_=ui(g,t,n,r,a,(e,n,r)=>{Si(p,n.shipments);let a=n,g=r;if(e===7){if(c!==void 0&&!rc(f,r.phase1ConsumptionTaxes,r.tick))throw Error(`Phase-7 requires unmodified current-tick Phase-1 consumption taxes`);if(s!==void 0&&!oc(d,r.phase1DirectedTradePermissions,r.tick))throw Error(`Phase-7 requires unmodified current-tick Phase-1 trade permissions`);if(o!==void 0&&!ec(u,r.phase1ImportTariffs,r.tick))throw Error(`M5 Phase-7 requires unmodified current-tick Phase-1 tariff evidence`);let e=new Map(r.marketPrices),n=new Map(r.effectiveJurisdictionByRegion),m=r.phase1ImportTariffs===void 0?void 0:tc(r.phase1ImportTariffs),_=r.phase1DirectedTradePermissions===void 0?void 0:ac(r.phase1DirectedTradePermissions),v=r.phase1ConsumptionTaxes===void 0?void 0:nc(r.phase1ConsumptionTaxes),y=fc(r),b={...r,...fc(r),marketPrices:new Map(e),effectiveJurisdictionByRegion:new Map(n),...m===void 0?{}:{phase1ImportTariffs:tc(m)},..._===void 0?{}:{phase1DirectedTradePermissions:ac(_)},...v===void 0?{}:{phase1ConsumptionTaxes:nc(v)}},x=i(a,b);if(Si(p,a.shipments),!pc(y,b)||!pc(y,r))throw Error(`M5 Phase-7 request builder cannot modify Phase-2/4/5 intent or allocation evidence`);if(!sc(m,b.phase1ImportTariffs)||!sc(m,r.phase1ImportTariffs))throw Error(`M5 Phase-7 request builder cannot modify Phase-1 tariffs`);if(!cc(_,b.phase1DirectedTradePermissions)||!cc(_,r.phase1DirectedTradePermissions))throw Error(`M5 Phase-7 request builder cannot modify Phase-1 trade permissions`);if(!ic(v,b.phase1ConsumptionTaxes)||!ic(v,r.phase1ConsumptionTaxes))throw Error(`M5 Phase-7 request builder cannot modify Phase-1 consumption taxes`);if(!uc(e,b.marketPrices)||!uc(e,r.marketPrices))throw Error(`M5 Phase-7 request builder cannot modify Phase-6 market prices`);if(!dc(n,b.effectiveJurisdictionByRegion)||!dc(n,r.effectiveJurisdictionByRegion))throw Error(`M5 Phase-7 request builder cannot modify Phase-1 jurisdictions`);if(x!==null){if(s!==void 0&&lc(x,d),o!==void 0&&x.policy.phase1ImportTariffs!==void 0)throw Error(`M5 Phase-7 cannot override captured Phase-1 tariffs with caller policy`);if(c!==void 0&&x.policy.phase1ConsumptionTaxes!==void 0)throw Error(`M5 Phase-7 cannot override captured Phase-1 consumption taxes with caller policy`);let i={tick:r.tick,phase:r.phase,marketPrices:e,effectiveJurisdictionByRegion:n,phase1ImportTariffs:o===void 0?x.policy.phase1ImportTariffs:u,phase1ConsumptionTaxes:c===void 0?x.policy.phase1ConsumptionTaxes:f,transportFeeCostPolicy:x.policy.transportFeeCostPolicy},m=x.dispatch.autoReserveFx===!0||l!==void 0?Vo(a,i,x.plan):void 0,_=l===void 0?void 0:$s(a,i,x.plan,m.preparedPlan,m.concreteQuantityCeilings),v;if(x.dispatch.autoReserveFx===!0){if(`fxReservationByLotOrdinal`in x.dispatch)throw Error(`Phase-7 auto FX mode cannot accept external reservations`);v=Ms(a,r.tick,m.quotes)}else{if(!(x.dispatch.fxReservationByLotOrdinal instanceof Map))throw Error(`Phase-7 dispatch requires explicit FX reservations or auto mode`);v=x.dispatch.fxReservationByLotOrdinal}let y={fxReservationByLotOrdinal:v,remainingCargoWeightByLink:x.dispatch.remainingCargoWeightByLink,phase8MainIntents:x.dispatch.phase8MainIntents,effectiveJurisdictionByRegion:n,priorTransactions:r.transactions},b=Ds(a,i,x.plan,y);_!==void 0&&l(new Map(_.map((e,t)=>[t,e]))),a=b.world,h=b.committedLots.map(({shipmentId:e})=>{let n=a.shipments?.get(e);if(!n||n.id!==e||n.departureTick!==t||p.has(n.id))throw Error(`M5 shipment registry disagrees with committed lot `+e);let r=bi(n);return p.set(r.id,r),r}).sort((e,t)=>e.id<t.id?-1:+(e.id>t.id)),g={...r,transactions:b.transactions,phase7MainIntents:b.phase8MainIntents,phase7CommittedLots:Object.freeze(b.committedLots.map(e=>Object.freeze({...e}))),phase7FxReservations:Object.freeze([...v.entries()].sort(([e],[t])=>e-t).map(([,e])=>Object.freeze({...e,quote:Object.freeze({...e.quote})})))}}Si(p,a.shipments),g={...g,phase7DispatchedShipments:Object.freeze(h)}}if(e===1||e===7){let t=ks(a,{tick:g.tick,phase:e,priorTransactions:g.transactions});for(let e of t.deliveredShipmentIds)p.delete(e);for(let e of t.newTransactions)m.push({...e,destination:{...e.destination}});a=t.world,g={...g,transactions:t.transactions}}return e===1&&o!==void 0&&(u=Ks(a,g,o),g={...g,phase1ImportTariffs:{tick:u.tick,ratesByDestinationStateGood:new Map(u.ratesByDestinationStateGood)}}),e===1&&s!==void 0&&(d=Fs(a,g,s),g={...g,phase1DirectedTradePermissions:ac(d)}),e===1&&c!==void 0&&(f=Js(a,g,c),g={...g,phase1ConsumptionTaxes:nc(f)}),{world:a,context:g}});if(_.reconciliationErrors===null){if(Si(p,_.world.shipments),!yi(h,_.context.phase7DispatchedShipments)||!yi(m,_.context.transactions.filter(e=>e.type===`SHIPMENT_DELIVERY`)))throw Error(`M5 shipment dispatch or delivery evidence changed`);if(_.world===g)return Si(p,e.shipments),{..._,world:e}}return _}function hc(e,t,n,r,i,a,o,s,c,l,u){return mc(e,t,l===void 0?n:Ee(n,Ri(l)),r,(e,t)=>{let n=s===void 0||t.phase1DirectedTradePermissions===void 0?void 0:ac(t.phase1DirectedTradePermissions),r=i(e,t);if(r===null)return null;if(s!==void 0){if(r.authorizedRouteDiscovery===void 0)throw Error(`Captured Phase-1 trade law requires canonical route discovery`);if(r.authorizedRouteDiscovery.permissions!==void 0)throw Error(`Caller cannot replace captured Phase-1 trade permissions`)}else if(r.authorizedRouteDiscovery!==void 0&&r.authorizedRouteDiscovery.permissions===void 0)throw Error(`Route discovery requires explicit Phase-1 law without provider`);let a=Ii(e,t),o=r.authorizedRouteDiscovery?.autoGenerateCanonicalRouteQuotes===!0;if(o&&(!Array.isArray(r.plan.opportunityQuotes)||r.plan.opportunityQuotes.length!==0))throw Error(`Phase-7 canonical quote generation cannot accept external route quotes`);let c=r.authorizedRouteDiscovery===void 0?void 0:Us(e,t,a.residualIntents,n??r.authorizedRouteDiscovery.permissions,r.plan.infrastructureFactors,o?null:r.plan.opportunityQuotes),l=r.authorizedRouteDiscovery?.autoResolveCanonicalFxPairs===!0,u=r.authorizedRouteDiscovery?.autoDeriveCanonicalFxOutputBudgets===!0;if(l&&r.plan.fxPairIdByTradePlanId!==void 0)throw Error(`Phase-7 canonical FX discovery cannot accept a caller FX pair map`);if(u){if(!l||r.dispatch.autoReserveFx!==!0)throw Error(`Phase-7 canonical FX output discovery requires canonical pairs and auto reservations`);if(r.plan.fxOutputByPairCurrency!==void 0)throw Error(`Phase-7 canonical FX output discovery cannot accept a caller FX budget`)}let d=(l?Zs(e,c.opportunityQuotes):void 0)??r.plan.fxPairIdByTradePlanId;if(d===void 0)throw Error(`Phase-7 canonical intake requires explicit or discovered FX pair identity`);let f=u?Qs(e,c.opportunityQuotes,d):r.plan.fxOutputByPairCurrency;if(!(f instanceof Map))throw Error(`Phase-7 canonical intake requires explicit or discovered FX output budgets`);let p=r.authorizedRouteDiscovery?.autoDeriveCanonicalCargoCapacity===!0;if(p&&r.dispatch.remainingCargoWeightByLink!==void 0)throw Error(`Phase-7 canonical cargo discovery cannot accept caller cargo residuals`);if(!p&&!(r.dispatch.remainingCargoWeightByLink instanceof Map))throw Error(`Phase-7 canonical intake requires explicit cargo residuals or canonical cargo discovery`);let m=p?Ws(e,t,r.plan.infrastructureFactors,c.eligibleDirectedLinkIdsAtPhase1):c===void 0?r.dispatch.remainingCargoWeightByLink:Hs(e,r.plan.infrastructureFactors,c.eligibleDirectedLinkIdsAtPhase1,r.dispatch.remainingCargoWeightByLink);return{policy:r.policy,plan:{...r.plan,...c===void 0?{}:c,fxPairIdByTradePlanId:d,fxOutputByPairCurrency:f,residualIntents:a.residualIntents},dispatch:{...r.dispatch,remainingCargoWeightByLink:m,phase8MainIntents:a.phase8MainIntents}}},a,o,s,c,u)}function Q(e){throw Error(`M5 FX close: ${e}`)}var gc=(e,t)=>[...e].sort((e,n)=>t(e)<t(n)?-1:+(t(e)>t(n)));function $(e,t,n=0,r=Number.MAX_VALUE){return(!Number.isFinite(e)||e<n||e>r)&&Q(`invalid ${t}`),e}function _c(e){$(e,`cash`);let t=new DataView(new ArrayBuffer(8));t.setFloat64(0,e,!1);let n=t.getBigUint64(0,!1),r=Number(n>>52n&2047n),i=n&(1n<<52n)-1n;return r===0?i:(1n<<52n|i)<<BigInt(r-1)}function vc(e){let t=new Map,n=n=>{for(let[r,i]of n)e.currencies.has(r)||Q(`wallet names unknown currency`),t.set(r,(t.get(r)??0n)+_c(i))};for(let t of e.cohorts.values())n(t.wallet);for(let t of e.productionUnits.values())n(t.wallet);for(let t of e.clans.values())n(t.treasury);for(let t of e.states.values())n(t.treasury);for(let t of e.monetaryAuthorities.values())for(let e of t.fxPools.values())n(e.cash);return t}function yc(e,t){let n=vc(t),r=_c(e.moneyEpsilon);for(let t of new Set([...e.money.keys(),...n.keys()])){let i=(n.get(t)??0n)-(e.money.get(t)??0n);(i>r||i<-r)&&Q(`per-currency conservation mismatch: ${t}`)}}function bc(e){let t=new Set;for(let n of e.monetaryAuthorities.values())for(let e of n.fxPools.keys())t.has(e)&&Q(`duplicate pool ID`),t.add(e);let n=new Set;return gc(t,String).map(t=>{let r=vo(e,t),i=r.pool,a=JSON.stringify([i.baseCurrencyId,i.quoteCurrencyId].sort());(i.baseCurrencyId===i.quoteCurrencyId||n.has(a))&&Q(`duplicate or identical currency pair`),n.add(a),e.currencies.has(i.quoteCurrencyId)||Q(`unknown quote currency`),$(i.spotRateQuotePerBase,`spot`,Number.MIN_VALUE),$(i.transactionSpread,`spread`,0,1-2**-52/2),$(i.targetBaseReserveShare,`target reserve share`,0,1),$(i.flowPressureEma,`flow EMA`,-1,1),$(i.maxRateMovePerTick,`pool max log move`),$(i.minOperationalReserveBase,`base reserve floor`),$(i.minOperationalReserveQuote,`quote reserve floor`),i.cash.has(i.baseCurrencyId)&&i.cash.has(i.quoteCurrencyId)||Q(`missing reserve currency`);for(let[e,t]of i.cash)$(t,`reserve`),e!==i.baseCurrencyId&&e!==i.quoteCurrencyId&&Q(`foreign reserve currency`);return(i.cash.get(i.baseCurrencyId)<i.minOperationalReserveBase||i.cash.get(i.quoteCurrencyId)<i.minOperationalReserveQuote)&&Q(`pool below reserve floor`),{owningAuthorityId:r.owningAuthorityId,pool:{...i,cash:new Map(i.cash)}}})}function xc(e,t){(!Number.isSafeInteger(t)||t<0||!Number.isSafeInteger(t+1))&&Q(`invalid tick`);let n=e.simulationConfig.numeric.moneyEpsilon;return n===void 0&&Q(`missing canonical moneyEpsilon`),$(n,`moneyEpsilon`,Number.MIN_VALUE),{tick:t,pools:bc(e),money:vc(e),moneyEpsilon:n}}function Sc(e,t){let n=e.pool,r=t.pool;return e.owningAuthorityId===t.owningAuthorityId&&n.pairId===r.pairId&&n.baseCurrencyId===r.baseCurrencyId&&n.quoteCurrencyId===r.quoteCurrencyId&&n.spotRateQuotePerBase===r.spotRateQuotePerBase&&n.transactionSpread===r.transactionSpread&&n.targetBaseReserveShare===r.targetBaseReserveShare&&n.flowPressureEma===r.flowPressureEma&&n.maxRateMovePerTick===r.maxRateMovePerTick&&n.minOperationalReserveBase===r.minOperationalReserveBase&&n.minOperationalReserveQuote===r.minOperationalReserveQuote}function Cc(e,t){let n=new Set;for(let t of e)n.has(t.transactionId)&&Q(`duplicate transaction ID`),n.add(t.transactionId);return gc(e.filter(e=>e.type===`FX_INPUT`||e.type===`FX_OUTPUT`),e=>`${e.phase.toString().padStart(2,`0`)}:${e.transactionId}`).map(e=>{let n=e;return(n.tick!==t||!Number.isInteger(n.phase)||n.phase<0||n.phase>10||!n.fxSettlementId||!n.fxReservationRequestId||!n.bundleId||!n.currencyId||!n.fromAccount||!n.toAccount)&&Q(`incomplete or late FX ledger leg`),$(n.moneyAmount,`posted FX money`,Number.MIN_VALUE),n.amount!==n.moneyAmount&&Q(`FX amount disagrees with moneyAmount`),n.type===`FX_INPUT`?n.fromAccount.type===`ACTOR`&&n.toAccount.type===`FX_POOL`&&n.source&&R(n.source)===R(n.fromAccount.actor)||Q(`invalid FX input endpoints`):n.fromAccount.type===`FX_POOL`&&n.toAccount.type===`ACTOR`&&n.destination&&R(n.destination)===R(n.toAccount.actor)||Q(`invalid FX output endpoints`),n})}function wc(e){return JSON.stringify(e.map(e=>[e.transactionId,e.tick,e.phase,e.type,e.fxSettlementId,e.fxReservationRequestId,e.bundleId,e.currencyId,e.moneyAmount,e.fromAccount.type===`ACTOR`?R(e.fromAccount.actor):[e.fromAccount.owningAuthorityId,e.fromAccount.pairId],e.toAccount.type===`ACTOR`?R(e.toAccount.actor):[e.toAccount.owningAuthorityId,e.toAccount.pairId]]))}function Tc(e,t){let n=Math.max(e,t);return n===0?0:(e/n-t/n)/(e/n+t/n)}function Ec(e,t,n){if(e===0)return t===0?.5:0;if(t===0)return 1;let r=Math.log(t)-Math.log(e)-Math.log(n);return r>=0?Math.exp(-r)/(1+Math.exp(-r)):1/(1+Math.exp(r))}function Dc(e,t,n,r){(n.tick!==e.tick||n.phase!==11)&&Q(`requires this tick's Phase 11`),$(r.flowPressureAlpha,`flow alpha`,0,1),$(r.flowCoefficient,`flow coefficient`),$(r.reserveCoefficient,`reserve coefficient`),$(r.maxAbsoluteLogMovePerTick,`max log move`);let i=bc(t);(i.length!==e.pools.length||i.some((t,n)=>!Sc(e.pools[n],t)))&&Q(`pool membership, ownership or opening quote changed before close`),yc(e,t);let a=Cc(n.transactions,n.tick),o=new Map;for(let e of a)o.set(e.fxSettlementId,[...o.get(e.fxSettlementId)??[],e]);let s=new Map;for(let t of n.phase7FxReservations??[]){(t.tick!==n.tick||s.has(t.requestId))&&Q(`stale or duplicate reservation evidence`);let r=t.quote;$(r.desiredOutputAmount,`reserved desired FX output`),$(r.feasibleOutputAmount,`reserved feasible FX output`),$(r.requiredInputForFeasibleOutput,`reserved feasible FX input`),(r.feasibleOutputAmount>r.desiredOutputAmount||r.feasibleOutputAmount===0!=(r.requiredInputForFeasibleOutput===0))&&Q(`inconsistent FX reservation bounds`);let i=e.pools.find(e=>e.pool.pairId===r.pairId)?.pool;(!i||r.spotRate!==i.spotRateQuotePerBase||r.spread!==i.transactionSpread||r.direction!==`BASE_TO_QUOTE`&&r.direction!==`QUOTE_TO_BASE`)&&Q(`reservation quote differs from opening pool`);let a=r.direction===`BASE_TO_QUOTE`,o=go(i,a?i.baseCurrencyId:i.quoteCurrencyId,a?i.quoteCurrencyId:i.baseCurrencyId,r.feasibleOutputAmount,{maxInputAmount:0});r.requiredInputForFeasibleOutput!==o.requiredInputAmountAtDesiredOutput&&Q(`reservation feasible input differs from canonical quote`),s.set(t.requestId,t)}let c=new Set,l=new Map;for(let{pool:t}of e.pools)l.set(t.pairId,{demand:0,supply:0,settlements:0,base:0n,quote:0n});for(let t of o.values()){let n=t.find(e=>e.type===`FX_INPUT`),r=t.find(e=>e.type===`FX_OUTPUT`);t.length===2&&n&&r&&n.bundleId===r.bundleId&&n.phase===r.phase&&n.fxReservationRequestId===r.fxReservationRequestId&&n.toAccount.type===`FX_POOL`&&r.fromAccount.type===`FX_POOL`&&n.toAccount.pairId===r.fromAccount.pairId&&n.toAccount.owningAuthorityId===r.fromAccount.owningAuthorityId||Q(`orphan or mismatched FX pair of legs`);let i=n.toAccount.pairId,a=e.pools.find(e=>e.pool.pairId===i),o=l.get(i);a&&o&&a.owningAuthorityId===n.toAccount.owningAuthorityId||Q(`unknown FX pool endpoint`);let u=a.pool,d=n.currencyId===u.baseCurrencyId&&r.currencyId===u.quoteCurrencyId,f=n.currencyId===u.quoteCurrencyId&&r.currencyId===u.baseCurrencyId;!d&&!f&&Q(`FX legs name incorrect currencies`);let p=s.get(n.fxReservationRequestId);(!p||c.has(p.requestId)||p.quote.pairId!==i||p.payerKey!==R(n.source)||p.quote.direction!==(d?`BASE_TO_QUOTE`:`QUOTE_TO_BASE`)||p.quote.spotRate!==u.spotRateQuotePerBase||p.quote.spread!==u.transactionSpread||n.moneyAmount>p.quote.requiredInputForFeasibleOutput||r.moneyAmount>p.quote.feasibleOutputAmount)&&Q(`FX settlement lacks a matching unspent reservation`);let m=go(u,n.currencyId,r.currencyId,r.moneyAmount,{maxInputAmount:0});n.moneyAmount!==m.requiredInputAmountAtDesiredOutput&&Q(`FX legs disagree with opening spot/spread`),c.add(p.requestId),o.settlements+=1,d?(o.supply=$(o.supply+n.moneyAmount,`filled base supply`),o.base+=_c(n.moneyAmount),o.quote-=_c(r.moneyAmount)):(o.demand=$(o.demand+r.moneyAmount,`filled base demand`),o.base-=_c(r.moneyAmount),o.quote+=_c(n.moneyAmount))}let u=(t,r)=>{let i=e.pools.find(e=>e.pool.pairId===r.pairId)?.pool;i&&r.tick===n.tick||Q(`unknown pool or stale desired FX evidence`),r.direction!==`QUOTE_TO_BASE`&&r.direction!==`BASE_TO_QUOTE`&&Q(`unknown reservation direction`),$(r.desiredOutputAmount,`desired FX output`),$(r.requiredInputAmountAtDesiredOutput,`required desired FX input`);let a=r.direction===`BASE_TO_QUOTE`,o=go(i,a?i.baseCurrencyId:i.quoteCurrencyId,a?i.quoteCurrencyId:i.baseCurrencyId,r.desiredOutputAmount,{maxInputAmount:0});r.requiredInputAmountAtDesiredOutput!==o.requiredInputAmountAtDesiredOutput&&Q(`reservation desired input differs from canonical quote`);let s=t.get(r.pairId)??{demand:0,supply:0,demandUnits:0n,supplyUnits:0n};a?(s.supply=$(s.supply+r.requiredInputAmountAtDesiredOutput,`desired base supply`),s.supplyUnits+=_c(r.requiredInputAmountAtDesiredOutput)):(s.demand=$(s.demand+r.desiredOutputAmount,`desired base demand`),s.demandUnits+=_c(r.desiredOutputAmount)),t.set(r.pairId,s)},d=new Map;for(let t of gc(s.values(),e=>e.requestId)){let n=t.quote,r=e.pools.find(e=>e.pool.pairId===n.pairId)?.pool;r&&n.spotRate===r.spotRateQuotePerBase&&n.spread===r.transactionSpread||Q(`reservation quote differs from opening pool`),u(d,{...n,tick:t.tick})}let f=d,p=n.phase7DesiredFxFlowByLotOrdinal;if(p!==void 0){p instanceof Map||Q(`invalid original desired FX evidence map`),f=new Map;for(let[e,t]of[...p.entries()].sort(([e],[t])=>e-t))(!Number.isSafeInteger(e)||e<0)&&Q(`invalid original FX lot ordinal`),u(f,t);let t=_c(e.moneyEpsilon);for(let[e,n]of d){let r=f.get(e);(!r||n.demandUnits-r.demandUnits>t||n.supplyUnits-r.supplyUnits>t)&&Q(`original desired FX evidence does not cover final reservations`)}}let m=_c(e.moneyEpsilon),h=i.map((t,n)=>{let i=t.pool,a=e.pools[n].pool,o=l.get(i.pairId),s=i.cash.get(i.baseCurrencyId),c=i.cash.get(i.quoteCurrencyId);for(let[e,t,n]of[[_c(s),_c(a.cash.get(i.baseCurrencyId)),o.base],[_c(c),_c(a.cash.get(i.quoteCurrencyId)),o.quote]]){let r=e-t-n;(r>m||r<-m)&&Q(`pool cash does not match FX journal: ${i.pairId}`)}let u=Tc(o.demand,o.supply),d=i.targetBaseReserveShare-Ec(s,c,i.spotRateQuotePerBase),p=o.settlements===0?i.flowPressureEma:(1-r.flowPressureAlpha)*i.flowPressureEma+r.flowPressureAlpha*u,h=o.settlements===0?0:r.flowCoefficient*p+r.reserveCoefficient*d;$(h,`raw log move`,-Number.MAX_VALUE);let g=Math.min(r.maxAbsoluteLogMovePerTick,i.maxRateMovePerTick),_=Math.min(g,Math.max(-g,h)),v=$(i.spotRateQuotePerBase*Math.exp(_),`next spot`,Number.MIN_VALUE);return Object.freeze({pairId:i.pairId,owningAuthorityId:t.owningAuthorityId,baseCurrencyId:i.baseCurrencyId,quoteCurrencyId:i.quoteCurrencyId,baseReserve:s,quoteReserve:c,desiredDemandForBase:f.get(i.pairId)?.demand??0,desiredSupplyOfBase:f.get(i.pairId)?.supply??0,filledDemandForBase:o.demand,filledSupplyOfBase:o.supply,netFlowPressure:u,reserveImbalance:d,previousFlowPressureEma:i.flowPressureEma,nextFlowPressureEma:p,currentSpot:i.spotRateQuotePerBase,nextSpot:v,logMove:_,maxLogMove:g,settlements:o.settlements})});return Object.freeze({tick:n.tick,activateTick:n.tick+1,pools:Object.freeze(h),fxJournal:wc(a)})}function Oc(e,t,n,r){(n.phase!==15||n.tick!==e.tick||r.tick!==n.tick||r.activateTick!==n.tick+1)&&Q(`invalid next-tick quote activation`),wc(Cc(n.transactions,n.tick))!==r.fxJournal&&Q(`FX journal changed after Phase 11`),yc(e,t);let i=bc(t);(i.length!==r.pools.length||i.length!==e.pools.length||i.some((t,n)=>!Sc(e.pools[n],t)))&&Q(`stale FX close`);let a=new Map(t.monetaryAuthorities),o=new Set;for(let e of r.pools){o.has(e.pairId)&&Q(`duplicate prospective close`),o.add(e.pairId),$(e.nextSpot,`prospective spot`,Number.MIN_VALUE),$(e.nextFlowPressureEma,`prospective EMA`,-1,1);let t=i.find(t=>t.pool.pairId===e.pairId);t&&t.owningAuthorityId===e.owningAuthorityId&&t.pool.baseCurrencyId===e.baseCurrencyId&&t.pool.quoteCurrencyId===e.quoteCurrencyId&&t.pool.spotRateQuotePerBase===e.currentSpot&&t.pool.cash.get(e.baseCurrencyId)===e.baseReserve&&t.pool.cash.get(e.quoteCurrencyId)===e.quoteReserve||Q(`pool cash changed after Phase 11`);let n=a.get(e.owningAuthorityId),r=new Map(n.fxPools);r.set(e.pairId,{...t.pool,cash:n.fxPools.get(e.pairId).cash,spotRateQuotePerBase:e.nextSpot,flowPressureEma:e.nextFlowPressureEma}),a.set(n.authorityId,{...n,fxPools:r})}return{...t,monetaryAuthorities:a}}function kc(e,t,n,r,i,a){if(!(i.infrastructureFactors instanceof Map))throw Error(`M5 autonomous regional trade requires explicit infrastructure factors`);let o=new Map(i.infrastructureFactors),s={...i.scorePolicy},c={...i.transportFeeCostPolicy},l=i.closeFxAtPhase11===void 0?void 0:{...i.closeFxAtPhase11},u=l===void 0?void 0:xc(e,t),d,f,p=i.planHouseholdNeedsInPhase2===!0?Zn({taxPolicy:i.procurement.taxPolicy}):null,m=(e,t,r)=>{let i=n(e,t,r);if(t.phase!==2||p===null)return i;if(t.householdMarketIntents!==void 0||t.householdConsumptionPlans!==void 0||i.householdMarketIntents!==void 0||i.householdConsumptionPlans!==void 0)throw Error(`M5 canonical household Phase-2 forbids externally supplied household plans/intents`);return p(e,i,r)},h=i.settleLaborAndProductionInPhase5===!0?{phase2:Pn(),phase3:ur(),wage:Sr({taxPolicy:i.procurement.wageTaxPolicy}),production:Rr()}:null,g=vi((e,t,n)=>{let r=m(e,t,n);if(h===null)return r;if(t.phase===2){if(t.laborSupplyPlans!==void 0||r.laborSupplyPlans!==void 0)throw Error(`M5 autonomous labor forbids externally supplied Phase-2 labor supply`);return h.phase2(e,r,n)}if(t.phase===3){if(t.laborAllocations!==void 0||r.laborAllocations!==void 0)throw Error(`M5 autonomous labor forbids externally supplied Phase-3 labor allocations`);return h.phase3(e,r,n)}if(t.phase===5){if(t.wageSettlements!==void 0||r.wageSettlements!==void 0||t.productionExecutions!==void 0||r.productionExecutions!==void 0||r.productionOutputIntents!==void 0)throw Error(`M5 autonomous labor forbids externally supplied Phase-5 settlement/production`);let i=h.wage(e,r,n);return h.production(e,i,n)}return r},r,i.procurement),_=i.settleMainMarketInPhase8===!0?Wr({getFixtureIntents:(e,t)=>{if(!Array.isArray(t.phase7MainIntents))throw Error(`M5 autonomous Phase-8 requires committed Phase-7 residual intents`);return[...t.phase7MainIntents]},taxPolicy:i.procurement.taxPolicy,enforceLiveWalletBudgets:!0,...i.procurement.collectMarketTelemetry===void 0?{}:{collectTelemetry:i.procurement.collectMarketTelemetry}}):null,v=i.realizeHouseholdConsumptionInPhase9===!0?gi():null,y=(e,t,n)=>{if(t.phase===11&&l!==void 0&&u!==void 0){if(t.fxMonetaryClose!==void 0||t.phase7DesiredFxFlowByLotOrdinal!==void 0)throw Error(`M5 FX close forbids externally supplied monetary close evidence`);if(f===void 0)throw Error(`M5 FX close requires original Phase-7 desired flow evidence`);let n={...t,phase7DesiredFxFlowByLotOrdinal:new Map(f)};return d=Dc(u,e,n,l),{...n,fxMonetaryClose:d}}if(t.phase===9&&v!==null)return v(e,t,n);if(t.phase!==8||_===null)return g.handler(e,t,n);let r=_(e,t,n),i={value:0},a=r.marketAllocations.flatMap(e=>{let n=Ie(e,t.tick,8,i);return n.consumptionTaxTransaction===null||n.consumptionTaxTransaction===void 0?[n.marketSaleTransaction]:[n.marketSaleTransaction,n.consumptionTaxTransaction]});return{...r,transactions:[...r.transactions,...a]}},b=e=>{if(!(e instanceof Map)||f===void 0||e.size!==f.size||[...f].some(([t,n])=>e.get(t)!==n))throw Error(`M5 FX close original desired flow evidence changed after Phase 11`)},x=hc(e,t,y,(e,t,n)=>{if(u!==void 0&&e===11)return t;if(u!==void 0&&e===15){if(d===void 0||n.fxMonetaryClose!==d)throw Error(`M5 FX close requires its own Phase-11 evidence at publication`);b(n.phase7DesiredFxFlowByLotOrdinal);let r=g.applyPhaseTransition(e,t,n);return b(n.phase7DesiredFxFlowByLotOrdinal),Oc(u,r,n,d)}if(e===5&&h!==null){if(!Array.isArray(n.wageSettlements)||!Array.isArray(n.productionExecutions)||!Array.isArray(n.laborAllocations)||!Array.isArray(n.productionPlans))throw Error(`M5 autonomous labor requires canonical Phase-5 settlement/production evidence`);return Ir(xr(t,n.wageSettlements,n.tick,n),n.productionExecutions,n.tick,{productionPlans:n.productionPlans,laborAllocations:n.laborAllocations})}if(e===9&&v!==null){if(!Array.isArray(n.householdConsumptionExecutions))throw Error(`M5 autonomous Phase-9 requires canonical household execution evidence`);return ci(t,n.householdConsumptionExecutions,n.tick)}return e!==8||_===null?g.applyPhaseTransition(e,t,n):Xt(nt(t,n),n)},()=>({policy:{transportFeeCostPolicy:c},plan:{opportunityQuotes:[],eligibleDirectedLinkIdsAtPhase1:new Set,infrastructureFactors:o,scorePolicy:s},dispatch:{autoReserveFx:!0},authorizedRouteDiscovery:{autoGenerateCanonicalRouteQuotes:!0,autoResolveCanonicalFxPairs:!0,autoDeriveCanonicalFxOutputBudgets:!0,autoDeriveCanonicalCargoCapacity:!0}}),a,i.phase1TariffLawProvider,i.phase1TradeLawProvider,i.procurement.taxPolicy,i.procurement.priceConfig,l===void 0?void 0:e=>{if(f!==void 0)throw Error(`M5 FX close received duplicate original Phase-7 desired flow evidence`);f=new Map(e)});return u!==void 0&&x.reconciliationErrors===null&&b(x.context.phase7DesiredFxFlowByLotOrdinal),x}function Ac(e,t){let n=e.recipes[t];return n?Object.entries(n.investmentGoodsPerCapitalUnit??{}).filter(([,e])=>Number.isFinite(e)&&e>0).map(([e,t])=>[e,t]):[]}function jc(e){return{goods:e.goods,recipes:e.recipes,eventDefinitions:e.eventDefinitions,metricDefinitions:e.metricDefinitions,...e.needCategories===void 0?{}:{needCategories:e.needCategories}}}var Mc={Region:`r`,State:`s`,Clan:`c`,Cohort:`pc`,ProductionUnit:`pu`,Market:`m`,TransportLink:`tl`,Currency:`cur`,MonetaryAuthority:`ma`,Shipment:`sh`,Bond:`bond`,EventInstance:`ev`,Good:`good`};function Nc(e){if(typeof e!=`string`||!Object.prototype.hasOwnProperty.call(Mc,e))throw Error(`unknown id kind: ${JSON.stringify(e)}`)}function Pc(e){if(typeof e!=`string`||e.length===0)throw Error(`creationKey must be a non-empty string, got ${JSON.stringify(e)}`)}function Fc(){let e=new Map,t=new Map,n=new Set,r=new Set;return{allocate(i,a){Nc(i),Pc(a);let o=t.get(i);if(o===void 0&&(o=new Set,t.set(i,o)),o.has(a))throw Error(`duplicate creation key ${JSON.stringify(a)} for id kind \"${i}\": each creation key may allocate at most one identity per run`);let s=(e.get(i)??0)+1,c=`${Mc[i]}:${s}`;if(n.has(c)||r.has(c))throw Error(`internal allocator error: id \"${c}\" is already in use`);return e.set(i,s),n.add(c),o.add(a),c},retire(e,t){let i=`${Mc[e]}:`;if(!t.startsWith(i))throw Error(`id \"${t}\" does not belong to id kind \"${e}\"`);if(!n.has(t))throw Error(`cannot retire id \"${t}\": it was never allocated by this allocator`);if(r.has(t))throw Error(`cannot retire id \"${t}\": it is already retired`);r.add(t)},isRetired(e){return r.has(e)},isAllocated(e){return n.has(e)},hasCreationKey(e,n){return Nc(e),Pc(n),t.get(e)?.has(n)??!1}}}var Ic=`UNCONVERTED`;function Lc(e){return e===void 0?Ic:String(e)}var Rc=`NO_REGION`;function zc(e){return e===void 0?Rc:String(e)}var Bc=`NO_BUCKET`;function Vc(e){return e===void 0?Bc:e}function Hc(e,t,n,r){return`${e}:${zc(t)}:${Vc(n)}:${r}`}function Uc(e){return e?R(e):`NONE`}function Wc(e,t,n){let r=n.numeric.reconciliationRelativeTolerance??1e-9,i=new Map,a=new Map,o=new Map,s=new Map,c=new Map;t.records.forEach(e=>{switch(e.type){case`MONEY_ENDOWMENT`:if(e.owner){let t=`${Uc(e.owner)}:${String(e.currencyId)}`,n=i.get(t)??0;i.set(t,n+e.amount)}break;case`FX_POOL_OPENING`:{let t=`FX_POOL:${e.sourceSeedKey}:${e.currencyId}`,n=i.get(t)??0;i.set(t,n+e.amount);break}case`BOND_OPENING_POSITION`:break;case`GOOD_ENDOWMENT`:if(e.owner){let t=Hc(Uc(e.owner),e.regionId,e.inventoryBucket,String(e.goodId)),n=a.get(t)??0;a.set(t,n+e.amount)}break;case`CAPITAL_ENDOWMENT`:if(e.owner){let t=`${Uc(e.owner)}:${Lc(e.goodId)}`,n=o.get(t)??0;o.set(t,n+e.amount)}break;case`POPULATION_ENDOWMENT`:{let t=`POP:${Uc(e.owner)}:${zc(e.regionId)}`,n=s.get(t)??0;s.set(t,n+e.amount);break}case`RESOURCE_ENDOWMENT`:{let t=`RES:${String(e.regionId)}:${String(e.goodId)}`,n=c.get(t)??0;c.set(t,n+e.amount);break}}});let l=new Map,u=new Map,d=new Map,f=new Map,p=new Map,m=new Map;e.regions.forEach((e,t)=>{m.set(e.seed.key,t)}),e.states.forEach(t=>{Object.entries(t.seed.treasury??{}).forEach(([n,r])=>{if(typeof r==`number`){let i=Array.from(e.currencies.entries()).find(([e,t])=>t.seed.key===n)?.[0];if(i){let e=`${`STATE:${t.stateId}`}:${i}`,n=l.get(e)??0;l.set(e,n+r)}}}),Object.entries(t.seed.publicInventory??{}).forEach(([e,n])=>{if(typeof n==`number`){let r=Hc(`STATE:${t.stateId}`,void 0,void 0,e),i=u.get(r)??0;u.set(r,i+n)}})}),e.monetaryAuthorities.forEach(t=>{t.fxPools.forEach((e,n)=>{if(n!==e.pairId||e.baseCurrencyId===e.quoteCurrencyId||e.baseCurrencyId!==t.currencyId||e.cash.size!==2||!e.cash.has(e.baseCurrencyId)||!e.cash.has(e.quoteCurrencyId))throw Error(`Invalid canonical FX pool state under ${t.seed.key}: ${n}`);for(let[r,i]of[[`base`,e.baseCurrencyId],[`quote`,e.quoteCurrencyId]]){let a=e.cash.get(i),o=`FX_POOL:${t.seed.key}.fxPool.${n}.${r}:${i}`;l.set(o,(l.get(o)??0)+a)}}),Object.entries(t.seed.wallet??{}).forEach(([n,r])=>{if(typeof r==`number`){let i=Array.from(e.currencies.entries()).find(([e,t])=>t.seed.key===n)?.[0];if(i){let e=`${`AUTHORITY:${t.authorityId}`}:${i}`,n=l.get(e)??0;l.set(e,n+r)}}})}),e.clans.forEach(t=>{Object.entries(t.seed.treasury??{}).forEach(([n,r])=>{if(typeof r==`number`){let i=Array.from(e.currencies.entries()).find(([e,t])=>t.seed.key===n)?.[0];if(i){let e=`${`CLAN:${t.clanId}`}:${i}`,n=l.get(e)??0;l.set(e,n+r)}}})}),e.cohorts.forEach(t=>{let n={type:`COHORT`,cohortId:t.cohortId},r=m.get(t.seed.regionKey);if(t.seed.population>0){let e=`POP:${Uc(n)}:${zc(r)}`,i=f.get(e)??0;f.set(e,i+t.seed.population)}Object.entries(t.seed.wallet??{}).forEach(([t,r])=>{if(typeof r==`number`){let i=Array.from(e.currencies.entries()).find(([e,n])=>n.seed.key===t)?.[0];if(i){let e=`${Uc(n)}:${i}`,t=l.get(e)??0;l.set(e,t+r)}}}),Object.entries(t.seed.householdInventory??{}).forEach(([e,t])=>{if(typeof t==`number`){let i=Hc(Uc(n),r,void 0,e),a=u.get(i)??0;u.set(i,a+t)}})}),e.productionUnits.forEach(t=>{Object.entries(t.seed.wallet??{}).forEach(([n,r])=>{if(typeof r==`number`){let i=Array.from(e.currencies.entries()).find(([e,t])=>t.seed.key===n)?.[0];if(i){let e=`${`PU:${t.productionUnitId}`}:${i}`,n=l.get(e)??0;l.set(e,n+r)}}});let n=Uc({type:`PRODUCTION_UNIT`,productionUnitId:t.productionUnitId}),r=m.get(t.seed.regionKey),i=(e,t)=>{Object.entries(t??{}).forEach(([t,i])=>{if(typeof i==`number`){let a=Hc(n,r,e,t),o=u.get(a)??0;u.set(a,o+i)}})};if(i(`INPUT`,t.seed.inputInventory),i(`OUTPUT`,t.seed.outputInventory),i(`INVESTMENT`,t.seed.investmentInventory),t.installedCapital>0){let n=`PU:${t.productionUnitId}`,r=Ac(e.definitionRegistry,t.seed.recipeId);if(r.length>0)r.forEach(([e,r])=>{let i=`${n}:${Lc(e)}`,a=d.get(i)??0;d.set(i,a+t.installedCapital*r)});else{let e=`${n}:${Ic}`,r=d.get(e)??0;d.set(e,r+t.installedCapital)}}}),e.regions.forEach((e,t)=>{e.resourceDeposits.forEach((e,n)=>{let r=`RES:${String(t)}:${String(n)}`,i=p.get(r)??0;p.set(r,i+e)})});let h=e=>{let t=i.get(e)??0,n=l.get(e)??0,a=Math.abs(t-n),o=r*Math.max(Math.abs(t),Math.abs(n),1);return!Number.isFinite(r)||!Number.isFinite(t)||!Number.isFinite(n)||!Number.isFinite(o)||!Number.isFinite(a)?{success:!1,errorMessage:`Money reconciliation failed for ${e}: non-finite reconciliation evidence`,details:{category:`MONEY`,key:e,expected:t,actual:n,tolerance:o,residual:a}}:a>o?{success:!1,errorMessage:`Money reconciliation failed for ${e}`,details:{category:`MONEY`,key:e,expected:t,actual:n,tolerance:o,residual:a}}:null},g=e=>{let t=a.get(e)??0,n=u.get(e)??0,i=Math.abs(t-n),o=r*Math.max(Math.abs(t),Math.abs(n),1);return i>o?{success:!1,errorMessage:`Good reconciliation failed for ${e}`,details:{category:`GOOD`,key:e,expected:t,actual:n,tolerance:o,residual:i}}:null},_=e=>{let t=o.get(e)??0,n=d.get(e)??0,i=Math.abs(t-n),a=r*Math.max(Math.abs(t),Math.abs(n),1);return i>a?{success:!1,errorMessage:`Capital reconciliation failed for ${e}`,details:{category:`CAPITAL`,key:e,expected:t,actual:n,tolerance:a,residual:i}}:null};for(let e of i.keys()){let t=h(e);if(t)return t}for(let e of l.keys())if(!i.has(e)){let t=h(e);if(t)return t}for(let e of a.keys()){let t=g(e);if(t)return t}for(let e of u.keys())if(!a.has(e)){let t=g(e);if(t)return t}for(let e of o.keys()){let t=_(e);if(t)return t}for(let e of d.keys())if(!o.has(e)){let t=_(e);if(t)return t}for(let e of s.keys()){let t=s.get(e)??0,n=f.get(e)??0,i=Math.abs(t-n),a=r*Math.max(Math.abs(t),Math.abs(n),1);if(i>a)return{success:!1,errorMessage:`Population reconciliation failed for ${e}`,details:{category:`POPULATION`,key:e,expected:t,actual:n,tolerance:a,residual:i}}}for(let e of f.keys())if(!s.has(e)){let t=s.get(e)??0,n=f.get(e)??0,i=Math.abs(t-n),a=r*Math.max(Math.abs(t),Math.abs(n),1);if(i>a)return{success:!1,errorMessage:`Population reconciliation failed for ${e}`,details:{category:`POPULATION`,key:e,expected:t,actual:n,tolerance:a,residual:i}}}let v=e=>{let t=c.get(e)??0,n=p.get(e)??0,i=Math.abs(t-n),a=r*Math.max(Math.abs(t),Math.abs(n),1);return!Number.isFinite(r)||!Number.isFinite(t)||!Number.isFinite(n)||!Number.isFinite(a)||!Number.isFinite(i)?{success:!1,errorMessage:`Resource reconciliation failed for ${e}: non-finite reconciliation evidence`,details:{category:`RESOURCE`,key:e,expected:t,actual:n,tolerance:a,residual:i}}:i>a?{success:!1,errorMessage:`Resource reconciliation failed for ${e}`,details:{category:`RESOURCE`,key:e,expected:t,actual:n,tolerance:a,residual:i}}:null};for(let e of c.keys()){let t=v(e);if(t)return t}for(let e of p.keys())if(!c.has(e)){let t=v(e);if(t)return t}return{success:!0}}function Gc(e,t,n){e.set(t,(e.get(t)??0)+n)}function Kc(e){return e.inventoryBucket??`SOLE`}function qc(e){let t=new Map,n=new Map;for(let r of e.records)if(r.type===`MONEY_ENDOWMENT`){let e=R(r.owner),n=t.get(e);n||(n=new Map,t.set(e,n)),Gc(n,r.currencyId,r.amount)}else if(r.type===`GOOD_ENDOWMENT`){let e=R(r.owner),t=n.get(e);t||(t=new Map,n.set(e,t));let i=Kc(r),a=t.get(i);a||(a=new Map,t.set(i,a)),Gc(a,r.goodId,r.amount)}return{money:t,goods:n}}function Jc(e,t){return e.get(t)??new Map}function Yc(e,t,n){return e.get(t)?.get(n)??new Map}function Xc(e,t){let{money:n,goods:r}=qc(e);for(let[e,r]of t.clans){let i=R({type:`CLAN`,clanId:e});t.clans.set(e,{...r,treasury:Jc(n,i)})}for(let[e,i]of t.cohorts){let a=R({type:`COHORT`,cohortId:e});t.cohorts.set(e,{...i,wallet:Jc(n,a),householdInventory:Yc(r,a,`SOLE`)})}for(let[e,i]of t.productionUnits){let a=R({type:`PRODUCTION_UNIT`,productionUnitId:e});t.productionUnits.set(e,{...i,wallet:Jc(n,a),inputInventory:Yc(r,a,`INPUT`),outputInventory:Yc(r,a,`OUTPUT`),investmentInventory:Yc(r,a,`INVESTMENT`)})}for(let[e,i]of t.states){let a=R({type:`STATE`,stateId:e});t.states.set(e,{...i,treasury:Jc(n,a),publicInventory:Yc(r,a,`SOLE`)})}}function Zc(e){let t=new Map(e.currencies.map(e=>[e.key,e])),n=new Map,r=new Set;for(let i of e.monetaryAuthorities)for(let e of i.fxPools??[]){let a=`FxPool \"${e.key}\" of MonetaryAuthority \"${i.key}\"`;if(typeof e.key!=`string`||e.key.trim().length===0)throw Error(`MonetaryAuthority \"${i.key}\" has an FX pool without a nonempty key`);if(r.has(e.key))throw Error(`FX pool key \"${e.key}\" is declared more than once`);if(r.add(e.key),!t.has(e.baseCurrencyKey))throw Error(`${a}: baseCurrencyKey \"${e.baseCurrencyKey}\" references an unknown Currency`);if(!t.has(e.quoteCurrencyKey))throw Error(`${a}: quoteCurrencyKey \"${e.quoteCurrencyKey}\" references an unknown Currency`);if(e.baseCurrencyKey===e.quoteCurrencyKey)throw Error(`${a}: baseCurrencyKey and quoteCurrencyKey must be distinct`);if(i.currencyKey!==e.baseCurrencyKey||t.get(e.baseCurrencyKey)?.issuerAuthorityKey!==i.key)throw Error(`${a}: the FX pool must belong to the issuing authority of its baseCurrencyKey`);let o=JSON.stringify([e.baseCurrencyKey,e.quoteCurrencyKey]),s=n.get(o);if(s!==void 0)throw Error(`${a}: duplicate oriented FX pair already declared by ${s}`);if(n.set(o,a),typeof e.cash!=`object`||e.cash===null||Array.isArray(e.cash))throw Error(`${a}: cash must be a wallet keyed by base and quote currencies`);let c=Object.keys(e.cash);if(c.length!==2||!c.includes(e.baseCurrencyKey)||!c.includes(e.quoteCurrencyKey))throw Error(`${a}: cash must have exactly baseCurrencyKey and quoteCurrencyKey entries`);for(let t of c){let n=e.cash[t];if(typeof n!=`number`||!Number.isFinite(n)||n<0)throw Error(`${a}: cash[\"${t}\"] must be non-negative and finite`)}if(!Number.isFinite(e.spotRateQuotePerBase)||e.spotRateQuotePerBase<=0)throw Error(`${a}: spotRateQuotePerBase must be positive and finite`);if(!Number.isFinite(e.transactionSpread)||e.transactionSpread<0||e.transactionSpread>=1)throw Error(`${a}: transactionSpread must be in [0,1) and finite`);if(!Number.isFinite(e.targetBaseReserveShare)||e.targetBaseReserveShare<0||e.targetBaseReserveShare>1)throw Error(`${a}: targetBaseReserveShare must be in [0,1] and finite`);if(!Number.isFinite(e.flowPressureEma))throw Error(`${a}: flowPressureEma must be finite`);for(let t of[`minOperationalReserveBase`,`minOperationalReserveQuote`,`maxRateMovePerTick`]){let n=e[t];if(!Number.isFinite(n)||n<0)throw Error(`${a}: ${t} must be non-negative and finite`)}}}new Set(C);function Qc(e){let n=new Set(Object.keys(e.goods??{}));for(let[n,r]of Object.entries(e.goods??{}))if(!t(r.cargoWeightPerUnit)||r.cargoWeightPerUnit<=0)throw Error(`GoodDefinition \"${n}\": cargoWeightPerUnit must be a strictly positive finite number, got ${pl(r.cargoWeightPerUnit)}`);al(e.needCategories,n),Object.entries(e.recipes??{}).forEach(([e,r])=>{if(!n.has(r.outputGoodId))throw Error(`RecipeDefinition \"${e}\": outputGoodId \"${r.outputGoodId}\" references a Good the DefinitionPack does not declare`);if(!t(r.outputPerBatch)||r.outputPerBatch<=0)throw Error(`RecipeDefinition \"${e}\": outputPerBatch must be a positive finite number, got ${pl(r.outputPerBatch)}`);if(r.inputsPerBatch&&Object.entries(r.inputsPerBatch).forEach(([r,i])=>{if(!n.has(r))throw Error(`RecipeDefinition \"${e}\": inputsPerBatch[\"${r}\"] references a Good the DefinitionPack does not declare`);if(!t(i)||i<=0)throw Error(`RecipeDefinition \"${e}\": inputsPerBatch[\"${r}\"] must be a strictly positive finite number, got ${pl(i)}`)}),!t(r.laborPerBatch)||r.laborPerBatch<0)throw Error(`RecipeDefinition \"${e}\": laborPerBatch must be a non-negative finite number, got ${pl(r.laborPerBatch)}`);if(!t(r.batchesPerCapitalUnit)||r.batchesPerCapitalUnit<=0)throw Error(`RecipeDefinition \"${e}\": batchesPerCapitalUnit must be a positive finite number, got ${pl(r.batchesPerCapitalUnit)}`);if(!t(r.minimumStartupCapital)||r.minimumStartupCapital<0)throw Error(`RecipeDefinition \"${e}\": minimumStartupCapital must be a non-negative finite number, got ${pl(r.minimumStartupCapital)}`);if(r.minimumInfrastructureFactor!==void 0&&(!t(r.minimumInfrastructureFactor)||r.minimumInfrastructureFactor<0||r.minimumInfrastructureFactor>1))throw Error(`RecipeDefinition \"${e}\": minimumInfrastructureFactor must be a finite number in [0,1] when present, got ${pl(r.minimumInfrastructureFactor)}`);let i=r.extractionResourceId!==void 0,a=r.extractedResourcePerBatch!==void 0;if(i&&!a)throw Error(`RecipeDefinition \"${e}\": extractionResourceId \"${r.extractionResourceId}\" is present but extractedResourcePerBatch is missing — both must be present together`);if(a&&!i)throw Error(`RecipeDefinition \"${e}\": extractedResourcePerBatch is present but extractionResourceId is missing — both must be present together`);if(r.extractedResourcePerBatch!==void 0&&(!t(r.extractedResourcePerBatch)||r.extractedResourcePerBatch<=0))throw Error(`RecipeDefinition \"${e}\": extractedResourcePerBatch must be a positive finite number when present, got ${pl(r.extractedResourcePerBatch)}`);if(!t(r.baseThroughputFactor)||r.baseThroughputFactor<=0)throw Error(`RecipeDefinition \"${e}\": baseThroughputFactor must be a positive finite number, got ${pl(r.baseThroughputFactor)}`);if(!t(r.depreciationRatePerTick)||r.depreciationRatePerTick<0||r.depreciationRatePerTick>=1)throw Error(`RecipeDefinition \"${e}\": depreciationRatePerTick must be a finite number in [0,1), got ${pl(r.depreciationRatePerTick)}`);r.investmentGoodsPerCapitalUnit&&Object.entries(r.investmentGoodsPerCapitalUnit).forEach(([r,i])=>{if(!n.has(r))throw Error(`RecipeDefinition \"${e}\": investmentGoodsPerCapitalUnit[\"${r}\"] references a Good the DefinitionPack does not declare`);if(!t(i)||i<=0)throw Error(`RecipeDefinition \"${e}\": investmentGoodsPerCapitalUnit[\"${r}\"] must be a strictly positive finite number, got ${pl(i)}`)})})}var $c=3;function el(e){for(let t of[`baseTargetUtilization`,`minTargetUtilization`,`maxTargetUtilization`,`targetSellThrough`,`liquidityBufferShare`,`investmentUtilizationThreshold`,`investmentPropensity`,`maxInvestmentShareOfExcessCash`,`productionSignalAlpha`,`mothballUtilizationThreshold`])sl(`ProductionConfig`,t,e[t]);for(let t of[`marginResponse`,`sellThroughResponse`,`inventoryResponse`,`outputCoverageTicks`,`inputCoverageTicks`,`inputSafetyCoverageTicks`,`minOperatingCash`,`maxCapitalGrowthPerReview`])cl(`ProductionConfig`,t,e[t]);for(let t of[`maxInputCriticality`,`minimumLifecycleScale`])ll(`ProductionConfig`,t,e[t]);for(let t of[`investmentReviewCadenceTicks`,`lifecycleReviewCadenceTicks`,`mothballAfterReviews`,`reactivateAfterReviews`,`closeAfterReviews`])ul(`ProductionConfig`,t,e[t]);dl(`ProductionConfig`,`closingGraceReviews`,e.closingGraceReviews);for(let t of[`minimumInvestmentMargin`,`mothballMarginThreshold`,`reactivateMarginThreshold`])ol(`ProductionConfig`,t,e[t]);if(fl(`ProductionConfig`,`minTargetUtilization`,e.minTargetUtilization,`maxTargetUtilization`,e.maxTargetUtilization),t(e.mothballMarginThreshold)&&t(e.reactivateMarginThreshold)&&e.mothballMarginThreshold>e.reactivateMarginThreshold)throw Error(`ProductionConfig.mothballMarginThreshold (${e.mothballMarginThreshold}) must not exceed reactivateMarginThreshold (${e.reactivateMarginThreshold}), or a unit would mothball and reactivate on the same margin`)}function tl(e){for(let t of[`baselineParticipationRate`,`wageAdjustmentSpeed`])sl(`LaborConfig`,t,e[t]);for(let t of[`laborWageAttractivenessElasticity`,`unemploymentWagePressure`,`vacancyWagePressure`,`unitVacancyResponse`,`minimumWorkingHealthFactor`,`maximumWorkingHealthFactor`])cl(`LaborConfig`,t,e[t]);for(let t of[`minWageWeight`,`maxWageWeight`,`startingReferenceWage`,`maxLogWageStep`,`maxTightnessSignal`])ll(`LaborConfig`,t,e[t]);fl(`LaborConfig`,`minWageWeight`,e.minWageWeight,`maxWageWeight`,e.maxWageWeight),fl(`LaborConfig`,`minimumWorkingHealthFactor`,e.minimumWorkingHealthFactor,`maximumWorkingHealthFactor`,e.maximumWorkingHealthFactor),nl(e.allowedLaborCategories)}function nl(e){if(e===void 0)return;if(!Array.isArray(e))throw Error(`LaborConfig.allowedLaborCategories must be an array of category names when present, got ${pl(e)}`);if(e.length===0)throw Error(`LaborConfig.allowedLaborCategories must declare at least one category, got an empty array`);if(e.length>$c)throw Error(`LaborConfig.allowedLaborCategories must declare at most ${$c} categories in v1, got ${e.length}`);let t=new Set;for(let n of e){if(typeof n!=`string`||n.length===0)throw Error(`LaborConfig.allowedLaborCategories must contain non-empty category names, got ${pl(n)}`);if(t.has(n))throw Error(`LaborConfig.allowedLaborCategories declares \"${n}\" more than once`);t.add(n)}}function rl(e){for(let t of[`liquidityFloorShare`,`minParticipation`,`maxParticipation`,`wageSignalAdjustmentSpeed`,`prosperityAlpha`,`essentialAlpha`,`incomeAlpha`,`employmentAlpha`,`healthMaintenanceThreshold`,`serviceBaseline`])sl(`PopulationConfig`,t,e[t]);for(let t of[`minHouseholdCashPerCapita`,`minHealthParticipationFactor`,`maxHealthParticipationFactor`,`minWeakOpportunityFactor`,`maxWeakOpportunityFactor`,`healthRecoveryRate`,`serviceHealthRate`])cl(`PopulationConfig`,t,e[t]);for(let t of[`scenarioRealIncomeScale`,`maxWageSignalStep`])ll(`PopulationConfig`,t,e[t]);fl(`PopulationConfig`,`minParticipation`,e.minParticipation,`maxParticipation`,e.maxParticipation),fl(`PopulationConfig`,`minHealthParticipationFactor`,e.minHealthParticipationFactor,`maxHealthParticipationFactor`,e.maxHealthParticipationFactor),fl(`PopulationConfig`,`minWeakOpportunityFactor`,e.minWeakOpportunityFactor,`maxWeakOpportunityFactor`,e.maxWeakOpportunityFactor),il(e.baseParticipationByStratum)}function il(e){if(e!==void 0){if(typeof e!=`object`||!e||Array.isArray(e))throw Error(`PopulationConfig.baseParticipationByStratum must be a plain object keyed by stratum when present, got ${pl(e)}`);for(let[t,n]of Object.entries(e))sl(`PopulationConfig`,`baseParticipationByStratum[\"${t}\"]`,n)}}function al(e,t){if(e===void 0)return;if(typeof e!=`object`||!e||Array.isArray(e))throw Error(`DefinitionPack.needCategories must be a plain object keyed by category id when present, got ${pl(e)}`);let n=new Set;for(let[r,i]of Object.entries(e)){let e=`NeedCategoryDefinition \"${r}\"`;if(typeof i!=`object`||!i||Array.isArray(i))throw Error(`${e}: must be a plain object, got ${pl(i)}`);if(i.id!==r)throw Error(`${e}: id \"${i.id}\" does not match the key it is declared under`);if(n.has(i.id))throw Error(`${e}: id \"${i.id}\" is declared more than once`);if(n.add(i.id),cl(e,`perCapitaTarget`,i.perCapitaTarget),cl(e,`priceSensitivity`,i.priceSensitivity),cl(e,`inventoryCarryoverTicks`,i.inventoryCarryoverTicks),ol(e,`priority`,i.priority),sl(e,`minimumBudgetShare`,i.minimumBudgetShare),!Array.isArray(i.substitutionGoods))throw Error(`${e}: substitutionGoods must be an array, got ${pl(i.substitutionGoods)}`);if(i.substitutionGoods.length===0)throw Error(`${e}: substitutionGoods must declare at least one candidate good, got an empty array — section 5 normalizes demand shares over this list, so a category with no candidate can never be satisfied`);let a=new Set;for(let n of i.substitutionGoods){let r=n.goodId;if(!t.has(r))throw Error(`${e}: substitutionGoods goodId \"${r}\" references a Good the DefinitionPack does not declare`);if(a.has(r))throw Error(`${e}: substitutionGoods declares goodId \"${r}\" more than once`);a.add(r),ll(e,`substitutionGoods[\"${r}\"].basePreference`,n.basePreference),ll(e,`substitutionGoods[\"${r}\"].qualityFactor`,n.qualityFactor)}}for(let e of Fn)if(!n.has(e))throw Error(`DefinitionPack.needCategories must declare the baseline category \"${e}\": section 4 requires exactly ${Fn.join(`, `)}`);let r=new Set(Fn);for(let e of n)if(!r.has(e))throw Error(`DefinitionPack.needCategories declares \"${e}\", which is not one of the four baseline categories ${Fn.join(`, `)}`)}function ol(e,n,r){if(r!==void 0&&!t(r))throw Error(`${e}.${n} must be a finite number, got ${pl(r)}`)}function sl(e,n,r){if(r!==void 0&&(!t(r)||r<0||r>1))throw Error(`${e}.${n} must be a finite number in [0, 1], got ${pl(r)}`)}function cl(e,n,r){if(r!==void 0&&(!t(r)||r<0))throw Error(`${e}.${n} must be a non-negative finite number, got ${pl(r)}`)}function ll(e,n,r){if(r!==void 0&&(!t(r)||r<=0))throw Error(`${e}.${n} must be a positive finite number, got ${pl(r)}`)}function ul(e,n,r){if(r!==void 0&&(!t(r)||!Number.isInteger(r)||r<=0))throw Error(`${e}.${n} must be a positive integer, got ${pl(r)}`)}function dl(e,n,r){if(r!==void 0&&(!t(r)||!Number.isInteger(r)||r<0))throw Error(`${e}.${n} must be a non-negative integer, got ${pl(r)}`)}function fl(e,n,r,i,a){if(t(r)&&t(a)&&r>a)throw Error(`${e}.${n} (${r}) must not exceed ${i} (${a})`)}function pl(e){return e===null?`null`:Array.isArray(e)?`an array`:typeof e==`number`&&Number.isNaN(e)?`NaN`:typeof e==`number`&&!Number.isFinite(e)?e>0?`Infinity`:`-Infinity`:typeof e==`object`?`an object`:typeof e==`string`?JSON.stringify(e):String(e)}function ml(e,n){let r=new Set((e.geography??[]).map(e=>e.key)),i=new Set((e.productionUnits??[]).map(e=>e.key)),a=w().labor,o=new Set(n.allowedLaborCategories??a.allowedLaborCategories??[]);for(let n of e.states??[]){let e=n.policy?.m4ProductionPlanning;if(e===void 0)continue;if(!_l(e))throw Error(`StateSeed \"${n.key}\": policy.m4ProductionPlanning must be a non-null plain object`);let a=hl(n.key,`minimumWageFloorByRegionKey`,e.minimumWageFloorByRegionKey),s=hl(n.key,`mandatoryKnownCashByProductionUnitKey`,e.mandatoryKnownCashByProductionUnitKey);for(let[e,i]of Object.entries(a)){if(!r.has(e))throw Error(`StateSeed \"${n.key}\": policy.m4ProductionPlanning.minimumWageFloorByRegionKey[\"${e}\"] references a non-existent Region`);let a=gl(n.key,e,i);for(let[r,i]of Object.entries(a)){if(!o.has(r))throw Error(`StateSeed \"${n.key}\": policy.m4ProductionPlanning.minimumWageFloorByRegionKey[\"${e}\"][\"${r}\"] references a labor category not allowed by LaborConfig.allowedLaborCategories`);if(!t(i)||i<0)throw Error(`StateSeed \"${n.key}\": policy.m4ProductionPlanning.minimumWageFloorByRegionKey[\"${e}\"][\"${r}\"] must be a non-negative finite number, got ${vl(i)}`)}}for(let[e,r]of Object.entries(s)){if(!i.has(e))throw Error(`StateSeed \"${n.key}\": policy.m4ProductionPlanning.mandatoryKnownCashByProductionUnitKey[\"${e}\"] references a non-existent ProductionUnit`);if(!t(r)||r<0)throw Error(`StateSeed \"${n.key}\": policy.m4ProductionPlanning.mandatoryKnownCashByProductionUnitKey[\"${e}\"] must be a non-negative finite number, got ${vl(r)}`)}}}function hl(e,t,n){if(!_l(n))throw Error(`StateSeed \"${e}\": policy.m4ProductionPlanning.${t} must be present as a non-null plain object map`);return n}function gl(e,t,n){if(!_l(n))throw Error(`StateSeed \"${e}\": policy.m4ProductionPlanning.minimumWageFloorByRegionKey[\"${t}\"] must be a non-null plain object map`);return n}function _l(e){if(typeof e!=`object`||!e||Array.isArray(e))return!1;let t=Object.getPrototypeOf(e);return t===Object.prototype||t===null}function vl(e){return typeof e==`number`?Number.isNaN(e)?`NaN`:e===1/0?`+Infinity`:e===-1/0?`-Infinity`:String(e):JSON.stringify(e)??String(e)}function yl(e,t,n,r){Ol(e,t,n),Zc(e),Qc(t);let i=bl(e,Fc()),a=ae(),o=new Map((e.currencies??[]).map(e=>[i.currencyIds.get(e.key),Cl(e,i)])),s=new Map;(e.monetaryAuthorities??[]).forEach(e=>{let t=i.authorityIds.get(e.key),n=wl(e,i);s.set(t,n),(e.fxPools??[]).forEach(t=>{let n=i.currencyIds.get(t.baseCurrencyKey),r=i.currencyIds.get(t.quoteCurrencyKey);if(n&&t.cash){let r=t.cash[t.baseCurrencyKey];if(typeof r==`number`&&r>0){let i={type:`FX_POOL_OPENING`,currencyId:n,amount:r,sourceSeedKey:`${e.key}.fxPool.${t.key}.base`};a=oe(a,i)}}if(r&&t.cash){let n=t.cash[t.quoteCurrencyKey];if(typeof n==`number`&&n>0){let i={type:`FX_POOL_OPENING`,currencyId:r,amount:n,sourceSeedKey:`${e.key}.fxPool.${t.key}.quote`};a=oe(a,i)}}}),Object.entries(e.wallet??{}).forEach(([n,r])=>{if(typeof r==`number`&&r>0){let o=i.currencyIds.get(n);if(o){let i={type:`MONEY_ENDOWMENT`,owner:{type:`MONETARY_AUTHORITY`,authorityId:t},currencyId:o,amount:r,sourceSeedKey:`${e.key}.wallet.${n}`};a=oe(a,i)}}})});let c=new Map((e.geography??[]).map(e=>{let t=i.regionIds.get(e.key),n=xl(e,i);return(e.deposits??[]).forEach(n=>{if(n.initialQuantity>0){let r=n.resourceId,i={type:`RESOURCE_ENDOWMENT`,regionId:t,goodId:r,amount:n.initialQuantity,sourceSeedKey:`${e.key}.deposit.${n.resourceId}`};a=oe(a,i)}}),[t,n]})),l=new Map(y(e.transportLinks??[],e=>e.key).flatMap(e=>El(e,i,n.trade.defaultTransitTicksPerLink??1).map(e=>[e.linkId,e]))),u=Dl(l),d=new Map;(e.states??[]).forEach(e=>{let t=i.stateIds.get(e.key),n=Sl(e,i);d.set(t,n),Object.entries(e.treasury??{}).forEach(([n,r])=>{if(typeof r==`number`&&r>0){let o=i.currencyIds.get(n);if(o){let i={type:`MONEY_ENDOWMENT`,owner:{type:`STATE`,stateId:t},currencyId:o,amount:r,sourceSeedKey:`${e.key}.treasury.${n}`};a=oe(a,i)}}}),Object.entries(e.publicInventory??{}).forEach(([n,r])=>{if(typeof r==`number`&&r>0){let i={type:`GOOD_ENDOWMENT`,owner:{type:`STATE`,stateId:t},goodId:n,amount:r,sourceSeedKey:`${e.key}.publicInventory.${n}`};a=oe(a,i)}})}),c.forEach(e=>{let t={...e,controllerStateId:e.seed.controllerStateKey?i.stateIds.get(e.seed.controllerStateKey)??null:null};c.set(e.regionId,t)});let f=new Map;(e.clans??[]).forEach(e=>{let t=i.clanIds.get(e.key??``);f.set(t,{clanId:t,seed:e,treasury:new Map}),Object.entries(e.treasury??{}).forEach(([n,r])=>{if(typeof r==`number`&&r>0){let o=i.currencyIds.get(n);if(o){let i={type:`MONEY_ENDOWMENT`,owner:{type:`CLAN`,clanId:t},currencyId:o,amount:r,sourceSeedKey:`${e.key}.treasury.${n}`};a=oe(a,i)}}})});let p=new Map;(e.cohorts??[]).forEach(e=>{let t=i.cohortIds.get(e.key??``),n=i.regionIds.get(e.regionKey),r=i.clanIds.get(e.clanKey??``);p.set(t,{cohortId:t,clanId:r,seed:e,wallet:new Map,householdInventory:new Map});let o={type:`COHORT`,cohortId:t};if(e.population>0){let t={type:`POPULATION_ENDOWMENT`,owner:o,regionId:n,amount:e.population,sourceSeedKey:`${e.key}.population`};a=oe(a,t)}Object.entries(e.wallet??{}).forEach(([t,n])=>{if(typeof n==`number`&&n>0){let r=i.currencyIds.get(t);if(r){let i={type:`MONEY_ENDOWMENT`,owner:o,currencyId:r,amount:n,sourceSeedKey:`${e.key}.wallet.${t}`};a=oe(a,i)}}}),Object.entries(e.householdInventory??{}).forEach(([t,r])=>{if(typeof r==`number`&&r>0){let i={type:`GOOD_ENDOWMENT`,owner:o,regionId:n,goodId:t,amount:r,sourceSeedKey:`${e.key}.householdInventory.${t}`};a=oe(a,i)}})});let m=new Map((e.markets??[]).map(e=>{let n=i.marketIds.get(e.regionKey??``);return[n,Tl(e,n,t)]})),h=new Map;(e.productionUnits??[]).forEach(e=>{let r=i.productionUnitIds.get(e.key??``),o=i.regionIds.get(e.regionKey);h.set(r,{productionUnitId:r,seed:e,status:e.status,wallet:new Map,inputInventory:new Map,outputInventory:new Map,investmentInventory:new Map,wageOffer:T(e.wageOffer,n.labor),installedCapital:e.installedCapital,signals:A(n.production),lastLifecycleReviewTick:-1});let s={type:`PRODUCTION_UNIT`,productionUnitId:r};if(Object.entries(e.wallet??{}).forEach(([t,n])=>{if(typeof n==`number`&&n>0){let r=i.currencyIds.get(t);if(r){let i={type:`MONEY_ENDOWMENT`,owner:s,currencyId:r,amount:n,sourceSeedKey:`${e.key}.wallet.${t}`};a=oe(a,i)}}}),Object.entries(e.inputInventory??{}).forEach(([t,n])=>{if(typeof n==`number`&&n>0){let r={type:`GOOD_ENDOWMENT`,owner:s,regionId:o,goodId:t,amount:n,inventoryBucket:`INPUT`,sourceSeedKey:`${e.key}.inputInventory.${t}`};a=oe(a,r)}}),Object.entries(e.outputInventory??{}).forEach(([t,n])=>{if(typeof n==`number`&&n>0){let r={type:`GOOD_ENDOWMENT`,owner:s,regionId:o,goodId:t,amount:n,inventoryBucket:`OUTPUT`,sourceSeedKey:`${e.key}.outputInventory.${t}`};a=oe(a,r)}}),Object.entries(e.investmentInventory??{}).forEach(([t,n])=>{if(typeof n==`number`&&n>0){let r={type:`GOOD_ENDOWMENT`,owner:s,regionId:o,goodId:t,amount:n,inventoryBucket:`INVESTMENT`,sourceSeedKey:`${e.key}.investmentInventory.${t}`};a=oe(a,r)}}),e.installedCapital>0){let n=Ac(t,e.recipeId);if(n.length>0)n.forEach(([t,n])=>{let r={type:`CAPITAL_ENDOWMENT`,owner:s,regionId:o,goodId:t,amount:e.installedCapital*n,sourceSeedKey:`${e.key}.installedCapital.${t}`};a=oe(a,r)});else{let t={type:`CAPITAL_ENDOWMENT`,owner:s,regionId:o,amount:e.installedCapital,sourceSeedKey:`${e.key}.installedCapital`};a=oe(a,t)}}});let g=jc(t),_=Object.freeze(n);Al(c,d,o,s,f,p,h,m,l),Xc(a,{clans:f,cohorts:p,productionUnits:h,states:d}),h.forEach(e=>M(e));let v=Wc({configVersion:n.configVersion,scenarioId:e.id,seed:r,definitionRegistry:g,simulationConfig:_,lastProductionExecutionTransitionTick:-1,lastWageSettlementTransitionTick:-1,lastHouseholdConsumptionTransitionTick:-1,lastCapitalFormationTransitionTick:-1,pendingTransitions:li(),worldGenesisLedger:a,regions:c,states:d,currencies:o,monetaryAuthorities:s,clans:f,cohorts:p,productionUnits:h,markets:m,transportLinks:l,shipments:new Map},a,_);if(!v.success)throw Error(`Genesis reconciliation failed: ${v.errorMessage}\\nCategory: ${v.details?.category}, Key: ${v.details?.key}, Expected: ${v.details?.expected}, Actual: ${v.details?.actual}, Residual: ${v.details?.residual}`);let b={configVersion:n.configVersion,scenarioId:e.id,seed:r,definitionRegistry:g,simulationConfig:_,worldGenesisLedger:a,regions:c,states:d,currencies:o,monetaryAuthorities:s,clans:f,cohorts:p,productionUnits:h,markets:m,transportLinks:l,shipments:new Map,outgoingTransportLinkIdsByRegion:u,lastProductionExecutionTransitionTick:-1,lastWageSettlementTransitionTick:-1,lastHouseholdConsumptionTransitionTick:-1,lastCapitalFormationTransitionTick:-1,pendingTransitions:li()};return ki(b),Object.freeze(b)}function bl(e,t){let n=new Map;y(e.geography??[],e=>e.key).forEach(e=>{n.set(e.key,t.allocate(`Region`,e.key))});let r=new Map;y(e.states??[],e=>e.key).forEach(e=>{r.set(e.key,t.allocate(`State`,e.key))});let i=new Map;y(e.currencies??[],e=>e.key).forEach(e=>{i.set(e.key,t.allocate(`Currency`,e.key))});let a=new Map;y(e.monetaryAuthorities??[],e=>e.key).forEach(e=>{a.set(e.key,t.allocate(`MonetaryAuthority`,e.key))});let o=new Map;y(e.clans??[],e=>e.key??``).forEach((e,n)=>{o.set(e.key??``,t.allocate(`Clan`,e.key??`clan-${n}`))});let s=new Map;y(e.cohorts??[],e=>e.key??``).forEach((e,n)=>{s.set(e.key??``,t.allocate(`Cohort`,e.key??`cohort-${n}`))});let c=new Map;y(e.productionUnits??[],e=>e.key??``).forEach((e,n)=>{c.set(e.key??``,t.allocate(`ProductionUnit`,e.key??`pu-${n}`))});let l=new Map;y(e.markets??[],e=>e.regionKey??``).forEach((e,n)=>{l.set(e.regionKey??``,t.allocate(`Market`,e.regionKey??`market-${n}`))});let u=new Map;return y(e.transportLinks??[],e=>e.key).forEach(e=>{u.set(`${e.key}→0`,t.allocate(`TransportLink`,`${e.key}→0`)),e.bidirectional!==!1&&u.set(`${e.key}→1`,t.allocate(`TransportLink`,`${e.key}→1`))}),{regionIds:n,stateIds:r,currencyIds:i,authorityIds:a,clanIds:o,cohortIds:s,productionUnitIds:c,marketIds:l,transportLinkIds:u}}function xl(e,t){let r=t.currencyIds.get(e.settlementCurrencyKey);if(!r)throw Error(`Region ${e.key} references missing currency ${e.settlementCurrencyKey}`);let i=new Map;for(let t of y(e.deposits??[],e=>e.resourceId)){let r=(i.get(t.resourceId)??0)+t.initialQuantity;n(r,`Region ${e.key} resource ${t.resourceId} aggregate initial quantity`),i.set(t.resourceId,r)}return{regionId:t.regionIds.get(e.key),seed:e,controllerStateId:null,settlementCurrencyId:r,resourceDeposits:i}}function Sl(e,t){let n=t.currencyIds.get(e.effectiveCurrencyRegime.currencyKey);if(!n)throw Error(`State ${e.key} references missing currency ${e.effectiveCurrencyRegime.currencyKey}`);let r=e.effectiveCurrencyRegime.policyAuthorityKey;return{stateId:t.stateIds.get(e.key),seed:e,effectiveCurrencyId:n,memberAuthorityId:r?t.authorityIds.get(r)??null:null,treasury:new Map,publicInventory:new Map}}function Cl(e,t){return{currencyId:t.currencyIds.get(e.key),seed:e,issuerAuthorityId:e.issuerAuthorityKey?t.authorityIds.get(e.issuerAuthorityKey)??null:null}}function wl(e,t){let n=(e.memberStateKeys??[]).map(e=>t.stateIds.get(e)).filter(e=>e!==void 0),r=new Map(y(e.fxPools??[],e=>e.key).map(e=>{let n=t.currencyIds.get(e.baseCurrencyKey),r=t.currencyIds.get(e.quoteCurrencyKey);return[e.key,{pairId:e.key,baseCurrencyId:n,quoteCurrencyId:r,cash:new Map([[n,e.cash[e.baseCurrencyKey]],[r,e.cash[e.quoteCurrencyKey]]]),spotRateQuotePerBase:e.spotRateQuotePerBase,targetBaseReserveShare:e.targetBaseReserveShare,flowPressureEma:e.flowPressureEma,transactionSpread:e.transactionSpread,minOperationalReserveBase:e.minOperationalReserveBase,minOperationalReserveQuote:e.minOperationalReserveQuote,maxRateMovePerTick:e.maxRateMovePerTick}]}));return{authorityId:t.authorityIds.get(e.key),seed:e,currencyId:t.currencyIds.get(e.currencyKey),memberStateIds:n,fxPools:r}}function Tl(e,t,n){let r=new Map,i=new Map;return e.initialPriceByGood,Object.entries(e.initialPriceByGood??{}).forEach(([e,t])=>{r.set(e,t),i.set(e,{observationCount:0,expectedUseEma:0,shortageEma:0,surplusEma:0,lastEffectiveDemand:0,lastOfferedQuantity:0,lastClearedQuantity:0})}),{marketId:t,seed:e,priceByGood:r,expectationsByGood:i}}function El(e,t,n){let r=e.transitTicks??n;if(!Number.isSafeInteger(r)||r<0)throw Error(`TransportLinkSeed \"${e.key}\": travelTicks must be a non-negative safe integer`);let i=e.feeReceiverStateKey;if(i!=null&&(typeof i!=`string`||i.trim().length===0))throw Error(`TransportLinkSeed \"${e.key}\": feeReceiverStateKey must be a nonempty State key or null`);let a=i==null?null:t.stateIds.get(i);if(i!=null&&!a)throw Error(`TransportLinkSeed \"${e.key}\": feeReceiverStateKey \"${i}\" references missing State`);let o=a===null?null:{type:`STATE`,stateId:a},s=t.regionIds.get(e.fromRegionKey),c=t.regionIds.get(e.toRegionKey);if(!s||!c)throw Error(`Transport link ${e.key} references missing regions`);let l=[{linkId:t.transportLinkIds.get(`${e.key}→0`),seed:e,fromRegionId:s,toRegionId:c,travelTicks:r,feeReceiver:o}];if(e.bidirectional!==!1){let n={linkId:t.transportLinkIds.get(`${e.key}→1`),seed:e,fromRegionId:c,toRegionId:s,travelTicks:r,feeReceiver:o};l.push(n)}return l}function Dl(e){let t=new Map;for(let n of y([...e.values()],e=>e.linkId)){let e=t.get(n.fromRegionId)??[];e.push(n.linkId),t.set(n.fromRegionId,e)}let n=new Map;for(let[e,r]of y([...t.entries()],([e])=>e))n.set(e,Object.freeze([...r]));return n}function Ol(e,t,n){if(!e.id||!e.version)throw Error(`Scenario must have id and version`);let r=new Set,i=(e,t)=>{(e??[]).forEach(e=>{if(e.key){if(r.has(e.key))throw Error(`Duplicate key ${e.key} in ${t}`);r.add(e.key)}})};i(e.geography,`regions`),i(e.states,`states`),i(e.currencies,`currencies`),i(e.monetaryAuthorities,`authorities`),(e.currencies??[]).forEach(e=>{if(!e.key||!e.code)throw Error(`Currency must have key and code`)}),(e.states??[]).forEach(t=>{let n=t.effectiveCurrencyRegime.currencyKey;if(!(e.currencies??[]).some(e=>e.key===n))throw Error(`State ${t.key} references missing currency ${n}`)}),(e.geography??[]).forEach(t=>{let n=t.settlementCurrencyKey;if(!(e.currencies??[]).some(e=>e.key===n))throw Error(`Region ${t.key} references missing currency ${n}`)}),el(n.production),tl(n.labor),rl(n.population),S(n.trade),ml(e,n.labor),kl(e,t)}function kl(e,t){let n=new Set;(e.geography??[]).forEach(e=>{(e.deposits??[]).forEach(e=>{n.add(e.resourceId)})});let r=new Set;(e.productionUnits??[]).forEach(e=>{e.status===`ACTIVE`&&r.add(e.recipeId)});for(let i of Array.from(r).sort()){let r=t.recipes?.[i]?.extractionResourceId;if(r!==void 0&&!n.has(r))throw Error(`RecipeDefinition \"${i}\": extractionResourceId \"${r}\" is absent from every Region deposit in scenario \"${e.id}\", but the scenario starts at least one ACTIVE ProductionUnit on that recipe`)}}function Al(e,t,n,r,i,a,o,s,c){s.forEach((e,t)=>{if(e.marketId!==t)throw Error(`Market invariant violation: registry key ${t} does not match market.marketId ${e.marketId}`)}),e.forEach(e=>{if(e.controllerStateId&&!t.has(e.controllerStateId))throw Error(`Region ${e.regionId} references non-existent state`)}),t.forEach(e=>{if(!n.has(e.effectiveCurrencyId))throw Error(`State ${e.stateId} references non-existent currency`)})}var jl=e=>.1+.26*(e-78)/67;function Ml({towns:e,roads:t}){let n={};for(let t of e)n[t.id]={state:t.frontier?`wild`:`active`,founded:0,distress:0,mobility:0,lastWorks:t.frontier?0:jl(t.population),draining:!1};return{sites:n,roads:t.map(({from:e,to:t,distance:r})=>({factor:n[e].state===`active`&&n[t].state===`active`?Math.max(.4,.8-r/2200):0,work:0}))}}function Nl(e,t,n){let r=new Map(e),i=new Map(t);for(let[a,o]of e){let e=o*n;r.set(a,o-e),i.set(a,(t.get(a)??0)+e)}return[r,i]}var Pl=e=>Math.min(e.coverage.stone,e.coverage.tools),Fl=e=>({state:e.state,founded:e.founded,population:0,cash:0,netMigration:0,prosperity:0,works:0,stage:0,growth:0,coverage:{food:0,stone:0,tools:0,cloth:0}});function Il(e,t,n,r,i){let a=Object.fromEntries(Object.entries(t.sites).map(([e,t])=>[e,{...t}])),o=t.roads.map(e=>({...e})),s=new Map(e.cohorts),c=new Map(e.regions),l=new Map(e.productionUnits),u=[],d=new Map(n.towns.map(e=>[e.id,e])),f=e=>`region:`+e,p=new Map([...e.cohorts.values()].map(e=>[e.seed.regionKey,e])),m=e=>a[e].state===`active`,h=new Map([...e.markets.values()].map(e=>[e.seed.regionKey,e.priceByGood])),g=[...e.shipments?.values()??[]].map(t=>({from:e.regions.get(t.originRegionId).seed.key,to:e.regions.get(t.destinationRegionId).seed.key,quantity:t.quantity})),_=new Set,v=e=>{let t=r[e];return t.prosperity+.4*t.works-.25*t.population/d.get(e).population};for(let{id:e}of n.towns){let t=a[e],n=r[e]??=Fl(t);m(e)&&(t.distress=Math.max(0,t.distress+.78-n.prosperity+.24*(.15-n.works)),Math.abs(t.lastWorks-n.works)>=.2&&(u.push({kind:n.works>t.lastWorks?`growth`:`decline`,from:e,to:e,people:0,reason:n.works>t.lastWorks?`supply`:`upkeep`}),t.lastWorks=n.works))}function y(e,t,n,o,c){let d=r[e],m=r[t],h=n===d.population,g=m.population===0,v=m.state===`wild`,y=n/d.population,b=p.get(f(e)),x=p.get(f(t)),[S,C]=Nl(b.wallet,x.wallet,y),[w,T]=Nl(b.householdInventory,x.householdInventory,y);if(s.set(b.cohortId,{...b,wallet:S,householdInventory:w}),s.set(x.cohortId,{...x,wallet:C,householdInventory:T}),u.push({from:e,to:t,people:n,reason:o,...c&&{decision:c},kind:h?`abandonment`:g?v?`founding`:`return`:`migration`}),_.add(e),_.add(t),d.netMigration-=n,m.netMigration+=n,m.prosperity=(m.prosperity*m.population+d.prosperity*n)/(m.population+n),d.population-=n,m.population+=n,h&&(delete a[e].exitDecision,a[e]={...a[e],state:`ruins`,distress:0,mobility:0,lastWorks:0,draining:!1},r[e]={...Fl(a[e]),netMigration:-n,growth:d.growth}),g&&(m.state=`active`,m.founded=i,a[t]={...a[t],state:`active`,founded:i}),g||h)for(let[n,r]of l){if(r.seed.regionKey!==f(e))continue;if(h){l.set(n,{...r,status:`MOTHBALLED`});continue}let i=[...l.values()].find(e=>e.seed.regionKey===f(t)&&e.seed.recipeId===r.seed.recipeId);if(!v){l.set(i.productionUnitId,{...i,status:`ACTIVE`});continue}let[a,o]=Nl(r.wallet,i.wallet,y),[s,c]=Nl(r.inputInventory,i.inputInventory,y),[u,d]=Nl(r.outputInventory,i.outputInventory,y),p=r.installedCapital*y;l.set(n,{...r,wallet:a,inputInventory:s,outputInventory:u,installedCapital:r.installedCapital-p}),l.set(i.productionUnitId,{...i,status:`ACTIVE`,wallet:o,inputInventory:c,outputInventory:d,installedCapital:i.installedCapital+p})}}for(let{id:e}of n.towns){if(!m(e)||_.has(e))continue;let t=a[e],s=r[e],c=n.roads.flatMap((t,n)=>o[n].factor?t.from===e?[t.to]:t.to===e?[t.from]:[]:[]).filter(e=>m(e)&&!_.has(e)&&!a[e].draining).sort((e,t)=>v(t)-v(e))[0];if(!c){t.draining=!1,delete t.exitDecision;continue}let l=v(c)-v(e),u=t.distress>9&&s.works<.08&&s.population<d.get(e).population*.8;t.draining||u&&l>.08||s.population<12?(t.draining||(t.exitDecision={trigger:s.population<12?`population`:`distress`,turn:i,distress:t.distress,works:s.works,population:s.population,gap:l}),t.draining=!0,g.some(t=>t.from===f(e)||t.to===f(e))||y(e,c,s.population,`upkeep`,t.exitDecision)):(t.mobility=Math.max(0,t.mobility+l-.14),t.mobility>=3&&l>.14&&(y(e,c,Math.max(2,Math.round(.06*s.population)),s.coverage.food<.8?`supply`:`jobs`,{trigger:`prospects`,gap:l,mobility:t.mobility,fromProsperity:s.prosperity,toProsperity:r[c].prosperity}),t.mobility=0))}n.roads.forEach(({from:e,to:t,distance:n},i)=>{let s=o[i],c=r[e],l=r[t];if(!m(e)||!m(t)){if(s.factor&&=(u.push({kind:`disuse`,from:e,to:t,people:0,reason:`upkeep`}),s.work=0),m(e)===m(t)||_.has(e)||_.has(t))return;let i=m(e)?e:t,o=i===e?t:e,c=r[i],l=d.get(o);if(a[i].draining||c.population<65)return;let f=Math.max(...Object.values(l.resources)),p=c.population/d.get(i).population,h=Math.max(0,p-.7+.6*f-n/1600);if(s.work+=h*Pl(c),s.work<18)return;y(i,o,Math.round(c.population*.3),f>.65?`resources`:`land`),s.factor=.4,s.work=0,u.push({kind:`road`,from:i,to:o,people:0,reason:`land`});return}let p=g.reduce((n,r)=>n+(r.from===f(e)&&r.to===f(t)||r.from===f(t)&&r.to===f(e)?r.quantity:0),0),v=(Pl(c)+Pl(l))/2;if(s.factor){let r=.4+.25*(c.works+l.works)+.2*Math.min(1,p/5)+.2*v-n/2400;s.factor=Math.min(1,Math.max(.4,s.factor+.045*(r-s.factor))),s.work=p>0?0:s.work+(1-v),s.work>24&&(s.factor=s.work=0,u.push({kind:`disuse`,from:e,to:t,people:0,reason:`trade`}))}else{let r=Math.max(...[...h.get(f(e))].map(([e,n])=>Math.abs(Math.log(n/h.get(f(t)).get(e)))));s.work+=v*Math.min(1,r),s.work>n/35&&(s.factor=.4,s.work=0,u.push({kind:`road`,from:e,to:t,people:0,reason:`trade`}))}});for(let[e,t]of s){let n=r[t.seed.regionKey.slice(7)];s.set(e,{...t,seed:{...t.seed,population:n.population,prosperityEma:n.prosperity}})}for(let[e,t]of c){let n=r[t.seed.key.slice(7)];c.set(e,{...t,seed:{...t.seed,settlementLevel:n.works}})}return{world:{...e,cohorts:s,regions:c,productionUnits:l,frontier:{sites:a,roads:o}},events:u}}var Ll=`currency:crown`,Rl=`state:valley`,zl=`authority:valley`,Bl=`clan:valley`,Vl=e=>`region:`+e,Hl=e=>`good:`+e,Ul=e=>e.slice(7),Wl=e=>`resource:`+e,Gl={food:{batch:38,workers:10,price:5,need:`ESSENTIAL_FOOD`},grain:{batch:32,workers:11,price:2,need:null},wood:{batch:12,workers:5,price:3,need:null},stone:{batch:12,workers:7,price:5,need:`COMFORT`},iron:{batch:8,workers:6,price:10,need:null},copper:{batch:4,workers:4,price:9,need:null},tools:{batch:10,workers:6,price:20,need:`SERVICES`},cloth:{batch:10,workers:9,price:9,need:`BASIC_GOODS`}},Kl=(e,t=1)=>Object.fromEntries(Object.entries(Tt[e]).map(([e,n])=>[Hl(e),n*t]));function ql(e,t){return{id:Gl[e].need,perCapitaTarget:e===`tools`?.08:Gl[e].batch/100,priority:t,priceSensitivity:1,inventoryCarryoverTicks:1,substitutionGoods:[{goodId:Hl(e),basePreference:1,qualityFactor:1}]}}var Jl={id:`living-world`,version:`1`,goods:Object.fromEntries(Ct.map(e=>[Hl(e),{id:Hl(e),name:e,unitLabel:`units`,cargoWeightPerUnit:1,spoilageRatePerTick:e===`food`?.04:0,consumerNeedCategory:Gl[e].need,referencePrice:Gl[e].price/100,tradable:!0}])),recipes:Object.fromEntries(Ct.map(e=>[`recipe:`+e,{id:`recipe:`+e,outputGoodId:Hl(e),outputPerBatch:Gl[e].batch,laborCategory:`GENERAL`,laborPerBatch:Gl[e].workers*.75,batchesPerCapitalUnit:1,inputsPerBatch:Kl(e),investmentGoodsPerCapitalUnit:{},minimumStartupCapital:0,baseThroughputFactor:1,infrastructureCategory:e,depreciationRatePerTick:0,...wt.some(t=>t===e)?{extractionResourceId:Wl(e),extractedResourcePerBatch:Gl[e].batch}:{}}])),needCategories:{ESSENTIAL_FOOD:ql(`food`,4),BASIC_GOODS:ql(`cloth`,3),SERVICES:ql(`tools`,2),COMFORT:ql(`stone`,1)},eventDefinitions:{},metricDefinitions:{}};function Yl(e,t,n){return i({seed:e,tick:t,phase:`valley`,key:n})}function Xl(e,t){let n=e.resources;return t===`food`?.35+.35*n.grain:t===`cloth`?.2+.55*n.grain+.1*n.wood:t===`tools`?.2+.35*n.iron+.25*n.copper+.1*n.wood:n[t]}function Zl(e){let{seed:t,towns:n,roads:r}=e,i=e=>Yl(t,0,e)*2-1,a={id:`world`,name:`Tradecraft`,description:`Regional markets`,version:`1`,definitionPackId:Jl.id,states:[{key:Rl,name:`Valley`,treasury:{},publicInventory:{},policy:{m4ProductionPlanning:{minimumWageFloorByRegionKey:{},mandatoryKnownCashByProductionUnitKey:{}}},effectiveCurrencyRegime:{currencyKey:Ll,policyAuthorityKey:zl,regimeType:`INDEPENDENT_FLOAT`}}],currencies:[{key:Ll,code:`CRN`,issuerAuthorityKey:zl}],monetaryAuthorities:[{key:zl,currencyKey:Ll,memberStateKeys:[Rl],wallet:{},fxPools:[]}],clans:[{key:Bl,name:`Valley`,treasury:{},preferences:{}}],geography:n.map(e=>({key:Vl(e.id),name:e.name.en,controllerStateKey:Rl,settlementCurrencyKey:Ll,settlementLevel:e.frontier?0:jl(e.population),infrastructure:Object.fromEntries(Ct.map(e=>[e,1])),climateHabitabilityInputs:{fertility:e.resources.grain,forest:e.resources.wood},deposits:wt.map(t=>({resourceId:Wl(t),initiallyKnown:!0,initialQuantity:Math.round(Gl[t].batch*(32e3+14e4*e.resources[t]))}))})),markets:n.map(e=>({regionKey:Vl(e.id),initialPriceByGood:Object.fromEntries(Ct.map(t=>[Hl(t),Gl[t].price/100*(1.3-.6*Xl(e,t)+.13*i(`price:`+e.id+t))]))})),transportLinks:r.map((e,t)=>({key:`link:`+t,fromRegionKey:Vl(e.from),toRegionKey:Vl(e.to),bidirectional:!0,distance:e.distance,baseCapacity:32,condition:1,baseTransportCost:0,transitTicks:1,routinePhysicalLossRate:0,feeReceiverStateKey:Rl})),cohorts:n.map(e=>({key:`cohort:`+e.id,regionKey:Vl(e.id),clanKey:Bl,ageBand:`WORKING`,stratum:`WORKING_MIDDLE`,laborCategory:`GENERAL`,population:e.frontier?0:e.population,wallet:{[Ll]:e.frontier?0:e.population*2e3/100},householdInventory:{},healthIndex:1,prosperityEma:.85,essentialSatisfactionEma:1,realIncomePerCapitaEma:10,employmentRateEma:1,migrationPressureEma:0,mobilityAccumulator:0,wageSignal:10})),productionUnits:n.flatMap(e=>Ct.map(t=>({key:`unit:`+e.id+`-`+t,regionKey:Vl(e.id),recipeId:`recipe:`+t,owner:{type:`CLAN`,key:Bl},status:e.frontier?`MOTHBALLED`:`ACTIVE`,wallet:{[Ll]:e.frontier?0:3e4},wageOffer:15/100,inputInventory:e.frontier?{}:Kl(t,e.population/100),outputInventory:{},installedCapital:e.frontier?0:e.population/100*(1.45+.72*Xl(e,t)+.06*i(`capital:`+e.id+t)),condition:1})))},o=w();return{...yl(a,Jl,{...o,population:{...o.population,minHouseholdCashPerCapita:0,liquidityFloorShare:0},production:{...o.production,maxInputCriticality:1,inputCoverageTicks:.85}},t),frontier:Ml(e)}}function Ql(e,t,n){let r=e.simulationConfig.markets,i=new Map([...e.markets.values()].map(e=>[Ul(e.seed.regionKey),e.priceByGood])),a=new Map;t.roads.forEach(({from:e,to:t},r)=>{a.set(e+`/`+t,n[r]),a.set(t+`/`+e,n[r])});let o=new Map([...e.transportLinks].map(([t,n])=>{let r=t=>Ul(e.regions.get(t).seed.key);return[t,r(n.fromRegionId)+`/`+r(n.toRegionId)]})),s=new Map;for(let e of Ct){let r=Hl(e),a=t.roads.map(({from:e,to:t},a)=>{let o=i.get(t).get(r)/i.get(e).get(r);return{from:o>1?e:t,to:o>1?t:e,score:Math.abs(Math.log(o))*n[a],factor:n[a]}}).filter(e=>e.factor>0).sort((e,t)=>t.score-e.score),o=new Set,c=new Set;for(let t of a){if(o.has(t.from)||c.has(t.to))continue;o.add(t.from),c.add(t.to);let n=Math.max(1,Math.round(Math.min(4,Gl[e].batch*.22)*t.factor));s.set(t.from+`/`+t.to+r,n)}}return{procurement:{taxPolicy:{getConsumptionTaxRate:()=>0,getCollectionEfficiency:()=>1},wageTaxPolicy:{assessWageIncomeTax:()=>0,getCollectionEfficiency:()=>1},priceConfig:{shortageSignalWeight:r.shortageSignalWeight,inventorySignalWeight:r.inventorySignalWeight,basePriceAdjustmentSpeed:r.basePriceAdjustmentSpeed,maxAbsoluteLogPriceMovePerTick:r.maxAbsoluteLogPriceMovePerTick,targetInventoryCoverageTicks:r.targetInventoryCoverageTicks,minimumPrice:.5/100,maximumPrice:60/100}},scorePolicy:{tradeProfitWeight:1,shortageWeight:0,minimumTradeScore:.12,maximumShortagePremiumShare:0},transportFeeCostPolicy:{minimumConditionForCost:.01,maximumConditionCostMultiplier:10},infrastructureFactors:new Map([...o].map(([e,t])=>[e,a.get(t)])),phase1TradeLawProvider:e=>s.get(o.get(e.linkId)+e.goodId),phase1TariffLawProvider:()=>0,planHouseholdNeedsInPhase2:!0,settleLaborAndProductionInPhase5:!0,settleMainMarketInPhase8:!0,realizeHouseholdConsumptionInPhase9:!0}}function $l(e,t){let n=new Map(e.regions);for(let[r,i]of n){let a=[...e.markets.values()].find(e=>e.seed.regionKey===i.seed.key).priceByGood,o=Object.fromEntries(Ct.map((n,r)=>{let o=Math.sin(2*Math.PI*(t/48+r/8)),s=Yl(e.seed,Math.floor(t/4),i.seed.key+n)-.5,c=a.get(Hl(n))*100/Gl[n].price,l=.63+.16*o+.2*s+.6*Math.log(c)+.13*i.seed.settlementLevel;return[n,Math.max(.25,Math.min(1,Math.round(l*1e8)/1e8))]}));n.set(r,{...i,seed:{...i.seed,infrastructure:o}})}return{...e,regions:n}}function eu(e,t,n,r,i,a){let{food:o,cloth:s,stone:c,tools:l}=i,u=Math.min(c,l),d=o*.52+s*.24+u*.24,f=r*.88+d*.12,p=.6+.34*n,m=Math.max(0,Math.min(1,n+(u-p)*.035)),h=e.population*(.79+m*.68)*(1+1.1*(f-.87)),g=Math.max(1,Math.round(t*.025)),_=a%12?0:Math.max(-g,Math.min(g,Math.round((h-t)*.15)));return{population:t+_,growth:_,works:m,prosperity:f,stage:Math.min(4,Math.floor(m*5)),coverage:i}}function tu(e,t,n){let r=$l(e,t),i=kc(r,t,(e,t)=>t.phase===1?{...t,effectiveJurisdictionByRegion:new Map([...e.regions].map(([e,t])=>[e,t.controllerStateId]))}:t,(e,t)=>t,Ql(r,n,e.frontier.roads.map((t,r)=>{let{from:i,to:a}=n.roads[r];return e.frontier.sites[i].draining||e.frontier.sites[a].draining?0:t.factor})));if(i.reconciliationErrors!==null)throw Error(JSON.stringify(i.reconciliationErrors));let{world:a,context:o}=i,s={};for(let r of o.householdConsumptionExecutions){let i=a.cohorts.get(r.cohortId),o=[...a.regions.values()].find(e=>e.seed.key===i.seed.regionKey),c=Ul(o.seed.key),l=n.towns.find(e=>e.id===c),u=e=>r.categories.find(t=>t.categoryId===Gl[e].need).coverage;s[c]={...eu(l,i.seed.population,o.seed.settlementLevel,i.seed.prosperityEma,{food:u(`food`),cloth:u(`cloth`),stone:u(`stone`),tools:u(`tools`)},t),state:`active`,founded:e.frontier.sites[c].founded,netMigration:0,cash:0}}let c=Il(a,e.frontier,n,s,t);for(let e of c.world.cohorts.values()){let t=s[Ul(e.seed.regionKey)];t.cash=t.population?[...e.wallet.values()].reduce((e,t)=>e+t,0)*100/t.population:0}return{...c,context:o,settlements:s,roadCapacity:c.world.frontier.roads.map(e=>e.factor*32)}}function nu({world:e,context:t,settlements:n,roadCapacity:r,events:i}){let a={};for(let n of e.markets.values()){let e=Ul(n.seed.regionKey);a[e]=Object.fromEntries(Ct.map(e=>{let r=Hl(e),i=t.marketClearingAggregates.get(qt(n.marketId,r));return[e,{price:n.priceByGood.get(r)*100,supply:i?.offeredQuantity??0,demand:i?.effectiveDemandQuantity??0,traded:i?.clearedQuantity??0,produced:0,stock:0,used:0,imported:0,exported:0}]}))}for(let n of t.productionExecutions){let t=a[Ul(e.productionUnits.get(n.unitId).seed.regionKey)],r=Ct.find(e=>Hl(e)===n.outputGoodId);t[r].produced+=n.outputProducedQuantity;for(let e of Ct){let r=Hl(e);t[e].used+=n.inputConsumedByGood[r]??0}}for(let t of e.productionUnits.values()){let e=a[Ul(t.seed.regionKey)];for(let n of Ct){let r=Hl(n);e[n].stock+=(t.outputInventory.get(r)??0)+(t.inputInventory.get(r)??0)}}for(let n of t.householdConsumptionExecutions){let t=a[Ul(e.cohorts.get(n.cohortId).seed.regionKey)];for(let e of Ct)t[e].used+=n.consumedByGood[Hl(e)]??0}for(let t of e.cohorts.values()){let e=a[Ul(t.seed.regionKey)];for(let n of Ct)e[n].stock+=t.householdInventory.get(Hl(n))??0}let o=[];for(let t of e.shipments?.values()??[]){let n=Ct.find(e=>Hl(e)===t.goodId),r=Ul(e.regions.get(t.originRegionId).seed.key),i=Ul(e.regions.get(t.destinationRegionId).seed.key);a[r][n].exported+=t.quantity,a[i][n].imported+=t.quantity,o.push({from:r,to:i,good:n,quantity:t.quantity})}return{turn:t.tick,markets:a,settlements:n,cargo:o,roadCapacity:r,events:i}}var ru=e=>Object.fromEntries(Ct.map(t=>[t,e(t)]));function iu({world:e,context:t}){let n=new Map;for(let[t,r]of e.productionUnits)n.set(t,{active:r.status===`ACTIVE`,capital:r.installedCapital,workers:0,utilized:0,revenue:0,purchases:0,wages:0,investment:0});for(let e of t.productionExecutions){let t=n.get(e.unitId);t.workers=e.allocatedWorkerEquivalents,t.utilized=e.capitalBoundBatches?e.realizedBatches/e.capitalBoundBatches:0,e.realizedBatches+1e-8<e.plannedBatches&&(e.realizedBatches===e.inputBoundBatches?t.limit=`inputs`:e.realizedBatches===e.laborBoundBatches?t.limit=`labour`:e.realizedBatches===e.resourceBoundBatches&&(t.limit=`deposit`))}for(let e of t.wageSettlements)n.get(e.unitId).wages+=e.grossWage*100;for(let e of t.transactions){if(e.type!==`MARKET_SALE`&&e.type!==`TRADE_GOODS_SALE`)continue;let t=e.moneyAmount*100;e.destination?.type===`PRODUCTION_UNIT`&&(n.get(e.destination.productionUnitId).revenue+=t),e.source?.type===`PRODUCTION_UNIT`&&(n.get(e.source.productionUnitId).purchases+=t)}return n}function au(e,t,n){let r=0,i;for(let a of Ct){let o=e[a],s=t[a];if(!o.active||n-s.changed<12||o.utilized<.55)continue;let c=s.shortage>=4?Math.min(.6,s.shortage/14):0;if(s.margin<.08&&!c)continue;let l=o.utilized*(Math.max(0,s.margin)+c);l<=r||(r=l,i={good:a,start:n,reason:c>s.margin?`demand`:`surplus`})}return i}function ou(e,t,n){let r=tu(e,t,n),i=nu(r),a=iu(r),o={},s=i.industry={},c=new Map,l=new Map(r.world.productionUnits),u=ru(()=>0),d=new Map;for(let e of l.values()){let t=Ul(e.seed.regionKey),n=e.seed.recipeId.slice(7);d.has(t)||d.set(t,{}),d.get(t)[n]=e,e.status===`ACTIVE`&&u[n]++}let f=n.towns.filter(e=>i.settlements[e.id].state===`active`),p=f.reduce((e,t)=>e+i.settlements[t.id].population,0),m=ru(e=>f.reduce((t,n)=>t+i.markets[n.id][e].produced,0));for(let{id:n}of f){let f=i.settlements[n],h=d.get(n),g=i.markets[n],_=e.councils?.[n],v=ru(e=>a.get(h[e].productionUnitId)),y=ru(e=>{let n=v[e],r=g[e],i=_?.signals[e],a=n.wages+n.purchases,o=(n.revenue-a)/Math.max(1,a,n.revenue),s=(m[e]?r.produced*p/(f.population*m[e]):0)+.65*r.exported/Math.max(1,r.produced),c=r.demand>r.traded*1.08+.01||r.imported>.15*r.produced+.01,l=h[e].outputInventory.get(Hl(e))??0,u=n.active&&o<-.12&&l>Math.max(.25,r.produced*.45);return{margin:i?i.margin*.82+o*.18:o,strength:i?i.strength*.87+s*.13:s,losses:u?(i?.losses??0)+1:0,shortage:c?(i?.shortage??0)+1:0,changed:i?.changed??t}}),b=t-f.founded,x=!r.world.frontier.sites[n].draining,S=x?_?.project:void 0;if(S&&t-S.start>=32&&(v[S.good].event=`cancelled`,y[S.good].changed=t,S=void 0),x&&!S&&b>=24&&b%6==0&&(S=au(v,y,t),S&&(v[S.good].event=`building`)),S&&t-S.start>=8&&c.set(n,S.good),x&&b>=32&&b%4==0){let e=Ct.filter(e=>v[e].active).length>6;for(let r of Ct){let a=h[r],o=v[r],s=y[r],c=t-s.changed;if(o.active)c>=12&&S?.good!==r&&s.losses>=4&&s.margin<-.18&&!i.cargo.some(e=>e.to===n&&e.good in Tt[r])&&(e&&u[r]>1&&s.losses>=8?(o.active=!1,u[r]--,e=!1,o.event=`closed`):o.capital>.25&&(o.capital*=.95,o.event=`contracted`),o.event&&(s.changed=t));else{if(c<8||s.shortage<3)continue;o.active=!0,u[r]++,o.event=`reopened`,s.changed=t}let d=(.15+s.margin*.072)*.35+a.wageOffer*.65;l.set(a.productionUnitId,{...a,wageOffer:d,installedCapital:o.capital,status:o.active?`ACTIVE`:`MOTHBALLED`})}}let C=_?.leader??Ct.reduce((e,t)=>v[e].capital>=v[t].capital?e:t);for(let e of Ct)v[e].active&&(!v[C].active||y[e].strength>y[C].strength*1.18)&&(C=e);o[n]={signals:y,leader:C},s[n]={plants:v,specialty:C},S&&(o[n].project=s[n].project=S)}let h=St({...r.world,productionUnits:l},t,c);for(let[e,n]of h.receipts){let r=s[e],a=o[e];if(n.blocked){a.project=r.project={...r.project,delay:n.blocked};continue}let c=r.plants[n.good],l=d.get(e)[n.good];c.capital=h.world.productionUnits.get(l.productionUnitId).installedCapital,c.event=`expanded`,c.investment=n.paid*100,a.signals[n.good].changed=t,delete r.project,delete a.project;for(let t of Object.keys(vt)){let a=i.markets[e][t];a.stock-=vt[t],a.used+=vt[t],r.plants[t].revenue+=(n.sales[t]??0)*100}let u=[...h.world.cohorts.values()].find(t=>Ul(t.seed.regionKey)===e);i.settlements[e].cash=[...u.wallet.values()].reduce((e,t)=>e+t,0)*100/u.seed.population}return{world:{...h.world,councils:o},context:r.context,frame:i}}function su(e,t=v(e),n={}){let r=Zl(t),i=0;return()=>{if(n.industry){let e=ou(r,i+1,t);return r=e.world,i++,e.frame}let e=tu(r,i+1,t);return r=e.world,i++,nu(e)}}var cu;self.onmessage=({data:e})=>{typeof e==`number`?cu=su(e):e&&(cu=su(e.seed,void 0,{industry:e.industry})),self.postMessage(cu())}})();"], { type: "text/javascript" }));
	var frames = [];
	var firstFounding = /* @__PURE__ */ new Map();
	var query = new URLSearchParams(location.search);
	var requestedSeed = parseSeed(query.get("seed") ?? "");
	var requestedTurn = parseSeed(query.get("turn") ?? "");
	var requestedTown = query.get("town") ?? "";
	var bookmark = requestedSeed !== void 0 && /^c\d{1,2}$/.test(requestedTown) && requestedTurn && requestedTurn <= 1200 ? requestedTurn : 0;
	var dynamic = query.has("industry") ? query.get("industry") === "1" : !bookmark;
	var worker;
	var pending = false;
	var waitingStep = false;
	var deferred;
	var seed;
	var randomSeed = () => crypto.getRandomValues(/* @__PURE__ */ new Uint32Array(1))[0];
	var byId = (id) => document.getElementById(id);
	var dialog = document.querySelector("dialog");
	var preference = "tradecraft.atlas.language";
	var metrics = [
		"price",
		"stock",
		"produced",
		"used",
		"traded"
	];
	var speeds = [
		1,
		4,
		16
	];
	var ru = false;
	try {
		ru = localStorage.getItem(preference) === "ru";
	} catch {}
	if (bookmark && query.has("lang")) ru = query.get("lang") === "ru";
	var geo;
	var city;
	var layer = "trade";
	var development = false;
	var currentChain = "";
	var lastSelection = "";
	var good = "food";
	var metric = "price";
	var index = 0;
	var speed = 1;
	var playing = true;
	var timer;
	var t = (en, russian) => ru ? russian : en;
	var names = () => Object.fromEntries(geo.towns.map((t) => [t.id, ru ? t.name.ru : t.name.en]));
	var commodities = () => ru ? {
		food: "Еда",
		grain: "Зерно",
		wood: "Лес",
		stone: "Камень",
		iron: "Железо",
		copper: "Медь",
		tools: "Инструменты",
		cloth: "Ткань"
	} : {
		food: "Food",
		grain: "Grain",
		wood: "Timber",
		stone: "Stone",
		iron: "Iron",
		copper: "Copper",
		tools: "Tools",
		cloth: "Cloth"
	};
	var stages = () => ru ? [
		"Деревня",
		"Посёлок",
		"Город",
		"Большой город",
		"Метрополия"
	] : [
		"Village",
		"Borough",
		"Town",
		"City",
		"Metropolis"
	];
	var layers = () => ({
		trade: t("Trade routes", "Торговля"),
		...dynamic ? { industry: t("Industry", "Промышленность") } : {},
		geography: t("Geography", "География"),
		migration: t("Migration", "Переселение"),
		population: t("Population", "Население"),
		resources: t("Resources", "Ресурсы"),
		production: t("Production", "Производство"),
		prices: t("Prices", "Цены"),
		prosperity: t("Prosperity", "Достаток"),
		infrastructure: t("Infrastructure", "Инфраструктура")
	});
	var priceFormat = (n) => fmt(n, 2);
	function fmt(n, precision = 1) {
		const number = n.toFixed(precision);
		return ru ? number.replace(".", ",") : number;
	}
	function mark(id, selected) {
		byId(id).setAttribute("aria-pressed", String(selected));
	}
	function mount() {
		const items = commodities();
		document.documentElement.lang = ru ? "ru" : "en";
		document.title = "Tradecraft — " + t("Economic atlas", "Экономический атлас");
		byId("goods").setAttribute("aria-label", t("Commodity", "Товар"));
		byId("goods").innerHTML = goods.map((g) => `<button id="good-${g}" data-good="${g}">${icon(g)}${items[g]}</button>`).join("");
		byId("links").setAttribute("aria-label", t("Information and language", "Информация и язык"));
		const research = t("Research", "Исследования");
		byId("links").innerHTML = `<button id="seed" title="${t("Change seed", "Изменить сид")}">${icon("dice")}
    <span>${t("Seed", "Сид")}</span><b id="seed-value">${seed}</b>${icon("down")}</button>
    <a href="./research.html" aria-label="${research}" title="${research}"><span>${research}</span>${icon("research")}</a>
    <button id="info" aria-label="${t("About the simulation", "О симуляции")}">${icon("info")}</button>
    <div class="langs"><button id="lang-en" lang="en" aria-label="English" aria-pressed="${!ru}">EN</button>
    <button id="lang-ru" lang="ru" aria-label="Русский" aria-pressed="${ru}">RU</button></div>`;
		byId("atlas").setAttribute("aria-label", t("Trade map", "Карта торговли"));
		byId("zoom").innerHTML = control("plus", t("Zoom in", "Приблизить"), "zoom-in") + control("minus", t("Zoom out", "Отдалить"), "zoom-out") + control("center", t("Fit map", "Вся карта"));
		byId("layers").innerHTML = icon("layers") + `<select id="layer" aria-label="${t("Map layer", "Слой карты")}">${Object.entries(layers()).map(([k, v]) => `<option value="${k}" ${k === layer ? "selected" : ""}>${v}</option>`).join("")}</select>` + icon("down");
		byId("detail").innerHTML = `<button id="market-view">${t("Market", "Рынок")}</button>
    <button id="development-view">${t("Development", "Развитие")}</button>
    <button id="city-book" aria-haspopup="dialog">${t("City record", "О городе")}</button>`;
		zoomMap(0);
		const label = t("Turn", "Ход");
		byId("transport").setAttribute("aria-label", t("Simulation playback", "Воспроизведение симуляции"));
		byId("transport").innerHTML = `
    <div class="player">
      ${control("rewind", t("Oldest visible turn", "К началу графика"))}${control("back", t("Previous turn", "Предыдущий ход"))}
      <button id="run"></button>${control("step", t("Next turn", "Следующий ход"))}
    </div>
    <label for="seek">${label} <strong id="turn"></strong> </label>
    <input id="seek" type="range" min="1" max="1" step="1" value="1" aria-label="${label}">
    <button id="latest"></button>
    <div class="speeds" role="group" aria-label="${t("Playback speed", "Скорость")}">
      ${speeds.map((s) => `<button id="speed-${s}" data-speed="${s}">${s}×</button>`).join("")}
    </div>`;
		const labels = {
			price: t("Prices", "Цены"),
			stock: t("Stocks", "Запасы"),
			produced: t("Output", "Выпуск"),
			traded: t("Trade", "Оборот"),
			used: t("Use", "Расход")
		};
		byId("markets-title").innerHTML = t("Markets", "Рынки") + ` <small id="market-count"></small>`;
		byId("metrics").setAttribute("aria-label", t("Compare markets", "Сравнение рынков"));
		byId("metrics").innerHTML = metrics.map((m) => `<button id="metric-${m}" data-metric="${m}">${labels[m]}</button>`).join("");
		byId("history").setAttribute("role", "group");
		byId("history").setAttribute("aria-label", t("Select a turn on the price chart or use the playback slider", "Выберите ход на графике цены или ползунком времени"));
		currentChain = lastSelection = "";
		byId("table").innerHTML = `<thead><tr><th>${t("City", "Город")}</th>${goods.map((g) => `<th><button data-good="${g}" id="column-${g}" title="${items[g]}">${ru && g === "tools" ? "Инстр." : items[g]}</button></th>`).join("")}</tr></thead>
    <tbody>${geo.towns.map(({ id: c }) => `<tr id="row-${c}"><th><button data-city="${c}">${names()[c]}</button></th>
      ${goods.map((g) => `<td><button id="cell-${c}-${g}" data-city="${c}" data-good="${g}"><span></span></button></td>`).join("")}</tr>`).join("")}</tbody>`;
	}
	function paintTable(frame) {
		metrics.forEach((m) => mark("metric-" + m, metric === m));
		const items = commodities();
		const towns = names();
		for (const g of goods) mark("column-" + g, good === g);
		for (const { id: c } of geo.towns) {
			const row = byId("row-" + c);
			row.hidden = frame.settlements[c].state !== "active";
			if (row.hidden) continue;
			row.classList.toggle("selected", c === city);
			for (const g of goods) {
				const id = `cell-${c}-${g}`;
				const value = frame.markets[c][g][metric];
				const number = fmt(value, metric === "price" ? 2 : 1);
				const cell = byId(id);
				cell.setAttribute("aria-label", [
					towns[c],
					items[g],
					number
				].join(", "));
				cell.innerHTML = `<span>${number}</span>` + (g === good ? spark(frames, index, c, g, metric) : "");
				cell.classList.toggle("highlight", g === good);
				mark(id, c === city && good === g);
			}
		}
		if (frame.settlements[city].state === "active" && lastSelection !== city + good) {
			lastSelection = city + good;
			const scroller = byId("scroller");
			const cell = byId(`cell-${city}-${good}`).parentElement;
			const head = byId("table").querySelector("th");
			const visible = scroller.getBoundingClientRect();
			const rect = cell.getBoundingClientRect();
			if (rect.left < visible.left + head.offsetWidth || rect.right > visible.right) scroller.scrollLeft += rect.left - visible.left - head.offsetWidth;
			if (rect.top < visible.top + head.offsetHeight || rect.bottom > visible.bottom) scroller.scrollTop += rect.top - visible.top - head.offsetHeight;
		}
	}
	function paintChain() {
		if (currentChain === good) return;
		currentChain = good;
		const items = commodities();
		const item = (g) => `<button data-good="${g}" aria-pressed="${g === good}">${icon(g)}${items[g]}</button>`;
		const arrow = icon("arrow");
		const plus = "<span class=\"plus\">+</span>";
		const chain = byId("chain");
		chain.setAttribute("aria-label", t("Supply chain", "Цепочка производства"));
		if (good === "food" || good === "grain") chain.innerHTML = `<div>${item("grain")}${arrow}${item("food")}${arrow}<span>${t("Nutrition", "Питание")}</span></div>`;
		else if (good === "cloth") chain.innerHTML = `<div>${item("cloth")}${arrow}<span>${t("Clothing", "Одежда")}</span></div>`;
		else chain.innerHTML = `<div>${item("wood")}${arrow}${item("iron")}${plus}${item("copper")}${arrow}${item("tools")}</div>
      <div class="building">${item("tools")}${plus}${item("stone")}${arrow}<span>${t("Construction", "Стройка")}</span></div>`;
	}
	function bars(rows, max, precision, unit = "") {
		return rows.map(([name, value]) => `<div class="bars"><span>${name}</span>
    <i><b style="width:${100 * value / max}%"></b></i><strong>${fmt(value, precision)}${unit}</strong></div>`).join("");
	}
	function paintCity(frame, connections) {
		const local = frame.markets[city][good];
		const town = geo.towns.find((town) => town.id === city);
		const s = frame.settlements[city];
		const items = commodities();
		const towns = names();
		const ruined = s.state === "ruins";
		const camp = s.population < 28 || s.founded > 0 && frame.turn - s.founded < 18;
		const role = ruined ? t("Abandoned", "Покинуто") : camp ? t("Camp", "Лагерь") : stages()[s.stage];
		const change = s.population - (town.frontier ? 0 : town.population);
		const population = t("Population", "Население");
		const portrait = byId("portrait");
		const district = frame.industry?.[city];
		byId("guild").hidden = !district;
		if (district) {
			const { specialty, project } = district;
			byId("industry-view").innerHTML = `${icon(specialty)}<span><small>${t("Industry", "Промышленность")}</small>
      <b>${trades(ru)[specialty]}</b></span>${project ? `<i title="${t("Expansion", "Расширение")}">${icon("tools")} ${items[project.good]}</i>` : ""}${icon("arrow")}`;
			const caption = t("Industry map", "Карта отраслей");
			byId("industry-layer").innerHTML = icon("layers");
			byId("industry-layer").title = caption;
			byId("industry-layer").setAttribute("aria-label", caption);
			mark("industry-layer", layer === "industry");
		}
		const stamp = [
			seed,
			city,
			s.state,
			s.stage,
			camp,
			district?.specialty
		].join("/");
		if (portrait.dataset.stamp !== stamp) {
			portrait.dataset.stamp = stamp;
			portrait.innerHTML = skyline(town, s, seed, camp, district?.specialty) + heraldry(town, seed);
		}
		byId("rank").innerHTML = `${role} · ${icon("people")} ${s.population}`;
		byId("city-name").textContent = towns[city];
		byId("prosperity").textContent = t("Prosperity", "Достаток");
		byId("prosperity-value").textContent = ruined ? "—" : fmt(100 * s.prosperity, 1) + "%";
		mark("market-view", !development);
		mark("development-view", development);
		byId("market").hidden = development || ruined;
		byId("development").hidden = !development || ruined;
		byId("ruin").hidden = !ruined;
		byId("market-view").hidden = byId("development-view").hidden = ruined;
		if (ruined) {
			byId("ruin").innerHTML = `<h3>${t("Abandoned settlement", "Заброшенное поселение")}</h3>
      <p>${t("The last residents have left. The market is dormant. Remaining buildings and deposits may attract settlers again.", "Последние жители уехали. Торги прекратились. Сохранившиеся постройки и месторождения могут снова привлечь поселенцев.")}</p>
      <button id="open-book">${t("Open chronicle", "Открыть летопись")} ${icon("arrow")}</button>`;
			return;
		}
		if (development) {
			const justSettled = s.founded === frame.turn;
			const work = Math.min(s.coverage.stone, s.coverage.tools);
			const limiting = items[s.coverage.stone < s.coverage.tools ? "stone" : "tools"];
			const roads = geo.roads.flatMap((r, i) => frame.roadCapacity[i] > 0 && (r.from === city || r.to === city) ? [`<div class="road-stat"><span>${towns[r.from === city ? r.to : r.from]}</span><b>${fmt(frame.roadCapacity[i])}</b></div>`] : []);
			const balance = frames.slice(Math.max(0, index - 47), index + 1).reduce((sum, f) => sum + f.settlements[city].netMigration, 0);
			byId("development").innerHTML = `<section class="progress">
      <h3>${t("Infrastructure", "Инфраструктура")} <strong>${fmt(100 * s.works, 1)}%</strong></h3>
      <div class="stages">${stages().map((name, i) => `<i title="${name}"><b style="width:${Math.min(100, Math.max(0, 500 * s.works - 100 * i))}%"></b></i>`).join("")}</div>
      <p>${justSettled ? t("Settlers arrived. The market opens next turn.", "Поселенцы прибыли. Рынок откроется на следующем ходу.") : `${t("Construction", "Строительство")} · ${fmt(100 * work, 0)}%${work < .999 ? " · " + t("Limited by ", "Дефицит — ") + limiting.toLowerCase() : ""}`}</p>
      <div class="road-stat">${population}<b>${s.population} (${change > 0 ? "+" : ""}${change})</b></div>
      <div class="road-stat">${t("Net migration", "Сальдо миграции")} · ${Math.min(48, index + 1)} ${t("turns", "ход.")}<b>${balance > 0 ? "+" : ""}${balance}</b></div>
      <div class="road-stat">${t("Savings per resident", "Сбережения на человека")}<b>${fmt(s.cash)}</b></div>
      </section>
      ${justSettled ? "" : `<section><h3>${t("Needs met", "Обеспеченность")}</h3>
      ${bars(Object.entries(s.coverage).map(([g, v]) => [items[g], 100 * v]), 100, 0, "%")}</section>`}
      <section><h3>${t("Relative abundance", "Богатство местных ресурсов")}</h3>
      ${bars(natural.map((g) => [icon(g) + items[g], town.resources[g] * 100]), 100, 0, "%")}</section>
      <section><h3>${t("Road capacity per turn", "Вместимость дорог за ход")}</h3>${roads.join("")}</section>`;
			return;
		}
		const previous = frames[index - 1]?.settlements[city].state === "active" ? frames[index - 1].markets[city][good].price : void 0;
		const pct = previous === void 0 ? 0 : (local.price / previous - 1) * 100;
		const movement = previous === void 0 ? "—" : (pct > 0 ? "+" : "") + fmt(pct, 1) + "%";
		byId("quote").innerHTML = `<h3>${icon(good)}${items[good]}</h3>
    <strong id="price">${priceFormat(local.price)}</strong>
    <span class="change ${pct < 0 ? "fall" : ""}" title="${t("Price change since last turn", "Изменение цены с прошлого хода")}">${movement}</span>`;
		byId("history").innerHTML = graph(frames, index, city, good, fmt);
		paintChain();
		const rows = [
			[t("Output", "Выпуск"), local.produced],
			[t("Use", "Расход"), local.used],
			[t("Supply", "Предложение"), local.supply],
			[t("Demand", "Спрос"), local.demand]
		];
		byId("quantities").innerHTML = bars(rows, Math.max(1, ...rows.map((row) => row[1])), 1);
		const partners = (ids) => ids.map((id) => towns[id]).join(", ") || "—";
		byId("exchange").innerHTML = `<h3>${t("In transit", "В пути")}</h3>
    <div><span>${t("Inbound", "Сюда")}</span><span>${partners(connections.incoming)}</span><b>${fmt(local.imported)}</b></div>
    <div><span>${t("Outbound", "Отсюда")}</span><span>${partners(connections.outgoing)}</span><b>${fmt(local.exported)}</b></div>`;
	}
	function render() {
		const frame = frames[index];
		if (!frame) return;
		const { turn } = frame;
		const active = geo.towns.filter((t) => frame.settlements[t.id].state === "active");
		if (frame.settlements[city].state === "wild") city = active[0].id;
		byId("market-count").textContent = String(active.length);
		const recent = frames.slice(Math.max(0, index - 11), index + 1).flatMap((f) => f.events.filter((e) => e.people > 0 && e.from !== e.to));
		const summary = bulletin(frames, index, names(), ru);
		const strip = byId("bulletin");
		if (strip.dataset.text !== summary) {
			strip.innerHTML = summary;
			strip.dataset.text = summary;
		}
		const seek = byId("seek");
		byId("turn").textContent = String(turn);
		const season = Math.floor((turn - 1) % 48 / 12);
		const seasonIcon = [
			"spring",
			"summer",
			"autumn",
			"winter"
		][season];
		byId("land").dataset.season = seasonIcon;
		const seasonName = (ru ? [
			"Весна",
			"Лето",
			"Осень",
			"Зима"
		] : [
			"Spring",
			"Summer",
			"Autumn",
			"Winter"
		])[season];
		byId("calendar").innerHTML = icon(seasonIcon) + seasonName + " · " + t("Year ", "Год ") + Math.ceil(turn / 48);
		seek.min = String(frames[0].turn);
		seek.max = String(frames.at(-1).turn);
		seek.value = String(turn);
		seek.style.setProperty("--through", (frames.length === 1 ? 0 : 100 * index / (frames.length - 1)) + "%");
		const latest = byId("latest");
		latest.disabled = index === frames.length - 1;
		latest.textContent = bookmark ? "→ " + bookmark : latest.disabled ? playing ? t("Live", "Идёт") : t("Paused", "Пауза") : t("Latest", "К концу");
		byId("back").disabled = index === 0;
		byId("rewind").disabled = index === 0;
		for (const g of goods) mark("good-" + g, good === g);
		const units = frame.cargo.filter((c) => c.good === good).reduce((n, c) => n + c.quantity, 0);
		const items = commodities();
		const building = Object.values(frame.industry ?? {}).filter((d) => d.project).length;
		const key = {
			industry: t("Leading industry", "Специализация") + " · " + icon("tools") + " " + building,
			trade: icon("arrow") + " " + items[good] + " · " + fmt(units) + " " + t("in transit", "в пути"),
			prices: items[good] + t(" · price per unit", " · цена за единицу"),
			population: icon("people") + " " + Object.values(frame.settlements).reduce((n, s) => n + s.population, 0) + " " + t("residents", "жителей"),
			infrastructure: t("Road capacity · city works", "Мощность дорог · развитие"),
			resources: t("Main local resource", "Главный местный ресурс"),
			production: items[good] + t(" · output", " · выпуск"),
			migration: icon("people") + " " + recent.reduce((n, e) => n + e.people, 0) + t(" moved · ", " чел. · ") + Math.min(12, index + 1) + t(index === 0 ? " turn" : " turns", " ход."),
			geography: t("Towns ", "Поселения ") + active.length + t(" · Roads ", " · Дороги ") + frame.roadCapacity.filter((q) => q > 0).length,
			prosperity: t("Living standards", "Уровень жизни")
		};
		byId("key").innerHTML = key[layer];
		const connections = paintMap(frame, city, good, layer, names(), items, fmt, recent, ru);
		paintTable(frame);
		paintCity(frame, connections);
		paintTip();
	}
	function append(frame) {
		for (const e of frame.events) if (e.kind === "founding" && !firstFounding.has(e.to)) firstFounding.set(e.to, frame.turn);
		frames.push(frame);
		if (frames.length > 180) frames.shift();
		index = frames.length - 1;
		document.body.classList.remove("starting");
		if (bookmark && frame.turn < bookmark) {
			if (frame.turn === 1 || frame.turn % 8 === 0) render();
			if (!document.hidden) advance();
			return;
		}
		if (bookmark) {
			bookmark = 0;
			const target = frame.settlements[requestedTown];
			if (target && target.state !== "wild") {
				city = requestedTown;
				render();
				return showTown(goods.find((g) => g === query.get("plant")));
			}
		}
		render();
	}
	function advance(manual = false) {
		if (index < frames.length - 1) {
			index++;
			render();
		} else if (deferred) {
			const reply = deferred;
			deferred = void 0;
			append(reply);
		} else if (frames.length && byId("fault").hidden) {
			if (manual) waitingStep = true;
			if (!pending) {
				pending = true;
				worker.postMessage(null);
			}
		}
	}
	function setPlayback(play) {
		window.clearInterval(timer);
		waitingStep = false;
		playing = play && byId("fault").hidden === true;
		const active = playing && !document.hidden && !dialog.open;
		if (active) timer = window.setInterval(advance, 1e3 / speed);
		byId("land").classList.toggle("playing", active);
		byId("land").style.setProperty("--period", 1.4 / Math.sqrt(speed) + "s");
		const button = byId("run");
		const label = playing ? t("Pause", "Пауза") : t("Play", "Продолжить");
		button.title = label;
		button.setAttribute("aria-label", label);
		button.innerHTML = icon(playing ? "pause" : "play");
		mark("run", playing);
		speeds.forEach((s) => mark("speed-" + s, speed === s));
		render();
	}
	function start(value) {
		worker?.terminate();
		seed = value;
		firstFounding.clear();
		frames.length = index = 0;
		deferred = void 0;
		pending = true;
		byId("fault").hidden = true;
		if (!dynamic && layer === "industry") layer = "trade";
		geo = generateWorld(seed);
		city = geo.towns[0].id;
		mount();
		byId("turn").textContent = "…";
		document.body.classList.add("starting");
		const current = worker = new Worker(workerUrl);
		current.onmessage = ({ data }) => {
			if (worker !== current) return;
			pending = false;
			const following = playing && !document.hidden && !dialog.open && index === frames.length - 1;
			if (!frames.length || following || waitingStep) append(data);
			else deferred = data;
			waitingStep = false;
		};
		current.onerror = () => {
			if (worker !== current) return;
			worker.terminate();
			document.body.classList.remove("starting");
			byId("fault").hidden = false;
			byId("fault").textContent = t("Simulation stopped. Choose a seed to restart.", "Расчёт остановлен. Выберите сид для перезапуска.");
			setPlayback(false);
		};
		current.postMessage(dynamic ? {
			seed,
			industry: true
		} : seed);
		drawWorld(geo);
		setPlayback(true);
	}
	function seekTo(position) {
		index = Math.max(0, Math.min(frames.length - 1, position));
		setPlayback(false);
	}
	function showTown(plant) {
		if (!frames.length) return;
		openDossier(dialog, frames.slice(0, index + 1), geo.towns.find((town) => town.id === city), seed, firstFounding.get(city) ?? 0, names(), commodities(), ru, plant);
		setPlayback(playing);
	}
	function about() {
		const title = t("A living atlas", "Живой атлас");
		dialog.innerHTML = control("close", t("Close", "Закрыть")) + `<h2 id="modal-title">${title}</h2>` + t(`<p>Each seed starts with 4–8 towns. Open the Chronicle to revisit migrations, new camps, lost towns and roads. The Migration layer traces moves over the last 12 turns. The TypeScript engine runs locally. Enter the same seed to repeat a world.</p>
       <p>Follow a good from its market to a related industry. Grain feeds bakeries. Timber supports iron mines. Iron and copper go to toolmakers. Cloth and food help sustain the population.</p>
       <p>Open Development to see local resources and needs. Each town uses stone and tools for construction and upkeep. The scarcer one limits building. Better roads carry more. Housing and prosperity affect population every 12 turns. A year lasts 48 turns.</p>
       <p>Arrows show paid shipments of the selected good, delivered next turn. Width indicates volume. Supply and demand show the local market after dispatch. Trade counts local sales. Stocks include workshop and household inventories. Use counts production inputs and household consumption.</p>
       <p>Change layers on the map or click a price to compare cities. Select any of the last 180 turns to pause. Play catches up and continues. Cell charts show up to 30 turns.</p>`, `<p>В начале в мире от 4 до 8 поселений. В летописи можно вернуться к основанию города, исходу жителей и открытию дорог. Слой «Переселение» показывает перемещения за последние 12 ходов. Движок на TypeScript работает в браузере. Введите тот же сид, чтобы повторить мир.</p>
       <p>Выберите товар и переходите по цепочке производства. Из зерна пекут хлеб, древесиной укрепляют железные рудники, из железа и меди делают инструменты. Жителям нужны еда и ткань.</p>
       <p>Во вкладке «Развитие» видны местные ресурсы и потребности. Строительство и ремонт требуют камня и инструментов. Темп работ ограничивает тот материал, которого не хватает. Развитые дороги пропускают больше грузов. Каждые 12 ходов жильё и достаток влияют на численность жителей. Год длится 48 ходов.</p>
       <p>Стрелка показывает направление оплаченной поставки, толщина линии — объём. Груз придёт на следующем ходу. Спрос и предложение показаны после отправок. Оборот учитывает местные продажи. Запасы включают товары мастерских и жителей. Расход учитывает сырьё и потребление жителей.</p>
       <p>Переключайте слои карты и выбирайте цены в таблице. Нажмите на график, чтобы изучить любой из последних 180 ходов. Линии в таблице показывают до 30 ходов.</p>`) + (dynamic ? `<p>${t("Industry ranks output per resident against the region and rewards exports. Workshops bid for workers. Surpluses or shortages can trigger construction after two seasons. Local builders buy unsold timber, stone and tools. These materials count as use. Losses and unsold stock can lead to cuts or suspension. Shortages can bring workshops back.", "Специализация зависит от выпуска на жителя по сравнению с другими городами и от экспорта. Предприятия конкурируют за рабочих. Через два сезона избыток выручки или дефицит товара может запустить стройку. После торгов строители выкупают остатки леса, камня и инструментов. Они входят в расход. Убытки и затоваривание ведут к сокращению или остановке производства. При дефиците оно может возобновиться.")}</p>` : "") + `<a href="./research.html">${t("Research runs", "Исследовательские прогоны")}</a>`;
		dialog.showModal();
		setPlayback(playing);
	}
	function chooseSeed() {
		dialog.innerHTML = control("close", t("Close", "Закрыть")) + `<h2 id="modal-title">${t("Start a simulation", "Новая симуляция")}</h2>
    <p>${t("The same seed gives you the same economy, turn by turn. Each new visit starts with a random seed.", "Один и тот же сид воспроизводит мир ход за ходом. При открытии страницы сид выбирается случайно.")}</p>
    <form id="seed-form">
      <label for="seed-input">${t("Seed", "Сид")}</label>
      <input id="seed-input" inputmode="numeric" autocomplete="off" value="${seed}" aria-describedby="hint">
      <small id="hint">${t("Whole number from 0 to 4294967295", "Целое число от 0 до 4294967295")}</small>
      <label id="scenario"><input type="checkbox" id="industry-toggle" ${dynamic ? "checked" : ""}>
        ${t("Dynamic industry", "Динамическая промышленность")}</label>
      <div><button id="random" type="button">${icon("dice")}${t("Random seed", "Случайный сид")}</button>
      <button id="start-seed" type="submit">${icon("play")}${t("Start", "Начать")}</button></div>
    </form>`;
		dialog.showModal();
		setPlayback(playing);
		const input = byId("seed-input");
		input.select();
		input.oninput = () => input.removeAttribute("aria-invalid");
		byId("seed-form").onsubmit = (event) => {
			event.preventDefault();
			const value = parseSeed(input.value);
			if (value === void 0) {
				input.setAttribute("aria-invalid", "true");
				input.focus();
				return;
			}
			dialog.close();
			dynamic = byId("industry-toggle").checked;
			start(value);
		};
	}
	var hover;
	function position(clientX) {
		const rect = byId("history").querySelector(".plot").getBoundingClientRect();
		return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
	}
	function paintTip() {
		if (hover === void 0 || !frames.length || byId("market").hidden) return;
		const frame = frames[Math.round(hover * (frames.length - 1))];
		const tip = document.createElement("span");
		tip.className = "tip";
		tip.style.left = Math.max(.25, Math.min(.75, hover)) * 100 + "%";
		tip.textContent = t("Turn ", "Ход ") + frame.turn + " · " + (frame.settlements[city].state === "active" ? priceFormat(frame.markets[city][good].price) : "—");
		byId("history").querySelector(".plot").append(tip);
	}
	byId("history").addEventListener("pointermove", (e) => {
		if (!frames.length || e.pointerType === "touch") return;
		hover = position(e.clientX);
		byId("history").querySelector(".tip")?.remove();
		paintTip();
	});
	byId("history").addEventListener("pointerleave", () => {
		hover = void 0;
		byId("history").querySelector(".tip")?.remove();
	});
	byId("history").addEventListener("click", (event) => {
		if (frames.length) seekTo(Math.round(position(event.clientX) * (frames.length - 1)));
	});
	window.addEventListener("resize", () => {
		lastSelection = "";
		if (frames.length) paintTable(frames[index]);
	});
	for (const event of [
		"pointerdown",
		"keydown",
		"input"
	]) document.addEventListener(event, () => {
		if (!bookmark) return;
		bookmark = 0;
		render();
	}, true);
	document.addEventListener("change", (e) => {
		const select = e.target;
		if (select.id !== "layer") return;
		layer = select.value;
		development = [
			"migration",
			"resources",
			"population",
			"prosperity",
			"infrastructure"
		].includes(layer);
		render();
	});
	document.addEventListener("input", (e) => {
		const input = e.target;
		if (input.id === "seek") seekTo(input.valueAsNumber - Number(input.min));
	});
	document.addEventListener("pointerdown", (e) => {
		if (e.target.id === "seek") setPlayback(false);
	});
	document.addEventListener("click", (e) => {
		const button = e.target.closest("button");
		if (!button || button.disabled) return;
		const data = button.dataset;
		if (data.jump) {
			city = data.focus;
			if (data.commodity) good = data.commodity;
			layer = data.layer;
			byId("layer").value = layer;
			development = layer !== "prices" && layer !== "trade" && layer !== "industry";
			dialog.close();
			seekTo(Number(data.jump) - frames[0].turn);
			byId("atlas").scrollIntoView({ block: "nearest" });
			return;
		}
		switch (button.id) {
			case "industry-view": return showTown(frames[index]?.industry?.[city]?.specialty);
			case "industry-layer":
				layer = layer === "industry" ? "trade" : "industry";
				byId("layer").value = layer;
				byId("atlas").scrollIntoView({ block: "nearest" });
				return render();
			case "city-book": return showTown();
			case "open-book":
			case "bulletin":
				if (!frames.length) return;
				dialog.innerHTML = control("close", t("Close", "Закрыть")) + chronicle(frames, index, names(), ru);
				dialog.showModal();
				dialog.scrollTop = 0;
				return setPlayback(playing);
			case "market-view":
				development = false;
				return render();
			case "development-view":
				development = true;
				return render();
			case "info": return about();
			case "seed": return chooseSeed();
			case "random":
				dynamic = byId("industry-toggle").checked;
				dialog.close();
				return start(randomSeed());
			case "latest": return seekTo(frames.length - 1);
			case "close": return dialog.close();
			case "zoom-in": return zoomMap(.5);
			case "zoom-out": return zoomMap(-.5);
			case "center": return zoomMap(0);
			case "run": return setPlayback(!playing);
			case "back": return seekTo(index - 1);
			case "step":
				setPlayback(false);
				return advance(true);
			case "rewind": return seekTo(0);
			case "lang-ru":
			case "lang-en":
				ru = button.id === "lang-ru";
				try {
					localStorage.setItem(preference, ru ? "ru" : "en");
				} catch {}
				mount();
				byId(button.id).focus({ preventScroll: true });
				setPlayback(playing);
		}
		if (data.speed) {
			speed = Number(data.speed);
			return setPlayback(playing);
		}
		if (data.city) {
			city = data.city;
			if (layer === "industry" && button.classList.contains("pin")) {
				const district = frames[index]?.industry?.[city];
				if (district) {
					const order = e.target.closest(".project-seal") && district.project;
					good = order ? order.good : district.specialty;
					render();
					return showTown(good);
				}
			}
		}
		if (data.good) {
			development = false;
			good = data.good;
			if (layer !== "prices" && layer !== "production") {
				layer = "trade";
				byId("layer").value = layer;
			}
		}
		if (data.metric) metric = data.metric;
		render();
	});
	document.addEventListener("keydown", (event) => {
		if (dialog.open || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.target.closest("input,button,a,select")) return;
		if (event.code === "Space") {
			event.preventDefault();
			setPlayback(!playing);
		} else if (event.key === "ArrowLeft") seekTo(index - 1);
		else if (event.key === "ArrowRight") {
			setPlayback(false);
			advance(true);
		}
	});
	dialog.addEventListener("close", () => setPlayback(playing));
	document.addEventListener("visibilitychange", () => setPlayback(playing));
	start(requestedSeed ?? randomSeed());
})();
