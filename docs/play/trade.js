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
		external: "<path d=\"M5 19 19 5M6 5h13v13\"/>",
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
	function line(c, color, width) {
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
			line(wash, color, .8);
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
			line(c, "#695a3b", .8);
			if (random() < .5) plot.push(plot.shift());
			c.beginPath();
			const rows = 8 + Math.floor(random() * 10);
			for (let i = 1; i < rows; i++) {
				const a = between(plot[0], plot[1], i / rows);
				const b = between(plot[3], plot[2], i / rows);
				c.moveTo(a.x, a.y);
				c.lineTo(b.x, b.y);
			}
			line(c, "#95733b", .7);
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
			line(c, light ? "#76655485" : "#493f38a8", light ? .62 : .86);
			stroke(c, rim);
			line(c, "#534739b0", 1.12);
		}
		stroke(c, seam);
		line(c, "#4c4136ac", 1);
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
		line(c, "#463826", 1.8);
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
		line(c, "#3b3729", .93);
		c.clip();
		c.beginPath();
		for (let i = 0; i < 22; i++) {
			const x = random() * 12 - 6, y = random() * 16 - 21;
			c.moveTo(x, y);
			c.lineTo(x + Math.sign(x) * 2, y + random() * 4);
		}
		line(c, "#352c2488", .82);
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
			line(c, "#efeed472", .7);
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
	// src/game/settlement.ts
	function specialty(town) {
		return natural.reduce((best, g) => town.resources[g] > town.resources[best] ? g : best);
	}
	function ruins$1() {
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
	function camp$1() {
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
	function village(town, stage) {
		const industry = specialty(town);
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
		if (industry === "grain") buildings.push({
			y: 12,
			svg: `<g transform="translate(20 12)">
    <path d="M-7 0 -4-19 4-19 7 0Z" fill="#f4e3bf"/>
    <path d="M-6-18 0-26 6-18Z" fill="#9e462a"/>
    <g transform="translate(0 -17) rotate(22)">
    <path d="M0 0v-13h4v11M0 0v13h-4V2M0 0h-13v-4h11M0 0h13v4H2" fill="#fcf1d0"/>
    </g></g>`
		});
		else if (industry === "iron" || industry === "copper") buildings.push({
			y: -6,
			svg: `
    <path d="M-21-6h11l-2-29h-7Z" fill="#a5533a"/><path d="M-20-35h9v4h-9Z" fill="#f0cc9e"/>`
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
				pin.removeAttribute("aria-pressed");
				sizes.push("wild");
				return;
			}
			const abandoned = summary.state === "ruins";
			const young = !abandoned && (summary.population < 28 || summary.founded > 0 && frame.turn - summary.founded < 18);
			if (pin.dataset.stage !== String(summary.stage) || pin.dataset.state !== summary.state || pin.dataset.camp !== String(young)) {
				pin.dataset.stage = String(summary.stage);
				pin.dataset.state = summary.state;
				pin.dataset.camp = String(young);
				pin.querySelector(".settlement").innerHTML = abandoned ? ruins$1() : young ? camp$1() : village(town, summary.stage);
			}
			const value = readings[i];
			const relative = (value - min) / Math.max(1e-4, max - min);
			const g = specialty(town);
			const label = abandoned ? ru ? "Руины" : "Ruins" : layer === "geography" ? "" : layer === "resources" ? icon(g) : layer === "migration" ? value === 0 ? "" : (value > 0 ? "+" : "") + value : layer === "population" ? String(value) : layer === "prosperity" || layer === "infrastructure" ? fmt(value, 0) + "%" : fmt(value, layer === "production" ? 1 : 2);
			const resource = layer === "resources" && !abandoned;
			const info = resource ? items[g] : label;
			const detail = [
				names[town.id],
				young && (ru ? "Лагерь" : "Camp"),
				info
			].filter(Boolean).join(" · ");
			pin.title = detail;
			pin.setAttribute("aria-label", detail);
			pin.setAttribute("aria-pressed", String(town.id === city));
			pin.style.setProperty("--intensity", String(abandoned ? 0 : .2 + .75 * relative));
			pin.dataset.net = value > 0 ? "gain" : value < 0 ? "loss" : "zero";
			const name = pin.querySelector("b");
			if (name.textContent !== names[town.id]) name.textContent = names[town.id];
			const badge = pin.querySelector("small");
			if (resource) badge.innerHTML = label;
			else badge.textContent = label;
			sizes.push(summary.state + label.length);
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
		markers.querySelectorAll(".abbreviated").forEach((pin) => pin.classList.remove("abbreviated"));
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
			if (!placed && !active && label.querySelector("small").hasChildNodes()) {
				node.classList.add("abbreviated");
				placed = place(label.offsetWidth);
			}
			if (!placed) label.style.transform = `translate(-50%,${gap}px)`;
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
	function ruins() {
		return path("#57474a", "M277 79V61l5 4 6-2 4 8h7V46l5 5 3-11 4 5 4-2v15l5 9v12h-7V68a5 5 0 0 0-10 0v11Zm49 2V60l4 2 4-7 6 7v12h7l4-4 6 2v9Z") + path("#bf8e67", "M299 78V46l5 5-1 8-3 7v12Zm8-38 4 5-3 2ZM326 60l4 2v16h-4Zm-49 1 5 4-2 11h-3Z") + path(ink, "M306 52q2-6 4 0v6h-4Zm27 14 2-5 2 5v4h-4ZM268 83l18-9 8 3 8-6 9 7 5-4 50 9Z");
	}
	function camp() {
		return repeat(3, (i) => `<g transform="translate(${267 + i * 29} ${75 + i % 2 * 4})">
    ${path("#75463c", "M-11 1 0-15h14L25 1Z")}
    ${path("#ffe5a7", "M-11 1 0-15 11 1ZM0-15h14l3 4H4Z")}
    ${path("#483845", "M-4 1 0-11 4 1Z")}
  </g>`) + path("#8d382a", "M313 73V43l16 3-15 4v23Z");
	}
	function skyline(town, s, seed, isCamp = s.population < 28) {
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
		const scene = abandoned ? ruins() : s.state === "wild" ? "" : isCamp ? camp() : houses(draw, 266, 69, 132, 13) + (fortress ? keep(tower, flag) : belfry(tower, 48 - 2 * s.stage, 35 + 2 * s.stage, flag)) + (s.stage > 0 ? belfry(tower + 32, 53, 26, flag) : "") + (s.stage > 1 ? belfry(tower - 25, 55, 24, flag) : "") + houses(draw, 254, 77, 136, 13);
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
	// src/game/dossier.ts
	function openDossier(dialog, past, town, seed, founded, names, items, ru) {
		const t = (en, russian) => ru ? russian : en;
		const fmt = (n, digits = 1) => ru ? n.toFixed(digits).replace(".", ",") : n.toFixed(digits);
		const label = t("Turn", "Ход");
		const date = (turn) => t("Year ", "Год ") + Math.ceil(turn / 48) + " · " + label + " " + turn;
		const { id } = town;
		const permalink = (turn) => "?" + new URLSearchParams({
			seed: String(seed),
			town: id,
			turn: String(turn),
			lang: ru ? "ru" : "en"
		});
		const link = (turn, title) => turn > 0 && turn <= 1200 ? `<a href="${permalink(turn)}" target="_blank" rel="noopener">${title} ${icon("external")}</a>` : title;
		const now = past.at(-1);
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
      ${skyline(town, s, seed, camp)}${heraldry(town, seed)}
      <div class="placard"><small>${active ? date(now.turn) : t("Abandoned", "Покинуто") + " · " + date(now.turn)}</small>
        <h2 id="modal-title">${names[id]}</h2><span id="founded">${link(founded, started)}</span>${returned ? `<span>${link(s.founded, returned)}</span>` : ""}</div>
      ${control("close", t("Close", "Закрыть"))}
    </div>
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
		dialog.showModal();
		dialog.scrollTop = 0;
	}
	// src/game/main.ts
	var workerUrl = URL.createObjectURL(new Blob(["(function(){var e=(e,t)=>()=>(t||(e((t={exports:{}}).exports,t,t.exports),e=null),t.exports);function t(e){switch(e.type){case`STATE`:return`STATE:${e.stateId}`;case`CLAN`:return`CLAN:${e.clanId}`;case`COHORT`:return`COHORT:${e.cohortId}`;case`PRODUCTION_UNIT`:return`PU:${e.productionUnitId}`;case`MONETARY_AUTHORITY`:return`AUTHORITY:${e.authorityId}`}}function n(){return{records:[]}}function r(e,t){return{records:[...e.records,t]}}function i(e){return typeof e==`number`&&Number.isFinite(e)}function a(e,t){if(!i(e))throw Error(`${t} must be a finite number, got ${o(e)}`)}function o(e){return typeof e==`number`?Number.isNaN(e)?`NaN`:e.toString():JSON.stringify(e)}function s(e,t){return[...e].sort((e,n)=>{let r=t(e),i=t(n);return r<i?-1:+(r>i)})}var c=(1n<<52n)-1n,l=1n<<52n,u=new DataView(new ArrayBuffer(8));function d(e){if(!Number.isFinite(e)||e<0)throw RangeError(`Expected finite nonnegative binary64 quantity, got ${e}`);if(e===0)return 0n;u.setFloat64(0,e,!1);let t=u.getBigUint64(0,!1),n=Number(t>>52n&2047n),r=t&c;if(n===2047)throw RangeError(`Nonfinite binary64 quantity`);return n===0?r:(l|r)<<BigInt(n-1)}function f(e,t){let n=0n;for(let t of e)n+=d(t);let r=d(t);return n>=r?n-r:r-n}function p(e,t,n){return f(e,t)<=d(n)}function m(e){return d(e)}var h=(e,t)=>e<t?e:t,g=e=>e<0n?-e:e;function _(e,t,n,r,i){let a=new Set,o=m(r),s=m(i);for(let[r,i]of[[t,`seller`],[n,`buyer`]]){let t=new Map;for(let n of e){if(!(n.quantity>0&&Number.isFinite(n.quantity)))return!1;let e=n[i].id;t.set(e,(t.get(e)??0n)+m(n.quantity))}let n=g(r.reduce((e,t)=>e+m(t.correctedFill),0n)-o)+s;for(let e of r){let r=e.intent.id;if(!r||a.has(r))return!1;a.add(r);let i=t.get(r)??0n,o=m(e.correctedFill);if(i>m(e.capacity)||o>0n&&i===0n||g(i-o)>n)return!1;t.delete(r)}if(t.size!==0)return!1}return!0}function v(e){let t=[];for(;e>0n;){let n=Math.max(0,e.toString(2).length-53),r=e>>BigInt(n),i=Number(r)*2**(n-1074),a=m(i);if(a<=0n||a>e)throw Error(`Exact clearing cannot represent a positive matched quantity`);t.push(i),e-=a}return t}function y(e,t,n){let r=e.map(e=>m(e.capacity)),i=e.map((e,t)=>h(m(e.correctedFill),r[t])),a=t-i.reduce((e,t)=>e+t,0n);if(a>0n)for(let e=0;e<i.length&&a>0n;e++){let t=h(a,r[e]-i[e]);i[e]=i[e]+t,a-=t}else if(a<0n)for(let t of[!1,!0])for(let r=0;r<i.length&&a<0n;r++){if(e[r].correctedFill<=n!==t)continue;let o=i[r],s=e[r].correctedFill>0?1n:0n,c=o>s?o-s:0n,l=h(-a,c);i[r]=o-l,a+=l}if(a!==0n)throw Error(`Exact clearing cannot reconcile positive fills within physical capacities`);return i}function b(e,t,n,r){let i=m(n),a=m(r),o=h(i,h(e.reduce((e,t)=>e+m(t.capacity),0n),t.reduce((e,t)=>e+m(t.capacity),0n)));if(i-o>a)throw Error(`Exact clearing target exceeds physical capacity beyond epsilon`);let s=y(e,o,r),c=y(t,o,r),l=[],u=0,d=0;for(;u<e.length&&d<t.length;){let n=h(s[u],c[d]);for(let r of v(n))l.push({seller:e[u].intent,buyer:t[d].intent,quantity:r});s[u]=s[u]-n,c[d]=c[d]-n,s[u]===0n&&u++,c[d]===0n&&d++}return l}function x(e){if(!e.startsWith(`ma:`))throw Error(`MarketAllocationId must start with \"ma:\", got ${e}`);return e}function S(e,t,n=0,r=0){if(e.side!==`SELL`)throw Error(`computeSellableQuantity only applies to SELL intents`);let i=Math.max(0,t-n-r);return Math.min(e.desiredQuantity,i)}function C(e,t,n=1e-8){if(e.side!==`BUY`)throw Error(`computeEffectiveDemand only applies to BUY intents`);if(typeof e.maxSpend!=`number`)throw Error(`BUY intent must have maxSpend`);let r=Math.max(t,n),i=Math.min(e.desiredQuantity,e.maxSpend/r);if(!(i>0)||!(i*r>e.maxSpend))return i;let a=new DataView(new ArrayBuffer(8));a.setFloat64(0,i),a.setBigUint64(0,a.getBigUint64(0)-1n);let o=a.getFloat64(0);if(o<0||o*r>e.maxSpend)throw Error(`Local effective demand cannot represent an affordable quantity`);return o}function w(e,n,r,i=1e-8,o){let c=e=>`${t(e.actor)}|${e.id}`,l=s(e.buyerIntents,c),u=s(e.sellerIntents,c);if(l.length===0||u.length===0)return[];let d=l.map(t=>{let n=e.computeGrossUnitPrice(t,r),i=e.computeEffectiveDemand(t,n);return a(i,`effectiveDemand for buyer ${t.id}`),{intent:t,effectiveDemand:i,grossPrice:n}}),f=u.map(t=>{let r=e.computeSellableQuantity(t,n);return a(r,`sellable for seller ${t.id}`),{intent:t,sellable:r}}),p=d.reduce((e,t)=>e+t.effectiveDemand,0),m=f.reduce((e,t)=>e+t.sellable,0);if(p<=0||m<=0)return[];let h=Math.min(p,m),g=f.map(e=>({...e,provisionalFill:h===m?e.sellable:h*e.sellable/m})),_=d.map(e=>({...e,provisionalFill:h===p?e.effectiveDemand:h*e.effectiveDemand/p})),v=T(g,h,i,e=>e.sellable),y=T(_,h,i,e=>e.effectiveDemand);return k(e,D(v.map(e=>({...e,capacity:e.sellable})),y.map(e=>({...e,capacity:e.effectiveDemand})),h,i),r,o)}function T(e,n,r,i){let o=s(e,e=>`${t(e.intent.actor)}|${e.intent.id}`).map(e=>({...e,correctedFill:e.provisionalFill})),c=n-o.reduce((e,t)=>e+t.correctedFill,0);if(Math.abs(c)>r){let e=c;for(let t=0;t<o.length&&Math.abs(e)>r;t++){let n=o[t],r=i(n);if(a(r,`residual-correction capacity for ${n.intent.id}`),r<0)throw Error(`Residual-correction capacity must be >= 0 for ${n.intent.id}, got ${r}`);let s=e>0?Math.min(e,Math.max(0,r-n.correctedFill)):Math.max(e,-n.correctedFill);n.correctedFill+=s,e-=s}if(Math.abs(e)>r)throw Error(`Residual correction could not reconcile target total within epsilon: remaining=${e}`)}return o}function E(e,t){let n=[],r=0,i=0,a=e[0]?.correctedFill??0,o=t[0]?.correctedFill??0;for(;r<e.length&&i<t.length;){let s=e[r],c=t[i],l=Math.min(a,o);l>0&&n.push({seller:s.intent,buyer:c.intent,quantity:l}),a-=l,o-=l,a<=0&&(r++,a=e[r]?.correctedFill??0),o<=0&&(i++,o=t[i]?.correctedFill??0)}return n}function D(e,t,n,r){if(!(Number.isFinite(n)&&n>0)||!(Number.isFinite(r)&&r>=0))throw Error(`Local clearing requires finite positive quantity and finite nonnegative epsilon`);let i=i=>p(i.map(e=>e.quantity),n,r)&&_(i,e,t,n,r),a=E(e,t);if(i(a))return a;let o=b(e,t,n,r);if(i(o))return o;throw Error(`Local clearing cannot safely materialize match plan within physical capacities and epsilon`)}function O(e,t,n){if(n===0n)return 0;let r=new DataView(new ArrayBuffer(8));r.setFloat64(0,e);let i=0n,a=r.getBigUint64(0);for(;i<a;){let e=(i+a+1n)/2n;r.setBigUint64(0,e);let o=r.getFloat64(0)*t;Number.isFinite(o)&&m(o)<=n?i=e:a=e-1n}return r.setBigUint64(0,i),r.getFloat64(0)}function k(e,t,n,r){let i=r.value;if(!Number.isSafeInteger(i)||i<0)throw Error(`Local clearing allocation counter must be a nonnegative safe integer`);let o=Number.MIN_VALUE*n;if(t.filter(e=>!(n>0&&(e.buyer.maxSpend===0||typeof e.buyer.maxSpend==`number`&&e.buyer.maxSpend>0&&e.buyer.maxSpend<o||e.quantity*n===0))).length>2**53-1-i)throw Error(`Local clearing allocation counter cannot reserve safe ordinals for potentially payable matches`);if(a(n,`marketPrice for local allocation materialization`),n<0)throw Error(`Local clearing marketPrice must be >= 0`);let s=new Map,c=t.map(t=>{let r=e.getTaxationInfo(t.buyer,t.buyer.regionId,e.goodId);if(a(r.assessedTaxRate,`assessedTaxRate for local allocation`),a(r.collectionEfficiency,`collectionEfficiency for local allocation`),r.assessedTaxRate<0||r.assessedTaxRate>1||r.collectionEfficiency<0||r.collectionEfficiency>1)throw Error(`Local clearing taxation rate and collection efficiency must be in [0, 1]`);let i=n*r.assessedTaxRate*r.collectionEfficiency,o=n+i;if(!Number.isFinite(o))throw Error(`Local clearing taxation/money products must be finite before allocation`);if(o<0)throw Error(`Local clearing grossUnitPrice must be >= 0`);let c=t.buyer.maxSpend;if(typeof c!=`number`||!Number.isFinite(c)||c<0)throw Error(`Local clearing BUY intent must have finite nonnegative maxSpend`);let l=s.get(t.buyer.id)??0n,u=m(c),d=u-l;if(d<0n)throw Error(`Local clearing BUY budget already exceeded`);let f=t.quantity;if(o>0){if(c===0)f=0;else{let e=f*o;(!Number.isFinite(e)||m(e)>d)&&(f=O(f,o,d))}}if(f>0&&(n>0&&f*n===0||o>0&&f*o===0)&&(f=0),f===0)return null;let p=f===t.quantity?t:{...t,quantity:f},h=f*i,g=f*n,_=f*o;if(![i,o,h,g,_].every(Number.isFinite))throw Error(`Local clearing taxation/money products must be finite before allocation`);if(t.quantity>0&&(n>0&&g===0||o>0&&_===0))throw Error(`Local clearing positive quantity/price underflows to a zero transfer`);if(h>0&&(typeof r.destinationStateId!=`string`||r.destinationStateId.trim()===``))throw Error(`Local clearing collected consumption tax has no State treasury destination`);let v=l+m(_);if(v>u)throw Error(`Local clearing emitted buyer debit exceeds maxSpend`);return s.set(t.buyer.id,v),{match:p,grossUnitPrice:o,consumptionTaxAmount:h,destinationStateId:r.destinationStateId}}).filter(e=>e!==null);if(e.acceptLiveAllocation===void 0&&c.length>2**53-1-i)throw Error(`Local clearing allocation counter cannot reserve safe ordinals for emitted matches`);let l=[];for(let{match:t,grossUnitPrice:r,consumptionTaxAmount:a,destinationStateId:o}of c){let s=i+l.length+1,c={id:x(`ma:${e.marketId}/${e.goodId}/${e.pass}/${Number.isSafeInteger(s)?s:`preflight`}`),marketId:e.marketId,regionId:e.regionId,goodId:e.goodId,pass:e.pass,sellerIntentId:t.seller.id,buyerIntentId:t.buyer.id,seller:t.seller.actor,buyer:t.buyer.actor,quantity:t.quantity,sellerNetUnitPrice:n,buyerGrossUnitPrice:r,marketCurrencyId:e.marketCurrencyId,consumptionTaxAmount:a,destinationStateId:o,sellerInventoryBucket:t.seller.inventoryBucket??`GENERAL`,buyerInventoryBucket:t.buyer.inventoryBucket??`GENERAL`};if(e.acceptLiveAllocation?.(c)!==!1){if(!Number.isSafeInteger(s))throw Error(`Local clearing allocation counter cannot reserve safe ordinals for emitted matches`);l.push(c)}}return r.value=i+l.length,l}function A(e,t,n,r){return n*e+r*t}function j(e,t,n){let r=t*e;return Math.max(-n,Math.min(n,r))}function M(e,t,n,r){let i=e*Math.exp(t);return Math.max(n,Math.min(r,i))}function N(e,t,n,r,i,a,o){let s=t,c=n,l=Math.max(s+c,a);if(s<=a&&c<=a)return e;let u=Math.max(-1,Math.min(1,(s-c)/l)),d=r/(i.observationCount===0?Math.max(s,a):Math.max(i.expectedUseEma,a)),f=o.targetInventoryCoverageTicks;return M(e,j(A(u,Math.max(-1,Math.min(1,(f-d)/Math.max(f,a))),o.shortageSignalWeight,o.inventorySignalWeight),o.basePriceAdjustmentSpeed,o.maxAbsoluteLogPriceMovePerTick),o.minimumPrice,o.maximumPrice)}function P(e,t,n,r,i,a){if(t<=i&&n<=i)return e;let o=t,s=Math.max(0,t-r),c=Math.max(0,n-r),l=t>i?s/t:0,u=n>i?c/n:0;if(e.observationCount===0)return{observationCount:1,expectedUseEma:o,shortageEma:l,surplusEma:u,lastEffectiveDemand:t,lastOfferedQuantity:n,lastClearedQuantity:r};let d=a*o+(1-a)*e.expectedUseEma,f=a*l+(1-a)*e.shortageEma,p=a*u+(1-a)*e.surplusEma;return{observationCount:e.observationCount+1,expectedUseEma:d,shortageEma:f,surplusEma:p,lastEffectiveDemand:t,lastOfferedQuantity:n,lastClearedQuantity:r}}var F={observationCount:0,expectedUseEma:0,shortageEma:0,surplusEma:0,lastEffectiveDemand:0,lastOfferedQuantity:0,lastClearedQuantity:0};function I(e,t){return`${e}|${t}`}function L(e){let t=e.indexOf(`|`);if(t===-1)throw Error(`Malformed market price key (expected \"marketId|goodId\"): ${e}`);return{marketId:e.slice(0,t),goodId:e.slice(t+1)}}var ee=e=>{let{getFixtureIntents:t,getFixtureMarketIds:n,getFixtureCurrentPrice:r,getFixtureExpectation:i,getFixtureMarketFacingStock:a,priceConfig:o}=e;return(e,s,c)=>{if(s.phase!==6||!t)return s;let l=t(e,s),u=n?.(e)??new Map,d=e.simulationConfig.numeric.quantityEpsilon??1e-9,f=new Map;for(let e of l){let t=u.get(e.regionId)||`market:1`,n=e.goodId,r=I(t,n);f.has(r)||f.set(r,{buyers:[],sellers:[],marketId:t,goodId:n});let i=f.get(r);e.side===`BUY`?i.buyers.push(e):i.sellers.push(e)}let p=new Map(s.marketPrices);for(let t of f.values()){let n=I(t.marketId,t.goodId),s=e.markets.get(t.marketId),c=r?.(t.marketId,t.goodId,e)??s?.priceByGood.get(t.goodId)??10,l=i?.(t.marketId,t.goodId,e)??s?.expectationsByGood.get(t.goodId)??F,u=t.buyers.reduce((e,t)=>e+C(t,c,d),0),f=t.sellers.reduce((e,t)=>e+S(t,t.desiredQuantity),0),m=N(c,u,f,a?.(t.marketId,t.goodId,f)??f,l,d,o);p.set(n,m)}return{...s,marketPrices:p}}};function te(e){if(a(e.seed,`RngKey.seed`),a(e.tick,`RngKey.tick`),e.phase.length===0)throw Error(`RngKey.phase must be a non-empty string`);if(e.key.length===0)throw Error(`RngKey.key must be a non-empty string`);return ne(JSON.stringify([e.seed,e.tick,e.phase,e.key]))}function ne(e){let t=3735928559,n=1103547991;for(let r=0;r<e.length;r++){let i=e.charCodeAt(r);t=Math.imul(t^i,2654435761),n=Math.imul(n^i,1597334677)}return t=Math.imul(t^t>>>16,2246822507),t^=Math.imul(n^n>>>13,3266489909),n=Math.imul(n^n>>>16,2246822507),n^=Math.imul(t^t>>>13,3266489909),(4294967296*(2097151&n)+(t>>>0))/9007199254740992}var R=1672,z=941,re=e=>Math.min(1,Math.max(0,e)),ie=(e,t,n)=>e+(t-e)*n,ae=(e,t)=>Math.hypot(e.x-t.x,e.y-t.y);function oe(e,t,n){let r=Math.ceil(R/n)+2,i=Float32Array.from({length:r*(Math.ceil(z/n)+2)},(n,r)=>2*e(t+r)-1),a=e=>e*e*(3-2*e);return(e,t)=>{let o=e/n,s=t/n,c=Math.floor(s)*r+Math.floor(o),l=a(o%1);return ie(ie(i[c],i[c+1],l),ie(i[c+r],i[c+r+1],l),a(s%1))}}function se(e,t){let n=6.28*e(`bend`),r=6.28*e(`delta`),i=6.28*e(`source`),a=e=>z*(.5+.135*Math.sin(6*e+n)+.087*Math.sin(13*e+r)+.043*Math.sin(28*e+i)+.017*Math.sin(67*e+r)+.007*Math.sin(137*e+n)),o=Array.from({length:210},(e,n)=>({x:t?8*n:R-8*n,y:a(n/209)})),s=[o];for(let i=0;i<6;i++){let c=o[Math.floor(33+24*i+15*e(`mouth`+i))],l=i%2?z:0,u=6.28*e(`meander`+i),d=95+135*e(`reach`+i),f=Math.ceil(ae(c,{x:c.x+d,y:l})/8),p=Array.from({length:f},(e,i)=>{let o=1-i/f,s=Math.sin(o*Math.PI)*(37*Math.sin(10*o+u)+14*Math.sin(23*o+r)+5*Math.sin(46*o+n)),p=c.x+(t?-1:1)*(d*o+s);return{x:p,y:ie(a(t?p/R:1-p/R),l,o)}});s.push([...p,c])}return s}function ce(e,t,n){let r=Math.ceil(R/6)+1,i=Math.ceil(z/6)+1,a=new Float32Array(r*i);for(let e of n)for(let t of e){let e=t.x/6,n=t.y/6;for(let t=Math.max(0,Math.ceil(n-18));t<=Math.min(157,n+18);t++)for(let i=Math.max(0,Math.ceil(e-18));i<=Math.min(279,e+18);i++){let o=t*r+i;a[o]=Math.max(a[o],1-Math.sqrt((e-i)**2+(n-t)**2)/18)}}let o=oe(e,`massif`,355),s=oe(e,`hills`,138),c=oe(e,`rock`,59),l=oe(e,`detail`,24),u=oe(e,`rain`,165),d=oe(e,`veins`,203),f=6.28*e(`shore`),p=[];for(let e=0;e<i;e++)for(let n=0;n<r;n++){let r=6*n,i=6*e,m=t?r/R:1-r/R,h=i/z,g=a[p.length],_=o(r,i),v=s(r,i),y=c(r,i),b=l(r,i),x=.08+.72*Math.abs(2*h-1)+Math.max(0,.35-1.65*m)+.39*_+.24*v+.13*y+.06*b,S=5*(.89-m)+re(24*(1-m))*(.26*Math.sin(10*h+f)+.23*v+.21*y+.13*b),C=Math.min(Math.max(S,2*(.82+.015*Math.sin(31*h+f)-m)),.07+.93*re(x)*(1-.86*g)),w=re(.55+.64*u(r,i)+.23*y+.19*b-.53*g-2*Math.max(0,C-.55)),T=re(.69+.44*g-.57*C-.31*w+.11*v),E=re(.12+.72*C+.42*d(r,i)+.18*y);p.push(C<0?{elevation:C,forest:0,fertility:0,ore:0}:{elevation:C,forest:w,fertility:T,ore:E})}function m(e,t){let n=re(e/R)*R/6,i=re(t/z)*z/6,a=Math.floor(i)*r+Math.floor(n);function o(e){return ie(ie(p[a][e],p[a+1][e],n%1),ie(p[a+r][e],p[a+r+1][e],n%1),i%1)}return{elevation:o(`elevation`),forest:o(`forest`),fertility:o(`fertility`),ore:o(`ore`)}}let h=Array.from({length:i},(e,n)=>{let r=Math.floor(R*.78/6)*6;for(;r<R&&m(t?r:R-r,n*6).elevation>=0;)r+=6;return r-6});for(let e=1;e<i;e++)h[e]=Math.min(h[e],h[e-1]+6);for(let e=156;e>=0;e--)h[e]=Math.min(h[e],h[e+1]+6);return{terrain:m,inland:(e,n)=>h[Math.round(n/6)]-(t?e:R-e)}}var le={grain:[[`Goldfield`,`Златополь`],[`Millford`,`Мельники`],[`Meadwell`,`Луговое`],[`Ryehill`,`Ржаницы`]],wood:[[`Pinewood`,`Сосновск`],[`Oakmere`,`Дубравино`],[`Birchwood`,`Берёзовка`],[`Alderwick`,`Ольхово`]],stone:[[`Highcourt`,`Вышеград`],[`Greycliff`,`Утёсово`],[`Stonegate`,`Каменск`],[`Whitewall`,`Белогорье`]],iron:[[`Ironfell`,`Горн`],[`Redforge`,`Рудница`],[`Blacktor`,`Черногор`],[`Anvilton`,`Кузнецк`]],copper:[[`Copperton`,`Медянка`],[`Verdale`,`Зелёный Дол`],[`Brassford`,`Медный Яр`],[`Redrock`,`Рыжий Лог`]]},ue=Object.keys(le);function de(e,{terrain:t,inland:n},r){let i=4+Math.floor(e(`count`)*5),a=i+3+Math.floor(e(`frontier`)*2),o=[],s=r.flat();for(let r=152;r<=796;r+=31)for(let i=145;i<=1532;i+=31){let a=t(i,r);if(n(i,r)<70||a.elevation>.61)continue;let c=1/0;for(let e of s)c=Math.min(c,(i-e.x)**2+(r-e.y)**2);if(c<576)continue;let l=.27*a.fertility+.16*a.forest+.21*a.ore+.26*re(1-c/105**2)+.27*e(`plot`+i+`:`+r);o.push({x:i,y:r,quality:l,spacing:1/0})}let c=oe(e,`copper`,330),l=[];for(let e=0;e<a;e++){let n=-1/0,r;for(let t of o){if(t.spacing<185)continue;let i=e===0?t.quality-ae(t,{x:R/2,y:z/2})/760:(t.quality+.86)*Math.min(t.spacing,560);i>n&&(r=t,n=i)}if(!r)break;for(let e of o)e.spacing=Math.min(e.spacing,ae(e,r));let{x:i,y:a}=r,s={grain:0,wood:0,stone:0,iron:0,copper:0};for(let e=a-96;e<=a+96;e+=24)for(let n=i-96;n<=i+96;n+=24){let r=t(n,e);if(r.elevation<0)continue;let i=.5+.43*c(n,e);s.grain+=r.fertility,s.wood+=r.forest,s.stone+=r.elevation**2,s.iron+=r.ore*(1-i),s.copper+=r.ore*i}l.push({x:i,y:a,resources:s})}for(let e of ue){let t=l.map(t=>t.resources[e]),n=Math.min(...t),r=Math.max(...t);for(let t of l)t.resources[e]=r===n?1:Math.round(1e8*(t.resources[e]-n)/(r-n))/1e8}let u=new Set;return l.map((t,n)=>{let r=[...ue].sort((e,n)=>t.resources[n]-t.resources[e]).flatMap(e=>[...le[e]].filter(([e])=>!u.has(e))),[a,o]=r[Math.floor(e(`name`+n)*Math.min(4,r.length))];return u.add(a),{...t,id:`c`+n,frontier:n>=i,name:{en:a,ru:o},population:78+Math.floor(e(`population`+n)*68)}})}function fe(e,{terrain:t,inland:n},r){let i=Math.floor(R/18),a=Array.from({length:4784},(e,a)=>{let o=18*(a%i+.2+.6*r(`roadX`+a)),s=18*(Math.floor(a/i)+.2+.6*r(`roadY`+a)),{elevation:c,forest:l}=t(o,s);return{x:o,y:s,cost:n(o,s)<36?1/0:1+.26*l+15*Math.max(0,c-.35)**2}}),o=e=>Math.floor(e.y/18)*i+Math.floor(e.x/18),s=[-93,-92,-91,-1,1,91,i,93];function c(e,t){let n=o(e),r=o(t),c=new Set([n]),l=new Int32Array(a.length),u=new Float64Array(a.length).fill(1/0),d=new Float64Array(a.length);for(u[n]=0;c.size;){let e=-1;for(let t of c)(e<0||d[t]<d[e])&&(e=t);if(e===r)break;c.delete(e);for(let t of s){let n=e+t;if(!a[n]||Math.abs(n%i-e%i)>1)continue;let o=u[e]+ae(a[e],a[n])*a[n].cost;o>=u[n]||(u[n]=o,d[n]=o+ae(a[n],a[r]),l[n]=e,c.add(n))}}if(!Number.isFinite(u[r]))throw Error(`No road to `+t.id);let f=[{x:t.x,y:t.y}];for(let e=l[r];e!==n;e=l[e])f.push(a[e]);return f.push({x:e.x,y:e.y}),f.reverse(),f.map((e,t)=>t===0||t===f.length-1?e:{x:(f[t-1].x+2*e.x+f[t+1].x)/4,y:(f[t-1].y+2*e.y+f[t+1].y)/4})}let l=[];for(let t of e)for(let n of e){if(t.id>=n.id)continue;let r=t.frontier||n.frontier;if(e.some(e=>e!==t&&e!==n&&(r||!e.frontier)&&(e.x-t.x)*(e.x-n.x)+(e.y-t.y)*(e.y-n.y)<=0))continue;let i=c(t,n),a=i.reduce((e,t,n)=>n?e+ae(t,i[n-1]):0,0);l.push({from:t.id,to:n.id,points:i,distance:a})}return l}function pe(e){let t=t=>te({seed:e,tick:0,phase:`geography`,key:t}),n=t(`coast`)<.5,r=se(t,n),i=ce(t,n,r),{terrain:a}=i,o=r[0],s=o.findIndex(e=>a(e.x,e.y).elevation<0);s>=0&&(o.length=s+1);let c=de(t,i,r);return{width:R,height:z,seed:e,rivers:r,towns:c,roads:fe(c,i,t),terrain:a}}var me=[`food`,`grain`,`wood`,`stone`,`iron`,`copper`,`tools`,`cloth`],he=[`stone`,`iron`,`copper`];[...he];var ge={food:{grain:32},grain:{},wood:{},stone:{},iron:{wood:12},copper:{},tools:{iron:8,copper:4},cloth:{}},_e={minHouseholdCashPerCapita:2.5,liquidityFloorShare:.1,baseParticipationByStratum:{VULNERABLE:.7,WORKING_MIDDLE:.7,AFFLUENT:.7},minParticipation:.4,maxParticipation:.9,minHealthParticipationFactor:.75,maxHealthParticipationFactor:1.02,minWeakOpportunityFactor:.9,maxWeakOpportunityFactor:1.05,wageSignalAdjustmentSpeed:.2,maxWageSignalStep:Math.log(1.05),essentialAlpha:.25,incomeAlpha:.15,employmentAlpha:.2,prosperityAlpha:.15,scenarioRealIncomeScale:10,healthRecoveryRate:.05,healthMaintenanceThreshold:.85,serviceHealthRate:.02,serviceBaseline:.5};function ve(){return{..._e,baseParticipationByStratum:{..._e.baseParticipationByStratum}}}function ye(e){for(let t of[`transportCapacityUtilizationTarget`,`transportConditionMinimum`,`maxExportShareOfAvailableSurplus`,`shipmentLossFromOrdinaryTrade`]){let n=e[t];if(n===void 0)continue;let r=t===`shipmentLossFromOrdinaryTrade`;if(!Number.isFinite(n)||n<0||(r?n>=1:n>1))throw Error(`TradeConfig.${t} must be a finite share in ${r?`[0,1)`:`[0,1]`}, got ${n}`)}if(e.shipmentMinimumQuantity!==void 0&&(!Number.isFinite(e.shipmentMinimumQuantity)||e.shipmentMinimumQuantity<=0))throw Error(`TradeConfig.shipmentMinimumQuantity must be positive and finite`);if(e.tradeOpportunityMinimumMarginShare!==void 0&&(!Number.isFinite(e.tradeOpportunityMinimumMarginShare)||e.tradeOpportunityMinimumMarginShare<0))throw Error(`TradeConfig.tradeOpportunityMinimumMarginShare must be non-negative and finite`);if(e.tradeOpportunityMaximumRoutesPerGoodPerRegion!==void 0&&(!Number.isSafeInteger(e.tradeOpportunityMaximumRoutesPerGoodPerRegion)||e.tradeOpportunityMaximumRoutesPerGoodPerRegion<=0))throw Error(`TradeConfig.tradeOpportunityMaximumRoutesPerGoodPerRegion must be a positive safe integer`);if(e.defaultTransitTicksPerLink!==void 0&&(!Number.isSafeInteger(e.defaultTransitTicksPerLink)||e.defaultTransitTicksPerLink<0))throw Error(`TradeConfig.defaultTransitTicksPerLink must be a non-negative safe integer`)}var be=[`numeric`,`cadence`,`markets`,`trade`,`production`,`labor`,`population`,`clans`,`fiscal`,`monetary`,`expansion`,`events`,`performance`];function xe(){return{configVersion:`1.0.0`,numeric:{moneyEpsilon:1e-9,quantityEpsilon:1e-9,populationEpsilon:1e-6,rateEpsilon:1e-12,reconciliationRelativeTolerance:1e-9,maxFiniteMagnitude:0x38d7ea4c68000},cadence:{},markets:{shortageSignalWeight:.65,inventorySignalWeight:.35,basePriceAdjustmentSpeed:.12,maxAbsoluteLogPriceMovePerTick:.18,targetInventoryCoverageTicks:1,expectationAlpha:.25},trade:{transportCapacityUtilizationTarget:.8,transportConditionMinimum:.05,shipmentMinimumQuantity:1e-6,tradeOpportunityMinimumMarginShare:.03,tradeOpportunityMaximumRoutesPerGoodPerRegion:4,maxExportShareOfAvailableSurplus:.5,defaultTransitTicksPerLink:1,shipmentLossFromOrdinaryTrade:0},production:{baseTargetUtilization:.7,minTargetUtilization:.1,maxTargetUtilization:1,targetSellThrough:.8,marginResponse:.15,sellThroughResponse:.2,inventoryResponse:.25,outputCoverageTicks:.75,inputCoverageTicks:1,inputSafetyCoverageTicks:.5,productionSignalAlpha:.25,liquidityBufferShare:.1,minOperatingCash:0,maxInputCriticality:4,investmentReviewCadenceTicks:3,investmentUtilizationThreshold:.75,minimumInvestmentMargin:.05,investmentPropensity:.35,maxInvestmentShareOfExcessCash:.5,maxCapitalGrowthPerReview:.25,lifecycleReviewCadenceTicks:3,mothballMarginThreshold:-.1,mothballUtilizationThreshold:.25,mothballAfterReviews:3,reactivateMarginThreshold:.05,reactivateAfterReviews:2,closeAfterReviews:8,closingGraceReviews:4,minimumLifecycleScale:1e-6},labor:{baselineParticipationRate:.7,laborWageAttractivenessElasticity:.5,minWageWeight:.5,maxWageWeight:2,wageAdjustmentSpeed:.1,startingReferenceWage:10,unemploymentWagePressure:.4,vacancyWagePressure:.4,minimumWorkingHealthFactor:.5,maximumWorkingHealthFactor:1.05,allowedLaborCategories:[`GENERAL`],maxLogWageStep:Math.log(1.05),unitVacancyResponse:.02,maxTightnessSignal:2},population:ve(),clans:{},fiscal:{},monetary:{},expansion:{},events:{},performance:{}}}function Se(e){return{tick:e,records:[]}}function Ce(e,t){if(t.type===`PHYSICAL_LOSS`){let e=t;if(!Number.isFinite(e.amount))throw Error(`PHYSICAL_LOSS amount must be finite; got ${e.amount}`);if(e.amount<0)throw Error(`PHYSICAL_LOSS amount must be non-negative (loss magnitude >= 0); got ${e.amount}`)}return{tick:e.tick,records:[...e.records,t]}}function we(e,t){let n=new Map;for(let r of e.records){if(r.type!==t)continue;let e,i;if(r.type===`MONEY`){let t=r;e=t.currencyId,i=t.delta}else if(r.type===`GOOD`){let t=r;e=t.goodId,i=t.delta}else{let t=r;e=`${t.resourceId}:${t.locationKey}`,i=t.amount}let a=n.get(e)??0;n.set(e,a+i)}return n}function Te(e,t=1e-9){let n=[],r=we(e,`MONEY`),i=we(e,`GOOD`);for(let[e,i]of r.entries())Math.abs(i)>t&&n.push({category:`MONEY`,key:e,residual:i});for(let[e,r]of i.entries())Math.abs(r)>t&&n.push({category:`GOOD`,key:e,residual:r});return n.length>0?n:null}function Ee(e){if(!e.startsWith(`mi:`))throw Error(`MarketIntentId must start with \"mi:\", got ${e}`);return e}function De(e){if(!e.id||!e.id.startsWith(`mi:`))throw Error(`MarketIntent must have valid id starting with 'mi:'`);if(!e.actor)throw Error(`MarketIntent must have actor`);if(!e.regionId)throw Error(`MarketIntent must have regionId`);if(!e.goodId)throw Error(`MarketIntent must have goodId`);if(e.side!==`BUY`&&e.side!==`SELL`)throw Error(`MarketIntent side must be BUY or SELL, got ${e.side}`);let t=[`CONSUMPTION`,`INPUT`,`INVESTMENT`,`PUBLIC_PROCUREMENT`,`INVENTORY_REBALANCE`];if(!t.includes(e.purpose))throw Error(`MarketIntent purpose must be one of ${t.join(`, `)}, got ${e.purpose}`);if(typeof e.desiredQuantity!=`number`)throw Error(`MarketIntent desiredQuantity must be a number`);if(e.desiredQuantity<0)throw Error(`MarketIntent desiredQuantity must be >= 0, got ${e.desiredQuantity}`);if(a(e.desiredQuantity,`MarketIntent desiredQuantity`),e.side===`BUY`){if(typeof e.maxSpend!=`number`)throw Error(`BUY intent must have maxSpend as a number`);if(e.maxSpend<0)throw Error(`BUY intent maxSpend must be >= 0, got ${e.maxSpend}`);a(e.maxSpend,`BUY intent maxSpend`)}else if(e.maxSpend!==void 0)throw Error(`SELL intent must not have maxSpend`);if(e.side===`SELL`){let t=e.minimumReserveQuantity??0;if(typeof t!=`number`)throw Error(`SELL intent minimumReserveQuantity must be a number`);if(t<0)throw Error(`SELL intent minimumReserveQuantity must be >= 0, got ${t}`);a(t,`SELL intent minimumReserveQuantity`)}if(e.actor.type===`MONETARY_AUTHORITY`)throw Error(`MonetaryAuthority is not a MarketIntent actor (HANDOFF-REPAIR-016)`);if(e.actor.type===`CLAN`)throw Error(`Clan MarketIntent has no physical goods inventory`);if(e.inventoryBucket){let t=[`GENERAL`,`INPUT`,`OUTPUT`,`INVESTMENT`];if(!t.includes(e.inventoryBucket))throw Error(`inventoryBucket must be one of ${t.join(`, `)}, got ${e.inventoryBucket}`)}if((e.actor.type===`STATE`||e.actor.type===`COHORT`)&&e.inventoryBucket!==void 0&&e.inventoryBucket!==`GENERAL`)throw Error(`${e.actor.type} MarketIntent must use GENERAL inventory bucket`);if(e.actor.type===`PRODUCTION_UNIT`){if(e.side===`BUY`&&e.purpose===`INPUT`){if(e.inventoryBucket!==`INPUT`)throw Error(`ProductionUnit BUY/INPUT must use INPUT bucket, got ${e.inventoryBucket}`)}else if(e.side===`BUY`&&e.purpose===`INVESTMENT`){if(e.inventoryBucket!==`INVESTMENT`)throw Error(`ProductionUnit BUY/INVESTMENT must use INVESTMENT bucket, got ${e.inventoryBucket}`)}else if(e.inventoryBucket!==`INPUT`&&e.inventoryBucket!==`OUTPUT`&&e.inventoryBucket!==`INVESTMENT`)throw Error(`ProductionUnit ${e.side} must use INPUT, OUTPUT, or INVESTMENT bucket, got ${e.inventoryBucket}`)}}function Oe(e,n,r){return`${t(e)}|${n}|${r}`}function ke(){return{commitmentsByEnvelope:new Map}}function Ae(e,t,n,r,i,a){let o=Oe(t,n,r);if(!Number.isFinite(i)||i<0||!Number.isFinite(a)||a<0)return`Budget commitment and envelope limit must be finite and nonnegative`;let s=e.commitmentsByEnvelope.get(o)??0n,c=s+m(i);return c>m(a)?`Budget commitment for ${i} in envelope ${r} would exceed limit ${a} (currently ${je(s)} committed)`:{commitmentsByEnvelope:new Map(e.commitmentsByEnvelope).set(o,c)}}function je(e){let t=Math.max(0,e.toString(2).length-53),n=BigInt(t),r=e>>n;if(t>0){let t=e-(r<<n),i=1n<<n-1n;(t>i||t===i&&(r&1n)!=0n)&&(r+=1n)}return Number(r)*2**(t-1074)}e(((e,t)=>{t.exports={}}))();function Me(e){if(!e.startsWith(`tx:`))throw Error(`TransactionId must start with \"tx:\", got ${e}`);return e}function Ne(e){if(!e.startsWith(`tb:`))throw Error(`TransactionBundleId must start with \"tb:\", got ${e}`);return e}function Pe(e){if(!e.startsWith(`fxs:`))throw Error(`FxSettlementId must start with \"fxs:\", got ${e}`);return e}function Fe(...e){return(t,n,r)=>e.reduce((e,n)=>n(t,e,r),n)}function Ie(e,t){return{tick:e,phase:0,effectiveJurisdictionByRegion:new Map,rngSeed:t^e,transactions:[],currentLedger:Se(e),budgetLedger:ke(),marketTelemetry:[],marketAllocations:[],marketPrices:new Map,marketClearingAggregates:new Map}}function Le(e,t,n,r,i){if(e<0||e>=16)throw Error(`Invalid phase ${e}: must be 0–15`);return t(n,{...r,phase:e},i)}function Re(e,t=1e-9){return Te(e.currentLedger,t)}function ze(e,t,n,r){if(!Number.isSafeInteger(n)||n<0||!Number.isSafeInteger(r)||r<0||r>15)throw Error(`Market settlement requires a nonnegative safe-integer tick and phase 0..15`);if(!Number.isSafeInteger(e.value)||e.value<0||e.value>2**53-1-t)throw Error(`Market settlement transaction counter cannot reserve ${t} safe ordinal(s)`)}function Be(e,t,n){return Ne(`tb:${JSON.stringify([t,n,e.pass,e.marketId,e.regionId,e.goodId,e.marketCurrencyId,e.sellerIntentId,e.buyerIntentId,e.id])}`)}function Ve(e,t,n,r){return Me(`tx:${e}:${t}:${n}:${r}`)}function He(e,t,n){if(e.quantity<0)return`Allocation quantity must be >= 0, got ${e.quantity}`;if(a(e.quantity,`allocation.quantity`),e.sellerNetUnitPrice<0)return`sellerNetUnitPrice must be >= 0, got ${e.sellerNetUnitPrice}`;if(a(e.sellerNetUnitPrice,`sellerNetUnitPrice`),e.buyerGrossUnitPrice<0)return`buyerGrossUnitPrice must be >= 0, got ${e.buyerGrossUnitPrice}`;if(a(e.buyerGrossUnitPrice,`buyerGrossUnitPrice`),e.consumptionTaxAmount<0)return`consumptionTaxAmount must be >= 0, got ${e.consumptionTaxAmount}`;if(a(e.consumptionTaxAmount,`consumptionTaxAmount`),!Number.isSafeInteger(t)||t<0||!Number.isSafeInteger(n)||n<0||n>15)return`Market settlement requires a nonnegative safe-integer tick and phase 0..15`;if(e.consumptionTaxAmount>0&&(typeof e.destinationStateId!=`string`||e.destinationStateId.trim()===``))return`Collected consumption tax has no destinationStateId; it must reach a State treasury`;let r=e.quantity*e.sellerNetUnitPrice,i=e.quantity*e.buyerGrossUnitPrice,o=r+e.consumptionTaxAmount;if(!Number.isFinite(r)||!Number.isFinite(i)||!Number.isFinite(o))return`Derived seller receipt, buyer debit and receipt plus tax must be finite`;if(e.quantity>0&&(e.sellerNetUnitPrice>0&&r===0||e.buyerGrossUnitPrice>0&&i===0))return`Positive quantity and positive price underflow to a zero money transfer`;let s=1e-8;if(Math.abs(i-o)>s)return`Buyer debit (${i}) must equal seller net (${r}) + tax (${e.consumptionTaxAmount}), got difference of ${Math.abs(i-o)}`;let c=i-r-e.consumptionTaxAmount;return e.consumptionTaxAmount>0&&i===r||Math.abs(c)>s?`Buyer debit cannot fund the separately posted seller receipt and collected tax`:null}function Ue(e,t,n,r,i){if(a(e.quantity,`allocation.quantity`),a(e.sellerNetUnitPrice,`sellerNetUnitPrice`),e.quantity<0||e.sellerNetUnitPrice<0)throw Error(`Market sale quantity and sellerNetUnitPrice must be >= 0`);let o=e.quantity*e.sellerNetUnitPrice;if(a(o,`sellerNetValue`),e.quantity>0&&e.sellerNetUnitPrice>0&&o===0)throw Error(`Positive market sale quantity and price underflow to zero`);return ze(i,1,n,r),{tick:n,phase:r,type:`MARKET_SALE`,transactionId:Ve(n,r,`market-sale`,i.value++),bundleId:t,source:e.buyer,destination:e.seller,goodId:e.goodId,quantity:e.quantity,currencyId:e.marketCurrencyId,unitPrice:e.sellerNetUnitPrice,moneyAmount:o,sourceRegionId:e.regionId,destinationRegionId:e.regionId,amount:o}}function We(e,t,n,r,i,o){if(a(e.consumptionTaxAmount,`allocation.consumptionTaxAmount`),e.consumptionTaxAmount<0)throw Error(`consumptionTaxAmount must be >= 0`);if(e.consumptionTaxAmount===0)return null;if(typeof e.destinationStateId!=`string`||e.destinationStateId.trim()===``)throw Error(`Collected consumption tax has no destinationStateId; it must reach a State treasury`);ze(o,1,r,i);let s=Ve(r,i,`consumption-tax`,o.value++),c={type:`STATE`,stateId:e.destinationStateId};return{tick:r,phase:i,type:`CONSUMPTION_TAX`,transactionId:s,bundleId:n,originatingTransactionId:t,source:e.buyer,destination:c,currencyId:e.marketCurrencyId,taxAmount:e.consumptionTaxAmount,moneyAmount:e.consumptionTaxAmount,amount:e.consumptionTaxAmount}}function Ge(e,t,n,r){let i=He(e,t,n);if(i)throw Error(`Market settlement preflight failed: ${i}`);ze(r,e.consumptionTaxAmount>0?2:1,t,n);let a={value:r.value},o=Be(e,t,n),s=Ue(e,o,t,n,a),c=We(e,s.transactionId,o,t,n,a);return r.value=a.value,{bundleId:o,marketSaleTransaction:s,consumptionTaxTransaction:c}}var Ke=class extends Error{constructor(e){super(e),this.name=`SettlementRefusedError`}};function qe(e){throw new Ke(e)}function Je(e,t,n){switch(e.type){case`COHORT`:return t!==`GENERAL`&&qe(`executeAllocation: ${n} cohort ${e.cohortId} has one householdInventory and no \"${t}\" bucket. A Cohort holds a single authoritative household goods stock (Handoff/04 §11); only GENERAL resolves to it.`),{kind:`COHORT_HOUSEHOLD`,cohortId:e.cohortId};case`STATE`:return t!==`GENERAL`&&qe(`executeAllocation: ${n} state ${e.stateId} has one publicInventory and no \"${t}\" bucket. Only GENERAL resolves to a State's public goods stock.`),{kind:`STATE_PUBLIC`,stateId:e.stateId};case`PRODUCTION_UNIT`:return t===`GENERAL`&&qe(`executeAllocation: ${n} production unit ${e.productionUnitId} was given bucket \"GENERAL\". A ProductionUnit owns three distinct authoritative inventories (INPUT/OUTPUT/INVESTMENT); Handoff/04 §11 declares a settlement path that writes to an unspecified generic ProductionUnit inventory invalid, so settlement refuses rather than guessing which one was meant.`),t!==`INPUT`&&t!==`OUTPUT`&&t!==`INVESTMENT`&&qe(`executeAllocation: ${n} production unit has an unknown inventory bucket \"${String(t)}\"`),{kind:`PRODUCTION_UNIT`,productionUnitId:e.productionUnitId,bucket:t};case`CLAN`:qe(`executeAllocation: ${n} clan ${e.clanId} owns no physical goods inventory. A Clan owns a treasury only and must not duplicate the household consumption inventory its cohorts hold (Handoff/01 §§5.3/5.4/7), so there is no canonical stock endpoint to debit or credit.`);case`MONETARY_AUTHORITY`:qe(`executeAllocation: ${n} monetary authority ${e.authorityId} is not a market actor. HANDOFF-REPAIR-016 scopes the MonetaryAuthority owner to genesis accounting and does not authorize it as a MarketIntent, MarketAllocation or EconomicTransaction actor.`)}}function Ye(e,t){switch(e.type){case`COHORT`:return{kind:`COHORT`,cohortId:e.cohortId};case`CLAN`:return{kind:`CLAN`,clanId:e.clanId};case`STATE`:return{kind:`STATE`,stateId:e.stateId};case`PRODUCTION_UNIT`:return{kind:`PRODUCTION_UNIT`,productionUnitId:e.productionUnitId};case`MONETARY_AUTHORITY`:qe(`executeAllocation: ${t} monetary authority ${e.authorityId} holds no live market wallet. Authority cash is genesis accounting only (HANDOFF-REPAIR-016).`)}}function Xe(e,t){switch(t.kind){case`COHORT_HOUSEHOLD`:return $e(e,t.cohortId).householdInventory;case`STATE_PUBLIC`:return tt(e,t.stateId).publicInventory;case`PRODUCTION_UNIT`:{let n=nt(e,t.productionUnitId);return t.bucket===`INPUT`?n.inputInventory:t.bucket===`OUTPUT`?n.outputInventory:n.investmentInventory}}}function Ze(e,t,n,r=`seller`){return Xe(e,Je(t,n,r))}function Qe(e,t){switch(t.kind){case`COHORT`:return $e(e,t.cohortId).wallet;case`CLAN`:return et(e,t.clanId).treasury;case`STATE`:return tt(e,t.stateId).treasury;case`PRODUCTION_UNIT`:return nt(e,t.productionUnitId).wallet}}function $e(e,n){let r=e.cohorts.get(n);return r||qe(`executeAllocation: no CohortState for ${t({type:`COHORT`,cohortId:n})}`),r}function et(e,n){let r=e.clans.get(n);return r||qe(`executeAllocation: no ClanState for ${t({type:`CLAN`,clanId:n})}`),r}function tt(e,n){let r=e.states.get(n);return r||qe(`executeAllocation: no StateState for ${t({type:`STATE`,stateId:n})}`),r}function nt(e,n){let r=e.productionUnits.get(n);return r||qe(`executeAllocation: no ProductionUnitState for ${t({type:`PRODUCTION_UNIT`,productionUnitId:n})}`),r}function rt(e,t){let n=t.endpoint;switch(n.kind){case`COHORT_HOUSEHOLD`:{let r=$e(e,n.cohortId),i=new Map(e.cohorts);return i.set(n.cohortId,{...r,householdInventory:at(r.householdInventory,t.goodId,t.delta)}),{...e,cohorts:i}}case`STATE_PUBLIC`:{let r=tt(e,n.stateId),i=new Map(e.states);return i.set(n.stateId,{...r,publicInventory:at(r.publicInventory,t.goodId,t.delta)}),{...e,states:i}}case`PRODUCTION_UNIT`:{let r=nt(e,n.productionUnitId),i=new Map(e.productionUnits),a=n.bucket===`INPUT`?`inputInventory`:n.bucket===`OUTPUT`?`outputInventory`:`investmentInventory`;return i.set(n.productionUnitId,{...r,[a]:at(r[a],t.goodId,t.delta)}),{...e,productionUnits:i}}}}function it(e,t){let n=t.endpoint;switch(n.kind){case`COHORT`:{let r=$e(e,n.cohortId),i=new Map(e.cohorts);return i.set(n.cohortId,{...r,wallet:at(r.wallet,t.currencyId,t.delta)}),{...e,cohorts:i}}case`CLAN`:{let r=et(e,n.clanId),i=new Map(e.clans);return i.set(n.clanId,{...r,treasury:at(r.treasury,t.currencyId,t.delta)}),{...e,clans:i}}case`STATE`:{let r=tt(e,n.stateId),i=new Map(e.states);return i.set(n.stateId,{...r,treasury:at(r.treasury,t.currencyId,t.delta)}),{...e,states:i}}case`PRODUCTION_UNIT`:{let r=nt(e,n.productionUnitId),i=new Map(e.productionUnits);return i.set(n.productionUnitId,{...r,wallet:at(r.wallet,t.currencyId,t.delta)}),{...e,productionUnits:i}}}}function at(e,t,n){let r=new Map(e);return r.set(t,(e.get(t)??0)+n),r}function ot(e){let n=e.endpoint;return`${n.kind===`COHORT_HOUSEHOLD`?`${t({type:`COHORT`,cohortId:n.cohortId})}:HOUSEHOLD`:n.kind===`STATE_PUBLIC`?`${t({type:`STATE`,stateId:n.stateId})}:PUBLIC`:`${t({type:`PRODUCTION_UNIT`,productionUnitId:n.productionUnitId})}:${n.bucket}`}:${e.goodId}`}function st(e){let n=e.endpoint;return`${n.kind===`COHORT`?t({type:`COHORT`,cohortId:n.cohortId}):n.kind===`CLAN`?t({type:`CLAN`,clanId:n.clanId}):n.kind===`STATE`?t({type:`STATE`,stateId:n.stateId}):t({type:`PRODUCTION_UNIT`,productionUnitId:n.productionUnitId})}:${e.currencyId}`}function ct(e,t){return Qe(e,Ye(t,`actor wallet read`))}function lt(e,n,r=`actor money transition`){let i=n.map(e=>(Number.isFinite(e.delta)||qe(`${r}: money delta for ${t(e.actor)} must be finite, got ${String(e.delta)}`),{endpoint:Ye(e.actor,r),currencyId:e.currencyId,delta:e.delta}));ft(e,[],i);let a=e;for(let e of i)a=it(a,e);return a}function ut(e,t,n){let r=He(n,t.tick,t.phase);r&&qe(`executeAllocation: preflight failed: ${r}`),n.consumptionTaxAmount>0&&n.destinationStateId===null&&qe(`executeAllocation: collected consumption tax ${n.consumptionTaxAmount} has no destinationStateId. Tax collected from the buyer must be credited to a State treasury; an uncontrolled Region collects zero State consumption tax (HANDOFF-REPAIR-006).`);let i=Je(n.seller,n.sellerInventoryBucket,`seller`),a=Je(n.buyer,n.buyerInventoryBucket,`buyer`),o=Ye(n.seller,`seller`),s=Ye(n.buyer,`buyer`),c=n.quantity*n.sellerNetUnitPrice,l=n.quantity*n.buyerGrossUnitPrice,u=[{endpoint:i,goodId:n.goodId,delta:-n.quantity},{endpoint:a,goodId:n.goodId,delta:n.quantity}],d=[{endpoint:s,currencyId:n.marketCurrencyId,delta:-l},{endpoint:o,currencyId:n.marketCurrencyId,delta:c}];n.consumptionTaxAmount>0&&n.destinationStateId!==null&&d.push({endpoint:{kind:`STATE`,stateId:n.destinationStateId},currencyId:n.marketCurrencyId,delta:n.consumptionTaxAmount}),ft(e,u,d);let f=e;for(let e of u)f=rt(f,e);for(let e of d)f=it(f,e);let p=new Map;for(let t of u){let n=ot(t),r=p.get(n);p.set(n,{opening:r?.opening??Xe(e,t.endpoint).get(t.goodId)??0,closing:Xe(f,t.endpoint).get(t.goodId)??0,requested:(r?.requested??0)+t.delta})}let m=new Map;for(let t of d){let n=st(t),r=m.get(n);m.set(n,{opening:r?.opening??Qe(e,t.endpoint).get(t.currencyId)??0,closing:Qe(f,t.endpoint).get(t.currencyId)??0,requested:(r?.requested??0)+t.delta})}function h(e,t){let n=0,r=0;for(let{opening:i,closing:a,requested:o}of t){(Math.abs(o)>1e-8&&i===a||o===0&&Math.abs(a-i)>1e-8)&&qe(`executeAllocation: `+e+` transfer lost to binary64 rounding or zero-net stock drift (requested=`+o+`, opening=`+i+`, closing=`+a+`)`);let t=a-i;Math.abs(t-o)>1e-8&&qe(`executeAllocation: `+e+` endpoint rounded away from requested posting (requested=`+o+`, actual=`+t+`, opening=`+i+`, closing=`+a+`)`);let s=n+t;r+=Math.abs(n)>=Math.abs(t)?n-s+t:t-s+n,n=s}let i=n+r;Math.abs(i)>1e-8&&qe(`executeAllocation: materialized `+e+` conservation residual `+i)}return h(`goods`,p.values()),h(`money`,m.values()),f}function dt(e,t){let n=e;for(let e of t.marketAllocations)e.pass===`MAIN`&&(n=ut(n,t,e));return n}function ft(e,t,n){let r=new Map;for(let n of t){let t=ot(n),i=r.get(t),a=i?.opening??Xe(e,n.endpoint).get(n.goodId)??0,o=(i?.balance??a)+n.delta;(!Number.isFinite(a)||a<0||!Number.isFinite(n.delta)||!Number.isFinite(o))&&qe(`executeAllocation: ${t} has invalid or non-finite goods projection; opening=${String(a)}, delta=${String(n.delta)}, final=${String(o)}`),r.set(t,{delta:n,opening:a,balance:o})}for(let{delta:e,opening:t,balance:n}of r.values())n<0&&qe(`executeAllocation: ${ot(e)} holds ${t} of good \"${e.goodId}\" and cannot release the requested atomic net change; final balance would be ${n}. Settlement never drives an inventory negative (Handoff/04 §10 preflight).`);let i=new Map;for(let t of n){let n=st(t),r=i.get(n),a=r?.opening??Qe(e,t.endpoint).get(t.currencyId)??0,o=(r?.balance??a)+t.delta;(!Number.isFinite(a)||a<0||!Number.isFinite(t.delta)||!Number.isFinite(o))&&qe(`executeAllocation: ${n} has invalid or non-finite wallet projection; opening=${String(a)}, delta=${String(t.delta)}, final=${String(o)}`),i.set(n,{delta:t,opening:a,balance:o})}for(let{delta:e,opening:t,balance:n}of i.values())n<0&&qe(`executeAllocation: ${st(e)} holds ${t} of currency \"${e.currencyId}\" and cannot pay the requested atomic net change; final balance would be ${n}. Settlement never drives a wallet negative (Handoff/04 §10 preflight).`)}function pt(e,t){if(t.marketPrices.size===0&&t.marketClearingAggregates.size===0)return e;let n=e.simulationConfig.numeric.quantityEpsilon??1e-9,r=e.simulationConfig.markets.expectationAlpha??.25,i=new Set([...t.marketPrices.keys(),...t.marketClearingAggregates.keys()]),a=new Map(e.markets);for(let e of i){let{marketId:i,goodId:o}=L(e),s=a.get(i);if(!s)throw Error(`applyMarketStateTransition: no canonical LocalMarketState for marketId \"${i}\" (good \"${o}\"). This boundary updates existing market state; it never invents one.`);let c=new Map(s.priceByGood),l=new Map(s.expectationsByGood),u=t.marketPrices.get(e);u!==void 0&&c.set(o,u);let d=t.marketClearingAggregates.get(e);if(d!==void 0){let e=P(l.get(o)??F,d.effectiveDemandQuantity,d.offeredQuantity,d.clearedQuantity,n,r);l.set(o,e)}let f={...s,priceByGood:c,expectationsByGood:l};a.set(i,f)}return{...e,markets:a}}function mt(e,t){let n=xe().labor.startingReferenceWage,r=e??t.startingReferenceWage??n;if(r===void 0)throw Error(`canonical LaborConfig defaults must define startingReferenceWage`);return gt(`ProductionUnitState.wageOffer`,r),r}function ht(e,t,n,r){if(!i(t)||t<n||t>r)throw Error(`${e} must be a finite number in [${n},${r}], got ${String(t)}`)}function gt(e,t){if(!i(t)||t<0)throw Error(`${e} must be a non-negative finite number, got ${String(t)}`)}function _t(e,t){if(!Number.isInteger(t)||t<0)throw Error(`${e} must be a non-negative integer, got ${String(t)}`)}function vt(e,t){for(let[n,r]of t)gt(`${e}[${String(n)}]`,r)}function yt(e){let t=xe().production,n=e.baseTargetUtilization??t.baseTargetUtilization,r=e.targetSellThrough??t.targetSellThrough;if(n===void 0||r===void 0)throw Error(`canonical ProductionConfig defaults must define M4 production-signal targets`);return ht(`ProductionSignalState.utilizationEma`,n,0,1),ht(`ProductionSignalState.sellThroughEma`,r,0,1),{utilizationEma:n,sellThroughEma:r,marginSignalEma:0,outputSalesEma:0,inputUseEma:{},consecutiveNonviableReviews:0,consecutiveViableReviews:0}}function bt(e,t){if(gt(`ProductionUnitState.installedCapital`,e.installedCapital),!i(t.batchesPerCapitalUnit)||t.batchesPerCapitalUnit<=0)throw Error(`RecipeDefinition.batchesPerCapitalUnit must be a positive finite number, got ${String(t.batchesPerCapitalUnit)}`);let n=e.installedCapital*t.batchesPerCapitalUnit;if(!i(n))throw Error(`derived nameplate capacity must be finite, got ${String(n)}`);return n}function xt(e){if(![`PLANNED`,`ACTIVE`,`MOTHBALLED`,`CLOSING`].includes(e.status))throw Error(`ProductionUnitState.status must be PLANNED, ACTIVE, MOTHBALLED or CLOSING, got ${String(e.status)}`);if(gt(`ProductionUnitState.wageOffer`,e.wageOffer),gt(`ProductionUnitState.installedCapital`,e.installedCapital),e.inputInventory===e.outputInventory||e.inputInventory===e.investmentInventory||e.outputInventory===e.investmentInventory)throw Error(`ProductionUnitState INPUT, OUTPUT and INVESTMENT inventories must be distinct physical stocks`);vt(`ProductionUnitState.inputInventory`,e.inputInventory),vt(`ProductionUnitState.outputInventory`,e.outputInventory),vt(`ProductionUnitState.investmentInventory`,e.investmentInventory),ht(`ProductionSignalState.utilizationEma`,e.signals.utilizationEma,0,1),ht(`ProductionSignalState.sellThroughEma`,e.signals.sellThroughEma,0,1),ht(`ProductionSignalState.marginSignalEma`,e.signals.marginSignalEma,-1,1),gt(`ProductionSignalState.outputSalesEma`,e.signals.outputSalesEma);for(let[t,n]of Object.entries(e.signals.inputUseEma))gt(`ProductionSignalState.inputUseEma[${t}]`,n);if(_t(`ProductionSignalState.consecutiveNonviableReviews`,e.signals.consecutiveNonviableReviews),_t(`ProductionSignalState.consecutiveViableReviews`,e.signals.consecutiveViableReviews),!Number.isInteger(e.lastLifecycleReviewTick)||e.lastLifecycleReviewTick<-1)throw Error(`ProductionUnitState.lastLifecycleReviewTick must be an integer >= -1, got ${String(e.lastLifecycleReviewTick)}`)}function St(e,t){if(!i(t))throw Error(`${e} must be finite, got ${String(t)}`);return t}function Ct(e,t){if(St(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function wt(e,t){if(St(e,t),t<=0)throw Error(`${e} must be > 0, got ${String(t)}`);return t}function Tt(e){let{tick:t,unit:n,regionId:r,settlementCurrencyId:i,recipe:a,config:o,evidence:c}=e;if(n.status!==`PLANNED`&&n.status!==`MOTHBALLED`)return{investmentIntents:[],investableCash:0,investmentBudget:0};if(!Number.isInteger(t)||t<0)throw Error(`ProductionUnit startup/recapitalization tick must be a non-negative integer, got ${String(t)}`);let l=xe(),u=St(`ProductionConfig.reactivateMarginThreshold`,o.production.reactivateMarginThreshold??l.production.reactivateMarginThreshold);if(n.status===`MOTHBALLED`&&St(`ProductionUnit ${String(n.productionUnitId)} marginSignalEma`,n.signals.marginSignalEma)<=u)return{investmentIntents:[],investableCash:0,investmentBudget:0};let d=wt(`NumericConfig.quantityEpsilon`,o.numeric.quantityEpsilon??l.numeric.quantityEpsilon),f=wt(`NumericConfig.moneyEpsilon`,o.numeric.moneyEpsilon??l.numeric.moneyEpsilon),p=Ct(`ProductionConfig.minOperatingCash`,o.production.minOperatingCash??l.production.minOperatingCash),h=Ct(`ProductionConfig.liquidityBufferShare`,o.production.liquidityBufferShare??l.production.liquidityBufferShare),g=wt(`ProductionConfig.investmentReviewCadenceTicks`,o.production.investmentReviewCadenceTicks??l.production.investmentReviewCadenceTicks);if(!Number.isInteger(g))throw Error(`ProductionConfig.investmentReviewCadenceTicks must be an integer, got ${String(g)}`);if(h>1)throw Error(`ProductionConfig.liquidityBufferShare must be <= 1, got ${h}`);if(t===0||t%g!==0)return{investmentIntents:[],investableCash:0,investmentBudget:0};let _=Ct(`Recipe ${a.id} minimumStartupCapital`,a.minimumStartupCapital),v=Ct(`ProductionUnit ${String(n.productionUnitId)} installedCapital`,n.installedCapital),y=Ct(`Recipe ${a.id} depreciationRate`,a.depreciationRatePerTick);if(y>=1&&_>d)throw Error(`Recipe ${a.id} depreciationRate must be < 1 for finite PLANNED startup capital`);let b=y>=1?0:_/(1-y),x=Math.max(0,b-v);if(x<=d)return{investmentIntents:[],investableCash:0,investmentBudget:0};let S=Ct(`ProductionUnit wallet[${String(i)}]`,n.wallet.get(i)??0),C=Ct(`PlannedStartupPlanningEvidence.mandatoryKnownCash`,c?.mandatoryKnownCash??0),w=Math.max(p,S*h),T=Math.max(0,S-C-w),E=[],D=0;for(let[e,t]of s(Object.entries(a.investmentGoodsPerCapitalUnit),([e])=>String(e))){let r=wt(`Recipe ${a.id} investmentGoodsPerCapitalUnit[${String(e)}]`,t),i=Ct(`ProductionUnit INVESTMENT[${String(e)}]`,n.investmentInventory.get(e)??0),o=Math.max(0,x*r-i);if(o<=d)continue;let s=c?.priorCloseGrossInvestmentPriceByGood?.[e];if(s===void 0)throw Error(`ProductionUnit startup/recapitalization requires prior-close INVESTMENT price for ${String(e)}`);let l=wt(`PlannedStartupPlanningEvidence.priorCloseGrossInvestmentPriceByGood[${String(e)}]`,s),u=o*l;D+=u,E.push({goodId:e,desiredQuantity:o,expectedPrice:l,requiredCost:u})}let O=Math.min(T,D),k=[],A=m(O);for(let e of E){let i=D>f?O*e.requiredCost/D:0,a=Math.max(0,A.toString(2).length-53),o=Number(A>>BigInt(a))*2**(a-1074),s=Math.min(i,o);A-=m(s);let c={id:Ee(`mi:${t}:${String(n.productionUnitId)}:INVESTMENT:${String(e.goodId)}`),actor:{type:`PRODUCTION_UNIT`,productionUnitId:n.productionUnitId},regionId:r,goodId:e.goodId,side:`BUY`,purpose:`INVESTMENT`,desiredQuantity:e.desiredQuantity,maxSpend:s,sourcePlanId:`production-plan:${t}:${String(n.productionUnitId)}`,inventoryBucket:`INVESTMENT`};De(c),k.push(c)}return{investmentIntents:k,investableCash:T,investmentBudget:O}}var Et=new WeakMap,Dt=new WeakMap;function Ot(e,t,n){let r=Et.get(t);if(r===void 0||r.tick!==n||r.world!==e||r.laborDemandPlans!==t)throw Error(`Phase-2 labor-demand evidence for tick ${n} was not issued by the canonical Phase-2 handler for this WorldState`)}var kt=(e,t,n)=>Math.min(n,Math.max(t,e));function At(e,t){if(!i(t))throw Error(`${e} must be finite, got ${String(t)}`);return t}function B(e,t){if(At(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function jt(e,t){if(At(e,t),t<=0)throw Error(`${e} must be > 0, got ${String(t)}`);return t}function Mt(e,t){if(At(e,t),!Number.isInteger(t)||t<1)throw Error(`${e} must be an integer >= 1, got ${String(t)}`);return t}function Nt(e,t,n,r){if(At(e,t),t<n||t>r)throw Error(`${e} must be in [${n}, ${r}], got ${String(t)}`);return t}function Pt(e,t,n){let r=t??n;if(r===void 0)throw Error(`${e} is required for Phase-2 production planning`);return At(e,r)}function Ft(e){let t={};for(let[n,r]of s(e,([e])=>String(e)))t[n]=r;return t}function It(e){let t=xe();return{quantityEpsilon:jt(`SimulationConfig.numeric.quantityEpsilon`,e.numeric.quantityEpsilon??t.numeric.quantityEpsilon),moneyEpsilon:jt(`SimulationConfig.numeric.moneyEpsilon`,e.numeric.moneyEpsilon??t.numeric.moneyEpsilon),baseTargetUtilization:Pt(`ProductionConfig.baseTargetUtilization`,e.production.baseTargetUtilization,t.production.baseTargetUtilization),minTargetUtilization:Pt(`ProductionConfig.minTargetUtilization`,e.production.minTargetUtilization,t.production.minTargetUtilization),maxTargetUtilization:Pt(`ProductionConfig.maxTargetUtilization`,e.production.maxTargetUtilization,t.production.maxTargetUtilization),marginResponse:Pt(`ProductionConfig.marginResponse`,e.production.marginResponse,t.production.marginResponse),sellThroughResponse:Pt(`ProductionConfig.sellThroughResponse`,e.production.sellThroughResponse,t.production.sellThroughResponse),inventoryResponse:Pt(`ProductionConfig.inventoryResponse`,e.production.inventoryResponse,t.production.inventoryResponse),targetSellThrough:Pt(`ProductionConfig.targetSellThrough`,e.production.targetSellThrough,t.production.targetSellThrough),outputCoverageTicks:B(`ProductionConfig.outputCoverageTicks`,e.production.outputCoverageTicks??t.production.outputCoverageTicks),inputCoverageTicks:B(`ProductionConfig.inputCoverageTicks`,e.production.inputCoverageTicks??t.production.inputCoverageTicks),inputSafetyCoverageTicks:B(`ProductionConfig.inputSafetyCoverageTicks`,e.production.inputSafetyCoverageTicks??t.production.inputSafetyCoverageTicks),minOperatingCash:B(`ProductionConfig.minOperatingCash`,e.production.minOperatingCash??t.production.minOperatingCash),liquidityBufferShare:Nt(`ProductionConfig.liquidityBufferShare`,e.production.liquidityBufferShare??t.production.liquidityBufferShare,0,1),maxInputCriticality:jt(`ProductionConfig.maxInputCriticality`,e.production.maxInputCriticality??t.production.maxInputCriticality),investmentReviewCadenceTicks:Mt(`ProductionConfig.investmentReviewCadenceTicks`,e.production.investmentReviewCadenceTicks??t.production.investmentReviewCadenceTicks),investmentUtilizationThreshold:Nt(`ProductionConfig.investmentUtilizationThreshold`,e.production.investmentUtilizationThreshold??t.production.investmentUtilizationThreshold,0,1),minimumInvestmentMargin:At(`ProductionConfig.minimumInvestmentMargin`,e.production.minimumInvestmentMargin??t.production.minimumInvestmentMargin),investmentPropensity:B(`ProductionConfig.investmentPropensity`,e.production.investmentPropensity??t.production.investmentPropensity),maxInvestmentShareOfExcessCash:Nt(`ProductionConfig.maxInvestmentShareOfExcessCash`,e.production.maxInvestmentShareOfExcessCash??t.production.maxInvestmentShareOfExcessCash,0,1),maxCapitalGrowthPerReview:B(`ProductionConfig.maxCapitalGrowthPerReview`,e.production.maxCapitalGrowthPerReview??t.production.maxCapitalGrowthPerReview),startingReferenceWage:B(`LaborConfig.startingReferenceWage`,e.labor.startingReferenceWage??t.labor.startingReferenceWage),minimumWorkingHealthFactor:B(`LaborConfig.minimumWorkingHealthFactor`,e.labor.minimumWorkingHealthFactor??t.labor.minimumWorkingHealthFactor),maximumWorkingHealthFactor:jt(`LaborConfig.maximumWorkingHealthFactor`,e.labor.maximumWorkingHealthFactor??t.labor.maximumWorkingHealthFactor)}}function Lt(e){let{tick:t,unit:n,regionId:r,settlementCurrencyId:i,recipe:a,config:o}=e;if(!Number.isInteger(t)||t<0)throw Error(`Phase-2 planning tick must be a non-negative integer, got ${String(t)}`);let c=It(o);if(c.minTargetUtilization>c.maxTargetUtilization)throw Error(`ProductionConfig minTargetUtilization must not exceed maxTargetUtilization`);if(c.minimumWorkingHealthFactor>c.maximumWorkingHealthFactor)throw Error(`LaborConfig minimumWorkingHealthFactor must not exceed maximumWorkingHealthFactor`);let l=`production-plan:${t}:${String(n.productionUnitId)}`,u=`labor-demand-plan:${t}:${String(n.productionUnitId)}`;if(n.status!==`ACTIVE`){let d=n.status===`PLANNED`||n.status===`MOTHBALLED`?Tt({tick:t,unit:n,regionId:r,settlementCurrencyId:i,recipe:a,config:o,...e.evidence===void 0?{}:{evidence:{mandatoryKnownCash:e.evidence.mandatoryKnownCash,...e.evidence.priorCloseGrossInvestmentPriceByGood===void 0?{}:{priorCloseGrossInvestmentPriceByGood:e.evidence.priorCloseGrossInvestmentPriceByGood}}}}):{investmentIntents:[],investableCash:0,investmentBudget:0},f=[];if(n.status===`CLOSING`){let e=[{bucket:`INPUT`,inventory:n.inputInventory},{bucket:`INVESTMENT`,inventory:n.investmentInventory}];for(let{bucket:i,inventory:a}of e)for(let[e,o]of s(a.entries(),([e])=>String(e))){let a=B(`ProductionUnit ${String(n.productionUnitId)} CLOSING ${i}[${String(e)}]`,o);if(a<=c.quantityEpsilon)continue;let s={id:Ee(`mi:${t}:${String(n.productionUnitId)}:CLOSING-LIQUIDATION:${i}:${String(e)}`),actor:{type:`PRODUCTION_UNIT`,productionUnitId:n.productionUnitId},regionId:r,goodId:e,side:`SELL`,purpose:`INVENTORY_REBALANCE`,desiredQuantity:a,minimumReserveQuantity:0,sourcePlanId:l,inventoryBucket:i};De(s),f.push(s)}}let p=Ft(s(Object.keys(a.inputsPerBatch),String).map(e=>[e,0]));return{productionPlan:{planId:l,unitId:n.productionUnitId,tick:t,recipeId:a.id,effectiveCapacityBatches:0,targetUtilization:0,plannedBatches:0,plannedOutputQuantity:0,desiredInputQuantity:p,openingUsableInputQuantity:Ft(s(Object.keys(a.inputsPerBatch),String).map(e=>[e,n.inputInventory.get(e)??0])),plannedInputPurchaseQuantity:p,procurementCashEnvelope:0,grossWageCashEnvelope:0,operatingLiquidityBuffer:0,workingCapitalTarget:0,investableCash:d.investableCash,investmentPressure:0,investmentBudget:d.investmentBudget,laborDemandPlanId:u,investmentIntentIds:d.investmentIntents.map(e=>e.id),inputIntentIds:[]},laborDemandPlan:{planId:u,productionPlanId:l,unitId:n.productionUnitId,regionId:r,laborCategory:a.laborCategory,requestedWorkerEquivalents:0,grossWageOffer:0,grossPayrollCap:0},inputIntents:[],investmentIntents:d.investmentIntents,liquidationIntents:f}}let d=e.evidence;if(d===void 0)throw Error(`ACTIVE ProductionUnit ${String(n.productionUnitId)} requires Phase-2 planning evidence`);let f=B(`ProductionPlanningEvidence.mandatoryKnownCash`,d.mandatoryKnownCash),p=B(`ProductionPlanningEvidence.legalMinimumWageFloor`,d.legalMinimumWageFloor),h=Nt(`ProductionPlanningEvidence.infrastructureFactor`,d.infrastructureFactor,0,1),g=Nt(`ProductionPlanningEvidence.resourceAccessFactor`,d.resourceAccessFactor,0,1),_=Nt(`ProductionPlanningEvidence.healthLaborProductivityFactor`,d.healthLaborProductivityFactor??1,c.minimumWorkingHealthFactor,c.maximumWorkingHealthFactor),v=bt(n,a),y=kt(At(`ProductionUnit condition`,n.seed.condition),0,1),b=v*jt(`RecipeDefinition.baseThroughputFactor`,a.baseThroughputFactor)*y*h*g*_;B(`effectiveCapacityBatches`,b);let x=n.outputInventory.get(a.outputGoodId)??0;B(`outputInventory[${String(a.outputGoodId)}]`,x);let S=Math.max(a.outputPerBatch,n.signals.outputSalesEma*c.outputCoverageTicks),C=kt((S-x)/Math.max(S,c.quantityEpsilon),-1,1),w=kt(c.baseTargetUtilization+c.marginResponse*n.signals.marginSignalEma+c.sellThroughResponse*(n.signals.sellThroughEma-c.targetSellThrough)+c.inventoryResponse*C,c.minTargetUtilization,c.maxTargetUtilization),T=b*w,E=T*jt(`RecipeDefinition.outputPerBatch`,a.outputPerBatch),D=s(Object.keys(a.inputsPerBatch),String),O=[],k=[],A=[],j=[],M=0;for(let e of D){let t=T*B(`RecipeDefinition.inputsPerBatch[${String(e)}]`,a.inputsPerBatch[e]??0),r=B(`ProductionSignalState.inputUseEma[${String(e)}]`,n.signals.inputUseEma[e]??0)*c.inputSafetyCoverageTicks,i=t+Math.max(t,r)*c.inputCoverageTicks,o=B(`inputInventory[${String(e)}]`,n.inputInventory.get(e)??0),s=Math.max(0,i-o);if(O.push([e,i]),k.push([e,o]),A.push([e,s]),s>c.quantityEpsilon){let n=d.priorCloseGrossInputPriceByGood[e];if(n===void 0)throw Error(`ProductionPlanningEvidence.priorCloseGrossInputPriceByGood[${String(e)}] is required when INPUT procurement is planned`);let r=s*jt(`ProductionPlanningEvidence.priorCloseGrossInputPriceByGood[${String(e)}]`,n);M+=r;let i=o/Math.max(t,c.quantityEpsilon),a=kt(1/Math.max(i,.25),1,c.maxInputCriticality);j.push([e,r*a])}}let N=B(`ProductionUnit wallet[${String(i)}]`,n.wallet.get(i)??0),P=Math.max(c.minOperatingCash,c.liquidityBufferShare*N),F=B(`ProductionUnit wageOffer`,n.wageOffer),I=Math.max(F,p),L=T*B(`RecipeDefinition.laborPerBatch`,a.laborPerBatch),ee=Math.max(0,N-f-P)/Math.max(I,c.moneyEpsilon),te=Math.min(L,ee),ne=te*I,R=Math.max(0,N-f-P-ne),z=Math.min(R,M),re=j.reduce((e,[,t])=>e+t,0),ie=t>0&&t%c.investmentReviewCadenceTicks===0,ae=ie?kt((n.signals.utilizationEma-c.investmentUtilizationThreshold)/Math.max(1-c.investmentUtilizationThreshold,c.quantityEpsilon),-1,1):0,oe=ie?Math.max(0,n.signals.marginSignalEma-c.minimumInvestmentMargin):0,se=ie?Math.max(0,n.signals.sellThroughEma-c.targetSellThrough):0,ce=ie?kt((ae+oe+se)/3,0,1):0,le=f+ne+M+P,ue=Math.max(0,N-le),de=ie?ue*kt(c.investmentPropensity*ce,0,c.maxInvestmentShareOfExcessCash):0,fe=n.installedCapital*c.maxCapitalGrowthPerReview*ce,pe=[],me=[],he=0;for(let e of s(Object.keys(a.investmentGoodsPerCapitalUnit),String)){let t=fe*B(`RecipeDefinition.investmentGoodsPerCapitalUnit[${String(e)}]`,a.investmentGoodsPerCapitalUnit[e]??0),r=B(`investmentInventory[${String(e)}]`,n.investmentInventory.get(e)??0),i=Math.max(0,t-r);if(me.push([e,i]),i<=c.quantityEpsilon)continue;let o=d.priorCloseGrossInvestmentPriceByGood?.[e];if(o===void 0)throw Error(`ProductionPlanningEvidence.priorCloseGrossInvestmentPriceByGood[${String(e)}] is required when INVESTMENT procurement is planned`);let s=i*jt(`ProductionPlanningEvidence.priorCloseGrossInvestmentPriceByGood[${String(e)}]`,o);pe.push([e,s]),he+=s}let ge=[],_e=m(de);for(let[e,i]of s(pe,([e])=>String(e))){let a=me.find(([t])=>t===e)?.[1]??0,o=he>c.moneyEpsilon?de*i/he:0,s=Math.max(0,_e.toString(2).length-53),u=Number(_e>>BigInt(s))*2**(s-1074),d=Math.min(o,u);_e-=m(d);let f={id:Ee(`mi:${t}:${String(n.productionUnitId)}:INVESTMENT:${String(e)}`),actor:{type:`PRODUCTION_UNIT`,productionUnitId:n.productionUnitId},regionId:r,goodId:e,side:`BUY`,purpose:`INVESTMENT`,desiredQuantity:a,maxSpend:d,sourcePlanId:l,inventoryBucket:`INVESTMENT`};De(f),ge.push(f)}let ve=[],ye=m(z);for(let[e,i]of s(j,([e])=>String(e))){let a=A.find(([t])=>t===e)?.[1]??0;if(a<=c.quantityEpsilon)continue;let o=re>c.moneyEpsilon?z*i/re:0,s=Math.max(0,ye.toString(2).length-53),u=Number(ye>>BigInt(s))*2**(s-1074),d=Math.min(o,u);ye-=m(d);let f={id:Ee(`mi:${t}:${String(n.productionUnitId)}:INPUT:${String(e)}`),actor:{type:`PRODUCTION_UNIT`,productionUnitId:n.productionUnitId},regionId:r,goodId:e,side:`BUY`,purpose:`INPUT`,desiredQuantity:a,maxSpend:d,sourcePlanId:l,inventoryBucket:`INPUT`};De(f),ve.push(f)}let be=ve.map(e=>e.id),xe=ge.map(e=>e.id);return{productionPlan:{planId:l,unitId:n.productionUnitId,tick:t,recipeId:a.id,effectiveCapacityBatches:b,targetUtilization:w,plannedBatches:T,plannedOutputQuantity:E,desiredInputQuantity:Ft(O),openingUsableInputQuantity:Ft(k),plannedInputPurchaseQuantity:Ft(A),procurementCashEnvelope:z,grossWageCashEnvelope:ne,operatingLiquidityBuffer:P,workingCapitalTarget:le,investableCash:ue,investmentPressure:ce,investmentBudget:de,laborDemandPlanId:u,investmentIntentIds:xe,inputIntentIds:be},laborDemandPlan:{planId:u,productionPlanId:l,unitId:n.productionUnitId,regionId:r,laborCategory:a.laborCategory,requestedWorkerEquivalents:te,grossWageOffer:I,grossPayrollCap:ne},inputIntents:ve,investmentIntents:ge,liquidationIntents:[]}}function Rt(e,t){let n=s(e.regions.values(),e=>String(e.regionId)).find(e=>e.seed.key===t.seed.regionKey);if(n===void 0)throw Error(`ProductionUnit ${String(t.productionUnitId)} references unknown region seed ${t.seed.regionKey}`);return n}function zt(e,t,n,r){if(n.controllerStateId===null)return{mandatoryKnownCash:0,legalMinimumWageFloor:0};let i=e.states.get(n.controllerStateId);if(i===void 0)throw Error(`Canonical Phase-2 planning Region ${String(n.regionId)} references missing controller State ${String(n.controllerStateId)}`);let a=i.seed.policy.m4ProductionPlanning;if(a===void 0)throw Error(`Canonical Phase-2 planning requires an explicit M4 production-planning policy fixture for controlled Region ${String(n.regionId)}`);let o=a.minimumWageFloorByRegionKey[n.seed.key]?.[r.laborCategory]??0,s=a.mandatoryKnownCashByProductionUnitKey[t.seed.key]??0;return{mandatoryKnownCash:B(`StatePolicySeed.m4ProductionPlanning.mandatoryKnownCashByProductionUnitKey[${t.seed.key}]`,s),legalMinimumWageFloor:B(`StatePolicySeed.m4ProductionPlanning.minimumWageFloorByRegionKey[${n.seed.key}][${r.laborCategory}]`,o)}}function Bt(e){return e===void 0?null:s(Object.entries(e),([e])=>e).map(([e,t])=>[e,t])}function Vt(e,t){return JSON.stringify(s(e.productionUnits.values(),e=>String(e.productionUnitId)).map(e=>{let n=t.get(e.productionUnitId);return n===void 0?{unitId:String(e.productionUnitId),evidence:null}:{unitId:String(e.productionUnitId),evidence:{mandatoryKnownCash:n.mandatoryKnownCash,legalMinimumWageFloor:n.legalMinimumWageFloor,priorCloseGrossInputPriceByGood:Bt(n.priorCloseGrossInputPriceByGood),priorCloseGrossInvestmentPriceByGood:Bt(n.priorCloseGrossInvestmentPriceByGood),infrastructureFactor:n.infrastructureFactor,resourceAccessFactor:n.resourceAccessFactor,healthLaborProductivityFactor:n.healthLaborProductivityFactor??null}}}))}function Ht(e,t,n,r){let i=s([...e.markets.values()].filter(e=>e.seed.regionKey===n.seed.key),e=>String(e.marketId));if(i.length!==1)throw Error(`Canonical Phase-2 planning requires exactly one local market for Region ${String(n.regionId)}, got ${i.length}`);let a=i[0],o=e=>{let t={};for(let r of s(e,String)){let e=a.priceByGood.get(String(r));if(e===void 0)throw Error(`Canonical Phase-2 planning is missing prior-close local price for ${String(r)} in Region ${String(n.regionId)}`);t[r]=jt(`LocalMarket prior-close price[${String(r)}]`,e)}return t},c=r.infrastructureCategory===void 0?1:Nt(`Region infrastructure[${r.infrastructureCategory}]`,n.seed.infrastructure[r.infrastructureCategory]??0,0,1),l=r.extractionResourceId===void 0?1:+(n.seed.deposits.find(e=>e.resourceId===r.extractionResourceId)?.initiallyKnown===!0&&(n.resourceDeposits.get(r.extractionResourceId)??0)>0),u=zt(e,t,n,r);return{mandatoryKnownCash:u.mandatoryKnownCash,legalMinimumWageFloor:u.legalMinimumWageFloor,priorCloseGrossInputPriceByGood:o(Object.keys(r.inputsPerBatch)),priorCloseGrossInvestmentPriceByGood:o(Object.keys(r.investmentGoodsPerCapitalUnit)),infrastructureFactor:c,resourceAccessFactor:l,healthLaborProductivityFactor:1}}function Ut(e,t){return e.length===t.length&&e.every((e,n)=>{let r=t[n];return r!==void 0&&e.planId===r.planId&&e.productionPlanId===r.productionPlanId&&e.unitId===r.unitId&&e.regionId===r.regionId&&e.laborCategory===r.laborCategory&&e.requestedWorkerEquivalents===r.requestedWorkerEquivalents&&e.grossWageOffer===r.grossWageOffer&&e.grossPayrollCap===r.grossPayrollCap})}function Wt(e,t){return(n,r,i)=>{if(r.phase!==2)return r;let a=[],o=[],c=[],l=new Map,u=r.budgetLedger;for(let i of s(n.productionUnits.values(),e=>String(e.productionUnitId))){let s=n.definitionRegistry.recipes[i.seed.recipeId];if(s===void 0)throw Error(`ProductionUnit ${String(i.productionUnitId)} references unknown recipe ${i.seed.recipeId}`);let d=Rt(n,i),f=t?Ht(n,i,d,s):e?.evidenceByUnit.get(i.productionUnitId);f!==void 0&&l.set(i.productionUnitId,f);let p=Lt({tick:r.tick,unit:i,regionId:d.regionId,settlementCurrencyId:d.settlementCurrencyId,recipe:s,config:n.simulationConfig,...f===void 0?{}:{evidence:f}});for(let e of p.inputIntents){let t=e.maxSpend;if(t===void 0)throw Error(`Phase-2 INPUT intent ${String(e.id)} is missing maxSpend`);let n=Ae(u,e.actor,d.settlementCurrencyId,p.productionPlan.planId,t,p.productionPlan.procurementCashEnvelope);if(typeof n==`string`)throw Error(`Phase-2 INPUT budget commitment failed for ${String(e.id)}: ${n}`);u=n}let m=`${p.productionPlan.planId}:INVESTMENT`;for(let e of p.investmentIntents){let t=e.maxSpend;if(t===void 0)throw Error(`Phase-2 INVESTMENT intent ${String(e.id)} is missing maxSpend`);let n=Ae(u,e.actor,d.settlementCurrencyId,m,t,p.productionPlan.investmentBudget);if(typeof n==`string`)throw Error(`Phase-2 INVESTMENT budget commitment failed for ${String(e.id)}: ${n}`);u=n}a.push(p.productionPlan),o.push(p.laborDemandPlan),c.push(...p.inputIntents,...p.investmentIntents,...p.liquidationIntents)}let d=Object.freeze(o.map(e=>Object.freeze({...e})));if(!t)return{...r,budgetLedger:u,productionPlans:a,laborDemandPlans:d,productionMarketIntents:c};let f=Vt(n,l),p=Dt.get(n);p===void 0&&(p=new Map,Dt.set(n,p));let m=p.get(r.tick),h=d;if(m===void 0)p.set(r.tick,{evidenceFingerprint:f,laborDemandPlans:d});else{if(m.evidenceFingerprint!==f)throw Error(`Phase-2 production-planning authority for tick ${r.tick} already exists for this WorldState; alternate same-world/tick planning evidence is not authoritative`);if(!Ut(m.laborDemandPlans,d))throw Error(`Phase-2 production-planning authority for tick ${r.tick} changed under identical authoritative evidence`);h=m.laborDemandPlans}return Et.set(h,{tick:r.tick,world:n,laborDemandPlans:h}),{...r,budgetLedger:u,productionPlans:a,laborDemandPlans:h,productionMarketIntents:c}}}function Gt(){return Wt(void 0,!0)}var Kt=new WeakMap;function qt(e,t,n){let r=Kt.get(t);if(r===void 0||r.tick!==n||r.world!==e||r.laborSupplyPlans!==t)throw Error(`Phase-2 labor-supply evidence for tick ${n} was not issued by the canonical Phase-2 handler for this WorldState`)}var Jt=(e,t,n)=>Math.min(n,Math.max(t,e)),Yt=e=>Jt(e,0,1);function Xt(e,t){if(!i(t))throw Error(`${e} must be finite, got ${String(t)}`);return t}function Zt(e,t){if(Xt(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function Qt(e,t){if(Xt(e,t),t<0||t>1)throw Error(`${e} must be in [0, 1], got ${String(t)}`);return t}function $t(e,t,n){let r=t??n;if(r===void 0)throw Error(`${e} is required for M4 labor supply planning`);return Xt(e,r)}function en(e){let t=xe().population,n=e.population.baseParticipationByStratum??t.baseParticipationByStratum;if(n===void 0)throw Error(`PopulationConfig.baseParticipationByStratum is required for M4 labor supply planning`);let r=Qt(`PopulationConfig.minParticipation`,$t(`PopulationConfig.minParticipation`,e.population.minParticipation,t.minParticipation)),i=Qt(`PopulationConfig.maxParticipation`,$t(`PopulationConfig.maxParticipation`,e.population.maxParticipation,t.maxParticipation));if(r>i)throw Error(`PopulationConfig minParticipation must not exceed maxParticipation`);let a=Zt(`PopulationConfig.minHealthParticipationFactor`,$t(`PopulationConfig.minHealthParticipationFactor`,e.population.minHealthParticipationFactor,t.minHealthParticipationFactor)),o=Zt(`PopulationConfig.maxHealthParticipationFactor`,$t(`PopulationConfig.maxHealthParticipationFactor`,e.population.maxHealthParticipationFactor,t.maxHealthParticipationFactor));if(a>o)throw Error(`PopulationConfig minHealthParticipationFactor must not exceed maxHealthParticipationFactor`);let s=Zt(`PopulationConfig.minWeakOpportunityFactor`,$t(`PopulationConfig.minWeakOpportunityFactor`,e.population.minWeakOpportunityFactor,t.minWeakOpportunityFactor)),c=Zt(`PopulationConfig.maxWeakOpportunityFactor`,$t(`PopulationConfig.maxWeakOpportunityFactor`,e.population.maxWeakOpportunityFactor,t.maxWeakOpportunityFactor));if(s>c)throw Error(`PopulationConfig minWeakOpportunityFactor must not exceed maxWeakOpportunityFactor`);return{baseParticipationByStratum:n,minParticipation:r,maxParticipation:i,minHealthParticipationFactor:a,maxHealthParticipationFactor:o,minWeakOpportunityFactor:s,maxWeakOpportunityFactor:c}}function tn(e){let{tick:t,cohort:n,regionId:r,config:i}=e;if(!Number.isInteger(t)||t<0)throw Error(`Labor supply planning tick must be a non-negative integer, got ${String(t)}`);let a=Zt(`Cohort ${String(n.cohortId)} population`,n.seed.population);if(n.seed.ageBand!==`WORKING`||a===0)return null;let o=en(i),s=o.baseParticipationByStratum[n.seed.stratum];if(s===void 0)throw Error(`PopulationConfig.baseParticipationByStratum is missing stratum ${n.seed.stratum}`);Qt(`PopulationConfig.baseParticipationByStratum.${n.seed.stratum}`,s);let c=Yt(Xt(`Cohort ${String(n.cohortId)} healthIndex`,n.seed.healthIndex)),l=Yt(Xt(`Cohort ${String(n.cohortId)} employmentRateEma`,n.seed.employmentRateEma)),u=o.minHealthParticipationFactor+c*(o.maxHealthParticipationFactor-o.minHealthParticipationFactor),d=o.minWeakOpportunityFactor+l*(o.maxWeakOpportunityFactor-o.minWeakOpportunityFactor),f=Jt(Xt(`availableWorkerEquivalents`,a*Jt(s*u*d,o.minParticipation,o.maxParticipation)),0,a);if(n.seed.laborCategory.trim().length===0)throw Error(`Cohort ${String(n.cohortId)} laborCategory must be non-empty`);return{planId:`labor-supply:${t}:${String(n.cohortId)}`,cohortId:n.cohortId,regionId:r,laborCategory:n.seed.laborCategory,availableWorkerEquivalents:f}}function nn(e,t){let n;for(let r of e.regions.values())if(r.seed.key===t){if(n!==void 0)throw Error(`Duplicate live RegionState seed key ${t}`);n=r.regionId}if(n===void 0)throw Error(`Cohort references missing live RegionState seed key ${t}`);return n}function rn(e,t){let n=[],r=s([...e.cohorts.values()],e=>String(e.cohortId));for(let i of r){let r=tn({tick:t,cohort:i,regionId:nn(e,i.seed.regionKey),config:e.simulationConfig});r!==null&&n.push(r)}return n}function an(){return(e,t,n)=>{if(t.phase!==2)return t;let r=Object.freeze(rn(e,t.tick).map(e=>Object.freeze({...e})));return Kt.set(r,{tick:t.tick,world:e,laborSupplyPlans:r}),{...t,laborSupplyPlans:r}}}var on=[`ESSENTIAL_FOOD`,`BASIC_GOODS`,`SERVICES`,`COMFORT`],sn=`HOUSEHOLD_CONSUMPTION`;function cn(e){let t=Math.max(0,e.toString(2).length-53);return Number(e>>BigInt(t))*2**(t-1074)}function ln(e,t){if(!i(t))throw Error(`${e} must be finite, got ${String(t)}`);return t}function un(e,t){if(ln(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function dn(e,t){if(ln(e,t),t<=0)throw Error(`${e} must be > 0, got ${String(t)}`);return t}function fn(e){let t=xe(),n=un(`PopulationConfig.minHouseholdCashPerCapita`,e.simulationConfig.population.minHouseholdCashPerCapita??t.population.minHouseholdCashPerCapita??NaN),r=un(`PopulationConfig.liquidityFloorShare`,e.simulationConfig.population.liquidityFloorShare??t.population.liquidityFloorShare??NaN);if(r>1)throw Error(`PopulationConfig.liquidityFloorShare must be in [0, 1], got ${r}`);return{minHouseholdCashPerCapita:n,liquidityFloorShare:r,moneyEpsilon:dn(`NumericConfig.moneyEpsilon`,e.simulationConfig.numeric.moneyEpsilon??t.numeric.moneyEpsilon??NaN)}}function pn(e){let t=e.definitionRegistry.needCategories;if(t===void 0)throw Error(`DefinitionRegistry.needCategories is required for M4 household consumption planning`);if(Object.keys(t).length!==on.length)throw Error(`DefinitionRegistry.needCategories must contain exactly ${on.join(`, `)}`);return on.map(e=>{let n=t[e];if(n===void 0||n.id!==e)throw Error(`DefinitionRegistry.needCategories is missing canonical category ${e}`);return n})}function mn(e,t){let n=[...e.regions.values()].filter(e=>e.seed.key===t.seed.regionKey);if(n.length!==1)throw Error(`Cohort ${String(t.cohortId)} regionKey ${t.seed.regionKey} must resolve to exactly one live RegionState, got ${n.length}`);return n[0]}function hn(e,t){let n=[...e.markets.values()].filter(e=>e.seed.regionKey===t.seed.key);if(n.length!==1)throw Error(`Region ${String(t.regionId)} must resolve to exactly one prior-close LocalMarketState, got ${n.length}`);return n[0]}function gn(e){let t=un(`Prior-close price for ${String(e.goodId)}`,e.sellerNetPrice);if(e.region.controllerStateId===null)return Math.max(t,e.moneyEpsilon);if(e.taxPolicy===void 0)throw Error(`Controlled Region ${String(e.region.regionId)} requires an explicit TaxPolicyProvider for household gross-price planning`);let n=un(`Consumption tax rate for ${String(e.goodId)}`,e.taxPolicy.getConsumptionTaxRate(e.region.controllerStateId,e.goodId));if(n>1)throw Error(`Consumption tax rate for ${String(e.goodId)} must be in [0, 1], got ${n}`);let r=un(`Consumption tax collection efficiency for ${String(e.region.controllerStateId)}`,e.taxPolicy.getCollectionEfficiency(e.region.controllerStateId));if(r>1)throw Error(`Consumption tax collection efficiency for ${String(e.region.controllerStateId)} must be in [0, 1], got ${r}`);let i=un(`Expected gross buyer price for ${String(e.goodId)}`,t*(1+n*r));return Math.max(i,e.moneyEpsilon)}function _n(e){let{category:t,market:n,moneyEpsilon:r}=e;if(un(`NeedCategory ${t.id} perCapitaTarget`,t.perCapitaTarget),ln(`NeedCategory ${t.id} priority`,t.priority),un(`NeedCategory ${t.id} priceSensitivity`,t.priceSensitivity),t.minimumBudgetShare!==void 0){let e=un(`NeedCategory ${t.id} minimumBudgetShare`,t.minimumBudgetShare);if(e>1)throw Error(`NeedCategory ${t.id} minimumBudgetShare must be in [0, 1], got ${e}`)}if(t.substitutionGoods.length===0)throw Error(`NeedCategory ${t.id} must declare at least one substitution good`);let i=s(t.substitutionGoods,e=>String(e.goodId)).map(i=>{let a=dn(`NeedCategory ${t.id} ${String(i.goodId)} basePreference`,i.basePreference),o=dn(`NeedCategory ${t.id} ${String(i.goodId)} qualityFactor`,i.qualityFactor),s=n.priceByGood.get(i.goodId);if(s===void 0)throw Error(`NeedCategory ${t.id} good ${String(i.goodId)} has no prior-close market price`);let c=gn({region:e.region,goodId:i.goodId,sellerNetPrice:s,moneyEpsilon:r,taxPolicy:e.taxPolicy}),l=Math.log(a)+Math.log(o)-t.priceSensitivity*Math.log(c);return ln(`NeedCategory ${t.id} ${String(i.goodId)} log substitution weight`,l),{candidate:i,effectivePrice:c,logWeight:l}}),a=Math.max(...i.map(e=>e.logWeight)),o=i.map(e=>{let n=Math.exp(e.logWeight-a);return ln(`NeedCategory ${t.id} scaled substitution weight`,n),{...e,weight:n}}),c=dn(`NeedCategory ${t.id} substitution weight sum`,o.reduce((e,t)=>e+t.weight,0)),l=0;return o.map((e,t)=>{let n=t===o.length-1?Math.max(0,1-l):e.weight/c;return l+=n,{goodId:e.candidate.goodId,expectedGrossBuyerPrice:e.effectivePrice,share:n}})}function vn(e){let t=_n(e),n=un(`NeedCategory ${e.category.id} target useful consumption`,e.category.perCapitaTarget*e.population),r=un(`NeedCategory ${e.category.id} expected unit cost`,t.reduce((e,t)=>e+t.share*t.expectedGrossBuyerPrice,0)),i=un(`NeedCategory ${e.category.id} target cost`,n*r);return{definition:e.category,substitutionShares:t,targetUsefulConsumption:n,targetCost:i}}function yn(e,t){let n=new Map(on.map(e=>[e,0])),r=t,i=(t,i)=>{if(r<=0||i<=0)return;let a=n.get(t)??0,o=e.get(t)?.targetCost??0,s=Math.min(r,Math.max(0,o-a),i);n.set(t,a+s),r-=s};i(`ESSENTIAL_FOOD`,e.get(`ESSENTIAL_FOOD`).targetCost);let a=[e.get(`BASIC_GOODS`),e.get(`SERVICES`)].sort((e,t)=>t.definition.priority-e.definition.priority||e.definition.id.localeCompare(t.definition.id));for(let e of a)i(e.definition.id,t*(e.definition.minimumBudgetShare??0));for(let e of a)i(e.definition.id,e.targetCost);return i(`COMFORT`,e.get(`COMFORT`).targetCost),n}function bn(e){let{world:t,cohort:n,tick:r,categories:i}=e,a=un(`Cohort ${String(n.cohortId)} population`,n.seed.population);if(a===0)return null;let o=fn(t),s=mn(t,n),c=hn(t,s),l=un(`Cohort ${String(n.cohortId)} opening spendable cash`,n.wallet.get(s.settlementCurrencyId)??0),u=Math.max(o.minHouseholdCashPerCapita*a,o.liquidityFloorShare*l);un(`Cohort ${String(n.cohortId)} liquidity floor`,u);let d=Math.max(0,l+0-u),f=new Map;for(let t of i)f.set(t.id,vn({category:t,population:a,market:c,region:s,moneyEpsilon:o.moneyEpsilon,taxPolicy:e.taxPolicy}));let p=yn(f,d),h=`household-consumption:${r}:${String(n.cohortId)}`,g={type:`COHORT`,cohortId:n.cohortId},_=e.startingBudgetLedger,v=m(d),y=[],b={},x={},S=[];for(let e of on){let t=f.get(e),i=p.get(e)??0,a=i<=0?0:i>=t.targetCost?t.targetUsefulConsumption:t.targetUsefulConsumption*(i/t.targetCost),o=[],c=m(i);t.substitutionShares.forEach((a,l)=>{let u=l===t.substitutionShares.length-1,f=cn(c),p=u?f:i*a.share,b=Math.min(p,f,cn(v)),x=m(b);if(c-=x,v-=x,b<=0)return;let S=un(`Household desired quantity ${e}/${String(a.goodId)}`,b/a.expectedGrossBuyerPrice),C={id:Ee(`mi:household:${r}:${String(n.cohortId)}:${e}:${String(a.goodId)}`),actor:g,regionId:s.regionId,goodId:a.goodId,side:`BUY`,purpose:`CONSUMPTION`,desiredQuantity:S,maxSpend:b,sourcePlanId:h};De(C);let w=Ae(_,g,s.settlementCurrencyId,sn,b,d);if(typeof w==`string`)throw Error(`Household budget overcommit for ${String(n.cohortId)}: ${w}`);_=w,y.push(C),o.push(C.id)}),b[e]=i,x[e]=a,S.push({categoryId:e,budget:i,targetUsefulConsumption:t.targetUsefulConsumption,intendedUsefulConsumption:a,substitutionShares:t.substitutionShares})}return{plan:{planId:h,cohortId:n.cohortId,tick:r,settlementCurrencyId:s.settlementCurrencyId,openingSpendableCash:l,expectedCurrentTickIncome:0,liquidityFloor:u,planningCashEnvelope:d,categoryBudgets:b,intendedUsefulConsumption:x,categoryDetails:S,marketIntentIds:y.map(e=>e.id)},intents:y,budgetLedger:_}}function xn(e,t,n={}){if(!Number.isInteger(t)||t<0)throw Error(`Household consumption planning tick must be a non-negative integer, got ${String(t)}`);let r=pn(e),i=s([...e.cohorts.values()],e=>String(e.cohortId)),a=[],o=[],c=n.startingBudgetLedger??ke();for(let s of i){let i=bn({world:e,cohort:s,tick:t,startingBudgetLedger:c,categories:r,taxPolicy:n.taxPolicy});i!==null&&(a.push(i.plan),o.push(...i.intents),c=i.budgetLedger)}return{plans:a,intents:o,budgetLedger:c}}function Sn(e){return(t,n,r)=>{if(n.phase!==2)return n;let i=xn(t,n.tick,{startingBudgetLedger:n.budgetLedger,taxPolicy:e?.taxPolicy});return{...n,budgetLedger:i.budgetLedger,householdConsumptionPlans:i.plans,householdMarketIntents:i.intents}}}var Cn=new WeakMap,wn=(e,t,n)=>Math.min(n,Math.max(t,e));function Tn(e,t){if(!i(t))throw Error(`${e} must be finite, got ${String(t)}`);return t}function En(e,t){if(Tn(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function Dn(e,t){if(Tn(e,t),t<=0)throw Error(`${e} must be > 0, got ${String(t)}`);return t}function On(e,t,n){let r=t??n;if(r===void 0)throw Error(`${e} is required for Phase-3 labor allocation`);return Tn(e,r)}function kn(e){let t=xe(),n=Dn(`SimulationConfig.numeric.quantityEpsilon`,e.numeric.quantityEpsilon??t.numeric.quantityEpsilon),r=Dn(`SimulationConfig.numeric.moneyEpsilon`,e.numeric.moneyEpsilon??t.numeric.moneyEpsilon),i=En(`LaborConfig.laborWageAttractivenessElasticity`,On(`LaborConfig.laborWageAttractivenessElasticity`,e.labor.laborWageAttractivenessElasticity,t.labor.laborWageAttractivenessElasticity)),a=Dn(`LaborConfig.minWageWeight`,On(`LaborConfig.minWageWeight`,e.labor.minWageWeight,t.labor.minWageWeight)),o=Dn(`LaborConfig.maxWageWeight`,On(`LaborConfig.maxWageWeight`,e.labor.maxWageWeight,t.labor.maxWageWeight));if(a>o)throw Error(`LaborConfig minWageWeight must not exceed maxWageWeight`);return{quantityEpsilon:n,moneyEpsilon:r,laborWageAttractivenessElasticity:i,minWageWeight:a,maxWageWeight:o,startingReferenceWage:En(`LaborConfig.startingReferenceWage`,On(`LaborConfig.startingReferenceWage`,e.labor.startingReferenceWage,t.labor.startingReferenceWage))}}function An(e,t){return`${String(e)}\\u0000${t}`}function jn(e,t,n){let r=s(t,e=>String(e.id)),a=new Map(r.map(e=>[e.id,0])),o=new Map(r.map(e=>[e.id,e.capacity])),c=e,l=r.filter(e=>e.capacity>0);for(;c>0&&l.length>0;){let e=l.reduce((e,t)=>e+t.weight,0);if(!i(e)||e<=0)throw Error(`Phase-3 labor allocation requires positive finite active weight`);let t=[];for(let r of l){let i=a.get(r.id)??0,s=(o.get(r.id)??0)-i;c*r.weight/e>=s-n&&t.push(r)}if(t.length===0){for(let t of l){let n=a.get(t.id)??0;a.set(t.id,n+c*t.weight/e)}c=0;break}let r=new Set(t.map(e=>e.id));for(let e of s(t,e=>String(e.id))){let t=a.get(e.id)??0,n=Math.max(0,(o.get(e.id)??0)-t);a.set(e.id,t+n),c=Math.max(0,c-n)}l=l.filter(e=>!r.has(e.id))}let u=e-[...a.values()].reduce((e,t)=>e+t,0);if(u>0)for(let e of r){if(u<=0)break;let t=a.get(e.id)??0,n=Math.max(0,e.capacity-t),r=Math.min(n,u);a.set(e.id,t+r),u-=r}else if(u<0){let e=-u;for(let t of r){if(e<=0)break;let n=a.get(t.id)??0,r=Math.min(n,e);a.set(t.id,n-r),e-=r}}return a}function Mn(e){let{tick:t,config:n,laborSupplyPlans:r,laborDemandPlans:i,wageSignalByCohort:a}=e;if(!Number.isInteger(t)||t<0)throw Error(`Phase-3 labor allocation tick must be a non-negative integer, got ${String(t)}`);let o=kn(n),c=new Set,l=new Set;for(let e of r){if(e.planId.trim().length===0)throw Error(`LaborSupplyPlan.planId must be non-empty`);if(c.has(e.planId))throw Error(`Duplicate LaborSupplyPlan.planId ${e.planId}`);if(l.has(e.cohortId))throw Error(`Duplicate LaborSupplyPlan cohort ${String(e.cohortId)}`);if(c.add(e.planId),l.add(e.cohortId),e.laborCategory.trim().length===0)throw Error(`LaborSupplyPlan ${e.planId} laborCategory must be non-empty`);En(`LaborSupplyPlan ${e.planId} availableWorkerEquivalents`,e.availableWorkerEquivalents);let t=a.get(e.cohortId);t!==void 0&&En(`Cohort ${String(e.cohortId)} wageSignal`,t)}let u=new Set,d=new Set;for(let e of i){if(e.planId.trim().length===0)throw Error(`LaborDemandPlan.planId must be non-empty`);if(u.has(e.planId))throw Error(`Duplicate LaborDemandPlan.planId ${e.planId}`);if(d.has(e.unitId))throw Error(`Duplicate LaborDemandPlan unit ${String(e.unitId)}`);if(u.add(e.planId),d.add(e.unitId),e.laborCategory.trim().length===0)throw Error(`LaborDemandPlan ${e.planId} laborCategory must be non-empty`);let t=En(`LaborDemandPlan ${e.planId} requestedWorkerEquivalents`,e.requestedWorkerEquivalents),n=En(`LaborDemandPlan ${e.planId} grossWageOffer`,e.grossWageOffer),r=En(`LaborDemandPlan ${e.planId} grossPayrollCap`,e.grossPayrollCap),i=t*n;if(Tn(`LaborDemandPlan ${e.planId} requested payroll`,i),i>r+o.moneyEpsilon)throw Error(`LaborDemandPlan ${e.planId} requested payroll exceeds grossPayrollCap`)}let f=new Map,p=new Map,m=new Map;for(let e of r){let t=An(e.regionId,e.laborCategory),n=f.get(t)??[];n.push(e),f.set(t,n),m.set(t,{regionId:e.regionId,laborCategory:e.laborCategory})}for(let e of i){let t=An(e.regionId,e.laborCategory),n=p.get(t)??[];n.push(e),p.set(t,n),m.set(t,{regionId:e.regionId,laborCategory:e.laborCategory})}let h=[];for(let[e,n]of s(m.entries(),([e])=>e)){let r=s(f.get(e)??[],e=>String(e.cohortId)),i=s(p.get(e)??[],e=>String(e.unitId)),c=r.reduce((e,t)=>e+t.availableWorkerEquivalents,0),l=i.reduce((e,t)=>e+t.requestedWorkerEquivalents,0);En(`Phase-3 total available ${e}`,c),En(`Phase-3 total requested ${e}`,l);let u=Math.min(c,l);if(u<=0)continue;let d=0,m=0;for(let e of r){if(e.availableWorkerEquivalents<=0)continue;let t=a.get(e.cohortId)??o.startingReferenceWage;En(`Cohort ${String(e.cohortId)} wageSignal`,t),d+=t*e.availableWorkerEquivalents,m+=e.availableWorkerEquivalents}let g=m>0?d/m:o.startingReferenceWage;En(`regionalReferenceWage ${e}`,g);let _=jn(u,i.filter(e=>e.requestedWorkerEquivalents>0).map(e=>{let t=(e.grossWageOffer/Math.max(g,o.moneyEpsilon))**+o.laborWageAttractivenessElasticity,n=wn(Tn(`LaborDemandPlan ${e.planId} wageWeight`,t),o.minWageWeight,o.maxWageWeight);return{id:e.unitId,capacity:e.requestedWorkerEquivalents,weight:e.requestedWorkerEquivalents*n}}),o.quantityEpsilon),v=jn(u,r.filter(e=>e.availableWorkerEquivalents>0).map(e=>({id:e.cohortId,capacity:e.availableWorkerEquivalents,weight:e.availableWorkerEquivalents})),o.quantityEpsilon),y=s(r.map(e=>({plan:e,remaining:v.get(e.cohortId)??0})).filter(e=>e.remaining>0),e=>String(e.plan.cohortId)),b=s(i.map(e=>({plan:e,remaining:_.get(e.unitId)??0})).filter(e=>e.remaining>0),e=>String(e.plan.unitId)),x=0,S=0;for(;x<y.length&&S<b.length;){let r=y[x],i=b[S],a=Math.min(r.remaining,i.remaining);if(a<=0)throw Error(`Phase-3 two-pointer matcher stalled for ${e}`);let o=i.plan.grossWageOffer,s=En(`LaborAllocation.grossWageObligation`,a*o);h.push({allocationId:`labor-allocation:${t}:${String(n.regionId)}:${n.laborCategory}:${String(r.plan.cohortId)}:${String(i.plan.unitId)}`,tick:t,regionId:n.regionId,laborCategory:n.laborCategory,cohortId:r.plan.cohortId,unitId:i.plan.unitId,workerEquivalents:a,grossWagePerWorker:o,grossWageObligation:s}),r.remaining=Math.max(0,r.remaining-a),i.remaining=Math.max(0,i.remaining-a),r.remaining===0&&(x+=1),i.remaining===0&&(S+=1)}let C=h.filter(e=>e.regionId===n.regionId&&e.laborCategory===n.laborCategory).reduce((e,t)=>e+t.workerEquivalents,0);if(Math.abs(C-u)>o.quantityEpsilon)throw Error(`Phase-3 labor allocation residual ${String(C-u)} exceeds quantityEpsilon for ${e}`)}return s(h,e=>`${String(e.regionId)}\\u0000${e.laborCategory}\\u0000${String(e.cohortId)}\\u0000${String(e.unitId)}`)}function Nn(e,t,n){if(t.tick!==n)throw Error(`Phase-3 labor-allocation authority is for tick ${t.tick}, expected authoritative Phase-5 tick ${n}`);if(t.laborAllocations===void 0)throw Error(`Phase-5 wage persistence requires completed Phase-3 labor-allocation authority for tick ${n}`);if(!Number.isInteger(t.phase)||t.phase<3)throw Error(`Phase-3 labor-allocation authority for tick ${n} is incomplete before Phase 3`);let r=Cn.get(t.laborAllocations),i=r!==void 0&&(r.world===e||r.world.seed===e.seed&&r.world.scenarioId===e.scenarioId&&r.world.configVersion===e.configVersion&&r.world.definitionRegistry===e.definitionRegistry&&r.world.simulationConfig===e.simulationConfig&&r.world.regions===e.regions);if(r===void 0||r.tick!==n||!i||r.laborAllocations!==t.laborAllocations)throw Error(`Phase-3 labor-allocation authority for tick ${n} was not issued by the canonical Phase-3 handler`);return r.laborAllocations}function Pn(e,t){let n=t.laborSupplyPlans,r=t.laborDemandPlans;if(n===void 0||r===void 0)throw Error(`Phase-3 labor-allocation authority for tick ${t.tick} requires complete Phase-2 labor supply and demand evidence`);let a=s([...e.cohorts.values()].filter(e=>{if(!i(e.seed.population)||e.seed.population<0)throw Error(`Cohort ${String(e.cohortId)} population must be finite and >= 0`);return e.seed.ageBand===`WORKING`&&e.seed.population>0}),e=>String(e.cohortId));if(n.length!==a.length)throw Error(`Phase-3 labor-allocation authority for tick ${t.tick} has incomplete Phase-2 labor-supply evidence: got ${n.length}, expected ${a.length}`);let o=new Map;for(let e of n){if(o.has(e.cohortId))throw Error(`Phase-2 labor-supply evidence duplicates Cohort ${String(e.cohortId)}`);o.set(e.cohortId,e)}for(let e of a){let n=o.get(e.cohortId);if(n===void 0)throw Error(`Phase-2 labor-supply evidence is missing Cohort ${String(e.cohortId)}`);let r=`labor-supply:${t.tick}:${String(e.cohortId)}`;if(n.planId!==r||n.laborCategory!==e.seed.laborCategory)throw Error(`Phase-2 labor-supply evidence for Cohort ${String(e.cohortId)} does not match canonical current-tick identity`)}let c=s([...e.productionUnits.values()],e=>String(e.productionUnitId));if(r.length!==c.length)throw Error(`Phase-3 labor-allocation authority for tick ${t.tick} has incomplete Phase-2 labor-demand evidence: got ${r.length}, expected ${c.length}`);let l=new Map;for(let e of r){if(l.has(e.unitId))throw Error(`Phase-2 labor-demand evidence duplicates ProductionUnit ${String(e.unitId)}`);l.set(e.unitId,e)}for(let e of c){let n=l.get(e.productionUnitId);if(n===void 0)throw Error(`Phase-2 labor-demand evidence is missing ProductionUnit ${String(e.productionUnitId)}`);let r=`labor-demand-plan:${t.tick}:${String(e.productionUnitId)}`,i=`production-plan:${t.tick}:${String(e.productionUnitId)}`;if(n.planId!==r||n.productionPlanId!==i)throw Error(`Phase-2 labor-demand evidence for ProductionUnit ${String(e.productionUnitId)} does not match canonical current-tick identity`)}return qt(e,n,t.tick),Ot(e,r,t.tick),{laborSupplyPlans:n,laborDemandPlans:r}}function Fn(){return(e,t,n)=>{if(t.phase!==3)return t;let{laborSupplyPlans:r,laborDemandPlans:i}=Pn(e,t),a=new Map;for(let t of e.cohorts.values())a.set(t.cohortId,t.seed.wageSignal);let o=Object.freeze(Mn({tick:t.tick,config:e.simulationConfig,laborSupplyPlans:r,laborDemandPlans:i,wageSignalByCohort:a}).map(e=>Object.freeze({...e}))),s={...t,laborAllocations:o};return Cn.set(o,{tick:t.tick,world:e,laborAllocations:o}),s}}function In(e,t){if(!i(t))throw Error(`${e} must be finite, got ${String(t)}`);return t}function Ln(e,t){if(In(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function Rn(e,t){let n=e.productionUnits.get(t);if(!n)throw Error(`Phase-5 wage settlement references unknown ProductionUnit ${String(t)}`);let r=[...e.regions.values()].filter(e=>e.seed.key===n.seed.regionKey);if(r.length!==1)throw Error(`ProductionUnit ${String(t)} regionKey ${n.seed.regionKey} must resolve exactly once`);return r[0].regionId}function zn(e,t){let n=e.cohorts.get(t);if(!n)throw Error(`Phase-5 wage settlement references unknown Cohort ${String(t)}`);let r=[...e.regions.values()].filter(e=>e.seed.key===n.seed.regionKey);if(r.length!==1)throw Error(`Cohort ${String(t)} regionKey ${n.seed.regionKey} must resolve exactly once`);return r[0].regionId}function Bn(e){return{type:`PRODUCTION_UNIT`,productionUnitId:e}}function Vn(e){return{type:`COHORT`,cohortId:e}}function Hn(e){return{type:`STATE`,stateId:e}}function Un(e){return`${String(e.unitId)}\\u0000${String(e.cohortId)}\\u0000${e.allocationId}`}function Wn(e){let{tick:t,world:n,laborDemandPlans:r,laborAllocations:a,effectiveJurisdictionByRegion:o,taxPolicy:c}=e;if(!Number.isInteger(t)||t<0)throw Error(`Phase-5 wage settlement tick must be a non-negative integer, got ${String(t)}`);let l=n.simulationConfig.numeric.moneyEpsilon??1e-9;if(!i(l)||l<=0)throw Error(`SimulationConfig.numeric.moneyEpsilon must be finite and > 0, got ${String(l)}`);let u=n.simulationConfig.numeric.quantityEpsilon??1e-9;if(!i(u)||u<=0)throw Error(`SimulationConfig.numeric.quantityEpsilon must be finite and > 0, got ${String(u)}`);let d=new Map,f=new Set;for(let e of r){if(e.planId.trim().length===0)throw Error(`LaborDemandPlan.planId must be non-empty`);if(f.has(e.planId))throw Error(`Duplicate LaborDemandPlan.planId ${e.planId}`);if(d.has(e.unitId))throw Error(`Duplicate LaborDemandPlan unit ${String(e.unitId)}`);f.add(e.planId);let t=n.productionUnits.get(e.unitId);if(!t)throw Error(`LaborDemandPlan ${e.planId} references unknown ProductionUnit ${String(e.unitId)}`);if(Rn(n,e.unitId)!==e.regionId)throw Error(`LaborDemandPlan ${e.planId} region does not match its ProductionUnit`);let r=Ln(`LaborDemandPlan ${e.planId} requestedWorkerEquivalents`,e.requestedWorkerEquivalents),i=Ln(`LaborDemandPlan ${e.planId} grossWageOffer`,e.grossWageOffer),a=Ln(`LaborDemandPlan ${e.planId} grossPayrollCap`,e.grossPayrollCap);if(Ln(`LaborDemandPlan ${e.planId} requested payroll`,r*i)>a+l)throw Error(`LaborDemandPlan ${e.planId} requested payroll exceeds grossPayrollCap`);if(t.status!==`ACTIVE`&&r>0)throw Error(`LaborDemandPlan ${e.planId} requests positive labor for non-ACTIVE ProductionUnit ${String(e.unitId)}`);d.set(e.unitId,e)}let p=[],m=new Set,h=new Map,g=new Map;for(let e of s(a,Un)){if(e.allocationId.trim().length===0)throw Error(`LaborAllocation.allocationId must be non-empty`);if(m.has(e.allocationId))throw Error(`Duplicate LaborAllocation.allocationId ${e.allocationId}`);if(m.add(e.allocationId),e.tick!==t)throw Error(`LaborAllocation ${e.allocationId} tick ${e.tick} does not match Phase-5 tick ${t}`);let r=d.get(e.unitId);if(!r)throw Error(`LaborAllocation ${e.allocationId} references unknown demand unit ${String(e.unitId)}`);if(n.productionUnits.get(e.unitId).status!==`ACTIVE`)throw Error(`LaborAllocation ${e.allocationId} targets non-ACTIVE ProductionUnit ${String(e.unitId)}`);if(r.regionId!==e.regionId||r.laborCategory!==e.laborCategory)throw Error(`LaborAllocation ${e.allocationId} crosses its demand region/laborCategory group`);if(Rn(n,e.unitId)!==e.regionId)throw Error(`LaborAllocation ${e.allocationId} region does not match its ProductionUnit`);if(zn(n,e.cohortId)!==e.regionId)throw Error(`LaborAllocation ${e.allocationId} region does not match its Cohort`);let i=Ln(`LaborAllocation ${e.allocationId} workerEquivalents`,e.workerEquivalents),a=Ln(`Phase-5 allocated workers ${String(e.unitId)}`,(h.get(e.unitId)??0)+i);if(h.set(e.unitId,a),a>r.requestedWorkerEquivalents+u)throw Error(`Phase-5 allocated workers for ${String(e.unitId)} exceed LaborDemandPlan requestedWorkerEquivalents`);let s=Ln(`LaborAllocation ${e.allocationId} grossWagePerWorker`,e.grossWagePerWorker),f=Ln(`LaborAllocation ${e.allocationId} grossWageObligation`,e.grossWageObligation),_=Ln(`LaborAllocation ${e.allocationId} recomputed gross`,i*s);if(Math.abs(_-f)>l)throw Error(`LaborAllocation ${e.allocationId} grossWageObligation does not equal workers × wage`);if(Math.abs(s-r.grossWageOffer)>l)throw Error(`LaborAllocation ${e.allocationId} wage does not match its LaborDemandPlan`);let v=Ln(`Phase-5 gross payroll ${String(e.unitId)}`,(g.get(e.unitId)??0)+f);if(g.set(e.unitId,v),v>r.grossPayrollCap+l)throw Error(`Phase-5 gross payroll for ${String(e.unitId)} exceeds grossPayrollCap`);let y=n.regions.get(e.regionId);if(!y)throw Error(`LaborAllocation ${e.allocationId} references unknown Region ${String(e.regionId)}`);if(!o.has(e.regionId))throw Error(`Missing Phase-1 effective jurisdiction for Region ${String(e.regionId)}`);let b=o.get(e.regionId)??null,x=0,S=0;if(b!==null){if(!n.states.has(b))throw Error(`Effective controller ${String(b)} has no StateState`);if(x=Ln(`assessed wage tax ${e.allocationId}`,c.assessWageIncomeTax(b,e.cohortId,f)),x>f+l)throw Error(`Assessed wage tax for ${e.allocationId} exceeds gross wage`);if(S=In(`wage tax collection efficiency ${String(b)}`,c.getCollectionEfficiency(b)),S<0||S>1)throw Error(`Wage tax collection efficiency must be in [0, 1], got ${S}`)}let C=Ln(`collected wage tax ${e.allocationId}`,x*S),w=Ln(`net wage ${e.allocationId}`,f-C),T=Ln(`uncollected assessed wage tax ${e.allocationId}`,x-C);if(Math.abs(f-(w+C))>l)throw Error(`Wage bundle ${e.allocationId} violates gross = net + collected tax`);let E=Ne(`tb:${t}:5:wage:${e.allocationId}`),D=Me(`tx:${t}:5:wage-payment:${e.allocationId}`),O={tick:t,phase:5,type:`WAGE_PAYMENT`,transactionId:D,bundleId:E,source:Bn(e.unitId),destination:Vn(e.cohortId),currencyId:y.settlementCurrencyId,moneyAmount:w,grossMoneyAmount:f,assessedTaxAmount:x,taxAmount:C,sourceRegionId:e.regionId,destinationRegionId:e.regionId,amount:w,reason:e.allocationId},k;b!==null&&C>0&&(k={tick:t,phase:5,type:`WAGE_TAX_WITHHELD`,transactionId:Me(`tx:${t}:5:wage-tax:${e.allocationId}`),bundleId:E,originatingTransactionId:D,source:Bn(e.unitId),destination:Hn(b),currencyId:y.settlementCurrencyId,moneyAmount:C,grossMoneyAmount:f,assessedTaxAmount:x,taxAmount:C,sourceRegionId:e.regionId,destinationRegionId:e.regionId,amount:C,reason:e.allocationId}),p.push({settlementId:`wage-settlement:${t}:${e.allocationId}`,allocationId:e.allocationId,tick:t,regionId:e.regionId,cohortId:e.cohortId,unitId:e.unitId,currencyId:y.settlementCurrencyId,controllerStateId:b,grossWage:f,assessedTax:x,collectedTax:C,uncollectedAssessedTax:T,netWage:w,bundleId:E,wagePaymentTransaction:O,wageTaxWithheldTransaction:k})}for(let[e,t]of g){let r=d.get(e),i=n.regions.get(r.regionId),a=ct(n,Bn(e)).get(i.settlementCurrencyId)??0;if(Ln(`ProductionUnit ${String(e)} available payroll cash`,a),t>a+l)throw Error(`Phase-5 gross payroll for ${String(e)} exceeds available settlement-currency cash`)}return p}function Gn(e){let t=[{actor:Bn(e.unitId),currencyId:e.currencyId,delta:-e.grossWage},{actor:Vn(e.cohortId),currencyId:e.currencyId,delta:e.netWage}];return e.controllerStateId!==null&&e.collectedTax>0&&t.push({actor:Hn(e.controllerStateId),currencyId:e.currencyId,delta:e.collectedTax}),t}function Kn(e,t,n,r){if(!Number.isInteger(n)||n<0)throw Error(`Phase-5 wage settlement transition tick must be a non-negative integer, got ${String(n)}`);let a=e.lastWageSettlementTransitionTick??-1;if(!Number.isInteger(a)||a<-1)throw Error(`WorldState.lastWageSettlementTransitionTick must be an integer >= -1, got ${String(a)}`);if(a>=n)throw Error(`Phase-5 wage settlement transition for tick ${n} cannot persist after tick ${a}; each canonical tick may persist wages once`);let o=e.simulationConfig.numeric.moneyEpsilon??1e-9;if(!i(o)||o<=0)throw Error(`SimulationConfig.numeric.moneyEpsilon must be finite and > 0, got ${String(o)}`);let s=Nn(e,r,n),c=new Map;for(let e of s){if(e.tick!==n)throw Error(`LaborAllocation ${e.allocationId} is for tick ${e.tick}, expected authoritative Phase-5 tick ${n}`);if(c.has(e.allocationId))throw Error(`Duplicate canonical LaborAllocation ${e.allocationId} at Phase-5 persistence`);Ln(`LaborAllocation ${e.allocationId} grossWageObligation`,e.grossWageObligation),c.set(e.allocationId,e)}let l=new Set;for(let e of t){if(e.tick!==n)throw Error(`WageSettlement ${e.settlementId} is for tick ${e.tick}, expected ${n}`);if(l.has(e.allocationId))throw Error(`Duplicate WageSettlement for LaborAllocation ${e.allocationId}`);let t=c.get(e.allocationId);if(!t)throw Error(`WageSettlement ${e.settlementId} has no canonical current-tick LaborAllocation ${e.allocationId}`);if(e.unitId!==t.unitId||e.cohortId!==t.cohortId||e.regionId!==t.regionId)throw Error(`WageSettlement ${e.settlementId} identity does not match canonical LaborAllocation ${t.allocationId}`);if(Math.abs(e.grossWage-t.grossWageObligation)>o)throw Error(`WageSettlement ${e.settlementId} gross wage does not match canonical LaborAllocation ${t.allocationId}`);l.add(e.allocationId)}for(let e of c.values())if(e.grossWageObligation>0&&!l.has(e.allocationId))throw Error(`Phase-5 wage settlement batch is missing canonical LaborAllocation ${e.allocationId} with gross wage obligation ${e.grossWageObligation}`);return{...lt(e,t.flatMap(e=>Gn(e)),`Phase-5 wage settlement`),lastWageSettlementTransitionTick:n}}function qn(e){return(t,n,r)=>{if(n.phase!==5)return n;let i=Wn({tick:n.tick,world:t,laborDemandPlans:n.laborDemandPlans??[],laborAllocations:n.laborAllocations??[],effectiveJurisdictionByRegion:n.effectiveJurisdictionByRegion,taxPolicy:e.taxPolicy}),a=[];for(let e of i)a.push(e.wagePaymentTransaction),e.wageTaxWithheldTransaction&&a.push(e.wageTaxWithheldTransaction);return{...n,wageSettlements:i,transactions:[...n.transactions,...a]}}}function Jn(e,t){if(!i(t))throw Error(`${e} must be finite, got ${String(t)}`);return t}function V(e,t){if(Jn(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function Yn(e,t){if(Jn(e,t),t<=0)throw Error(`${e} must be > 0, got ${String(t)}`);return t}function Xn(e){let t={};for(let[n,r]of s(e,([e])=>String(e)))t[n]=r;return t}function Zn(e,t){let n=s([...e.regions.values()].filter(e=>e.seed.key===t.seed.regionKey),e=>String(e.regionId));if(n.length!==1)throw Error(`ProductionUnit ${String(t.productionUnitId)} region ${t.seed.regionKey} must resolve exactly once, got ${n.length}`);return n[0]}function Qn(e){let t=new Map;for(let[n,r]of s([...e.resourceDeposits.entries()],([e])=>e))t.set(n,V(`Region ${String(e.regionId)} resource ${n}`,r));return t}function $n(e,t,n,r){if(e.tick!==r)throw Error(`ProductionPlan ${e.planId} is for tick ${e.tick}, expected ${r}`);if(e.unitId!==t.productionUnitId)throw Error(`ProductionPlan ${e.planId} unit provenance mismatch`);if(e.recipeId!==t.seed.recipeId||e.recipeId!==n.id)throw Error(`ProductionPlan ${e.planId} recipe provenance mismatch`);V(`ProductionPlan ${e.planId} plannedBatches`,e.plannedBatches),V(`ProductionPlan ${e.planId} effectiveCapacityBatches`,e.effectiveCapacityBatches)}function er(e,t,n,r,i){if(e.tick!==t)throw Error(`LaborAllocation ${e.allocationId} is for tick ${e.tick}, expected ${t}`);if(e.unitId!==n.unitId)throw Error(`LaborAllocation ${e.allocationId} unit provenance mismatch`);if(e.regionId!==r.regionId)throw Error(`LaborAllocation ${e.allocationId} region provenance mismatch`);if(e.laborCategory!==i.laborCategory)throw Error(`LaborAllocation ${e.allocationId} labor-category provenance mismatch`);return V(`LaborAllocation ${e.allocationId} workerEquivalents`,e.workerEquivalents)}function tr(e,t){let n=s(Object.entries(t.inputsPerBatch),([e])=>String(e));if(n.length===0)return null;let r=1/0;for(let[i,a]of n){Yn(`Recipe ${t.id} inputsPerBatch[${String(i)}]`,a);let n=V(`ProductionUnit ${String(e.productionUnitId)} INPUT ${String(i)}`,e.inputInventory.get(i)??0);r=Math.min(r,n/a)}return V(`ProductionUnit ${String(e.productionUnitId)} input bound`,r)}function nr(e){let t=e.filter(e=>e!==null);return t.length===0?0:Math.max(0,Math.min(...t))}function rr(e){let{world:t,tick:n}=e;if(!Number.isInteger(n)||n<0)throw Error(`Phase-5 production tick must be a non-negative integer, got ${String(n)}`);let r=Yn(`SimulationConfig.numeric.quantityEpsilon`,t.simulationConfig.numeric.quantityEpsilon??xe().numeric.quantityEpsilon),i=new Map,a=new Set;for(let t of e.productionPlans){if(a.has(t.planId))throw Error(`Duplicate ProductionPlan id ${t.planId}`);if(i.has(t.unitId))throw Error(`Duplicate ProductionPlan for unit ${String(t.unitId)}`);a.add(t.planId),i.set(t.unitId,t)}let o=new Set,c=new Map;for(let t of e.laborAllocations){if(o.has(t.allocationId))throw Error(`Duplicate LaborAllocation id ${t.allocationId}`);if(o.add(t.allocationId),!i.has(t.unitId))throw Error(`LaborAllocation ${t.allocationId} references unit without current ProductionPlan`);let e=c.get(t.unitId)??[];e.push(t),c.set(t.unitId,e)}let l=new Map,u=[];for(let i of s(e.productionPlans,e=>String(e.unitId))){let e=t.productionUnits.get(i.unitId);if(!e)throw Error(`ProductionPlan ${i.planId} references unknown ProductionUnit ${String(i.unitId)}`);let a=t.definitionRegistry.recipes[e.seed.recipeId];if(!a)throw Error(`ProductionUnit ${String(e.productionUnitId)} references missing recipe ${e.seed.recipeId}`);let o=Zn(t,e);$n(i,e,a,n);let d=s(c.get(e.productionUnitId)??[],e=>e.allocationId),f=0;for(let e of d)f+=er(e,n,i,o,a);V(`ProductionUnit ${String(e.productionUnitId)} allocated labor`,f);let p=a.outputGoodId,m=V(`ProductionUnit ${String(e.productionUnitId)} OUTPUT ${String(p)}`,e.outputInventory.get(p)??0);if(e.status!==`ACTIVE`){if(f>r)throw Error(`Non-ACTIVE ProductionUnit ${String(e.productionUnitId)} received positive Phase-3 labor allocation`);u.push({tick:n,productionPlanId:i.planId,unitId:e.productionUnitId,regionId:o.regionId,recipeId:a.id,plannedBatches:i.plannedBatches,inputBoundBatches:0,laborBoundBatches:0,capitalBoundBatches:0,resourceBoundBatches:a.extractionResourceId===void 0?null:0,realizedBatches:0,inputConsumedByGood:Xn([]),outputGoodId:p,outputProducedQuantity:0,postProductionOutputQuantity:m,allocatedWorkerEquivalents:f});continue}let h=tr(e,a),g=V(`Recipe ${a.id} laborPerBatch`,a.laborPerBatch),_=g===0?null:V(`ProductionUnit ${String(e.productionUnitId)} labor bound`,f/Math.max(g,r)),v=V(`ProductionPlan ${i.planId} effectiveCapacityBatches`,i.effectiveCapacityBatches),y=null,b,x;if(a.extractionResourceId!==void 0){b=a.extractionResourceId,x=Yn(`Recipe ${a.id} extractedResourcePerBatch`,a.extractedResourcePerBatch??NaN);let e=l.get(o.regionId);e||(e=new Map(Qn(o)),l.set(o.regionId,e)),y=V(`Region ${String(o.regionId)} resource ${b}`,e.get(b)??0)/x}else if(a.extractedResourcePerBatch!==void 0)throw Error(`Recipe ${a.id} has extractedResourcePerBatch without extractionResourceId`);let S=nr([V(`ProductionPlan ${i.planId} plannedBatches`,i.plannedBatches),h,_,v,y]),C=[];for(let[t,n]of s(Object.entries(a.inputsPerBatch),([e])=>String(e))){let i=V(`ProductionUnit ${String(e.productionUnitId)} consumed ${String(t)}`,Yn(`Recipe ${a.id} inputsPerBatch[${String(t)}]`,n)*S);if(i>V(`ProductionUnit ${String(e.productionUnitId)} INPUT ${String(t)}`,e.inputInventory.get(t)??0)+r)throw Error(`ProductionUnit ${String(e.productionUnitId)} input consumption exceeds live stock for ${String(t)}`);C.push([t,i])}let w;if(b!==void 0&&x!==void 0){let t=x*S,n=l.get(o.regionId),i=n.get(b)??0;if(t>i+r)throw Error(`ProductionUnit ${String(e.productionUnitId)} resource consumption exceeds remaining deposit ${b}`);n.set(b,Math.max(0,i-t)),w={resourceId:b,quantity:t}}let T=V(`ProductionUnit ${String(e.productionUnitId)} output produced`,Yn(`Recipe ${a.id} outputPerBatch`,a.outputPerBatch)*S);u.push({tick:n,productionPlanId:i.planId,unitId:e.productionUnitId,regionId:o.regionId,recipeId:a.id,plannedBatches:i.plannedBatches,inputBoundBatches:h,laborBoundBatches:_,capitalBoundBatches:v,resourceBoundBatches:y,realizedBatches:S,inputConsumedByGood:Xn(C),outputGoodId:p,outputProducedQuantity:T,postProductionOutputQuantity:m+T,allocatedWorkerEquivalents:f,...w===void 0?{}:{resourceConsumption:w}})}return{executions:u}}function ir(e,t,n,r){let i=V(`ProductionExecution.realizedBatches`,e.realizedBatches);if(i>V(`ProductionExecution.plannedBatches`,e.plannedBatches)+r)throw Error(`ProductionExecution realized batches exceed planned batches for ${String(e.unitId)}`);let a=[[`input`,e.inputBoundBatches],[`labor`,e.laborBoundBatches],[`capital`,e.capitalBoundBatches],[`resource`,e.resourceBoundBatches]];for(let[t,n]of a)if(n!==null&&i>V(`ProductionExecution ${t} bound`,n)+r)throw Error(`ProductionExecution realized batches exceed ${t} bound for ${String(e.unitId)}`);if(t.status!==`ACTIVE`&&i>r)throw Error(`Non-ACTIVE ProductionUnit ${String(e.unitId)} cannot realize production`);if(e.outputGoodId!==n.outputGoodId)throw Error(`ProductionExecution output good provenance mismatch for ${String(e.unitId)}`);let o=Yn(`Recipe ${n.id} outputPerBatch`,n.outputPerBatch)*i,c=V(`ProductionExecution.outputProducedQuantity`,e.outputProducedQuantity);if(Math.abs(c-o)>r)throw Error(`ProductionExecution output quantity does not equal recipe output × realized batches`);let l=s(Object.keys(e.inputConsumedByGood),String),u=s(Object.keys(n.inputsPerBatch),String);if(t.status===`ACTIVE`){if(l.length!==u.length||l.some((e,t)=>e!==u[t]))throw Error(`ProductionExecution input-good set does not match recipe ${n.id}`);for(let t of u){let a=t,o=Yn(`Recipe ${n.id} inputsPerBatch[${t}]`,n.inputsPerBatch[a]??NaN),s=V(`ProductionExecution consumed ${t}`,e.inputConsumedByGood[a]??NaN),c=o*i;if(Math.abs(s-c)>r)throw Error(`ProductionExecution input quantity for ${t} does not equal recipe input × realized batches`)}}else if(l.length!==0)throw Error(`Non-ACTIVE ProductionUnit ${String(e.unitId)} cannot consume production inputs`);if(n.extractionResourceId===void 0){if(e.resourceConsumption!==void 0)throw Error(`Non-extraction recipe ${n.id} cannot consume a finite resource deposit`)}else{let a=Yn(`Recipe ${n.id} extractedResourcePerBatch`,n.extractedResourcePerBatch??NaN),o=e.resourceConsumption;if(t.status===`ACTIVE`){if(o===void 0||o.resourceId!==n.extractionResourceId)throw Error(`ProductionExecution extraction resource provenance mismatch for ${String(e.unitId)}`);let t=V(`ProductionExecution resource ${o.resourceId}`,o.quantity),s=a*i;if(Math.abs(t-s)>r)throw Error(`ProductionExecution resource quantity does not equal recipe extraction × realized batches`)}else if(o!==void 0)throw Error(`Non-ACTIVE ProductionUnit ${String(e.unitId)} cannot deplete a resource deposit`)}}function ar(e,t,n){let r=s([...e.productionUnits.values()].filter(e=>e.status===`ACTIVE`).map(e=>e.productionUnitId),String),i=new Set,a=new Set;for(let r of t){if(r.tick!==n)throw Error(`ProductionExecution for ${String(r.unitId)} is for tick ${r.tick}, expected ${n}`);if(a.has(r.unitId))throw Error(`Duplicate ProductionExecution for unit ${String(r.unitId)}`);a.add(r.unitId);let t=e.productionUnits.get(r.unitId);if(!t)throw Error(`ProductionExecution references unknown unit ${String(r.unitId)}`);let o=`production-plan:${n}:${String(r.unitId)}`;if(r.productionPlanId!==o)throw Error(`ProductionExecution plan provenance mismatch for ${String(r.unitId)}: expected ${o}`);t.status===`ACTIVE`&&i.add(r.unitId)}let o=r.filter(e=>!i.has(e));if(o.length>0)throw Error(`Phase-5 production execution coverage is incomplete for tick ${n}; missing ACTIVE units: ${o.map(String).join(`, `)}`)}function or(e,t,n,r,i){let a=rr({world:e,tick:n,productionPlans:r.productionPlans,laborAllocations:r.laborAllocations}).executions,o=new Map(a.map(e=>[e.unitId,e]));for(let e of s(t,e=>String(e.unitId))){let t=o.get(e.unitId);if(!t)throw Error(`ProductionExecution for ${String(e.unitId)} has no authoritative current-tick ProductionPlan`);if(e.productionPlanId!==t.productionPlanId)throw Error(`ProductionExecution plan identity for ${String(e.unitId)} does not match authoritative ProductionPlan`);let n=V(`ProductionExecution planned batches for ${String(e.unitId)}`,e.plannedBatches);if(Math.abs(n-t.plannedBatches)>i)throw Error(`ProductionExecution planned batches for ${String(e.unitId)} do not match authoritative ProductionPlan`);let r=V(`ProductionExecution capital bound for ${String(e.unitId)}`,e.capitalBoundBatches);if(Math.abs(r-t.capitalBoundBatches)>i)throw Error(`ProductionExecution capital bound for ${String(e.unitId)} does not match authoritative ProductionPlan`);if(t.laborBoundBatches===null){if(e.laborBoundBatches!==null)throw Error(`ProductionExecution labor bound for ${String(e.unitId)} does not match authoritative Phase-3 labor evidence`)}else{if(e.laborBoundBatches===null)throw Error(`ProductionExecution labor bound for ${String(e.unitId)} does not match authoritative Phase-3 labor evidence`);let n=V(`ProductionExecution labor bound for ${String(e.unitId)}`,e.laborBoundBatches);if(Math.abs(n-t.laborBoundBatches)>i)throw Error(`ProductionExecution labor bound for ${String(e.unitId)} does not match authoritative Phase-3 labor evidence`)}let a=V(`ProductionExecution allocated labor for ${String(e.unitId)}`,e.allocatedWorkerEquivalents);if(Math.abs(a-t.allocatedWorkerEquivalents)>i)throw Error(`ProductionExecution allocated labor for ${String(e.unitId)} does not match authoritative Phase-3 labor evidence`);let s=V(`ProductionExecution realized batches for ${String(e.unitId)}`,e.realizedBatches);if(Math.abs(s-t.realizedBatches)>i)throw Error(`ProductionExecution realized batches for ${String(e.unitId)} do not match authoritative Phase-5 recomputation`)}}function sr(e,t,n,r){if(!Number.isInteger(n)||n<0)throw Error(`Phase-5 production transition tick must be a non-negative integer, got ${String(n)}`);let i=e.lastProductionExecutionTransitionTick;if(!Number.isInteger(i)||i<-1)throw Error(`WorldState.lastProductionExecutionTransitionTick must be an integer >= -1, got ${String(i)}`);if(i>=n)throw Error(`Phase-5 production transition for tick ${n} cannot persist after tick ${i}; each canonical tick may persist Phase 5 once`);ar(e,t,n);let a=Yn(`SimulationConfig.numeric.quantityEpsilon`,e.simulationConfig.numeric.quantityEpsilon??xe().numeric.quantityEpsilon);or(e,t,n,r,a);let o=new Map(e.productionUnits),c=new Map(e.regions),l=new Set;for(let r of s(t,e=>String(e.unitId))){if(r.tick!==n)throw Error(`ProductionExecution for ${String(r.unitId)} is for tick ${r.tick}, expected ${n}`);if(l.has(r.unitId))throw Error(`Duplicate ProductionExecution for unit ${String(r.unitId)}`);l.add(r.unitId);let t=o.get(r.unitId);if(!t)throw Error(`ProductionExecution references unknown unit ${String(r.unitId)}`);let i=c.get(r.regionId);if(!i)throw Error(`ProductionExecution references unknown region ${String(r.regionId)}`);if(i.seed.key!==t.seed.regionKey)throw Error(`ProductionExecution region provenance mismatch for ${String(r.unitId)}`);if(t.seed.recipeId!==r.recipeId)throw Error(`ProductionExecution recipe provenance mismatch for ${String(r.unitId)}`);let u=e.definitionRegistry.recipes[r.recipeId];if(!u)throw Error(`ProductionExecution references missing recipe ${r.recipeId}`);ir(r,t,u,a);let d=new Map(t.inputInventory);for(let[e,n]of s(Object.entries(r.inputConsumedByGood),([e])=>String(e))){let r=V(`ProductionExecution consumed ${String(e)}`,n),i=V(`ProductionUnit ${String(t.productionUnitId)} INPUT ${String(e)}`,d.get(e)??0);if(r>i+a)throw Error(`ProductionExecution would overdraw INPUT ${String(e)} for ${String(t.productionUnitId)}`);d.set(e,Math.max(0,i-r))}let f=new Map(t.outputInventory),p=V(`ProductionUnit ${String(t.productionUnitId)} OUTPUT ${String(r.outputGoodId)}`,f.get(r.outputGoodId)??0)+V(`ProductionExecution outputProducedQuantity`,r.outputProducedQuantity),m=V(`ProductionExecution.postProductionOutputQuantity`,r.postProductionOutputQuantity);if(Math.abs(m-p)>a)throw Error(`ProductionExecution post-production OUTPUT does not match opening + produced quantity`);if(f.set(r.outputGoodId,p),o.set(r.unitId,{...t,inputInventory:d,outputInventory:f}),r.resourceConsumption!==void 0){let e=new Map(Qn(i)),t=V(`Region ${String(i.regionId)} resource ${r.resourceConsumption.resourceId}`,e.get(r.resourceConsumption.resourceId)??0),n=V(`ProductionExecution resource ${r.resourceConsumption.resourceId}`,r.resourceConsumption.quantity);if(n>t+a)throw Error(`ProductionExecution would overdraw resource ${r.resourceConsumption.resourceId}`);e.set(r.resourceConsumption.resourceId,Math.max(0,t-n)),c.set(r.regionId,{...i,resourceDeposits:e})}}return{...e,productionUnits:o,regions:c,lastProductionExecutionTransitionTick:n}}function cr(e,t){let n=xe(),r=V(`ProductionConfig.outputCoverageTicks`,e.simulationConfig.production.outputCoverageTicks??n.production.outputCoverageTicks),i=[];for(let n of s(t,e=>String(e.unitId))){let t=e.productionUnits.get(n.unitId);if(!t)throw Error(`ProductionExecution references unknown unit ${String(n.unitId)}`);if(t.status!==`ACTIVE`&&t.status!==`CLOSING`)continue;if(!e.regions.get(n.regionId))throw Error(`ProductionExecution references unknown region ${String(n.regionId)}`);let a=V(`ProductionUnit ${String(t.productionUnitId)} post-production OUTPUT`,t.outputInventory.get(n.outputGoodId)??0),o=t.status===`CLOSING`?0:V(`ProductionUnit ${String(t.productionUnitId)} target output reserve`,t.signals.outputSalesEma*r),s={id:Ee(`mi:output:${n.tick}:${String(n.unitId)}`),actor:{type:`PRODUCTION_UNIT`,productionUnitId:n.unitId},regionId:n.regionId,goodId:n.outputGoodId,side:`SELL`,purpose:`INVENTORY_REBALANCE`,desiredQuantity:Math.max(0,a-o),minimumReserveQuantity:o,sourcePlanId:n.productionPlanId,inventoryBucket:`OUTPUT`};De(s),i.push(s)}return i}function lr(){return(e,t)=>{if(t.phase!==5)return t;let n=t.productionPlans??[],r=t.laborAllocations??[],{executions:i}=rr({world:e,tick:t.tick,productionPlans:n,laborAllocations:r}),a=cr(sr(e,i,t.tick,{productionPlans:n,laborAllocations:r}),i);return{...t,productionExecutions:i,productionOutputIntents:a,productionMarketIntents:[...t.productionMarketIntents??[],...a]}}}function ur(e,t,n=1e-8){return t<=n?0:e/t}function dr(e,t,n=1e-8){return t<=n?0:e/t}var fr=class{marketId;regionId;goodId;pass;quantityEpsilon;desiredDemandQuantity=0;effectiveDemandQuantity=0;offeredQuantity=0;clearedQuantity=0;sellerNetPrice=0;householdGrossPrice=0;unmetDemandQuantity=0;unsoldOfferQuantity=0;consumptionTaxCollected=0;constructor(e,t,n,r,i=1e-9){this.marketId=e,this.regionId=t,this.goodId=n,this.pass=r,this.quantityEpsilon=i}setClearingQuantities(e,t,n,r){a(e,`desiredDemandQuantity`),a(t,`effectiveDemandQuantity`),a(n,`offeredQuantity`),a(r,`clearedQuantity`),this.desiredDemandQuantity=e,this.effectiveDemandQuantity=t,this.offeredQuantity=n,this.clearedQuantity=r,this.unmetDemandQuantity=Math.max(0,this.effectiveDemandQuantity-this.clearedQuantity),this.unsoldOfferQuantity=Math.max(0,this.offeredQuantity-this.clearedQuantity)}setPrices(e,t){a(e,`sellerNetPrice`),a(t,`householdGrossPrice`),this.sellerNetPrice=e,this.householdGrossPrice=t}addConsumptionTax(e){a(e,`taxAmount`),this.consumptionTaxCollected+=e}build(){let e=ur(this.unmetDemandQuantity,this.effectiveDemandQuantity,this.quantityEpsilon),t=dr(this.unsoldOfferQuantity,this.offeredQuantity,this.quantityEpsilon);return{marketId:this.marketId,regionId:this.regionId,goodId:this.goodId,pass:this.pass,desiredDemandQuantity:this.desiredDemandQuantity,effectiveDemandQuantity:this.effectiveDemandQuantity,offeredQuantity:this.offeredQuantity,clearedQuantity:this.clearedQuantity,sellerNetPrice:this.sellerNetPrice,householdGrossPrice:this.householdGrossPrice,unmetDemandQuantity:this.unmetDemandQuantity,unsoldOfferQuantity:this.unsoldOfferQuantity,shortageRate:e,surplusRate:t,consumptionTaxCollected:this.consumptionTaxCollected}}};function pr(e){if(e===0n)return 0;let t=Math.max(0,e.toString(2).length-53);return Number(e>>BigInt(t))*2**(t-1074)}var mr=(e,t,n)=>{if(t===null)return{assessedTaxRate:0,collectionEfficiency:0};let r=e.getConsumptionTaxRate(t,n),i=e.getCollectionEfficiency(t);if(!Number.isFinite(r)||r<0||r>1)throw Error(`Phase-8 taxPolicy.getConsumptionTaxRate(${t}, ${n}) must be a finite number in [0, 1], got ${r}`);if(!Number.isFinite(i)||i<0||i>1)throw Error(`Phase-8 taxPolicy.getCollectionEfficiency(${t}) must be a finite number in [0, 1], got ${i}`);return{assessedTaxRate:r,collectionEfficiency:i}},hr=e=>{let n=e?.collectTelemetry!==!1,r=e?.getFixtureIntents,i=e?.getFixtureMarketIds,a=e?.taxPolicy,o=e?.enforceLiveWalletBudgets===!0;if(r!==void 0&&a===void 0)throw Error(`createPhase8Handler: getFixtureIntents requires an explicit taxPolicy. M3 local-market fixtures must inject an immutable tax-policy provider with explicit finite rate and collectionEfficiency values (Handoff/04 section 2, REQ-MARKET-004).`);return(e,c,l)=>{if(c.phase!==8||!r||!a)return c;let u=r(e,c),d=i?.(e),f=e.simulationConfig.numeric.quantityEpsilon??1e-9,p=new Map;if(o){let n=new Set;for(let r of u){if(r.side!==`BUY`)continue;if(n.has(r.id))throw Error(`M5 Phase-8 duplicate BUY intent ${r.id}`);if(n.add(r.id),r.maxSpend===void 0||!Number.isFinite(r.maxSpend)||r.maxSpend<0)throw Error(`M5 Phase-8 BUY intent ${r.id} requires finite nonnegative maxSpend`);let i=e.regions.get(r.regionId);if(i===void 0)throw Error(`M5 Phase-8 BUY intent ${r.id} references missing Region ${r.regionId}`);let a=i.settlementCurrencyId,o=JSON.stringify([t(r.actor),a]);if(!p.has(o)){let t=ct(e,r.actor).get(a)??0;if(!Number.isFinite(t)||t<0)throw Error(`M5 Phase-8 BUY wallet ${o} must have finite nonnegative funds`);p.set(o,m(t))}}}let h=new Map;for(let t of u){let n=e.regions.get(t.regionId);if(n===void 0)throw Error(`Phase-8 intent ${t.id} references missing Region ${t.regionId}`);let r=d?.get(t.regionId),i;if(r!==void 0){let a=e.markets.get(r);if(a===void 0)throw Error(`Phase-8 fixture maps Region ${t.regionId} to missing LocalMarket ${r}`);if(a.seed.regionKey!==n.seed.key)throw Error(`Phase-8 LocalMarket ${r} does not belong to Region ${t.regionId}`);i=r}else{let r=s(Array.from(e.markets.values()).filter(e=>e.seed.regionKey===n.seed.key),e=>e.marketId);if(r.length!==1)throw Error(`Phase-8 Region ${t.regionId} must resolve to exactly one live LocalMarket; found ${r.length}`);i=r[0].marketId}let a=`${t.regionId}|${i}|${t.goodId}|MAIN`;h.has(a)||h.set(a,{buyers:[],sellers:[],marketId:i,regionId:t.regionId,goodId:t.goodId});let o=h.get(a);t.side===`BUY`?o.buyers.push(t):o.sellers.push(t)}let g=[],_=[],v=new Map(c.marketClearingAggregates),y={value:0},b=e,x=e=>`${t(e.actor)}|${e.inventoryBucket??`GENERAL`}|${e.goodId}`,C=s(u.filter(e=>e.side===`SELL`),e=>`${t(e.actor)}|${e.id}`),T=new Map;for(let e of C){let t=x(e);T.set(t,Math.max(T.get(t)??0,e.minimumReserveQuantity??0))}let E=new Set;for(let e of h.values())if(e.buyers.length!==0&&e.sellers.length!==0)for(let t of e.sellers)E.add(t.id);let D=new Map,O=new Map;for(let t of C){if(!E.has(t.id))continue;let n=t.inventoryBucket??`GENERAL`,r=Ze(e,t.actor,n,`seller`).get(t.goodId)??0,i=x(t),a=D.get(i)??0,o=S(t,r,T.get(i)??0,a);D.set(i,a+o),O.set(t.id,o)}for(let[,r]of s(h.entries(),([e])=>e)){if(r.buyers.length===0||r.sellers.length===0)continue;let i=e.markets.get(r.marketId);if(i===void 0)throw Error(`Phase-8 LocalMarket ${r.marketId} disappeared before clearing`);let l=c.marketPrices.get(I(r.marketId,r.goodId)),u=i.priceByGood.get(r.goodId),d=l??u;if(d===void 0||!Number.isFinite(d)||d<=0)throw Error(`Phase-8 requires a finite positive canonical price for ${r.marketId}/${r.goodId}`);let h=e.regions.get(r.regionId);if(h===void 0)throw Error(`Phase-8 Region ${r.regionId} disappeared before clearing`);if(i.seed.regionKey!==h.seed.key)throw Error(`Phase-8 LocalMarket ${r.marketId} does not belong to Region ${r.regionId}`);let x=h.settlementCurrencyId;if(!e.currencies.has(x))throw Error(`Phase-8 Region ${r.regionId} settlement currency ${x} is missing from WorldState`);let S=h.controllerStateId,{assessedTaxRate:C,collectionEfficiency:T}=mr(a,S,r.goodId),E=e=>S!==null&&e.side===`BUY`&&e.actor.type===`STATE`&&e.actor.stateId===S&&e.purpose===`PUBLIC_PROCUREMENT`?{destinationStateId:S,assessedTaxRate:0,collectionEfficiency:0}:{destinationStateId:S,assessedTaxRate:C,collectionEfficiency:T},D=(e,t)=>{let n=E(e);return t*(1+n.assessedTaxRate*n.collectionEfficiency)},k=d*(1+C*T),A=s(r.sellers,e=>`${t(e.actor)}|${e.id}`),j=s(r.buyers,e=>`${t(e.actor)}|${e.id}`),M=new Map,N=o?j.map(e=>{let n=JSON.stringify([t(e.actor),x]),r=M.get(n)??p.get(n);if(r===void 0)throw Error(`M5 Phase-8 missing live BUY wallet ${n}`);let i=e.desiredQuantity*D(e,d);if(!Number.isFinite(i)||i<0)throw Error(`M5 Phase-8 BUY intent ${e.id} has invalid gross demand`);let a=ct(b,e.actor).get(x)??0,o=Math.min(pr(r),a,e.maxSpend,i);return M.set(n,r-m(o)),{...e,maxSpend:o}}):j,P=w({marketId:r.marketId,regionId:r.regionId,goodId:r.goodId,pass:`MAIN`,marketCurrencyId:x,buyerIntents:N,sellerIntents:A,computeEffectiveDemand:(e,t)=>{if(e.side!==`BUY`)return 0;let n=e.maxSpend===void 0?e.desiredQuantity:e.maxSpend/t;return Math.min(e.desiredQuantity,Math.max(0,n))},computeSellableQuantity:e=>{if(e.side!==`SELL`)return 0;let t=O.get(e.id);if(t===void 0)throw Error(`Phase-8 SELL intent ${e.id} has no sellable-stock evidence`);return t},computeGrossUnitPrice:(e,t)=>D(e,t),getTaxationInfo:e=>E(e),acceptLiveAllocation:o?e=>{let t=ct(b,e.buyer).get(x)??0;if(e.quantity*e.buyerGrossUnitPrice>t)return!1;try{return b=ut(b,c,e),!0}catch(e){if(e instanceof Ke&&/(goods|money) (transfer lost to binary64 rounding|endpoint rounded away from requested posting)/.test(e.message))return!1;throw e}}:void 0},new Map,d,f,y);if(_.push(...P),o){let e=new Map;for(let n of P){let r=JSON.stringify([t(n.buyer),x]),i=n.quantity*n.buyerGrossUnitPrice;e.set(r,(e.get(r)??0n)+m(i))}for(let[t,n]of e){let e=p.get(t);if(e===void 0||n<0n||n>e)throw Error(`M5 Phase-8 buyer wallet ${t} overcommitted by clearing`);p.set(t,e-n)}}let F=A.reduce((e,t)=>e+(O.get(t.id)??0),0),L=0;for(let e of N){let t=D(e,d),n=e.maxSpend??e.desiredQuantity*t;L+=Math.min(e.desiredQuantity,n/t)}let ee=P.reduce((e,t)=>e+t.quantity,0);if(v.set(I(r.marketId,r.goodId),{effectiveDemandQuantity:L,offeredQuantity:F,clearedQuantity:ee}),!n)continue;let te=new fr(r.marketId,r.regionId,r.goodId,`MAIN`,f),ne=j.reduce((e,t)=>e+t.desiredQuantity,0),R=P.reduce((e,t)=>e+t.consumptionTaxAmount,0);te.setClearingQuantities(ne,L,F,ee),te.setPrices(d,k),te.addConsumptionTax(R),g.push(te.build())}return{...c,marketTelemetry:[...c.marketTelemetry,...g],marketAllocations:[...c.marketAllocations,..._],marketClearingAggregates:v}}};hr({collectTelemetry:!1});function gr(e,t){if(!i(t))throw Error(`${e} must be finite, got ${String(t)}`);return t}function H(e,t){if(gr(e,t),t<0)throw Error(`${e} must be >= 0, got ${String(t)}`);return t}function _r(e,t){if(gr(e,t),t<=0)throw Error(`${e} must be > 0, got ${String(t)}`);return t}function vr(e,t){if(gr(e,t),t<0||t>1)throw Error(`${e} must be in [0, 1], got ${String(t)}`);return t}function yr(e){let t=xe();return{quantityEpsilon:_r(`NumericConfig.quantityEpsilon`,e.simulationConfig.numeric.quantityEpsilon??t.numeric.quantityEpsilon??NaN),moneyEpsilon:_r(`NumericConfig.moneyEpsilon`,e.simulationConfig.numeric.moneyEpsilon??t.numeric.moneyEpsilon??NaN)}}function br(e){let t={};for(let[n,r]of s([...e.entries()],([e])=>String(e)))t[n]=r;return t}function xr(e,t,n){e.set(t,(e.get(t)??0)+n)}function Sr(e){let t=e.definitionRegistry.needCategories;if(t===void 0)throw Error(`DefinitionRegistry.needCategories is required for Phase-9 household consumption`);if(Object.keys(t).length!==on.length)throw Error(`DefinitionRegistry.needCategories must contain exactly ${on.join(`, `)}`);return[...on.map(n=>{let r=t[n];if(r===void 0||r.id!==n)throw Error(`DefinitionRegistry.needCategories is missing canonical category ${n}`);if(H(`NeedCategory ${n} perCapitaTarget`,r.perCapitaTarget),gr(`NeedCategory ${n} priority`,r.priority),H(`NeedCategory ${n} inventoryCarryoverTicks`,r.inventoryCarryoverTicks),r.substitutionGoods.length===0)throw Error(`NeedCategory ${n} must declare at least one substitution good`);let i=new Set;return{definition:r,candidates:s(r.substitutionGoods,e=>String(e.goodId)).map(t=>{if(i.has(t.goodId))throw Error(`NeedCategory ${n} declares duplicate substitution good ${String(t.goodId)}`);i.add(t.goodId);let r=e.definitionRegistry.goods[t.goodId];if(r===void 0)throw Error(`NeedCategory ${n} references unknown good ${String(t.goodId)}`);return{goodId:t.goodId,qualityFactor:_r(`NeedCategory ${n} ${String(t.goodId)} qualityFactor`,t.qualityFactor),spoilageRatePerTick:vr(`GoodDefinition ${String(t.goodId)} spoilageRatePerTick`,r.spoilageRatePerTick)}})}})].sort((e,t)=>t.definition.priority-e.definition.priority||e.definition.id.localeCompare(t.definition.id))}function Cr(e,t){let n=s([...e.regions.values()].filter(e=>e.seed.key===t.seed.regionKey),e=>String(e.regionId));if(n.length!==1)throw Error(`Cohort ${String(t.cohortId)} regionKey ${t.seed.regionKey} must resolve exactly once, got ${n.length}`);return n[0].regionId}function wr(e,t){let n=new Map;for(let[t,r]of s([...e.householdInventory.entries()],([e])=>String(e)))n.set(t,H(`Cohort ${String(e.cohortId)} householdInventory ${String(t)}`,r));for(let r of s(t,e=>String(e.id))){if(r.pass!==`MAIN`)continue;let t=H(`MarketAllocation ${String(r.id)} quantity`,r.quantity);if(r.seller.type===`COHORT`&&r.seller.cohortId===e.cohortId&&t>0)throw Error(`MarketAllocation ${String(r.id)} attempts household resale from Cohort ${String(e.cohortId)}; REQ-POPULATION-003 forbids a household resale loop`);if(r.buyer.type===`COHORT`&&r.buyer.cohortId===e.cohortId&&t!==0){if(r.buyerInventoryBucket!==`GENERAL`)throw Error(`MarketAllocation ${String(r.id)} buyer Cohort ${String(e.cohortId)} must settle to GENERAL/householdInventory`);xr(n,r.goodId,t)}}return n}function Tr(e){let{cohort:t,tick:n,controls:r}=e,i=Cr(e.world,t),a=e.world.regions.get(i);if(a===void 0)throw Error(`Resolved Region ${String(i)} is missing from WorldState`);let o=e.laborSupplyPlans.filter(e=>e.cohortId===t.cohortId),c=s(e.laborAllocations.filter(e=>e.cohortId===t.cohortId),e=>e.allocationId);if(t.seed.ageBand!==`WORKING`){let n=e.wageSettlements.filter(e=>e.cohortId===t.cohortId),r=e.transactions.filter(e=>e.type===`WAGE_PAYMENT`&&e.destination?.type===`COHORT`&&e.destination.cohortId===t.cohortId);if(o.length!==0||c.length!==0||n.length!==0||r.length!==0)throw Error(`Non-WORKING Cohort ${String(t.cohortId)} must not have LaborSupplyPlan, LaborAllocation, WageSettlement, or WAGE_PAYMENT evidence`);return{cohortId:t.cohortId,availableWorkerEquivalents:0,employedWorkerEquivalents:0,employmentRate:0,grossWageIncome:0,netWageReceipt:0,wageTaxWithheld:0}}if(o.length!==1)throw Error(`Cohort ${String(t.cohortId)} must have exactly one current LaborSupplyPlan, got ${o.length}`);let l=o[0],u=`labor-supply:${n}:${String(t.cohortId)}`;if(l.planId!==u)throw Error(`LaborSupplyPlan ${l.planId} is not the canonical current plan ${u}`);if(l.regionId!==i)throw Error(`LaborSupplyPlan ${l.planId} region does not match Cohort ${String(t.cohortId)}`);if(l.laborCategory!==t.seed.laborCategory)throw Error(`LaborSupplyPlan ${l.planId} labor category does not match Cohort ${String(t.cohortId)}`);let d=H(`LaborSupplyPlan ${l.planId} availableWorkerEquivalents`,l.availableWorkerEquivalents),f=new Set,p=0,m=0;for(let e of c){if(f.has(e.allocationId))throw Error(`Duplicate LaborAllocation ${e.allocationId} for Cohort ${String(t.cohortId)}`);if(f.add(e.allocationId),e.tick!==n||e.regionId!==i)throw Error(`LaborAllocation ${e.allocationId} tick/region provenance mismatch`);if(e.laborCategory!==l.laborCategory)throw Error(`LaborAllocation ${e.allocationId} labor category does not match LaborSupplyPlan ${l.planId}`);p+=H(`LaborAllocation ${e.allocationId} workerEquivalents`,e.workerEquivalents),m+=H(`LaborAllocation ${e.allocationId} grossWageObligation`,e.grossWageObligation)}if(p>d+r.quantityEpsilon)throw Error(`Cohort ${String(t.cohortId)} employed workers exceed available workers`);let h=s(e.wageSettlements.filter(e=>e.cohortId===t.cohortId),e=>e.allocationId),g=new Map;for(let e of h){if(e.tick!==n||e.regionId!==i)throw Error(`WageSettlement ${e.settlementId} tick/region provenance mismatch`);if(g.has(e.allocationId))throw Error(`Duplicate WageSettlement for allocation ${e.allocationId}`);g.set(e.allocationId,e)}if(g.size!==f.size)throw Error(`Cohort ${String(t.cohortId)} wage settlements do not match its Phase-3 allocations`);let _=0,v=0,y=0,b=0;for(let t of c){let n=g.get(t.allocationId);if(n===void 0)throw Error(`Missing WageSettlement for LaborAllocation ${t.allocationId}`);if(n.unitId!==t.unitId)throw Error(`WageSettlement ${n.settlementId} employer does not match Phase-3 allocation`);if(n.currencyId!==a.settlementCurrencyId)throw Error(`WageSettlement ${n.settlementId} currency does not match Region settlement currency`);let i=H(`WageSettlement ${n.settlementId} grossWage`,n.grossWage),o=H(`WageSettlement ${n.settlementId} netWage`,n.netWage),s=H(`WageSettlement ${n.settlementId} assessedTax`,n.assessedTax),c=H(`WageSettlement ${n.settlementId} collectedTax`,n.collectedTax);if(Math.abs(i-t.grossWageObligation)>r.moneyEpsilon)throw Error(`WageSettlement ${n.settlementId} gross wage does not match Phase-3 obligation`);if(Math.abs(i-(o+c))>r.moneyEpsilon)throw Error(`WageSettlement ${n.settlementId} violates gross = net + collected tax`);let l=e.transactions.filter(e=>e.transactionId===n.wagePaymentTransaction.transactionId);if(l.length!==1)throw Error(`WageSettlement ${n.settlementId} must have exactly one matching WAGE_PAYMENT transaction, got ${l.length}`);let u=n.wagePaymentTransaction;if(u.type!==`WAGE_PAYMENT`||u.tick!==n.tick||u.phase!==5||u.bundleId!==n.bundleId||u.source?.type!==`PRODUCTION_UNIT`||u.source.productionUnitId!==n.unitId||u.destination?.type!==`COHORT`||u.destination.cohortId!==n.cohortId||u.currencyId!==n.currencyId||u.sourceRegionId!==n.regionId||u.destinationRegionId!==n.regionId||u.reason!==n.allocationId)throw Error(`WageSettlement ${n.settlementId} canonical WAGE_PAYMENT provenance mismatch`);let d=l[0];if(d.type!==`WAGE_PAYMENT`||d.tick!==n.tick||d.phase!==5||d.bundleId!==n.bundleId||d.source?.type!==`PRODUCTION_UNIT`||d.source.productionUnitId!==n.unitId||d.destination?.type!==`COHORT`||d.destination.cohortId!==n.cohortId||d.currencyId!==n.currencyId||d.sourceRegionId!==n.regionId||d.destinationRegionId!==n.regionId||d.reason!==n.allocationId)throw Error(`WAGE_PAYMENT ${String(d.transactionId)} provenance mismatch`);let f=H(`canonical WAGE_PAYMENT ${String(u.transactionId)} moneyAmount`,u.moneyAmount??NaN),p=H(`canonical WAGE_PAYMENT ${String(u.transactionId)} grossMoneyAmount`,u.grossMoneyAmount),m=H(`canonical WAGE_PAYMENT ${String(u.transactionId)} assessedTaxAmount`,u.assessedTaxAmount),h=H(`canonical WAGE_PAYMENT ${String(u.transactionId)} taxAmount`,u.taxAmount??NaN),x=H(`canonical WAGE_PAYMENT ${String(u.transactionId)} amount`,u.amount);if(Math.abs(f-o)>r.moneyEpsilon||Math.abs(p-i)>r.moneyEpsilon||Math.abs(m-s)>r.moneyEpsilon||Math.abs(h-c)>r.moneyEpsilon||Math.abs(x-o)>r.moneyEpsilon)throw Error(`WageSettlement ${n.settlementId} canonical WAGE_PAYMENT does not match settlement evidence`);let S=H(`WAGE_PAYMENT ${String(d.transactionId)} moneyAmount`,d.moneyAmount??NaN),C=H(`WAGE_PAYMENT ${String(d.transactionId)} grossMoneyAmount`,d.grossMoneyAmount??NaN),w=H(`WAGE_PAYMENT ${String(d.transactionId)} assessedTaxAmount`,d.assessedTaxAmount??NaN),T=H(`WAGE_PAYMENT ${String(d.transactionId)} taxAmount`,d.taxAmount??NaN),E=H(`WAGE_PAYMENT ${String(d.transactionId)} amount`,d.amount);if(Math.abs(S-f)>r.moneyEpsilon||Math.abs(C-p)>r.moneyEpsilon||Math.abs(w-m)>r.moneyEpsilon||Math.abs(T-h)>r.moneyEpsilon||Math.abs(E-x)>r.moneyEpsilon)throw Error(`WAGE_PAYMENT ${String(d.transactionId)} does not match Phase-5 settlement evidence`);let D=e.transactions.filter(e=>e.type===`WAGE_TAX_WITHHELD`&&(e.bundleId===n.bundleId||e.originatingTransactionId===u.transactionId||e.reason===n.allocationId));if(c>0){if(n.controllerStateId===null)throw Error(`WageSettlement ${n.settlementId} collected tax without a controlling State`);let e=n.wageTaxWithheldTransaction;if(e===void 0)throw Error(`WageSettlement ${n.settlementId} with positive collected tax must include canonical WAGE_TAX_WITHHELD evidence`);if(D.length!==1)throw Error(`WageSettlement ${n.settlementId} must have exactly one actual WAGE_TAX_WITHHELD transaction attributable to its wage bundle/allocation, got ${D.length}`);let t=D[0];if(t.transactionId!==e.transactionId)throw Error(`WageSettlement ${n.settlementId} actual WAGE_TAX_WITHHELD transaction does not match canonical transaction id`);if(e.type!==`WAGE_TAX_WITHHELD`||e.tick!==n.tick||e.phase!==5||e.bundleId!==n.bundleId||e.originatingTransactionId!==u.transactionId||e.source?.type!==`PRODUCTION_UNIT`||e.source.productionUnitId!==n.unitId||e.destination?.type!==`STATE`||e.destination.stateId!==n.controllerStateId||e.currencyId!==n.currencyId||e.sourceRegionId!==n.regionId||e.destinationRegionId!==n.regionId||e.reason!==n.allocationId)throw Error(`WageSettlement ${n.settlementId} canonical WAGE_TAX_WITHHELD provenance mismatch`);if(t.type!==`WAGE_TAX_WITHHELD`||t.tick!==n.tick||t.phase!==5||t.bundleId!==n.bundleId||t.originatingTransactionId!==u.transactionId||t.source?.type!==`PRODUCTION_UNIT`||t.source.productionUnitId!==n.unitId||t.destination?.type!==`STATE`||t.destination.stateId!==n.controllerStateId||t.currencyId!==n.currencyId||t.sourceRegionId!==n.regionId||t.destinationRegionId!==n.regionId||t.reason!==n.allocationId)throw Error(`WAGE_TAX_WITHHELD ${String(t.transactionId)} provenance mismatch`);let a=H(`canonical WAGE_TAX_WITHHELD ${String(e.transactionId)} moneyAmount`,e.moneyAmount??NaN),o=H(`canonical WAGE_TAX_WITHHELD ${String(e.transactionId)} grossMoneyAmount`,e.grossMoneyAmount),l=H(`canonical WAGE_TAX_WITHHELD ${String(e.transactionId)} assessedTaxAmount`,e.assessedTaxAmount),d=H(`canonical WAGE_TAX_WITHHELD ${String(e.transactionId)} taxAmount`,e.taxAmount??NaN),f=H(`canonical WAGE_TAX_WITHHELD ${String(e.transactionId)} amount`,e.amount);if(Math.abs(a-c)>r.moneyEpsilon||Math.abs(o-i)>r.moneyEpsilon||Math.abs(l-s)>r.moneyEpsilon||Math.abs(d-c)>r.moneyEpsilon||Math.abs(f-c)>r.moneyEpsilon)throw Error(`WageSettlement ${n.settlementId} canonical WAGE_TAX_WITHHELD does not match settlement evidence`);let p=H(`WAGE_TAX_WITHHELD ${String(t.transactionId)} moneyAmount`,t.moneyAmount??NaN),m=H(`WAGE_TAX_WITHHELD ${String(t.transactionId)} grossMoneyAmount`,t.grossMoneyAmount??NaN),h=H(`WAGE_TAX_WITHHELD ${String(t.transactionId)} assessedTaxAmount`,t.assessedTaxAmount??NaN),g=H(`WAGE_TAX_WITHHELD ${String(t.transactionId)} taxAmount`,t.taxAmount??NaN),_=H(`WAGE_TAX_WITHHELD ${String(t.transactionId)} amount`,t.amount);if(Math.abs(p-a)>r.moneyEpsilon||Math.abs(m-o)>r.moneyEpsilon||Math.abs(h-l)>r.moneyEpsilon||Math.abs(g-d)>r.moneyEpsilon||Math.abs(_-f)>r.moneyEpsilon)throw Error(`WAGE_TAX_WITHHELD ${String(t.transactionId)} does not match Phase-5 settlement evidence`)}else{if(n.wageTaxWithheldTransaction!==void 0)throw Error(`WageSettlement ${n.settlementId} must not include WAGE_TAX_WITHHELD when collected tax is zero`);if(D.length!==0)throw Error(`WageSettlement ${n.settlementId} with zero collected tax must have zero actual WAGE_TAX_WITHHELD transactions attributable to its wage bundle/allocation`)}_+=i,v+=o,y+=c,b+=S}if(Math.abs(_-m)>r.moneyEpsilon)throw Error(`Cohort ${String(t.cohortId)} gross wage evidence does not reconcile to Phase-3 allocations`);if(Math.abs(b-v)>r.moneyEpsilon)throw Error(`Cohort ${String(t.cohortId)} net wage receipt does not reconcile to Phase-5 transaction evidence`);if(Math.abs(m-b-y)>r.moneyEpsilon)throw Error(`Cohort ${String(t.cohortId)} wage withholding does not reconcile to Phase-5 settlement evidence`);let x=d<=r.quantityEpsilon?0:Math.min(1,Math.max(0,p/d));return{cohortId:t.cohortId,availableWorkerEquivalents:d,employedWorkerEquivalents:p,employmentRate:x,grossWageIncome:m,netWageReceipt:b,wageTaxWithheld:m-b}}function Er(e){let t=H(`NeedCategory ${e.runtime.definition.id} required useful consumption`,e.population*e.runtime.definition.perCapitaTarget),n=e.runtime.candidates.reduce((t,n)=>t+H(`Cohort ${String(e.cohortId)} ${String(n.goodId)} working inventory`,e.workingInventory.get(n.goodId)??0)*n.qualityFactor,0),r=Math.min(t,n),i=n<=e.quantityEpsilon?0:r/n,a=new Map,o=0;for(let t of e.runtime.candidates){let n=H(`Cohort ${String(e.cohortId)} ${String(t.goodId)} working inventory`,e.workingInventory.get(t.goodId)??0),r=Math.min(n,Math.max(0,n*i));r>e.quantityEpsilon&&(a.set(t.goodId,r),e.workingInventory.set(t.goodId,Math.max(0,n-r)),o+=r*t.qualityFactor)}let s=Math.min(1,o/Math.max(t,e.quantityEpsilon));return vr(`NeedCategory ${e.runtime.definition.id} coverage`,s),{required:t,realized:o,coverage:s,consumed:a}}function Dr(e){let t=e.runtime.candidates.filter(t=>!e.claimedGoods.has(t.goodId));for(let n of t)e.claimedGoods.add(n.goodId);let n=H(`NeedCategory ${e.runtime.definition.id} max useful carryover`,e.required*e.runtime.definition.inventoryCarryoverTicks),r=t.reduce((t,n)=>t+(e.workingInventory.get(n.goodId)??0)*n.qualityFactor,0),i=Math.max(0,r-n);if(i<=e.quantityEpsilon)return new Map;let a=t.filter(e=>e.spoilageRatePerTick>0),o=a.reduce((t,n)=>t+(e.workingInventory.get(n.goodId)??0)*n.qualityFactor,0),s=Math.min(i,o);if(s<=e.quantityEpsilon||o<=e.quantityEpsilon)return new Map;let c=s/o,l=new Map;for(let t of a){let n=H(`Cohort ${String(e.cohortId)} ${String(t.goodId)} carryover inventory`,e.workingInventory.get(t.goodId)??0),r=Math.min(n,Math.max(0,n*c));r<=e.quantityEpsilon||(l.set(t.goodId,r),e.workingInventory.set(t.goodId,Math.max(0,n-r)))}return l}function Or(e){let t=[],n=[];for(let[r,i]of s([...e.quantities.entries()],([e])=>String(e))){if(i<=0)continue;let a=e.kind===`CONSUMPTION`?`HOUSEHOLD_CONSUMPTION`:`HOUSEHOLD_SPOILAGE`;t.push({tick:e.tick,phase:9,type:a,transactionId:Me(`tx:${e.tick}:9:${a.toLowerCase()}:${String(e.cohortId)}:${e.categoryId}:${String(r)}`),source:{type:`COHORT`,cohortId:e.cohortId},goodId:r,quantity:i,amount:i,reason:e.categoryId}),n.push({tick:e.tick,phase:9,type:`PHYSICAL_LOSS`,resourceType:`good`,resourceId:String(r),locationKey:e.cohortId,amount:i,cause:e.kind===`CONSUMPTION`?`consumption`:`spoilage`,reason:`${a}:${e.categoryId}`,causalPhase:9})}return{transactions:t,losses:n}}function kr(e){if(!Number.isInteger(e.tick)||e.tick<0)throw Error(`Phase-9 household consumption tick must be a non-negative integer, got ${String(e.tick)}`);let t=yr(e.world),n=Sr(e.world),r=[],i=[],a=[];for(let o of s([...e.world.cohorts.values()],e=>String(e.cohortId))){let s=H(`Cohort ${String(o.cohortId)} population`,o.seed.population);if(s===0)continue;let c=wr(o,e.marketAllocations),l=br(c),u=Tr({world:e.world,cohort:o,tick:e.tick,laborSupplyPlans:e.laborSupplyPlans,laborAllocations:e.laborAllocations,wageSettlements:e.wageSettlements,transactions:e.transactions,controls:t}),d=[];for(let e of n){let n=Er({cohortId:o.cohortId,runtime:e,population:s,workingInventory:c,quantityEpsilon:t.quantityEpsilon});d.push({runtime:e,...n,spoiled:new Map})}let f=new Set;for(let e of d)e.spoiled=Dr({cohortId:o.cohortId,runtime:e.runtime,required:e.required,workingInventory:c,claimedGoods:f,quantityEpsilon:t.quantityEpsilon});let p=new Map,m=new Map,h=[];for(let t of d){for(let[e,n]of t.consumed)xr(p,e,n);for(let[e,n]of t.spoiled)xr(m,e,n);h.push({categoryId:t.runtime.definition.id,requiredUsefulConsumption:t.required,realizedUsefulConsumption:t.realized,coverage:t.coverage,consumedByGood:br(t.consumed),spoiledByGood:br(t.spoiled)});let n=Or({tick:e.tick,cohortId:o.cohortId,categoryId:t.runtime.definition.id,kind:`CONSUMPTION`,quantities:t.consumed});i.push(...n.transactions),a.push(...n.losses);let r=Or({tick:e.tick,cohortId:o.cohortId,categoryId:t.runtime.definition.id,kind:`SPOILAGE`,quantities:t.spoiled});i.push(...r.transactions),a.push(...r.losses)}let g=new Map(h.map(e=>[e.categoryId,e.coverage])),_=g.get(`ESSENTIAL_FOOD`)??0,v=g.get(`BASIC_GOODS`)??0,y=Math.min(_,.5*_+.5*v);vr(`Cohort ${String(o.cohortId)} essentialCoverage`,y),r.push({tick:e.tick,cohortId:o.cohortId,postMarketInventoryByGood:l,endingInventoryByGood:br(c),categories:h,essentialCoverage:y,consumedByGood:br(p),spoiledByGood:br(m),economic:u})}return{executions:r,transactions:i,physicalLosses:a}}function Ar(e,t,n){let r=H(`Cohort ${String(t.cohortId)} population`,t.seed.population),i=new Map;for(let[e,n]of s([...t.householdInventory.entries()],([e])=>String(e)))i.set(e,H(`Cohort ${String(t.cohortId)} settled householdInventory ${String(e)}`,n));let a=[];for(let o of Sr(e)){let e=Er({cohortId:t.cohortId,runtime:o,population:r,workingInventory:i,quantityEpsilon:n});a.push({runtime:o,...e,spoiled:new Map})}let o=new Set;for(let e of a)e.spoiled=Dr({cohortId:t.cohortId,runtime:e.runtime,required:e.required,workingInventory:i,claimedGoods:o,quantityEpsilon:n});let c=new Map,l=new Map,u=[];for(let e of a){for(let[t,n]of e.consumed)xr(c,t,n);for(let[t,n]of e.spoiled)xr(l,t,n);u.push({categoryId:e.runtime.definition.id,requiredUsefulConsumption:e.required,realizedUsefulConsumption:e.realized,coverage:e.coverage,consumedByGood:br(e.consumed),spoiledByGood:br(e.spoiled)})}let d=new Map(u.map(e=>[e.categoryId,e.coverage])),f=d.get(`ESSENTIAL_FOOD`)??0,p=d.get(`BASIC_GOODS`)??0,m=Math.min(f,.5*f+.5*p);return vr(`Cohort ${String(t.cohortId)} essentialCoverage`,m),{categories:u,essentialCoverage:m,consumedByGood:br(c),spoiledByGood:br(l),endingInventoryByGood:br(i)}}function jr(e,t,n,r){let i=new Map(Object.entries(t)),a=new Map(Object.entries(n)),o=new Set([...i.keys(),...a.keys()]);for(let t of s([...o],String)){let n=H(`${e} ${String(t)}`,i.get(t)??0),o=H(`canonical ${e} ${String(t)}`,a.get(t)??0);if(Math.abs(n-o)>r)throw Error(`${e} for ${String(t)} does not match canonical Phase-9 need realization: actual=${n} expected=${o}`)}}function Mr(e,t,n,r){let i=Ar(e,t,r);if(n.categories.length!==i.categories.length)throw Error(`Cohort ${String(t.cohortId)} Phase-9 category count does not match canonical Phase-9 need realization`);for(let e=0;e<i.categories.length;e+=1){let a=n.categories[e],o=i.categories[e];if(a.categoryId!==o.categoryId)throw Error(`Cohort ${String(t.cohortId)} Phase-9 category order does not match canonical Phase-9 need realization`);let s=[[`requiredUsefulConsumption`,a.requiredUsefulConsumption,o.requiredUsefulConsumption],[`realizedUsefulConsumption`,a.realizedUsefulConsumption,o.realizedUsefulConsumption],[`coverage`,a.coverage,o.coverage]];for(let[e,t,n]of s)if(H(`HouseholdNeedRealization ${a.categoryId} ${e}`,t),Math.abs(t-n)>r)throw Error(`HouseholdNeedRealization ${a.categoryId} ${e} does not match canonical Phase-9 need realization`);jr(`HouseholdNeedRealization ${a.categoryId} consumedByGood`,a.consumedByGood,o.consumedByGood,r),jr(`HouseholdNeedRealization ${a.categoryId} spoiledByGood`,a.spoiledByGood,o.spoiledByGood,r)}if(vr(`Cohort ${String(t.cohortId)} submitted essentialCoverage`,n.essentialCoverage),Math.abs(n.essentialCoverage-i.essentialCoverage)>r)throw Error(`Cohort ${String(t.cohortId)} essentialCoverage does not match canonical Phase-9 need realization`);jr(`Cohort ${String(t.cohortId)} consumedByGood`,n.consumedByGood,i.consumedByGood,r),jr(`Cohort ${String(t.cohortId)} spoiledByGood`,n.spoiledByGood,i.spoiledByGood,r),jr(`Cohort ${String(t.cohortId)} endingInventoryByGood`,n.endingInventoryByGood,i.endingInventoryByGood,r)}function Nr(e,t,n){if(!Number.isInteger(n)||n<0)throw Error(`Phase-9 household transition tick must be a non-negative integer, got ${String(n)}`);let r=e.lastHouseholdConsumptionTransitionTick??-1;if(!Number.isInteger(r)||r<-1)throw Error(`WorldState.lastHouseholdConsumptionTransitionTick must be an integer >= -1, got ${String(r)}`);if(r>=n)throw Error(`Phase-9 household transition for tick ${n} cannot persist after tick ${r}; each canonical tick may persist Phase 9 once`);let i=s([...e.cohorts.values()].filter(e=>H(`Cohort ${String(e.cohortId)} population`,e.seed.population)>0).map(e=>e.cohortId),String),a=new Set(i),o=new Map;for(let r of t){if(r.tick!==n)throw Error(`HouseholdConsumptionExecution for Cohort ${String(r.cohortId)} execution tick ${r.tick} does not match authoritative tick ${n}`);if(o.has(r.cohortId))throw Error(`Duplicate HouseholdConsumptionExecution for Cohort ${String(r.cohortId)}`);if(e.cohorts.get(r.cohortId)===void 0)throw Error(`HouseholdConsumptionExecution references unknown Cohort ${String(r.cohortId)}`);if(!a.has(r.cohortId))throw Error(`HouseholdConsumptionExecution references non-positive-population Cohort ${String(r.cohortId)}`);o.set(r.cohortId,r)}if(o.size!==i.length)throw Error(`Phase-9 household transition must cover every positive-population Cohort exactly once: expected ${i.length}, got ${o.size}`);for(let e of i)if(!o.has(e))throw Error(`Phase-9 household transition must cover every positive-population Cohort exactly once; missing ${String(e)}`);let c=yr(e).quantityEpsilon,l=new Map(e.cohorts);for(let n of s(t,e=>String(e.cohortId))){let t=l.get(n.cohortId),r=new Map(Object.entries(n.postMarketInventoryByGood)),i=new Set([...t.householdInventory.keys(),...r.keys()]);for(let e of s([...i],String)){let n=H(`Cohort ${String(t.cohortId)} settled householdInventory ${String(e)}`,t.householdInventory.get(e)??0),i=H(`HouseholdConsumptionExecution postMarketInventory ${String(e)}`,r.get(e)??0);if(Math.abs(n-i)>c)throw Error(`Cohort ${String(t.cohortId)} Phase-9 transition requires canonical Phase-8 settlement first; ${String(e)} live=${n} projected=${i}`)}let a=new Map(Object.entries(n.endingInventoryByGood)),o=new Map(Object.entries(n.consumedByGood)),u=new Map(Object.entries(n.spoiledByGood)),d=new Set([...r.keys(),...a.keys(),...o.keys(),...u.keys()]);for(let e of s([...d],String)){let n=H(`HouseholdConsumptionExecution postMarketInventory ${String(e)}`,r.get(e)??0),i=H(`HouseholdConsumptionExecution consumedByGood ${String(e)}`,o.get(e)??0),s=H(`HouseholdConsumptionExecution spoiledByGood ${String(e)}`,u.get(e)??0),l=H(`HouseholdConsumptionExecution endingInventory ${String(e)}`,a.get(e)??0),d=n-i-s;if(d<-c)throw Error(`Cohort ${String(t.cohortId)} Phase-9 declared losses exceed settled inventory for ${String(e)}: opening=${n} consumed=${i} spoiled=${s}`);let f=Math.max(0,d);if(Math.abs(l-f)>c)throw Error(`Cohort ${String(t.cohortId)} Phase-9 ending inventory does not match declared consumption/spoilage for ${String(e)}: ending=${l} expected=${f}`)}Mr(e,t,n,c);let f=new Map;for(let[e,t]of s([...a.entries()],([e])=>String(e)))f.set(e,t);l.set(n.cohortId,{...t,householdInventory:f})}return{...e,cohorts:l,lastHouseholdConsumptionTransitionTick:n}}function Pr(){return{jurisdictionChanges:[],stateCreations:[],policyChanges:[],monetaryPolicyChanges:[],productionUnitLifecycleChanges:[]}}function Fr(e,t,n,r,i,a){let o=e,s=Ie(t,e.seed),c=[],l=e.simulationConfig.numeric.reconciliationRelativeTolerance;for(let e=0;e<16;e+=1){s=Le(e,n,o,s,o.pendingTransitions),c.push(e);let u=Re(s,l);if(u!==null)return{world:o,context:s,phaseTrace:c,phaseBoundaryError:{phase:e,errors:u},reconciliationErrors:u};let d=o,f=r(e,d,s),p=a===void 0?{world:f,context:s}:a(e,f,s);if(p.context.tick!==t||p.context.phase!==e)throw Error(`Phase close cannot change the canonical tick or phase`);let m=Re(p.context,l);if(m!==null)return{world:d,context:s,phaseTrace:c,phaseBoundaryError:{phase:e,errors:m},reconciliationErrors:m};o=p.world,s=p.context,i?.(e,d,o,s)}return{world:o,context:s,phaseTrace:c,reconciliationErrors:null}}function Ir(e){if(e.regions.size!==1)throw Error(`REQ-PRODUCTION-008 M4 closed-economy runner requires exactly one live Region, got ${e.regions.size}`);return[...e.regions.values()][0]}function Lr(e,t){let n=s([...e.markets.values()].filter(e=>e.seed.regionKey===t.seed.key),e=>String(e.marketId));if(n.length!==1)throw Error(`REQ-PRODUCTION-008 requires exactly one local market for Region ${String(t.regionId)}, got ${n.length}`);return n[0]}function Rr(e,t){let n=t.goodId,r=t.inventoryBucket??`GENERAL`;switch(t.actor.type){case`PRODUCTION_UNIT`:{let i=e.productionUnits.get(t.actor.productionUnitId);if(i===void 0)throw Error(`MarketIntent ${String(t.id)} references missing ProductionUnit`);if(r===`INPUT`)return i.inputInventory.get(n)??0;if(r===`OUTPUT`)return i.outputInventory.get(n)??0;if(r===`INVESTMENT`)return i.investmentInventory.get(n)??0;throw Error(`ProductionUnit MarketIntent ${String(t.id)} must name an explicit inventory bucket`)}case`COHORT`:{let i=e.cohorts.get(t.actor.cohortId);if(i===void 0)throw Error(`MarketIntent ${String(t.id)} references missing Cohort`);if(r!==`GENERAL`)throw Error(`Cohort MarketIntent ${String(t.id)} must use GENERAL inventory`);return i.householdInventory.get(n)??0}case`STATE`:{let i=e.states.get(t.actor.stateId);if(i===void 0)throw Error(`MarketIntent ${String(t.id)} references missing State`);if(r!==`GENERAL`)throw Error(`State MarketIntent ${String(t.id)} must use GENERAL inventory`);return i.publicInventory.get(n)??0}case`CLAN`:throw Error(`MarketIntent ${String(t.id)} cannot sell goods from a Clan without physical inventory`);case`MONETARY_AUTHORITY`:throw Error(`MarketIntent ${String(t.id)} cannot use a MonetaryAuthority as a goods actor`)}}function zr(e,t,n){let r=e.controllerStateId;if(r===null)return{destinationStateId:null,assessedTaxRate:0,collectionEfficiency:0};let i=n.getConsumptionTaxRate(r,t),a=n.getCollectionEfficiency(r);if(!Number.isFinite(i)||i<0||i>1)throw Error(`M4 consumption-tax rate for ${String(t)} must be finite in [0,1]`);if(!Number.isFinite(a)||a<0||a>1)throw Error(`M4 consumption-tax collection efficiency must be finite in [0,1]`);return{destinationStateId:r,assessedTaxRate:i,collectionEfficiency:a}}function Br(e,n=`SINGLE_REGION`){return(r,i)=>{if(i.phase!==4)return i;let a=n===`MULTI_REGION`?s(r.regions.values(),e=>String(e.regionId)):[Ir(r)],o=i.productionMarketIntents??[];if(n===`MULTI_REGION`){let e=new Set;for(let t of o){if(De(t),e.has(t.id))throw Error(`M5 Phase-4 duplicate MarketIntent ID`);e.add(t.id);let n=r.regions.get(t.regionId);if(!n)throw Error(`M5 Phase-4 intent references missing Region`);if(t.actor.type===`PRODUCTION_UNIT`){let e=r.productionUnits.get(t.actor.productionUnitId);if(!e||e.seed.regionKey!==n.seed.key)throw Error(`M5 Phase-4 ProductionUnit ownership/Region mismatch`)}if(t.actor.type===`COHORT`){let e=r.cohorts.get(t.actor.cohortId);if(!e||e.seed.regionKey!==n.seed.key)throw Error(`M5 Phase-4 Cohort ownership/Region mismatch`)}}}let c=[],l={value:0},u=new Map,d=r.simulationConfig.numeric.quantityEpsilon??1e-9,f=r.simulationConfig.numeric.moneyEpsilon??1e-9;for(let n of a){let i=o.filter(e=>e.side===`BUY`&&e.purpose===`INPUT`&&e.regionId===n.regionId),a=o.filter(e=>e.side===`SELL`&&e.regionId===n.regionId);if(i.length===0&&a.length===0)continue;let p=Lr(r,n),m=s([...new Set([...i.map(e=>e.goodId),...a.map(e=>e.goodId)])],String);for(let o of m){let s=i.filter(e=>e.goodId===o),m=a.filter(e=>e.goodId===o);if(s.length===0||m.length===0)continue;let h=p.priceByGood.get(o);if(h===void 0||!Number.isFinite(h)||h<=0)throw Error(`Phase-4 prior-close price for ${String(o)} must be finite and > 0`);let g=zr(n,o,e.taxPolicy),_={marketId:p.marketId,regionId:n.regionId,goodId:o,pass:`PRE_PRODUCTION`,marketCurrencyId:n.settlementCurrencyId,buyerIntents:s,sellerIntents:m,computeEffectiveDemand:(e,t)=>C(e,t,f),computeSellableQuantity:(e,n)=>{let i=`${t(e.actor)}|${String(e.goodId)}|${e.inventoryBucket??`GENERAL`}`,a=n.get(i)??0,o=S(e,Rr(r,e),e.minimumReserveQuantity??0,a);return n.set(i,a+o),o},computeGrossUnitPrice:(e,t)=>t+t*g.assessedTaxRate*g.collectionEfficiency,getTaxationInfo:()=>g};c.push(...w(_,u,h,d,l))}}let p=new Map;for(let e of c){let n=JSON.stringify([t(e.buyer),e.marketCurrencyId]),i=p.get(n)??m(ct(r,e.buyer).get(e.marketCurrencyId)??0),a=m(e.quantity*e.buyerGrossUnitPrice);if(a>i)throw Error(`Phase-4 aggregate gross procurement exceeds opening wallet ${n}`);p.set(n,i-a)}let h={value:0},g=c.flatMap(e=>{let t=Ge(e,i.tick,4,h);return t.consumptionTaxTransaction===null||t.consumptionTaxTransaction===void 0?[t.marketSaleTransaction]:[t.marketSaleTransaction,t.consumptionTaxTransaction]});return{...i,phase4MarketAllocations:c,transactions:[...i.transactions,...g]}}}function Vr(){return(e,t)=>{if(t.phase!==9)return t;let n=kr({world:e,tick:t.tick,marketAllocations:[],laborSupplyPlans:t.laborSupplyPlans??[],laborAllocations:t.laborAllocations??[],wageSettlements:t.wageSettlements??[],transactions:t.transactions}),r=t.currentLedger;for(let e of n.physicalLosses)r=Ce(r,e);return{...t,householdConsumptionExecutions:n.executions,transactions:[...t.transactions,...n.transactions],currentLedger:r}}}function Hr(e,t,n,r=`SINGLE_REGION`){let i=Br(n,r);return{handler:(t,n,r)=>{let a=e(t,n,r);if(n.phase!==4)return a;if(a.phase4MarketAllocations!==void 0)throw Error(`M5 settled Phase-4 forbids caller-provided allocations`);return i(t,a,r)},applyPhaseTransition:(e,n,r)=>{if(e!==4)return t(e,n,r);if(!Array.isArray(r.phase4MarketAllocations))throw Error(`M5 settled Phase-4 requires canonical allocation evidence`);let i=n;for(let e of r.phase4MarketAllocations)i=ut(i,r,e);return i}}}function Ur(e,t,n){let r=Gt();return Hr((t,n,i)=>{let a=e(t,n,i);if(n.phase!==2)return a;if(n.productionPlans!==void 0||n.laborDemandPlans!==void 0||n.productionMarketIntents!==void 0||a.productionPlans!==void 0||a.laborDemandPlans!==void 0||a.productionMarketIntents!==void 0)throw Error(`M5 canonical regional Phase-2 forbids externally supplied production plans/intents`);return r(t,a,i)},t,n,`MULTI_REGION`)}function Wr(e,t){if(Object.is(e,t))return!0;if(Array.isArray(e)||Array.isArray(t))return Array.isArray(e)&&Array.isArray(t)&&e.length===t.length&&e.every((e,n)=>Wr(e,t[n]));if(e===null||t===null||typeof e!=`object`||typeof t!=`object`)return!1;let n=e,r=t,i=Object.keys(n);return i.length===Object.keys(r).length&&i.every(e=>Object.prototype.hasOwnProperty.call(r,e)&&Wr(n[e],r[e]))}function Gr(e){return Object.freeze({...e,seller:Object.freeze({...e.seller}),buyer:Object.freeze({...e.buyer}),beneficialOwner:Object.freeze({...e.beneficialOwner}),routeLinkIds:Object.freeze([...e.routeLinkIds])})}function Kr(e,t){return Wr(e,t)}function qr(e,t){if(t!==void 0||e.size!==0){if(!(t instanceof Map)||t.size!==e.size)throw Error(`M5 shipment registry differs from paid cargo in transit`);for(let[n,r]of e){let e=t.get(n);if(!e)throw Error(`M5 shipment registry missing `+n);if(!Kr(r,e))throw Error(`M5 shipment changed paid terms for `+n)}}}function Jr(e,t){if(typeof e!=`string`||e.trim().length===0)throw Error(`Shipment `+t+` must be a nonempty ID`)}function Yr(e,t,n=!1){if(!Number.isFinite(e)||e<0||n&&e===0)throw Error(`Shipment `+t+` must be finite and `+(n?`positive`:`nonnegative`))}function Xr(e,t){if(!Number.isSafeInteger(e)||e<0)throw Error(`Shipment `+t+` must be a nonnegative safe tick`)}function Zr(e,t,n){if(!t||typeof t!=`object`)throw Error(`Shipment `+n+` actor is missing`);switch(t.type){case`COHORT`:if(e.cohorts.has(t.cohortId))return;break;case`PRODUCTION_UNIT`:if(e.productionUnits.has(t.productionUnitId))return;break;case`STATE`:if(e.states.has(t.stateId))return;break;case`CLAN`:case`MONETARY_AUTHORITY`:throw Error(`Shipment `+n+` has no canonical goods inventory`);default:throw Error(`Shipment `+n+` uses an unknown actor kind`)}throw Error(`Shipment `+n+` references a missing actor`)}function Qr(e,t,n,r){let i=e.regions.get(n).seed.key;if(t.type===`COHORT`&&e.cohorts.get(t.cohortId).seed.regionKey!==i)throw Error(`Shipment `+r+` region contradicts Cohort stock location`);if(t.type===`PRODUCTION_UNIT`&&e.productionUnits.get(t.productionUnitId).seed.regionKey!==i)throw Error(`Shipment `+r+` region contradicts ProductionUnit stock location`)}function $r(e,n){if(!n||typeof n!=`object`)throw Error(`Shipment record is missing`);if(Jr(n.id,`id`),!n.id.startsWith(`sh:`)||n.id.slice(3).trim().length===0)throw Error(`Shipment id must carry the sh: prefix`);if(Jr(n.goodId,`goodId`),!Object.prototype.hasOwnProperty.call(e.definitionRegistry.goods,n.goodId))throw Error(`Shipment goodId references an unknown GoodDefinition`);if(!e.definitionRegistry.goods[n.goodId]?.tradable)throw Error(`Shipment goodId must reference a tradable GoodDefinition`);Jr(n.originRegionId,`originRegionId`),Jr(n.destinationRegionId,`destinationRegionId`),Jr(n.transportLinkId,`transportLinkId`),Jr(n.invoiceCurrencyId,`invoiceCurrencyId`),Jr(n.buyerPaymentCurrencyId,`buyerPaymentCurrencyId`),Yr(n.quantity,`quantity`,!0);let r=e.simulationConfig.numeric.quantityEpsilon??1e-9;if(!Number.isFinite(r)||r<=0||n.quantity<=r)throw Error(`Shipment quantity must exceed canonical quantity epsilon`);if(Yr(n.sellerNetUnitPrice,`sellerNetUnitPrice`),Yr(n.buyerGoodsPaymentAmount,`buyerGoodsPaymentAmount`),Yr(n.transportFeeAmount,`transportFeeAmount`),Yr(n.tariffAmount,`tariffAmount`),Yr(n.consumptionTaxAmount,`consumptionTaxAmount`),Xr(n.departureTick,`departureTick`),Xr(n.arrivalTick,`arrivalTick`),n.status!==`IN_TRANSIT`)throw Error(`Shipment registry retains only IN_TRANSIT stock`);if(n.originRegionId===n.destinationRegionId||!e.regions.has(n.originRegionId)||!e.regions.has(n.destinationRegionId))throw Error(`Shipment needs two existing distinct regions`);if(!e.currencies.has(n.invoiceCurrencyId)||!e.currencies.has(n.buyerPaymentCurrencyId))throw Error(`Shipment references a missing invoice/payment currency`);if(!Array.isArray(n.routeLinkIds)||n.routeLinkIds.length!==1||n.routeLinkIds[0]!==n.transportLinkId)throw Error(`Shipment core-v1 route must contain its one directed link`);let i=e.transportLinks.get(n.transportLinkId);if(!i||i.fromRegionId!==n.originRegionId||i.toRegionId!==n.destinationRegionId)throw Error(`Shipment route does not connect its dispatched regions`);let a=n.travelTicksAtDispatch??i.travelTicks;if(a===void 0||!Number.isSafeInteger(a)||a<0||!Number.isSafeInteger(n.departureTick+a)||n.arrivalTick!==n.departureTick+a)throw Error(`Shipment arrival tick contradicts its directed link`);if(Zr(e,n.seller,`seller`),Zr(e,n.buyer,`buyer`),Zr(e,n.beneficialOwner,`beneficialOwner`),Qr(e,n.seller,n.originRegionId,`seller`),Qr(e,n.buyer,n.destinationRegionId,`buyer`),t(n.seller)===t(n.buyer))throw Error(`Shipment seller and buyer must be distinct goods owners`);if(t(n.beneficialOwner)!==t(n.buyer))throw Error(`Shipment core-v1 beneficial owner must be its paid buyer`);if(n.buyer.type===`PRODUCTION_UNIT`?![`INPUT`,`OUTPUT`,`INVESTMENT`].includes(n.destinationInventoryBucket):n.destinationInventoryBucket!==`GENERAL`)throw Error(`Shipment destination inventory bucket contradicts buyer ownership`);if(n.invoiceCurrencyId===n.buyerPaymentCurrencyId){if(n.fxSettlementId!==void 0)throw Error(`Shipment same-currency payment must not record FX`)}else if(Jr(n.fxSettlementId,`fxSettlementId`),!n.fxSettlementId.startsWith(`fxs:`)||n.fxSettlementId.slice(4).trim().length===0)throw Error(`Shipment FX settlement id must carry fxs: prefix`)}function ei(e){if(!(e.shipments instanceof Map))throw Error(`Canonical shipment registry is missing`);let t=new Set;for(let[n,r]of e.shipments){if(n!==r.id)throw Error(`Shipment registry key differs from persistent id`);if($r(e,r),r.fxSettlementId!==void 0){if(t.has(r.fxSettlementId))throw Error(`Shipment registry reuses an FX settlement ID`);t.add(r.fxSettlementId)}}}function ti(e,t){return e<t?-1:+(e>t)}function ni(e,t,n){let r=e.get(t)??{sum:0,correction:0},i=r.sum+n,a=Math.abs(r.sum)>=Math.abs(n)?r.sum-i+n:n-i+r.sum,o=r.correction+a;if(!Number.isFinite(i)||!Number.isFinite(o))throw Error(`Phase-7 intake Phase-4 allocation total lost precision`);e.set(t,{sum:i,correction:o})}function ri(e,t,n,r){if(t===void 0)return e;let i=e-t.sum,a=i-t.correction;if(!Number.isFinite(i)||!Number.isFinite(a)||a<0||a>e)throw Error(`Phase-7 intake `+r+` exceeds committed envelope`);if(t.sum===0&&t.correction===0)return e;if(a===e||t.sum!==0&&i===e||t.correction!==0&&a===i&&Math.abs(t.correction)>n||Math.abs(e-i-t.sum)>n||Math.abs(i-a-t.correction)>n)throw Error(`Phase-7 intake `+r+` lost observable debit precision`);return a}function ii(e,t,n){if(t===void 0||t===0n)return e;let r=m(e)-t;if(r<0n)throw Error(`Phase-7 intake remaining buyer spend exceeds committed envelope`);let i=Math.max(0,r.toString(2).length-53),a=Number(r>>BigInt(i))*2**(i-1074);if(r-m(a)>m(n))throw Error(`Phase-7 intake remaining buyer spend lost observable debit precision`);return a}function ai(e,t){let n=e.regions.get(t.regionId);if(!n)throw Error(`Phase-7 intake intent references unknown Region`);if(t.actor.type===`PRODUCTION_UNIT`){let r=e.productionUnits.get(t.actor.productionUnitId);if(!r||r.seed.regionKey!==n.seed.key)throw Error(`Phase-7 intake ProductionUnit ownership/Region mismatch`)}else if(t.actor.type===`COHORT`){let r=e.cohorts.get(t.actor.cohortId);if(!r||r.seed.regionKey!==n.seed.key)throw Error(`Phase-7 intake Cohort ownership/Region mismatch`)}else if(t.actor.type===`STATE`&&!e.states.has(t.actor.stateId))throw Error(`Phase-7 intake missing State actor`)}function oi(e,n,r){let i=r.get(n.buyerIntentId),a=r.get(n.sellerIntentId),o=e.regions.get(n.regionId),s=e.markets.get(n.marketId);if(n.pass!==`PRE_PRODUCTION`||!i||!a||i.side!==`BUY`||i.purpose!==`INPUT`||a.side!==`SELL`||!o||!s||s.seed.regionKey!==o.seed.key||i.regionId!==o.regionId||a.regionId!==o.regionId||i.goodId!==n.goodId||a.goodId!==n.goodId||t(i.actor)!==t(n.buyer)||t(a.actor)!==t(n.seller)||(i.inventoryBucket??`GENERAL`)!==n.buyerInventoryBucket||(a.inventoryBucket??`GENERAL`)!==n.sellerInventoryBucket||n.marketCurrencyId!==o.settlementCurrencyId)throw Error(`Phase-7 intake Phase-4 allocation lacks matching original owner/market evidence`);if(!Number.isFinite(n.quantity)||n.quantity<=0||!Number.isFinite(n.buyerGrossUnitPrice)||n.buyerGrossUnitPrice<0)throw Error(`Phase-7 intake Phase-4 allocation has invalid quantity or gross price`)}function si(e,t,n=7){if(t.phase!==n||!Number.isSafeInteger(t.tick)||t.tick<0||!Array.isArray(t.productionMarketIntents)||!Array.isArray(t.householdMarketIntents)||!Array.isArray(t.phase4MarketAllocations))throw Error(`Phase-${n} intake requires complete same-tick Phase-2/4/5 evidence at Phase ${n}`);let r=e.simulationConfig.numeric.quantityEpsilon,i=e.simulationConfig.numeric.moneyEpsilon;if(r===void 0||i===void 0||!Number.isFinite(r)||r<0||!Number.isFinite(i)||i<0)throw Error(`Phase-7 intake requires finite nonnegative numeric tolerances`);let a=new Map,o=[...t.productionMarketIntents,...t.householdMarketIntents].sort((e,t)=>ti(e.id,t.id));for(let t of o){if(De(t),ai(e,t),a.has(t.id))throw Error(`Phase-7 intake duplicate Phase-2/5 MarketIntent ID`);a.set(t.id,t)}let s=new Map,c=new Map,l=new Set,u=[...t.phase4MarketAllocations].sort((e,t)=>ti(e.id,t.id));for(let t of u){if(l.has(t.id))throw Error(`Phase-7 intake duplicate realized Phase-4 allocation ID`);l.add(t.id),oi(e,t,a);let n=t.quantity*t.buyerGrossUnitPrice;if(!Number.isFinite(n)||t.buyerGrossUnitPrice>0&&n===0)throw Error(`Phase-7 intake Phase-4 gross spend is not representable`);ni(s,t.sellerIntentId,t.quantity),ni(s,t.buyerIntentId,t.quantity),c.set(t.buyerIntentId,(c.get(t.buyerIntentId)??0n)+m(n))}let d=[],f=[];for(let e of o){let t=ri(e.desiredQuantity,s.get(e.id),r,`remaining quantity`);if(t<=r){if(e.side===`BUY`&&(c.get(e.id)??0n)>m(e.maxSpend))throw Error(`Phase-7 intake remaining buyer spend exceeds committed envelope`)}else if(e.side===`BUY`){let n=ii(e.maxSpend,c.get(e.id),i);if(n<=i)continue;d.push({intent:e,residualQuantity:t,remainingBuyerSpend:n}),f.push({...e,desiredQuantity:t,maxSpend:n})}else d.push({intent:e,residualQuantity:t}),f.push({...e,desiredQuantity:t})}return{residualIntents:d,phase8MainIntents:f}}function ci(e){let t=new Map;for(let n of e.regions.values()){let r=[...e.markets.values()].filter(e=>e.seed.regionKey===n.seed.key);if(r.length>1)throw Error(`Phase-6 canonical intake requires one LocalMarket per Region`);r.length===1&&t.set(String(n.regionId),r[0].marketId)}return t}function li(e){return ee({priceConfig:e,getFixtureIntents:(e,t)=>{let n=si(e,t,6).phase8MainIntents,r=ci(e);for(let t of n){let n=r.get(String(t.regionId)),i=n===void 0?void 0:e.markets.get(n);if(!i)throw Error(`Phase-6 canonical intake requires a persisted market for each intent Region`);let a=i.priceByGood.get(t.goodId);if(a===void 0||!Number.isFinite(a)||a<=0)throw Error(`Phase-6 canonical intake requires a finite positive prior-close net price`)}return[...n]},getFixtureMarketIds:ci})}var U=Object.freeze({coefficient:0n,exponent:0}),ui=(1n<<52n)-1n,di=2047n,fi=Object.freeze({coefficient:(1n<<53n)-1n,exponent:971}),pi=2048,mi=4096;function hi(e,t){if(!Number.isSafeInteger(t))throw Error(`exact stock exponent must be a safe integer`);if(e===0n)return U;let n=e,r=t;for(;(n&1n)==0n;)n>>=1n,r++;if(!Number.isSafeInteger(r))throw Error(`exact stock normalized exponent exceeds safe integer range`);return Object.freeze({coefficient:n,exponent:r})}function gi(e){if(typeof e!=`object`||!e||typeof e.coefficient!=`bigint`||!Number.isSafeInteger(e.exponent)||e.exponent<-1074||e.exponent>pi||e.coefficient!==0n&&e.coefficient.toString(2).length>mi||e.coefficient===0n&&e.exponent!==0||e.coefficient!==0n&&(e.coefficient&1n)==0n)throw Error(`exact stock amount must be a normalized BigInt dyad`)}function W(e){if(typeof e!=`number`||!Number.isFinite(e))throw Error(`exact stock input must be a finite number`);if(e===0)return U;let t=new DataView(new ArrayBuffer(8));t.setFloat64(0,e,!1);let n=t.getBigUint64(0,!1),r=(n&1n<<63n)!=0n,i=Number(n>>52n&di),a=n&ui,o=i===0?a:1n<<52n|a;return hi(r?-o:o,i===0?-1074:i-1075)}function _i(e,t){gi(e),gi(t);let n=Math.min(e.exponent,t.exponent),r=BigInt(e.exponent-n),i=BigInt(t.exponent-n);return hi((e.coefficient<<r)+(t.coefficient<<i),n)}function vi(e){return gi(e),e.coefficient===0n?U:Object.freeze({coefficient:-e.coefficient,exponent:e.exponent})}function yi(e,t){return _i(e,vi(t))}function G(e,t){gi(e),gi(t);let n=Math.min(e.exponent,t.exponent),r=e.coefficient<<BigInt(e.exponent-n),i=t.coefficient<<BigInt(t.exponent-n);return r<i?-1:+(r>i)}function bi(e){gi(e);let t=e.coefficient<0n?vi(e):e;if(t.exponent<-1074||G(t,fi)>0)throw Error(`exact stock amount is outside the finite binary64 storage range`)}function xi(e){if(bi(e),e.coefficient===0n)return 0;let t=e.coefficient<0n,n=t?-e.coefficient:e.coefficient,r=n.toString(2).length,i=n,a=e.exponent;if(r>53){let e=BigInt(r-53),t=n&(1n<<e)-1n;i=n>>e;let o=1n<<e-1n;(t>o||t===o&&(i&1n)==1n)&&i++,a+=Number(e),i===1n<<53n&&(i>>=1n,a++)}let o=Number(i)*2**a;if(!Number.isFinite(o))throw Error(`exact stock projection unexpectedly overflowed`);return t?-o:o}function Si(e,t){if(!Number.isFinite(e)||e<0)throw Error(`${t} must be non-negative and finite`)}function Ci(e,t){let{baseCapacity:n,condition:r}=e.seed;if(Si(n,`TransportLink.baseCapacity`),!Number.isFinite(r)||r<0||r>1)throw Error(`TransportLink.condition must be finite in [0,1]`);Si(t,`externalInfrastructureCapacityFactor`);let i=Math.max(0,n*Math.min(1,Math.max(0,r))*t);return Si(i,`effectiveTransportLinkCapacity`),i}function wi(e,t,n){let r=t.trade.transportConditionMinimum,i=t.numeric.quantityEpsilon;if(r===void 0||!Number.isFinite(r)||r<0||r>1)throw Error(`resolved TradeConfig.transportConditionMinimum must be finite in [0,1]`);if(i===void 0||!Number.isFinite(i)||i<0)throw Error(`NumericConfig.quantityEpsilon must be non-negative and finite`);let a=Ci(e,n);return e.seed.condition>=r&&a>i}function Ti(e,t){if(Si(e,`cargo quantity`),!Number.isFinite(t)||t<=0)throw Error(`cargoWeightPerUnit must be positive and finite`);let n=e*t;return Si(n,`cargo capacity use`),n}function Ei(e,t){if(!Number.isFinite(e)||e<0)throw Error(`${t} must be non-negative and finite`)}function Di(e,t){if(!Number.isFinite(e)||e<=0)throw Error(`${t} must be positive and finite`)}function Oi(e,t){return e<t?-1:+(e>t)}function ki(e,t){return Oi(e.originRegionId,t.originRegionId)||Oi(e.destinationRegionId,t.destinationRegionId)||Oi(e.goodId,t.goodId)||Oi(e.linkId,t.linkId)||Oi(e.tradePlanId,t.tradePlanId)}function Ai(e,t){let n=[...e].sort((e,t)=>t.score-e.score||ki(e,t)),r=[];for(let e=0;e<n.length;){let i=e+1;for(;i<n.length&&n[e].score-n[i].score<=t;)i++;r.push(...n.slice(e,i).sort(ki)),e=i}return r}function ji(e,t,n,r,i,a,o){if(!r||!i)throw Error(`Phase-7 candidate selection requires explicit route factors and Phase-1 eligibility`);if(Ei(a.tradeProfitWeight,`tradeProfitWeight`),Ei(a.shortageWeight,`shortageWeight`),Ei(a.maximumShortagePremiumShare,`maximumShortagePremiumShare`),!Number.isFinite(a.minimumTradeScore))throw Error(`minimumTradeScore must be finite`);let s=t.numeric.quantityEpsilon,c=t.numeric.moneyEpsilon,l=t.numeric.rateEpsilon,u=t.trade.shipmentMinimumQuantity;if(s===void 0||c===void 0||l===void 0||u===void 0)throw Error(`Phase-7 requires resolved numeric and shipment minimum config`);Ei(s,`quantityEpsilon`),Di(c,`moneyEpsilon`),Di(l,`rateEpsilon`),Di(u,`shipmentMinimumQuantity`);let d=new Set,f=new Set,p=n.map(n=>{if(typeof n.planId!=`string`||!n.planId.trim()||d.has(n.planId))throw Error(`Phase-7 candidate planId must be unique and nonempty`);if(d.add(n.planId),typeof n.goodId!=`string`||!n.goodId)throw Error(`Phase-7 candidate requires a GoodId`);let i=JSON.stringify([n.linkId,n.goodId]);if(f.has(i))throw Error(`duplicate aggregate Phase-7 candidate for directed link and good`);if(f.add(i),typeof n.authorizedAtPhase1!=`boolean`)throw Error(`Phase-7 requires a frozen Phase-1 authorization decision`);for(let e of[`exportableQuantity`,`residualImportDemandQuantity`,`buyerRemainingBudgetDest`,`destinationReferenceGrossUnitPrice`,`landedGrossUnitCostDest`,`sourceSellerNetUnitPrice`,`destinationReferenceNetUnitPrice`,`estimatedTransportUnitCostDest`,`estimatedTariffRate`,`shortageRateDestination`])Ei(n[e],e);if(Di(n.cargoWeightPerUnit,`cargoWeightPerUnit`),Di(n.estimatedFxInputPerSourceCurrency,`estimatedFxInputPerSourceCurrency`),n.estimatedTariffRate>1||n.shortageRateDestination>1)throw Error(`tariff and shortage rates must be within [0,1]`);n.legalQuantityCap!==void 0&&Ei(n.legalQuantityCap,`legalQuantityCap`),n.fxFeasibleQuantity!==void 0&&Ei(n.fxFeasibleQuantity,`fxFeasibleQuantity`);let s=e.transportLinks.get(n.linkId);if(!s||s.fromRegionId!==n.originRegionId||s.toRegionId!==n.destinationRegionId)throw Error(`Phase-7 candidate references an unknown/mismatched directed link`);let l=e.regions.get(n.originRegionId),u=e.regions.get(n.destinationRegionId);if(!l||!u)throw Error(`Phase-7 candidate references an unknown region`);if(!r.has(n.linkId))throw Error(`Phase-7 candidate missing explicit infrastructure factor`);let p=r.get(n.linkId),m=Ci(s,p),h=wi(s,t,p),g=l.settlementCurrencyId===u.settlementCurrencyId;if(!g&&n.fxFeasibleQuantity===void 0)throw Error(`cross-currency trade requires an explicit FX feasible quantity bound`);if(g&&n.fxFeasibleQuantity!==void 0)throw Error(`same-currency candidate must not consume an FX capacity quote`);if(g&&n.estimatedFxInputPerSourceCurrency!==1)throw Error(`same-currency candidate FX conversion factor must equal 1`);let _=(n.destinationReferenceGrossUnitPrice-n.landedGrossUnitCostDest)/Math.max(n.destinationReferenceGrossUnitPrice,c),v=a.tradeProfitWeight*_+a.shortageWeight*n.shortageRateDestination;if(!Number.isFinite(v))throw Error(`Phase-7 candidate score is not finite`);let y=n.landedGrossUnitCostDest>0?n.buyerRemainingBudgetDest/n.landedGrossUnitCostDest:1/0,b=Math.min(n.exportableQuantity,n.residualImportDemandQuantity,m/n.cargoWeightPerUnit,y,n.legalQuantityCap??1/0,o?1/0:n.fxFeasibleQuantity??1/0);if(!Number.isFinite(b)||b<0)throw Error(`Phase-7 own-bound quantity is not finite`);return{request:n,origin:l,destination:u,score:v,maximumOwnQuantity:b,physical:h,withinPremium:n.landedGrossUnitCostDest<=n.destinationReferenceGrossUnitPrice||n.destinationReferenceGrossUnitPrice>0&&n.landedGrossUnitCostDest/n.destinationReferenceGrossUnitPrice<=1+a.maximumShortagePremiumShare}}),m=[];for(let{request:e,origin:t,destination:n,score:r,maximumOwnQuantity:o,physical:c,withinPremium:l}of p)!e.authorizedAtPhase1||!i.has(e.linkId)||!c||r<=a.minimumTradeScore||!l||o<=s||o<u||m.push({tradePlanId:e.planId,linkId:e.linkId,originRegionId:e.originRegionId,destinationRegionId:e.destinationRegionId,goodId:e.goodId,sourceCurrencyId:t.settlementCurrencyId,destinationCurrencyId:n.settlementCurrencyId,sourceSellerNetUnitPrice:e.sourceSellerNetUnitPrice,destinationReferenceNetUnitPrice:e.destinationReferenceNetUnitPrice,estimatedTransportUnitCostDest:e.estimatedTransportUnitCostDest,estimatedTariffRate:e.estimatedTariffRate,estimatedFxInputPerSourceCurrency:e.estimatedFxInputPerSourceCurrency,shortageRateDestination:e.shortageRateDestination,score:r,maximumOwnQuantity:o});return Ai(m,l)}function Mi(e,t,n,r,i,a){return ji(e,t,n,r,i,a,!1)}function Ni(e,t,n,r,i,a){return ji(e,t,n,r,i,a,!0).map(({maximumOwnQuantity:e,...t})=>Object.freeze({...t,desiredOwnQuantity:e}))}function Pi(e,t){return e<t?-1:+(e>t)}function Fi(e,t){if(!Number.isFinite(e)||e<0)throw Error(t+` must be finite and non-negative`)}function Ii(e,t,n){if(!e.has(t))throw Error(`missing explicit `+n+` for `+t);let r=e.get(t);return Fi(r,n),r}function Li(e,t,n,r){if(Fi(e,r+` balance`),Fi(t,r+` use`),t>e)throw Error(r+` overdraw`);if(t===0)return e;let i=e-t;if(!Number.isFinite(i)||i<0||i===e||Math.abs(e-i-t)>n)throw Error(r+` lost numeric precision`);return i}function Ri(e,t,n){let r=0;for(let i of[...t.keys()].sort(Pi)){if(!e.has(i))throw Error(n+` introduced an unknown owner`);let a=e.get(i)-t.get(i);Fi(a,n+` observed debit`),r+=a}if(!Number.isFinite(r))throw Error(n+` observed debit total not finite`);return r}function zi(e,t,n){let r=U;for(let[i,a]of t){let t=e.get(i);if(t===void 0)throw Error(n+` introduced an unknown owner`);if(Fi(t,n+` opening`),Fi(a,n+` closing`),a>t)throw Error(n+` observed debit must be non-negative`);r=_i(r,yi(W(t),W(a)))}return r}function Bi(e,t,n){let r=yi(e,t),i=W(n);return G(r,i)>0||G(r,vi(i))<0}function Vi(e,t,n,r,i){for(let a of new Set([...t.keys(),...n.keys()])){let o=n.get(a)??U,s=W(Ii(e,a,i)),c=W(Ii(t,a,i));if(G(o,s)>0)throw Error(`Phase-7 concrete `+i+` exceeds exact opening budget`);if(Bi(yi(s,c),o,r))throw Error(`Phase-7 concrete `+i+` cannot reconcile owner residual`)}}var Hi=class extends Error{tradePlanId;intentId;budgetKind;constructor(e,t,n){super(`Phase-7 concrete `+n+` exceeds exact opening budget`),this.name=`Phase7ConcreteIntentBudgetError`,this.tradePlanId=e,this.intentId=t,this.budgetKind=n}};function Ui(e,t,n,r,i,a){let o=e.get(r);if(o===void 0||!Number.isFinite(o)||o<0)throw Error(`Phase-7 concrete `+a+` missing opening authority`);let s=_i(t.get(r)??U,W(i));if(G(s,W(o))>0)throw new Hi(n,r,a);t.set(r,s)}function Wi(e,t,n,r,i){let a=W(r),o=vi(a);for(let r of new Set([...t.keys(),...n.keys()])){let s=n.get(r)??U,c=e.get(r),l=t.get(r);if(c===void 0||l===void 0||!Number.isFinite(c)||!Number.isFinite(l))throw Error(`Phase-7 cumulative observable `+i+` debits cannot reconcile allocations`);if(G(s,W(c))>0)throw Error(`Phase-7 concrete `+i+` exceeds exact opening budget`);let u=yi(yi(W(c),W(l)),s);if(G(u,a)>0||G(u,o)<0)throw Error(`Phase-7 cumulative observable `+i+` debits cannot reconcile allocations`)}}function Gi(e){return e.inventoryBucket??`GENERAL`}function Ki(e){return JSON.stringify([t(e.actor),e.goodId,Gi(e)])}function qi(e,n){return JSON.stringify([t(e),n])}function Ji(e){return[...e].sort((e,n)=>Pi(t(e.intent.actor),t(n.intent.actor))||Pi(e.intent.id,n.intent.id))}function Yi(e){let n=e.intent;return JSON.stringify([t(n.actor),n.id,n.regionId,n.goodId,n.side,n.purpose,n.desiredQuantity,n.maxSpend??null,n.minimumReserveQuantity??null,n.sourcePlanId,Gi(n),e.residualQuantity,e.remainingBuyerSpend??null])}function Xi(e,t,n){let r=[],i=0,a=0,o=t[0]?.fill??0,s=n[0]?.fill??0;for(;i<t.length&&a<n.length;){if(o===0){i++,o=t[i]?.fill??0;continue}if(s===0){a++,s=n[a]?.fill??0;continue}let c=Math.min(o,s);if(!Number.isFinite(c)||c<=0)throw Error(`Phase-7 invalid matched lot`);let l=t[i].evidence.intent,u=n[a].evidence.intent;r.push({tradePlanId:e,sellerIntentId:l.id,buyerIntentId:u.id,seller:l.actor,buyer:u.actor,sellerInventoryBucket:Gi(l),buyerInventoryBucket:Gi(u),quantity:c}),o-=c,s-=c}return r}function Zi(e,n,r,i,a,o,s,c,l,u,d,f){let p=(e,t,n,r,i,a,o)=>{let s=_i(t.get(n)??U,W(r));if(G(s,W(Ii(e,n,o)))>0)throw new Hi(i.tradePlanId,a,o);t.set(n,s)};for(let m of e){let e=m.quantity*n;if(!Number.isFinite(e)||n>0&&e===0)throw Error(`Phase-7 concrete buyer payment lost numeric precision`);p(u.sellerExportableByEndpoint,d,JSON.stringify([t(m.seller),l.goodId,m.sellerInventoryBucket]),m.quantity,m,m.sellerIntentId,`seller endpoint`),p(u.buyerCashByActorCurrency,f,qi(m.buyer,l.destinationCurrencyId),e,m,m.buyerIntentId,`buyer wallet`),Ui(r,o,m.tradePlanId,m.sellerIntentId,m.quantity,`seller intent`),Ui(i,s,m.tradePlanId,m.buyerIntentId,m.quantity,`buyer intent`),Ui(a,c,m.tradePlanId,m.buyerIntentId,e,`buyer intent spend`)}}function Qi(e,t,n){let r=e.reduce((e,t)=>e+t.cap,0);if(!Number.isFinite(r)||t>r)throw Error(`Phase-7 actor residual cannot cover aggregate reservation`);let i=e.map(e=>({...e,fill:t===r?e.cap:Math.min(e.cap,t*(e.cap/r))})),a=t-i.reduce((e,t)=>e+t.fill,0);if(!Number.isFinite(a))throw Error(`Phase-7 actor fill sum not finite`);for(let e of i){if(a===0)break;let t=a>0?Math.min(a,Math.max(0,e.cap-e.fill)):Math.max(a,-e.fill),n=e.fill+t;if(t!==0&&n===e.fill)throw Error(`Phase-7 actor share lost numeric precision`);e.fill=n,a-=t}if(Math.abs(a)>n)throw Error(`Phase-7 actor share cannot reconcile requested quantity`);return i}function $i(e,t,n,r){let i=new Map;for(let n of e){let e=t(n.evidence),r=i.get(e)??[];r.push(n),i.set(e,r)}let a=new Map;for(let[e,t]of i){let i=n(e);if(Number.isNaN(i)||i<0)throw Error(`Phase-7 shared actor capacity invalid`);let o=t.reduce((e,t)=>e+t.cap,0);if(!Number.isFinite(o))throw Error(`Phase-7 shared actor intent capacity not finite`);for(let e of Qi(t,Math.min(o,i),r))a.set(e.evidence.intent.id,e.fill)}return e.map(e=>({...e,cap:a.get(e.evidence.intent.id)}))}function ea(e,t,n,r,i,a,o,s){if(!Number.isFinite(n)||n<=0||!Number.isFinite(r)||r<0||!Number.isFinite(i)||i<0)throw Error(`Phase-7 actor matcher requires resolved numeric epsilons`);let c=new Map(t.sellerExportableByEndpoint),l=new Map(t.buyerCashByActorCurrency);for(let[e,t]of[...c,...l])Fi(t,e);let u=new Map,d=new Map,f=new Map,p=new Map,m=new Map,h=(e,t,n)=>{if(De(e.intent),Fi(e.residualQuantity,`Phase-7 actor residual`),e.intent.side!==t||e.intent.goodId!==n.goodId||e.intent.regionId!==(t===`SELL`?n.originRegionId:n.destinationRegionId)||e.residualQuantity>e.intent.desiredQuantity)throw Error(`Phase-7 actor intent side, region, good or residual mismatch`);let r=Yi(e),i=p.get(e.intent.id);if(i!==void 0&&i!==r)throw Error(`Phase-7 intent ID reused with conflicting ownership or quantities`);p.set(e.intent.id,r);let a=t===`SELL`?u:d;if(a.has(e.intent.id)||a.set(e.intent.id,e.residualQuantity),t===`BUY`){if(e.remainingBuyerSpend===void 0)throw Error(`Phase-7 BUY intent missing verified remaining spend`);if(Fi(e.remainingBuyerSpend,`Phase-7 BUY remaining spend`),e.remainingBuyerSpend>e.intent.maxSpend)throw Error(`Phase-7 BUY remaining spend exceeds original commitment`);f.has(e.intent.id)||f.set(e.intent.id,e.remainingBuyerSpend)}};for(let t of e){let e=t.candidate,n=t.reservation;if(typeof e.tradePlanId!=`string`||!e.tradePlanId||m.has(e.tradePlanId)||!Number.isFinite(e.score))throw Error(`Phase-7 actor matcher requires unique plan IDs and finite scores`);if(Fi(n.allocatedQuantity,`Phase-7 reserved quantity`),Fi(n.buyerCashReservedDest,`Phase-7 reserved buyer cash`),Fi(e.maximumOwnQuantity,`Phase-7 candidate own bound`),Fi(t.landedGrossUnitCostDest,`Phase-7 landed quote`),n.tradePlanId!==e.tradePlanId||n.linkId!==e.linkId||n.goodId!==e.goodId||n.allocatedQuantity>e.maximumOwnQuantity||n.refusal!==null&&n.allocatedQuantity!==0)throw Error(`Phase-7 actor request does not match accepted aggregate reservation`);let r=n.allocatedQuantity*t.landedGrossUnitCostDest;if(!Number.isFinite(r)||n.allocatedQuantity===0&&n.buyerCashReservedDest!==0||n.allocatedQuantity>0&&t.landedGrossUnitCostDest>0&&r===0||Math.abs(r-n.buyerCashReservedDest)>i)throw Error(`Phase-7 actor buyer cash does not match accepted aggregate reservation`);let a=new Set;for(let n of t.sellers){if(a.has(n.intent.id))throw Error(`duplicate Phase-7 actor intent in plan`);a.add(n.intent.id),h(n,`SELL`,e),Ii(c,Ki(n.intent),`seller endpoint`)}for(let n of t.buyers){if(a.has(n.intent.id))throw Error(`duplicate Phase-7 actor intent in plan`);a.add(n.intent.id),h(n,`BUY`,e),Ii(l,qi(n.intent.actor,e.destinationCurrencyId),`buyer actor cash`)}m.set(e.tradePlanId,t)}let g=new Map(u),_=new Map(d),v=new Map(f),y=new Map,b=new Map,x=new Map,S=new Map,C=new Map,w=[],T=Ai(e.map(e=>e.candidate),n),E=e=>{s?.requested.has(e)&&s.snapshots.set(e,{lots:Object.freeze(w.map(e=>Object.freeze({...e}))),remainingSellerByIntent:new Map(u),remainingBuyerByIntent:new Map(d),remainingSellerByEndpoint:new Map(c),remainingBuyerCashByActorCurrency:new Map(l),remainingBuyerSpendByIntent:new Map(f)})};s!==void 0&&s.order.push(...T.map(e=>e.tradePlanId));let D=0,O=0,k=U,A=U;for(let[e,n]of T.entries()){E(e);let s=m.get(n.tradePlanId),p=s.reservation.allocatedQuantity,h=o===void 0?p:o.resolveRegionalCeiling(n.tradePlanId,p);if(Fi(h,`Phase-7 feedback regional ceiling`),h>p)throw Error(`Phase-7 feedback regional ceiling exceeds original bound`);if(h===0){o?.recordMatchedQuantity(n.tradePlanId,0);continue}let T=s.landedGrossUnitCostDest,j=$i(Ji(s.sellers).map(e=>({evidence:e,cap:u.get(e.intent.id)})),e=>Ki(e.intent),e=>c.get(e),r),M=$i(Ji(s.buyers).map(e=>{let t=Math.min(d.get(e.intent.id),T>0?f.get(e.intent.id)/T:1/0);if(!Number.isFinite(t)||t<0)throw Error(`Phase-7 buyer quantity bound invalid`);return{evidence:e,cap:t}}),e=>qi(e.intent.actor,n.destinationCurrencyId),e=>T>0?l.get(e)/T:1/0,r),N=h,P=s.reservation.buyerCashReservedDest,F,I;if(a!==void 0){let e=j.reduce((e,t)=>e+t.cap,0),i=M.reduce((e,t)=>e+t.cap,0);if(!Number.isFinite(e)||!Number.isFinite(i))throw Error(`Phase-7 preview actor capacity not finite`);N=Math.min(N,e,i);for(let e=0;e<8&&!(N<=r||N<a);e++){let i=Qi(j,N,r),o=new Map,s=new Map,p=!0;for(let e of i){let t=e.evidence.intent.id,n=Ki(e.evidence.intent),r=c.get(n),i=o.get(n)??r,a=(s.get(n)??0)+e.fill;if(e.fill>u.get(t)||e.fill>i||a>r){p=!1;break}o.set(n,i-e.fill),s.set(n,a)}if(!p){N*=1-2**-52;continue}let m=Qi(M,N,r),h=new Map,w=new Map;for(let e of m){let t=e.evidence.intent.id,r=qi(e.evidence.intent.actor,n.destinationCurrencyId),i=e.fill*T;if(!Number.isFinite(i)||e.fill>0&&T>0&&i===0)throw Error(`Phase-7 preview buyer cash lost numeric precision`);let a=l.get(r),o=h.get(r)??a,s=(w.get(r)??0)+i;if(e.fill>d.get(t)||i>f.get(t)||i>o||s>a){p=!1;break}h.set(r,o-i),w.set(r,s)}if(p){try{Zi(Xi(n.tradePlanId,i,m),T,g,_,v,new Map(y),new Map(b),new Map(x),n,t,new Map(S),new Map(C))}catch(t){if(!(t instanceof Hi)||(N*=1-2**-52,N<=r||N<a||e===7))throw t;continue}F=i,I=m;break}N*=1-2**-52}if(N<=r||N<a){o?.recordMatchedQuantity(n.tradePlanId,0);continue}if(!F||!I)throw Error(`Phase-7 preview cannot safely round actor debits`);if(P=N*T,!Number.isFinite(P)||T>0&&P===0)throw Error(`Phase-7 preview buyer cash lost numeric precision`)}F??=Qi(j,N,r),I??=Qi(M,N,r);let L=new Map,ee=new Map,te=new Map,ne=new Map,R=new Map,z=0;for(let e of F){let t=e.evidence.intent.id,n=Ki(e.evidence.intent);te.set(t,Li(te.get(t)??u.get(t),e.fill,r,`seller intent`)),L.set(n,Li(L.get(n)??c.get(n),e.fill,r,`seller physical endpoint`))}for(let e of I){let t=e.evidence.intent.id,a=qi(e.evidence.intent.actor,n.destinationCurrencyId),o=e.fill*T;if(!Number.isFinite(o)||e.fill>0&&T>0&&o===0)throw Error(`Phase-7 buyer payment lost numeric precision`);ne.set(t,Li(ne.get(t)??d.get(t),e.fill,r,`buyer intent`)),R.set(t,Li(R.get(t)??f.get(t),o,i,`buyer intent spend`)),ee.set(a,Li(ee.get(a)??l.get(a),o,i,`buyer actor cash`)),z+=o}if(!Number.isFinite(z)||Math.abs(z-P)>i)throw Error(`Phase-7 actor payments cannot reconcile accepted buyer cash reservation`);if(Math.abs(Ri(c,L,`seller endpoint`)-N)>r||Math.abs(Ri(l,ee,`buyer wallet`)-P)>i)throw Error(`Phase-7 observable actor debits cannot reconcile aggregate reservation`);let re=Xi(n.tradePlanId,F,I);Zi(re,T,g,_,v,y,b,x,n,t,S,C);let ie=re.reduce((e,t)=>e+t.quantity,0);if(!Number.isFinite(ie)||Math.abs(ie-N)>r)throw Error(`Phase-7 concrete lots cannot reconcile accepted reservation`);w.push(...re);for(let[e,t]of te)u.set(e,t);for(let[e,t]of ne)d.set(e,t);for(let[e,t]of R)f.set(e,t);for(let[e,t]of L)c.set(e,t);for(let[e,t]of ee)l.set(e,t);D+=N,O+=P,k=_i(k,W(N)),A=_i(A,W(P)),o?.recordMatchedQuantity(n.tradePlanId,N)}if(!Number.isFinite(D)||!Number.isFinite(O)||Bi(zi(t.sellerExportableByEndpoint,c,`seller endpoint`),k,r)||Bi(zi(t.buyerCashByActorCurrency,l,`buyer wallet`),A,i))throw Error(`Phase-7 cumulative observable actor debits cannot reconcile reservations`);return Wi(g,u,y,r,`seller intent`),Wi(_,d,b,r,`buyer intent`),Wi(v,f,x,i,`buyer intent spend`),Vi(t.sellerExportableByEndpoint,c,S,r,`seller endpoint`),Vi(t.buyerCashByActorCurrency,l,C,i,`buyer wallet`),E(T.length),{lots:w,remainingSellerByIntent:u,remainingBuyerByIntent:d,remainingSellerByEndpoint:c,remainingBuyerCashByActorCurrency:l,remainingBuyerSpendByIntent:f}}function ta(e,t,n,r,i){return ea(e,t,n,r,i)}function na(e,t,n,r,i,a){let o=new Set(a);for(let t of o)if(!Number.isSafeInteger(t)||t<0||t>e.length)throw Error(`Phase-7 invalid actual actor prefix length`);let s=new Map,c=[];return{result:ea(e,t,n,r,i,void 0,void 0,{requested:o,snapshots:s,order:c}),actualPlanOrder:Object.freeze(c),prefixes:s}}function ra(e,t,n,r,i,a,o){if(!Number.isFinite(a)||a<=0)throw Error(`Phase-7 preview requires positive finite minimum shipment`);let s=ea(e.map(({desiredRegionalQuantity:e,...t})=>({...t,reservation:{tradePlanId:t.candidate.tradePlanId,linkId:t.candidate.linkId,goodId:t.candidate.goodId,allocatedQuantity:e,buyerCashReservedDest:e*t.landedGrossUnitCostDest,cargoWeightReserved:0,fxPoolOutputReservedSource:0,refusal:null}})),t,n,r,i,a,o),c=new Map(e.map(e=>[e.candidate.tradePlanId,e.candidate]));return Object.freeze(s.lots.flatMap(e=>{let t=c.get(e.tradePlanId);return t.sourceCurrencyId===t.destinationCurrencyId?[]:[Object.freeze({tradePlanId:e.tradePlanId,sellerIntentId:e.sellerIntentId,buyerIntentId:e.buyerIntentId,sourceCurrencyId:t.sourceCurrencyId,destinationCurrencyId:t.destinationCurrencyId,desiredQuantity:e.quantity})]}))}function ia(e,t){return JSON.stringify([e,t])}function aa(e,t){return JSON.stringify([e,t])}function oa(e,t){return JSON.stringify([e,t])}function sa(e,t){return e<t?-1:+(e>t)}function ca(e,t){if(!Number.isFinite(e)||e<0)throw Error(t+` must be non-negative and finite`)}function la(e,t){if(!Number.isFinite(e)||e<=0)throw Error(t+` must be positive and finite`)}function ua(e){return new Map([...e].sort(([e],[t])=>sa(e,t)))}function da(e,t,n){if(!e.has(t))throw Error(`missing explicit Phase-7 `+n+` budget for `+t);let r=e.get(t);return ca(r,n),r}function fa(e,t,n,r){if(t===0)return e;if(la(t,n+` use`),t>e)throw Error(n+` reservation would overdraw shared budget`);let i=e-t,a=e-i;if(i===e||i<0||!Number.isFinite(i)||!Number.isFinite(a)||Math.abs(a-t)>r)throw Error(n+` reservation lost numeric precision`);return i}function pa(e,t,n){n!==0&&e.set(t,_i(e.get(t)??U,W(n)))}function ma(e,t,n,r,i){let a=W(i),o=vi(a);for(let[i,s]of n){let n=W(da(e,i,r)),c=yi(yi(n,W(da(t,i,r))),s);if(G(c,a)>0||G(c,o)<0)throw Error(r+` cumulative reservation lost numeric precision`);if(G(s,n)>0)throw Error(r+` exact reservation exceeds opening budget`)}}function ha(e,t){let n=new Map(t.map((e,t)=>[e,t])),r=new Map,i=0;for(let t of e){let e=t.tradePlanId,a=n.get(e);a===void 0?r.set(e,i):(r.set(e,a),i=Math.max(i,a+1))}return r}function*ga(e,t,n,r,i,a,o,s,c=!1,l){if(!r||!i||!a)throw Error(`Phase-7 requires explicit shared budgets, infrastructure and frozen Phase-1 eligibility`);let u=t.numeric.rateEpsilon,d=t.numeric.quantityEpsilon,f=t.numeric.moneyEpsilon,p=t.trade.shipmentMinimumQuantity;if(u===void 0||d===void 0||f===void 0||p===void 0)throw Error(`Phase-7 requires resolved score, quantity and shipment minimum thresholds`);la(u,`rateEpsilon`),ca(d,`quantityEpsilon`),ca(f,`moneyEpsilon`),la(p,`shipmentMinimumQuantity`);let m=ua(r.exportableByOriginGood),h=ua(r.importDemandByDestinationGood),g=ua(r.buyerCashByDestinationCurrency),_=ua(r.fxOutputByPairCurrency),v=new Map,y=new Map,b=new Set,x=new Set,S=n.map(n=>{let r=n.candidate;if(!r||typeof r.tradePlanId!=`string`||!r.tradePlanId.trim()||b.has(r.tradePlanId))throw Error(`Phase-7 aggregate planId must be unique and nonempty`);if(b.add(r.tradePlanId),typeof r.goodId!=`string`||!r.goodId||!Number.isFinite(r.score))throw Error(`Phase-7 aggregate candidate good/score is invalid`);let a=JSON.stringify([r.linkId,r.goodId]);if(x.has(a))throw Error(`duplicate aggregate Phase-7 candidate for directed link and good`);if(x.add(a),la(r.maximumOwnQuantity,`maximumOwnQuantity`),l!==void 0){let e=da(l.fxLimitedOwnQuantityByPlan,r.tradePlanId,`FX-limited own quantity`);if(e>r.maximumOwnQuantity||r.sourceCurrencyId===r.destinationCurrencyId&&e!==r.maximumOwnQuantity)throw Error(`Phase-7 attempt own bound contradicts eligible candidate`)}la(n.cargoWeightPerUnit,`cargoWeightPerUnit`),ca(n.landedGrossUnitCostDest,`landedGrossUnitCostDest`);let s=e.transportLinks.get(r.linkId),c=e.regions.get(r.originRegionId),u=e.regions.get(r.destinationRegionId);if(!s||!c||!u||s.fromRegionId!==r.originRegionId||s.toRegionId!==r.destinationRegionId||c.settlementCurrencyId!==r.sourceCurrencyId||u.settlementCurrencyId!==r.destinationCurrencyId)throw Error(`Phase-7 aggregate candidate has stale region, currency or directed link`);if(!i.has(r.linkId))throw Error(`Phase-7 aggregate missing infrastructure factor`);if(!v.has(r.linkId)){let e=i.get(r.linkId);v.set(r.linkId,Ci(s,e)),y.set(r.linkId,wi(s,t,e))}let d=ia(r.originRegionId,r.goodId),f=ia(r.destinationRegionId,r.goodId),p=aa(r.destinationRegionId,r.destinationCurrencyId);da(m,d,`export stock`),da(h,f,`import demand`),da(g,p,`buyer cash`);let S=null;if(r.sourceCurrencyId!==r.destinationCurrencyId){if(!n.fxPoolPairId||!String(n.fxPoolPairId).trim())throw Error(`cross-currency trade requires an explicit FX pair`);la(r.sourceSellerNetUnitPrice,`cross-currency seller invoice per unit`),S=oa(n.fxPoolPairId,r.sourceCurrencyId),da(_,S,`FX pool output`),o&&(S=null)}else if(n.fxPoolPairId!==void 0)throw Error(`same-currency trade must not reserve an FX pool`);return{request:n,stockKey:d,demandKey:f,cashKey:p,fxKey:S}}),C=new Map(S.map(e=>[e.request.candidate.tradePlanId,e])),w=new Map(m),T=new Map(h),E=new Map(g),D=new Map(_),O=new Map(v),k=new Map,A=new Map,j=new Map,M=new Map,N=new Map,P=[],F=n.map(e=>e.candidate),I=Ai(F,u),L=I;if(l!==void 0){let e=e=>{let t=l.fxLimitedOwnQuantityByPlan.get(e.tradePlanId);return t>d&&t>=p},t=Ai(F.filter(e),u);l.actualPlanOrder.push(...t.map(e=>e.tradePlanId)),l.hasRankConflict=I.filter(e).some((e,n)=>e.tradePlanId!==t[n].tradePlanId);let n=ha(I,l.actualPlanOrder),r=Array.from({length:t.length+1},()=>[]);for(let t of I)e(t)||r[n.get(t.tradePlanId)].push(t);L=[];for(let[e,n]of t.entries()){for(let t of r[e])L.push(t);L.push(n)}for(let e of r[t.length])L.push(e)}let ee=0;for(let e of L){let t=C.get(e.tradePlanId),n=e.linkId,r=m.get(t.stockKey),i=h.get(t.demandKey),o=g.get(t.cashKey),u=v.get(n),b=t.fxKey===null?1/0:_.get(t.fxKey),x=t.request.cargoWeightPerUnit,S=t.request.landedGrossUnitCostDest,w=t.fxKey===null?0:e.sourceSellerNetUnitPrice,T=a.has(n),E=y.get(n),D=0,O=0,F=0,I=0,L=T?E?null:`LINK_UNUSABLE`:`LINK_NOT_ELIGIBLE`;if(L===null){let n=l===void 0?e.maximumOwnQuantity:l.fxLimitedOwnQuantityByPlan.get(e.tradePlanId);if(l!==void 0&&t.fxKey!==null){let t=Math.min(e.maximumOwnQuantity,r,i,u/x,S>0?o/S:1/0);ca(t,`Phase-7 pre-FX regional attempt`),t>d&&t>=p&&l.attempts.push(Object.freeze({tradePlanId:e.tradePlanId,sourceCurrencyId:e.sourceCurrencyId,destinationCurrencyId:e.destinationCurrencyId,desiredRegionalQuantity:t,actualPrefixLength:ee}))}if(D=Math.min(n,r,i,u/x,s?.get(e.tradePlanId)??1/0,S>0?o/S:1/0,w>0?b/w:1/0),!Number.isFinite(D)||D<0)throw Error(`Phase-7 aggregate allocated quantity must be finite and non-negative`);if(D<=d||D<p)L=`INSUFFICIENT_SHARED_RESIDUAL`,D=0;else{let e=!1;for(let n=0;n<8;n++){if(O=Ti(D,x),F=D*S,I=D*w,O===0||S>0&&F===0||t.fxKey!==null&&I===0)throw Error(`Phase-7 aggregate required positive resource use lost numeric precision`);if(Number.isFinite(F)&&Number.isFinite(I)&&O<=u&&F<=o&&I<=b){e=!0;break}D*=1-2**-52}if(!e)throw Error(`Phase-7 aggregate cannot safely round a shared reservation`);(D<=d||D<p)&&(L=`INSUFFICIENT_SHARED_RESIDUAL`,D=O=F=I=0)}}if(c){let n=D;if(D=yield{tradePlanId:e.tradePlanId,quantity:n},ca(D,`Phase-7 joint matched quantity`),D>n||D>0&&(D<=d||D<p))throw Error(`Phase-7 joint matched quantity exceeds regional ceiling or violates minimum`);if(O=D===0?0:Ti(D,x),F=D*S,I=D*w,D>0&&(O===0||S>0&&F===0||O>u||F>o||t.fxKey!==null&&(I===0||!Number.isFinite(I)||I>b)||!Number.isFinite(F)))throw Error(`Phase-7 joint matched quantity cannot safely debit regional resources`);D===0&&L===null&&(L=`INSUFFICIENT_SHARED_RESIDUAL`)}if(D>0){let e=fa(r,D,`export stock`,d),a=fa(i,D,`import demand`,d),s=fa(o,F,`buyer cash`,f),c=fa(u,O,`cargo weight`,d),l=t.fxKey===null?null:fa(b,I,`FX pool output`,f);m.set(t.stockKey,e),h.set(t.demandKey,a),g.set(t.cashKey,s),v.set(n,c),t.fxKey!==null&&_.set(t.fxKey,l),pa(k,t.stockKey,D),pa(A,t.demandKey,D),pa(j,t.cashKey,F),pa(M,n,O),t.fxKey!==null&&pa(N,t.fxKey,I)}P.push({tradePlanId:e.tradePlanId,linkId:n,goodId:e.goodId,allocatedQuantity:D,cargoWeightReserved:O,buyerCashReservedDest:F,fxPoolOutputReservedSource:I,refusal:L}),l!==void 0&&l.actualPlanOrder[ee]===e.tradePlanId&&ee++}return ma(w,m,k,`export stock`,d),ma(T,h,A,`import demand`,d),ma(E,g,j,`buyer cash`,f),ma(O,v,M,`cargo weight`,d),ma(D,_,N,`FX pool output`,f),{reservations:P,remainingExportableByOriginGood:m,remainingImportDemandByDestinationGood:h,remainingBuyerCashByDestinationCurrency:g,remainingFxOutputByPairCurrency:_,remainingCargoWeightByLink:new Map([...v].sort(([e],[t])=>sa(e,t)))}}function _a(...e){let t=ga(...e).next();if(!t.done)throw Error(`unexpected suspended Phase-7 regional allocation`);return t.value}function va(e,t,n,r,i,a){return _a(e,t,n,r,i,a,!1)}function ya(e,t,n,r,i,a,o,s,c){let l=new Set(n.map(e=>e.candidate.tradePlanId));for(let e of o.keys())if(!l.has(e))throw Error(`Phase-7 attempt bound for unknown plan`);let u=new Map(c);for(let[e,n]of u){let r=o.get(e);if(!l.has(e)||r===void 0||!Number.isFinite(n)||n<=t.numeric.quantityEpsilon||n<t.trade.shipmentMinimumQuantity||n>r)throw Error(`Phase-7 invalid actual attempt concrete quantity ceiling`)}let d=[],f={fxLimitedOwnQuantityByPlan:new Map(o),attempts:d,actualPlanOrder:[],hasRankConflict:!1},p;if(s===void 0)p=_a(e,t,n,r,i,a,!1,u,!1,f);else{for(let e of s.actorsByPlan.keys())if(!l.has(e))throw Error(`Phase-7 joint actor inputs for unknown plan`);let o=ga(e,t,n,r,i,a,!1,u,!0,f),c=o.next(),d=new Set(f.actualPlanOrder),m=()=>{for(;!c.done&&!d.has(c.value.tradePlanId);){if(c.value.quantity!==0)throw Error(`Phase-7 excluded attempt has a finite regional ceiling`);c=o.next(0)}};if(m(),ra(n.filter(e=>d.has(e.candidate.tradePlanId)).map(e=>{let t=e.candidate.tradePlanId,n=s.actorsByPlan.get(t);if(!n)throw Error(`missing Phase-7 finite actor inputs for `+t);return{candidate:e.candidate,sellers:n.sellers,buyers:n.buyers,landedGrossUnitCostDest:e.landedGrossUnitCostDest,desiredRegionalQuantity:u.get(t)??f.fxLimitedOwnQuantityByPlan.get(t)}}),s.budgets,t.numeric.rateEpsilon,t.numeric.quantityEpsilon,t.numeric.moneyEpsilon,t.trade.shipmentMinimumQuantity,{resolveRegionalCeiling(e,t){if(c.done||c.value.tradePlanId!==e||c.value.quantity>t)throw Error(`Phase-7 finite joint regional and actor rank mismatch`);return c.value.quantity},recordMatchedQuantity(e,t){if(c.done||c.value.tradePlanId!==e)throw Error(`Phase-7 finite joint regional and actor record mismatch`);c=o.next(t),m()}}),!c.done)throw Error(`Phase-7 finite joint allocation did not finish`);p=c.value}return{aggregate:p,attempts:Object.freeze(d),actualPlanOrder:Object.freeze(f.actualPlanOrder),hasRankConflict:f.hasRankConflict}}function ba(e,t,n){let{rateEpsilon:r,quantityEpsilon:i,moneyEpsilon:a}=n.numeric,o=n.trade.shipmentMinimumQuantity;if(r===void 0||i===void 0||a===void 0||o===void 0)throw Error(`Phase-7 actual-prefix preview requires resolved tolerances`);function s(e,t){ca(e,`Phase-7 actual-prefix opening intent residual`);let n=t??e;if(ca(n,`Phase-7 actual-prefix intent residual`),n>e)throw Error(`Phase-7 actual-prefix intent residual increased`);return n}return ra([{...e,sellers:e.sellers.map(e=>({...e,residualQuantity:s(e.residualQuantity,t.remainingSellerByIntent.get(e.intent.id))})),buyers:e.buyers.map(e=>{if(e.remainingBuyerSpend===void 0)throw Error(`Phase-7 actual-prefix preview missing opening buyer spend`);return{...e,residualQuantity:s(e.residualQuantity,t.remainingBuyerByIntent.get(e.intent.id)),remainingBuyerSpend:s(e.remainingBuyerSpend,t.remainingBuyerSpendByIntent.get(e.intent.id))}})}],{sellerExportableByEndpoint:t.remainingSellerByEndpoint,buyerCashByActorCurrency:t.remainingBuyerCashByActorCurrency},r,i,a,o)}function xa(e,t,n,r,i){let{rateEpsilon:a,quantityEpsilon:o,moneyEpsilon:s}=i.numeric;if(a===void 0||o===void 0||s===void 0)throw Error(`Phase-7 actual attempts require resolved tolerances`);let c=new Map(t.map(e=>[e.candidate.tradePlanId,e])),l=new Map(n.map(e=>[e.candidate.tradePlanId,e])),u=new Map(e.aggregate.reservations.map(e=>[e.tradePlanId,e]));if(c.size!==t.length||l.size!==n.length||u.size!==e.aggregate.reservations.length||e.actualPlanOrder.length!==t.length||new Set(e.actualPlanOrder).size!==t.length)throw Error(`Phase-7 actual attempt plan identity mismatch`);for(let t of e.actualPlanOrder){let e=c.get(t)?.reservation,n=u.get(t);if(!e||!n||e.tradePlanId!==n.tradePlanId||e.linkId!==n.linkId||e.goodId!==n.goodId||e.allocatedQuantity!==n.allocatedQuantity||e.cargoWeightReserved!==n.cargoWeightReserved||e.buyerCashReservedDest!==n.buyerCashReservedDest||e.fxPoolOutputReservedSource!==n.fxPoolOutputReservedSource||e.refusal!==n.refusal)throw Error(`Phase-7 actual attempt reservation mismatch`)}for(let t of e.aggregate.reservations)if(!c.has(t.tradePlanId)&&t.allocatedQuantity!==0)throw Error(`Phase-7 excluded attempt has an actual reservation`);let d=Ai(n.map(e=>e.candidate),a),f=d.filter(e=>c.has(e.tradePlanId));if(f.length!==t.length||e.hasRankConflict!==f.some((t,n)=>t.tradePlanId!==e.actualPlanOrder[n]))throw Error(`Phase-7 actual attempt rank conflict evidence mismatch`);let p=ha(d,e.actualPlanOrder),m=na(t,r,a,o,s,new Set(e.attempts.map(e=>e.actualPrefixLength)));if(m.actualPlanOrder.some((t,n)=>t!==e.actualPlanOrder[n]))throw Error(`Phase-7 actual attempt actor order mismatch`);let h=new Set,g=[];for(let t of e.attempts){let e=l.get(t.tradePlanId),n=m.prefixes.get(t.actualPrefixLength);if(!e||!n||h.has(t.tradePlanId)||p.get(t.tradePlanId)!==t.actualPrefixLength||e.candidate.sourceCurrencyId!==t.sourceCurrencyId||e.candidate.destinationCurrencyId!==t.destinationCurrencyId||t.sourceCurrencyId===t.destinationCurrencyId||t.desiredRegionalQuantity>e.desiredRegionalQuantity)throw Error(`Phase-7 actual attempt identity or prefix mismatch`);h.add(t.tradePlanId),g.push(...ba({...e,desiredRegionalQuantity:t.desiredRegionalQuantity},n,i))}return Object.freeze(g)}function Sa(e,t){if(!Number.isFinite(e)||e<0)throw Error(t+` must be finite and non-negative`)}function Ca(e,t,n){let r=new Map,i=new Map;for(let[,n]of[...t].sort(([e],[t])=>e<t?-1:+(e>t))){for(let t of n.sellers){if(De(t.intent),t.intent.side!==`SELL`||!e.regions.has(t.intent.regionId))throw Error(`Phase-7 live seller must reference a known SELL region`);r.set(Ki(t.intent),t.intent)}for(let t of n.buyers){De(t.intent);let n=e.regions.get(t.intent.regionId);if(t.intent.side!==`BUY`||!n)throw Error(`Phase-7 live buyer must reference a known BUY region`);let r=n.settlementCurrencyId;i.set(qi(t.intent.actor,r),{actor:t.intent.actor,currencyId:r})}}let a=e.simulationConfig.numeric.quantityEpsilon;if(a===void 0||!Number.isFinite(a)||a<0)throw Error(`Phase-7 live seller requires resolved quantity epsilon`);let o=new Map;for(let[t,i]of[...r].sort(([e],[t])=>e<t?-1:+(e>t))){if(!n.has(t))throw Error(`Phase-7 live seller missing explicit protected stock for `+t);let r=Ze(e,i.actor,i.inventoryBucket??`GENERAL`,`seller`).get(i.goodId)??0,s=n.get(t);if(Sa(r,`live seller stock`),Sa(s,`protected seller stock`),s>r)throw Error(`Phase-7 protected seller stock exceeds live inventory`);let c=r-s,l=r-c;if(!Number.isFinite(c)||s>0&&(c===r||Math.abs(l-s)>a))throw Error(`Phase-7 seller exportable quantity lost numeric precision`);o.set(t,c)}let s=new Map;for(let[t,n]of[...i].sort(([e],[t])=>e<t?-1:+(e>t))){let r=ct(e,n.actor).get(n.currencyId)??0;Sa(r,`live buyer cash`),s.set(t,r)}return{sellerExportableByEndpoint:o,buyerCashByActorCurrency:s}}function wa(e,t,n){let r=Mi(e,t,n.opportunities,n.infrastructureFactors,n.eligibleDirectedLinkIdsAtPhase1,n.scorePolicy),i=new Map(n.opportunities.map(e=>[e.planId,e])),a=n.concreteQuantityCeilings,o=new Map(r.map(e=>[e.tradePlanId,e]));for(let[e,n]of a??[]){let r=o.get(e);if(!r||!Number.isFinite(n)||n<=t.numeric.quantityEpsilon||n<t.trade.shipmentMinimumQuantity||n>r.maximumOwnQuantity)throw Error(`Phase-7 invalid concrete quantity ceiling`)}let s=r.map(e=>{let t=i.get(e.tradePlanId);if(!t)throw Error(`Phase-7 selected candidate has no original quote`);let r=a?.get(e.tradePlanId);return{candidate:r===void 0?e:{...e,maximumOwnQuantity:r},cargoWeightPerUnit:t.cargoWeightPerUnit,landedGrossUnitCostDest:t.landedGrossUnitCostDest,...n.fxPairIdByTradePlanId?.has(e.tradePlanId)?{fxPoolPairId:n.fxPairIdByTradePlanId.get(e.tradePlanId)}:{}}}),c=va(e,t,s,n.aggregateBudgets,n.infrastructureFactors,n.eligibleDirectedLinkIdsAtPhase1),l=new Map(c.reservations.map(e=>[e.tradePlanId,e])),u=s.map(({candidate:e,landedGrossUnitCostDest:t})=>{let r=l.get(e.tradePlanId),i=n.actorsByTradePlanId.get(e.tradePlanId);if(!r||!i)throw Error(`Phase-7 selected trade lacks reservation or actor residual evidence`);return{candidate:e,reservation:r,sellers:i.sellers,buyers:i.buyers,landedGrossUnitCostDest:t}}),{rateEpsilon:d,quantityEpsilon:f,moneyEpsilon:p}=t.numeric;if(d===void 0||f===void 0||p===void 0)throw Error(`Phase-7 prepared trade plan requires resolved numeric tolerances`);try{return{rankedCandidates:r,aggregate:c,actorMatches:ta(u,n.actorBudgets,d,f,p)}}catch(e){if(a!==void 0&&e instanceof Hi){let t=l.get(e.tradePlanId);if(t&&t.allocatedQuantity>0)throw new Ta(e,t.allocatedQuantity)}throw e}}var Ta=class extends Hi{attemptedQuantity;constructor(e,t){super(e.tradePlanId,e.intentId,e.budgetKind),this.attemptedQuantity=t}},Ea=class extends Error{tradePlanId;constructor(e,t){super(`Phase-7 actual lot `+t+` lost numeric precision`),this.tradePlanId=e,this.name=`Phase7UnobservableQuotedDebitError`}},Da=class extends Error{tradePlanId;constructor(e,t){super(`Phase-7 resized FX quote cannot replay: `+t),this.tradePlanId=e,this.name=`Phase7QuotedFxReplayError`}};function Oa(e){let t=new DataView(new ArrayBuffer(8));return t.setFloat64(0,e),t.setBigUint64(0,t.getBigUint64(0)-1n),t.getFloat64(0)}function ka(e,t,n,r){if(n.concreteQuantityCeilings!==void 0)throw Error(`Phase-7 quotation sizing requires original opening evidence`);let i=new Map,a=new Map;for(;;){let o;try{o=wa(e,t,{...n,concreteQuantityCeilings:i});let a=r(o,i);return{preparedPlan:o,preflightResult:a,concreteQuantityCeilings:new Map(i)}}catch(e){let n,r;if(e instanceof Ta)n=e.tradePlanId,r=e.attemptedQuantity;else if((e instanceof Ea||e instanceof Da)&&i.has(e.tradePlanId))n=e.tradePlanId,r=o?.aggregate.reservations.find(e=>e.tradePlanId===n)?.allocatedQuantity;else throw e;let s=a.get(n)??0;if(s>=24||r===void 0||!Number.isFinite(r)||r<=0)throw e;let c=Oa(r);if(!(c<(i.get(n)??1/0))||c<=t.numeric.quantityEpsilon||c<t.trade.shipmentMinimumQuantity)throw e;i.set(n,c),a.set(n,s+1)}}}function Aa(e,t){return JSON.stringify([e,t])}var ja=1e-9;function Ma(e,t,n,r,i,a){let o=r-n,s=-(n-(r-o)+(i-o));if(!Number.isFinite(s)||Math.abs(s)>ja)throw Error(`FX ${a} reservation cannot reconcile at money precision`);let c=e.get(t)??{sum:0,correction:0},l=c.sum+s,u=c.correction+(Math.abs(c.sum)>=Math.abs(s)?c.sum-l+s:s-l+c.sum);if(!Number.isFinite(l)||!Number.isFinite(u)||Math.abs(l+u)>ja)throw Error(`FX ${a} cumulative reservation cannot reconcile at money precision`);e.set(t,{sum:l,correction:u})}function Na(e,t,n){let r=n+t;if(!Number.isFinite(r)||r>e)return!1;if(r<e)return!0;let i=r-n;return n-(r-i)+(t-i)<=0}function Pa(e){if(!(e>0)||!Number.isFinite(e))throw Error(`FX output budget must be finite and positive`);let t=new DataView(new ArrayBuffer(8));return t.setFloat64(0,e,!1),t.setBigUint64(0,t.getBigUint64(0,!1)-1n,!1),t.getFloat64(0,!1)}function Fa(e,t){let n=e-t;if(n>0&&!Na(e,t,n)&&(n=Pa(n)),!Number.isFinite(n)||n<0||!Na(e,t,n))throw Error(`FX output budget cannot preserve pool reserve floor at numeric precision`);return n}function Ia(e,t){if(!Number.isFinite(e)||e<0)throw Error(t+` must be finite and non-negative`)}function La(e,t){if(!Number.isFinite(e)||e<=0)throw Error(t+` must be finite and positive`)}function Ra(e,t){return e<t?-1:+(e>t)}function za(e){if(!e||typeof e.pairId!=`string`||!e.pairId.trim())throw Error(`FX pool requires a nonempty pairId`);if(!e.baseCurrencyId||!e.quoteCurrencyId||e.baseCurrencyId===e.quoteCurrencyId)throw Error(`FX pool requires distinct explicit base/quote currencies`);if(!(e.cash instanceof Map)||e.cash.size!==2||!e.cash.has(e.baseCurrencyId)||!e.cash.has(e.quoteCurrencyId))throw Error(`FX pool cash must contain exactly its base and quote currency`);if(La(e.spotRateQuotePerBase,`FX spot`),Ia(e.transactionSpread,`FX spread`),e.transactionSpread>=1)throw Error(`FX spread must be less than one`);Ia(e.minOperationalReserveBase,`FX base floor`),Ia(e.minOperationalReserveQuote,`FX quote floor`);for(let t of[e.baseCurrencyId,e.quoteCurrencyId])Ia(e.cash.get(t),`FX cash`);if(e.cash.get(e.baseCurrencyId)<e.minOperationalReserveBase||e.cash.get(e.quoteCurrencyId)<e.minOperationalReserveQuote)throw Error(`FX pool starts below an operational reserve floor`)}function Ba(e,t,n){if(t===e.baseCurrencyId&&n===e.quoteCurrencyId)return`BASE_TO_QUOTE`;if(t===e.quoteCurrencyId&&n===e.baseCurrencyId)return`QUOTE_TO_BASE`;throw Error(`FX quote currencies do not match the explicit pool pair/direction`)}function Va(e,t,n,r,i={}){za(e);let a=Ba(e,t,n);Ia(r,`desired FX output`),i.maxInputAmount!==void 0&&Ia(i.maxInputAmount,`FX max input`);let o=i.reservedOutputAmount??0;Ia(o,`prior FX output reservation`);let s=a===`BASE_TO_QUOTE`?e.minOperationalReserveQuote:e.minOperationalReserveBase,c=e.cash.get(n),l=Fa(c,s);if(o>l||!Na(c,s,o))throw Error(`prior FX reservations exceed the operational pool output`);let u=l-o;if(o>0&&u===l)throw Error(`FX reservation cannot be represented at pool precision`);let d=Fa(l,o),f=a===`BASE_TO_QUOTE`?1/(e.spotRateQuotePerBase*(1-e.transactionSpread)):e.spotRateQuotePerBase*(1+e.transactionSpread);La(f,`FX input per output`);let p=r*f;Ia(p,`required desired FX input`);let m=i.maxInputAmount===void 0?null:i.maxInputAmount/f;m!==null&&Ia(m,`input-limited FX output`);let h=Math.min(r,d,m??1/0),g=h*f;if(Ia(g,`required feasible FX input`),i.maxInputAmount!==void 0&&g>i.maxInputAmount&&(h*=1-2**-52,g=h*f),!Number.isFinite(h)||h<0||!Number.isFinite(g)||g<0||h>d||!Na(c,s,o+h)||i.maxInputAmount!==void 0&&g>i.maxInputAmount)throw Error(`FX quote would exceed cash/reserve or lose numeric precision`);if(h>0&&g===0)throw Error(`FX positive output has unrepresentable zero input cost`);return{pairId:e.pairId,direction:a,spotRate:e.spotRateQuotePerBase,spread:e.transactionSpread,desiredOutputAmount:r,requiredInputAmountAtDesiredOutput:p,maxOutputByPoolReserve:d,maxOutputByProvidedInput:m,feasibleOutputAmount:h,requiredInputForFeasibleOutput:g,reserveLimited:d<r}}function Ha(e,t,n,r){if(!Number.isSafeInteger(r)||r<0)throw Error(`FX reservation tick must be a nonnegative safe integer`);if(za(e),!(n instanceof Map))throw Error(`FX reservation requires explicit actor input cash budgets`);let i=new Set;for(let r of t){if(typeof r.requestId!=`string`||!r.requestId.trim()||i.has(r.requestId)||typeof r.payerKey!=`string`||!r.payerKey.trim())throw Error(`FX request IDs must be unique; payer keys must be nonempty`);if(i.add(r.requestId),!Number.isFinite(r.priority))throw Error(`FX priority must be finite`);La(r.desiredOutputAmount,`FX request desired output`),Ia(r.maxInputAmount,`FX request max input`),Ba(e,r.fromCurrencyId,r.toCurrencyId);let t=Aa(r.payerKey,r.fromCurrencyId);if(!n.has(t))throw Error(`missing FX payer cash budget for `+t);Ia(n.get(t),`FX payer cash`)}let a=new Map,o=new Map,s=new Map,c=new Map,l=new Map,u=(e,t,n)=>{let r=t+n;return Ma(l,e,t,r,n,`pressure ${e}`),r},d=[],f=0,p=0,m=0,h=0;for(let i of[...t].sort((e,t)=>t.priority-e.priority||Ra(e.requestId,t.requestId))){let t=Aa(i.payerKey,i.fromCurrencyId),l=n.get(t),g=o.get(t)??0,_=l-g;if(_<0)throw Error(`FX payer reservation overdraw`);let v=Va(e,i.fromCurrencyId,i.toCurrencyId,i.desiredOutputAmount,{maxInputAmount:Math.min(i.maxInputAmount,_),reservedOutputAmount:a.get(i.toCurrencyId)??0}),y=g+v.requiredInputForFeasibleOutput,b=a.get(i.toCurrencyId)??0,x=b+v.feasibleOutputAmount,S=i.toCurrencyId===e.baseCurrencyId?e.minOperationalReserveBase:e.minOperationalReserveQuote,C=e.cash.get(i.toCurrencyId),w=Fa(C,S);if(y>l||x>w||!Na(C,S,x)||!Number.isFinite(y)||!Number.isFinite(x)||v.feasibleOutputAmount>0&&!(v.requiredInputForFeasibleOutput>0)||v.requiredInputForFeasibleOutput>0&&y===g||v.feasibleOutputAmount>0&&x===b)throw Error(`FX reservation would overdraw or disappear at budget precision`);Ma(s,t,g,y,v.requiredInputForFeasibleOutput,`payer input`),Ma(c,i.toCurrencyId,b,x,v.feasibleOutputAmount,`pool output`),o.set(t,y),a.set(i.toCurrencyId,x),d.push({tick:r,requestId:i.requestId,payerKey:i.payerKey,quote:v}),v.direction===`BASE_TO_QUOTE`?(p=u(`desired supply of base`,p,v.requiredInputAmountAtDesiredOutput),h=u(`filled supply of base`,h,v.requiredInputForFeasibleOutput)):(f=u(`desired demand for base`,f,i.desiredOutputAmount),m=u(`filled demand for base`,m,v.feasibleOutputAmount))}for(let e of[f,p,m,h])Ia(e,`FX pressure`);return{reservations:d,reservedOutputByCurrency:a,reservedInputByPayerCurrency:o,pressure:{desiredDemandForBase:f,desiredSupplyOfBase:p,filledDemandForBase:m,filledSupplyOfBase:h}}}function Ua(e,t){if(typeof t!=`string`||!t.trim())throw Error(`FX pairId must be a nonempty string`);let n;for(let[r,i]of e.monetaryAuthorities){let a=i.fxPools.get(t);if(a){if(n)throw Error(`FX pair ${t} has duplicate canonical pool owners`);if(a.pairId!==t||i.authorityId!==r||i.currencyId!==a.baseCurrencyId||e.currencies.get(a.baseCurrencyId)?.issuerAuthorityId!==r)throw Error(`FX pair ${t} is not owned by the base-currency issuer`);n={owningAuthorityId:r,pool:a}}}if(!n)throw Error(`Unknown canonical FX pair: ${t}`);return n}function Wa(e,t,n,r,i,a={}){let{pool:o}=Ua(e,t);return Va(o,n,r,i,a)}function Ga(e,t){if(!Number.isFinite(e)||e<0)throw Error(`${t} must be non-negative and finite`)}function Ka(e,t,n,r,i,a){let o=i.trade.transportConditionMinimum;if(o===void 0||!Number.isFinite(o)||o<0||o>1)throw Error(`TradeConfig.transportConditionMinimum must be resolved in [0,1]`);let{minimumConditionForCost:s,maximumConditionCostMultiplier:c}=a;if(!Number.isFinite(s)||s<=0||s>1)throw Error(`minimumConditionForCost must be finite in (0,1]`);if(!Number.isFinite(c)||c<1)throw Error(`maximumConditionCostMultiplier must be finite and >= 1`);let{condition:l,baseTransportCost:u}=t.seed;if(!Number.isFinite(l)||l<0||l>1)throw Error(`TransportLink.condition must be finite in [0,1]`);if(l<o)throw Error(`transport link is below the operational condition threshold`);Ga(u,`TransportLink.baseTransportCost`);let d=e.regions.get(t.toRegionId);if(!d)throw Error(`transport link destination region is missing`);let f=Ti(n,r);if(n>0&&f===0)throw Error(`positive cargo capacity use is not representable`);let p=Math.min(1/Math.max(l,s),c),m=f*u*p;if(Ga(m,`transport fee`),f>0&&u>0&&m===0)throw Error(`positive transport fee is not representable`);let h=t.feeReceiver??null;if(m>0&&h===null)throw Error(`positive transport fee requires an explicit feeReceiver`);return{destinationCurrencyId:d.settlementCurrencyId,receiver:h,cargoCapacityUsed:f,conditionCostMultiplier:p,amount:m}}function qa(e,t){return JSON.stringify([e,t])}function Ja(e,t){return JSON.stringify([e,t])}function K(e,t){return e<t?-1:+(e>t)}function Ya(e,t){if(!Number.isFinite(e)||e<0)throw Error(`Phase-7 live opportunity `+t+` must be finite and non-negative`)}function Xa(e,t,n,r){let i=e+t;if(!Number.isFinite(i)||t>0&&(i===e||Math.abs(i-e-t)>n))throw Error(`Phase-7 live opportunity `+r+` lost numeric precision`);return i}function Za(e,t,n,r,i){e.set(t,Xa(e.get(t)??0,n,r,i))}function Qa(e){return[...e].sort((e,n)=>K(t(e.intent.actor),t(n.intent.actor))||K(e.intent.id,n.intent.id))}function $a(e,t,n){let r=t.effectiveJurisdictionByRegion;if(t.phase!==7||!(r instanceof Map))throw Error(`Phase-7 live legal quote requires current Phase-1 jurisdiction evidence`);for(let t of[...n].sort((e,t)=>K(e.linkId,t.linkId)||K(e.goodId,t.goodId)||K(e.planId,t.planId))){let n=e.regions.get(t.originRegionId),i=e.regions.get(t.destinationRegionId);if(!n||!i)throw Error(`Phase-7 live legal quote references an unknown Region`);if(!r.has(n.regionId)||!r.has(i.regionId))throw Error(`Phase-7 live legal quote missing current Phase-1 jurisdiction`);let a=r.get(n.regionId),o=r.get(i.regionId);if(a!==n.controllerStateId||o!==i.controllerStateId)throw Error(`Phase-7 live legal quote disagrees with activated Phase-1 jurisdiction`);if(a!==null&&!e.states.has(a)||o!==null&&!e.states.has(o))throw Error(`Phase-7 live legal quote references an unknown controlling State`);if((a===o||o===null)&&t.estimatedTariffRate!==0)throw Error(`Phase-7 live legal quote cannot charge a tariff without a destination-State border`)}if(r.size!==e.regions.size||[...e.regions].some(([t,n])=>!r.has(t)||r.get(t)!==n.controllerStateId||n.controllerStateId!==null&&!e.states.has(n.controllerStateId)))throw Error(`Phase-7 live legal quote has incomplete/stale world-wide Phase-1 jurisdiction`)}function eo(e,t,n){$a(e,t,n);let r=t.phase1ImportTariffs;if(r!==void 0&&(!Number.isSafeInteger(t.tick)||t.tick<0||r.tick!==t.tick||!(r.ratesByDestinationStateGood instanceof Map)))throw Error(`Phase-7 import tariff requires a current-tick frozen Phase-1 policy snapshot`);return[...n].sort((e,t)=>K(e.linkId,t.linkId)||K(e.goodId,t.goodId)||K(e.planId,t.planId)).map(t=>{let n=e.regions.get(t.originRegionId),i=e.regions.get(t.destinationRegionId),a=0;if(i.controllerStateId!==null&&i.controllerStateId!==n.controllerStateId){if(!r)throw Error(`Phase-7 cross-border import tariff requires frozen Phase-1 policy evidence`);let e=Ja(i.controllerStateId,t.goodId);if(!r.ratesByDestinationStateGood.has(e))throw Error(`Phase-7 cross-border import tariff missing destination State/good policy rate`);if(a=r.ratesByDestinationStateGood.get(e),!Number.isFinite(a)||a<0)throw Error(`Phase-7 cross-border import tariff policy rate must be finite and non-negative`)}return{...t,estimatedTariffRate:a}})}function to(e,t,n,r){if(t.phase!==7||!(t.effectiveJurisdictionByRegion instanceof Map))throw Error(`Phase-7 gross reference requires current Phase-1 jurisdiction`);let i=t.phase1ConsumptionTaxes;if(i!==void 0&&(!Number.isSafeInteger(t.tick)||t.tick<0||i.tick!==t.tick||!(i.ratesByDestinationStateGood instanceof Map)||!(i.collectionEfficiencyByState instanceof Map)))throw Error(`Phase-7 gross reference requires a current-tick frozen tax-policy snapshot`);let a=new Map;for(let{intent:n,residualQuantity:i}of Qa(r)){if(n.side!==`BUY`||i<=0)continue;let r=e.regions.get(n.regionId);if(!r||!t.effectiveJurisdictionByRegion.has(n.regionId)||t.effectiveJurisdictionByRegion.get(n.regionId)!==r.controllerStateId)throw Error(`Phase-7 gross reference requires activated destination jurisdiction`);let o=r.controllerStateId,s=o!==null&&n.actor.type===`STATE`&&n.actor.stateId===o&&n.purpose===`PUBLIC_PROCUREMENT`,c=ia(n.regionId,n.goodId),l=a.get(c)??new Set;l.add(s?`EXEMPT`:`TAXED`),a.set(c,l)}return[...n].sort((e,t)=>K(e.linkId,t.linkId)||K(e.goodId,t.goodId)||K(e.planId,t.planId)).map(n=>{let r=e.regions.get(n.destinationRegionId);if(!r||!t.effectiveJurisdictionByRegion.has(r.regionId)||t.effectiveJurisdictionByRegion.get(r.regionId)!==r.controllerStateId)throw Error(`Phase-7 gross reference requires activated destination jurisdiction`);let o=n.destinationReferenceNetUnitPrice;if(!Number.isFinite(o)||o<=0)throw Error(`Phase-7 gross reference requires a positive finite Phase-6 net price`);let s=r.controllerStateId;if(s===null)return{...n,destinationReferenceGrossUnitPrice:o};if(!e.states.has(s))throw Error(`Phase-7 gross reference references an unknown destination State`);let c=a.get(ia(n.destinationRegionId,n.goodId));if(c?.size===2)throw Error(`Phase-7 gross reference cannot mix taxable and exempt buyer classes`);if(!i)throw Error(`Phase-7 gross reference requires frozen Phase-1 consumption-tax policy`);let l=qa(s,n.goodId);if(!i.ratesByDestinationStateGood.has(l)||!i.collectionEfficiencyByState.has(s))throw Error(`Phase-7 gross reference missing destination State tax-policy evidence`);let u=i.ratesByDestinationStateGood.get(l),d=i.collectionEfficiencyByState.get(s);if(!Number.isFinite(u)||u<0||u>1||!Number.isFinite(d)||d<0||d>1)throw Error(`Phase-7 gross reference tax policy must be finite in [0, 1]`);let f=c?.has(`EXEMPT`)?0:o*u*d,p=o+f;if(!Number.isFinite(p)||p<o||f>0&&p===o)throw Error(`Phase-7 gross reference tax-inclusive price lost money precision`);return{...n,destinationReferenceGrossUnitPrice:p}})}function no(e,t,n,r){if(!(r instanceof Map)||n!==void 0&&!(n instanceof Map))throw Error(`Phase-7 live FX requires explicit tick-local budgets and pair IDs`);let i=new Map;for(let a of[...t].sort((e,t)=>K(e.planId,t.planId)||K(e.linkId,t.linkId))){let t=e.regions.get(a.originRegionId),o=e.regions.get(a.destinationRegionId);if(!t||!o)throw Error(`Phase-7 live FX quote references unknown Regions`);let s=n?.get(a.planId);if(t.settlementCurrencyId===o.settlementCurrencyId){if(s!==void 0)throw Error(`Phase-7 live same-currency quote must not reserve FX`);continue}if(!s||!s.trim())throw Error(`Phase-7 live cross-currency quote requires an explicit FX pair`);let c=oa(s,t.settlementCurrencyId);if(!r.has(c))throw Error(`Phase-7 live FX quote missing explicit tick-local output budget`);let l=r.get(c);Ya(l,`FX available output`);let u=Wa(e,s,o.settlementCurrencyId,t.settlementCurrencyId,0).maxOutputByPoolReserve;i.set(c,Math.min(l,u))}return i}function ro(e,t,n){let r=t.transportFeeCostPolicy;if(t.phase!==7||r===void 0)throw Error(`Phase-7 transport fee requires live Phase-7 and explicit cost policy`);return[...n].sort((e,t)=>K(e.linkId,t.linkId)||K(e.goodId,t.goodId)||K(e.planId,t.planId)).map(t=>{let n=e.transportLinks.get(t.linkId);if(!n||n.fromRegionId!==t.originRegionId||n.toRegionId!==t.destinationRegionId)throw Error(`Phase-7 transport fee quote references a mismatched directed link`);let i=e.definitionRegistry.goods[t.goodId];if(!i||!i.tradable||!Number.isFinite(i.cargoWeightPerUnit)||i.cargoWeightPerUnit<=0)throw Error(`Phase-7 transport fee requires a tradable GoodDefinition with positive cargo weight`);let a=Ka(e,n,1,i.cargoWeightPerUnit,e.simulationConfig,r);return{...t,cargoWeightPerUnit:i.cargoWeightPerUnit,estimatedTransportUnitCostDest:a.amount}})}function io(e,t,n,r,i,a){if(t.phase!==7||!(t.effectiveJurisdictionByRegion instanceof Map)||!(a instanceof Map)||i!==void 0&&!(i instanceof Map))throw Error(`Phase-7 landed quote requires current Phase-1/7 and FX budget evidence`);let o=t.phase1ConsumptionTaxes,s=new Map;for(let{intent:n,residualQuantity:i}of Qa(r)){if(n.side!==`BUY`||i<=0)continue;let r=e.regions.get(n.regionId);if(!r||t.effectiveJurisdictionByRegion.get(n.regionId)!==r.controllerStateId||!t.effectiveJurisdictionByRegion.has(n.regionId))throw Error(`Phase-7 landed quote requires activated destination jurisdiction`);let a=r.controllerStateId,o=a!==null&&n.actor.type===`STATE`&&n.actor.stateId===a&&n.purpose===`PUBLIC_PROCUREMENT`,c=ia(n.regionId,n.goodId),l=s.get(c)??new Set;l.add(o?`EXEMPT`:`TAXED`),s.set(c,l)}return[...n].sort((e,t)=>K(e.linkId,t.linkId)||K(e.goodId,t.goodId)||K(e.planId,t.planId)).map(n=>{let r=e.regions.get(n.originRegionId),c=e.regions.get(n.destinationRegionId);if(!r||!c||!t.effectiveJurisdictionByRegion.has(r.regionId)||!t.effectiveJurisdictionByRegion.has(c.regionId)||t.effectiveJurisdictionByRegion.get(r.regionId)!==r.controllerStateId||t.effectiveJurisdictionByRegion.get(c.regionId)!==c.controllerStateId)throw Error(`Phase-7 landed quote requires current activated jurisdiction`);let l=n.sourceSellerNetUnitPrice,u=n.estimatedTransportUnitCostDest,d=n.estimatedTariffRate;if(!Number.isFinite(l)||l<=0||!Number.isFinite(u)||u<0||!Number.isFinite(d)||d<0||d>1)throw Error(`Phase-7 landed quote requires valid source invoice, fee and tariff`);let f=r.settlementCurrencyId,p=c.settlementCurrencyId,m=l,h=l,g=1,_,v=i?.get(n.planId);if(f===p){if(v!==void 0)throw Error(`Phase-7 landed same-currency quote must not consume FX`)}else{if(!v||!v.trim())throw Error(`Phase-7 landed cross-currency quote requires explicit FX pair`);let t=oa(v,f);if(!a.has(t))throw Error(`Phase-7 landed FX quote requires explicit tick-local output budget`);let n=a.get(t);Ya(n,`landed FX output budget`);let r=Wa(e,v,p,f,l),i=Ua(e,v).pool;if(i.baseCurrencyId===f&&i.quoteCurrencyId===p)h=l*i.spotRateQuotePerBase;else if(i.quoteCurrencyId===f&&i.baseCurrencyId===p)h=l/i.spotRateQuotePerBase;else throw Error(`Phase-7 landed FX pair does not match route currencies`);if(m=r.requiredInputAmountAtDesiredOutput,g=m/l,_=Math.min(n,r.maxOutputByPoolReserve)/l,!Number.isFinite(_)||_<0)throw Error(`Phase-7 landed FX quantity bound is invalid`)}let y=0,b=0,x=c.controllerStateId;if(x!==null){if(!e.states.has(x)||!o||o.tick!==t.tick||!(o.ratesByDestinationStateGood instanceof Map)||!(o.collectionEfficiencyByState instanceof Map))throw Error(`Phase-7 landed quote requires frozen destination tax policy`);let r=qa(x,n.goodId);if(!o.ratesByDestinationStateGood.has(r)||!o.collectionEfficiencyByState.has(x))throw Error(`Phase-7 landed quote missing destination tax-policy evidence`);let i=o.ratesByDestinationStateGood.get(r),a=o.collectionEfficiencyByState.get(x);if(!Number.isFinite(i)||i<0||i>1||!Number.isFinite(a)||a<0||a>1)throw Error(`Phase-7 landed quote tax rates must be finite in [0, 1]`);let l=s.get(ia(c.regionId,n.goodId));if(l?.size===2)throw Error(`Phase-7 landed quote cannot mix taxable and exempt buyers`);y=(h+u)*d*a,b=l?.has(`EXEMPT`)?0:h*i*a}else if(d!==0)throw Error(`Phase-7 landed quote cannot charge tariff without State treasury`);let S=u+y+b,C=m+S;if(![m,h,g,S,C].every(Number.isFinite)||m<=0||h<=0||g<=0||S<0||C<m||S>0&&C===m)throw Error(`Phase-7 landed quote lost money precision`);let{fxFeasibleQuantity:w,...T}=n;return{...T,landedGrossUnitCostDest:C,estimatedFxInputPerSourceCurrency:g,..._===void 0?{}:{fxFeasibleQuantity:_}}})}function ao(e,t,n){let r=io(e,t,to(e,t,so(e,t,oo(e,t,eo(e,t,ro(e,t,n.opportunityQuotes)))),n.residualIntents),n.residualIntents,n.fxPairIdByTradePlanId,n.fxOutputByPairCurrency),i=e.simulationConfig.numeric.quantityEpsilon,a=e.simulationConfig.numeric.moneyEpsilon;if(i===void 0||a===void 0||!Number.isFinite(i)||i<0||!Number.isFinite(a)||a<0)throw Error(`Phase-7 live opportunity requires resolved numeric tolerances`);let o=new Set,s=new Map,c=new Map,l=new Map,u=new Map,d=new Map,f=new Map;for(let t of Qa(n.residualIntents)){let n=t.intent;if(De(n),o.has(n.id))throw Error(`Phase-7 live opportunity duplicate residual intent ID`);if(o.add(n.id),!e.regions.has(n.regionId))throw Error(`Phase-7 live opportunity references an unknown intent Region`);if(Ya(t.residualQuantity,`residual quantity`),t.residualQuantity>n.desiredQuantity)throw Error(`Phase-7 live opportunity residual exceeds original intent`);let r=ia(n.regionId,n.goodId);if(n.side===`SELL`){if(t.remainingBuyerSpend!==void 0)throw Error(`Phase-7 live SELL must not carry buyer spend`);let e=Ki(n);l.set(e,Math.max(l.get(e)??0,n.minimumReserveQuantity??0));let a=s.get(r)??[];a.push(t),s.set(r,a);let o=f.get(r)??new Map;Za(o,e,t.residualQuantity,i,`seller residual`),f.set(r,o)}else{if(t.remainingBuyerSpend===void 0)throw Error(`Phase-7 live BUY requires post-Phase-4 remaining spend`);if(Ya(t.remainingBuyerSpend,`buyer remaining spend`),t.remainingBuyerSpend>(n.maxSpend??0))throw Error(`Phase-7 live BUY spend exceeds original maxSpend`);let o=c.get(r)??[];o.push(t),c.set(r,o),Za(u,r,t.residualQuantity,i,`import demand`);let s=e.regions.get(n.regionId).settlementCurrencyId,l=aa(n.regionId,s),f=qi(n.actor,s),p=d.get(l)??new Map;Za(p,f,t.remainingBuyerSpend,a,`actor spend`),d.set(l,p)}}let p=new Map,m=new Set,h=new Set;for(let t of[...r].sort((e,t)=>K(e.linkId,t.linkId)||K(e.goodId,t.goodId)||K(e.planId,t.planId))){if(m.has(t.planId)||h.has(JSON.stringify([t.linkId,t.goodId])))throw Error(`Phase-7 live opportunity duplicate plan or link/good`);m.add(t.planId),h.add(JSON.stringify([t.linkId,t.goodId]));let n=e.transportLinks.get(t.linkId);if(!n||n.fromRegionId!==t.originRegionId||n.toRegionId!==t.destinationRegionId)throw Error(`Phase-7 live opportunity references a mismatched directed link`);p.set(t.planId,{sellers:s.get(ia(t.originRegionId,t.goodId))??[],buyers:c.get(ia(t.destinationRegionId,t.goodId))??[]})}let g=Ca(e,p,l),_=new Map;for(let[e,t]of[...f].sort(([e],[t])=>K(e,t))){let n=0;for(let[e,r]of[...t].sort(([e],[t])=>K(e,t))){let t=g.sellerExportableByEndpoint.get(e);t!==void 0&&(n=Xa(n,Math.min(r,t),i,`export supply`))}_.set(e,n)}let v=new Map;for(let[e,t]of[...d].sort(([e],[t])=>K(e,t))){let n=0;for(let[e,r]of[...t].sort(([e],[t])=>K(e,t))){let t=g.buyerCashByActorCurrency.get(e);t!==void 0&&(n=Xa(n,Math.min(r,t),a,`regional buyer cash`))}v.set(e,n)}let y={exportableByOriginGood:_,importDemandByDestinationGood:u,buyerCashByDestinationCurrency:v,fxOutputByPairCurrency:no(e,r,n.fxPairIdByTradePlanId,n.fxOutputByPairCurrency)};return{opportunities:r.map(t=>{let n=ia(t.originRegionId,t.goodId),r=ia(t.destinationRegionId,t.goodId),i=e.regions.get(t.destinationRegionId)?.settlementCurrencyId;if(!i)throw Error(`Phase-7 live opportunity destination currency missing`);return{...t,exportableQuantity:_.get(n)??0,residualImportDemandQuantity:u.get(r)??0,buyerRemainingBudgetDest:v.get(aa(t.destinationRegionId,i))??0}}),scorePolicy:n.scorePolicy,infrastructureFactors:n.infrastructureFactors,eligibleDirectedLinkIdsAtPhase1:n.eligibleDirectedLinkIdsAtPhase1,aggregateBudgets:y,actorBudgets:g,actorsByTradePlanId:p,...n.fxPairIdByTradePlanId===void 0?{}:{fxPairIdByTradePlanId:n.fxPairIdByTradePlanId}}}function oo(e,t,n){if(t.phase!==7||!(t.marketPrices instanceof Map))throw Error(`Phase-7 source net price requires live Phase-7 market prices`);let r=new Map;for(let t of e.markets.values()){let e=r.get(t.seed.regionKey)??[];e.push(t),r.set(t.seed.regionKey,e)}return[...n].sort((e,t)=>K(e.linkId,t.linkId)||K(e.goodId,t.goodId)||K(e.planId,t.planId)).map(n=>{let i=e.regions.get(n.originRegionId),a=e.transportLinks.get(n.linkId);if(!i||!a||a.fromRegionId!==n.originRegionId||a.toRegionId!==n.destinationRegionId)throw Error(`Phase-7 source net price quote references a mismatched directed link or Region`);let o=r.get(i.seed.key)??[];if(o.length!==1)throw Error(`Phase-7 source net price quote requires exactly one origin LocalMarket`);let s=o[0],c=I(s.marketId,n.goodId),l=t.marketPrices.get(c)??s.priceByGood.get(n.goodId);if(l===void 0||!Number.isFinite(l)||l<=0)throw Error(`Phase-7 source net price quote requires a finite positive canonical market price`);return{...n,sourceSellerNetUnitPrice:l}})}function so(e,t,n){if(t.phase!==7||!(t.marketPrices instanceof Map))throw Error(`Phase-7 net price evidence requires live Phase-7 market prices`);let r=new Map;for(let t of e.markets.values()){let e=r.get(t.seed.regionKey)??[];e.push(t),r.set(t.seed.regionKey,e)}return[...n].sort((e,t)=>K(e.linkId,t.linkId)||K(e.goodId,t.goodId)||K(e.planId,t.planId)).map(n=>{let i=e.regions.get(n.destinationRegionId),a=e.transportLinks.get(n.linkId);if(!i||!a||a.fromRegionId!==n.originRegionId||a.toRegionId!==n.destinationRegionId)throw Error(`Phase-7 net price quote references a mismatched directed link or Region`);let o=r.get(i.seed.key)??[];if(o.length!==1)throw Error(`Phase-7 net price quote requires exactly one destination LocalMarket`);let s=o[0],c=I(s.marketId,n.goodId),l=t.marketPrices.get(c)??s.priceByGood.get(n.goodId);if(l===void 0||!Number.isFinite(l)||l<=0)throw Error(`Phase-7 net price quote requires a finite positive canonical market price`);return{...n,destinationReferenceNetUnitPrice:l}})}function co(e,t){if(!Number.isFinite(e)||e<0)throw Error(`Phase-7 actual lot `+t+` must be finite and non-negative`);return e}function lo(e,t){if(co(e,t)===0)throw Error(`Phase-7 actual lot `+t+` must be positive`);return e}function uo(e,t,n,r,i){if(co(e,r+` balance`),co(t,r+` debit`),t>e)throw Error(`Phase-7 actual lot `+r+` budget exceeded`);if(t===0)return e;let a=e-t;if(a===e)throw new Ea(i,r);if(a<0||!Number.isFinite(a)||Math.abs(e-a-t)>n)throw Error(`Phase-7 actual lot `+r+` lost numeric precision`);return a}function fo(e,t,n,r,i,a,o,s){let c=e.get(r),l=t.get(r);if(c===void 0||l===void 0)throw Error(`Phase-7 actual lot missing `+o+` authority`);co(c,o+` opening balance`);let u=uo(l,i,a,o,s),d=n.get(r),f=d?.projected??0,p=f+i;if(!Number.isFinite(p)||i>0&&p===f||Math.abs(p-f-i)>a||Math.abs(c-u-p)>a)throw Error(`Phase-7 actual lot cumulative observable `+o+` debits cannot reconcile quoted lots`);let m=_i(d?.exact??U,W(i)),h=W(c),g=W(a),_=vi(g),v=yi(yi(h,W(u)),m),y=yi(W(p),m);if(G(m,h)>0||G(v,g)>0||G(v,_)<0||G(y,g)>0||G(y,_)<0)throw Error(`Phase-7 actual lot cumulative observable `+o+` debits cannot reconcile quoted lots`);t.set(r,u),n.set(r,{projected:p,exact:m})}function po(e,t,n){let r=ao(e,t,n),{preparedPlan:i,preflightResult:a,concreteQuantityCeilings:o}=ka(e,e.simulationConfig,r,(i,a)=>mo(e,t,n,r,i,a));return{preparedPlan:i,quotes:a,concreteQuantityCeilings:o}}function mo(e,t,n,r,i,a){let o=new Map(r.opportunities.map(e=>[e.planId,e])),s=new Map(r.actorBudgets.buyerCashByActorCurrency),c=new Map(n.residualIntents.filter(e=>e.intent.side===`BUY`).map(e=>[e.intent.id,e.remainingBuyerSpend])),l=new Map(n.residualIntents.filter(e=>e.intent.side===`BUY`).map(e=>[e.intent.id,e.intent])),u=new Map(r.aggregateBudgets.fxOutputByPairCurrency),d=new Map(s),f=new Map(c),p=new Map(u),m=new Map,h=new Map,g=new Map,_=new Map,v=e.simulationConfig.numeric.moneyEpsilon,y=e.simulationConfig.numeric.quantityEpsilon;if(v===void 0||!Number.isFinite(v)||v<0||y===void 0||!Number.isFinite(y)||y<0)throw Error(`Phase-7 actual lot requires resolved money and quantity epsilons`);let b=[];for(let n of i.actorMatches.lots){let i=o.get(n.tradePlanId),x=l.get(n.buyerIntentId);if(!i||!x||x.actor.type!==n.buyer.type||x.regionId!==i.destinationRegionId||x.goodId!==i.goodId)throw Error(`Phase-7 actual lot lacks owner-matched route or buyer intent`);let S=e.regions.get(i.originRegionId),C=e.regions.get(i.destinationRegionId),w=e.transportLinks.get(i.linkId);if(!S||!C||!w||w.fromRegionId!==S.regionId||w.toRegionId!==C.regionId)throw Error(`Phase-7 actual lot has no canonical directed transport link`);let T=lo(n.quantity,`quantity`),E=lo(T*i.sourceSellerNetUnitPrice,`seller invoice`),D=Ka(e,w,T,i.cargoWeightPerUnit,e.simulationConfig,t.transportFeeCostPolicy);if(D.destinationCurrencyId!==C.settlementCurrencyId)throw Error(`Phase-7 actual lot transport fee currency mismatch`);let O=co(D.amount,`transport fee`),k=S.settlementCurrencyId,A=C.settlementCurrencyId,j=E,M=E,N=null;if(k!==A){let t=r.fxPairIdByTradePlanId?.get(n.tradePlanId);if(!t)throw Error(`Phase-7 actual lot missing canonical FX pair`);let o=oa(t,k),s=u.get(o);if(s===void 0)throw Error(`Phase-7 actual lot missing canonical FX output budget`);let c=g.get(o)?.projected??0,l=Wa(e,t,A,k,E,{reservedOutputAmount:c});if(l.feasibleOutputAmount<E||E>s)throw Error(`Phase-7 actual lot requires FX quantity shrink before dispatch`);if(j=lo(l.requiredInputAmountAtDesiredOutput,`FX input`),a.has(n.tradePlanId)){let r=e.simulationConfig.trade.shipmentMinimumQuantity??0;if(T<=y||T<r)throw new Da(n.tradePlanId,`matched quantity below dispatch minimum`);let a=Wa(e,t,A,k,E,{reservedOutputAmount:c,maxInputAmount:j});if(a.feasibleOutputAmount<E||a.requiredInputForFeasibleOutput!==j||E/i.sourceSellerNetUnitPrice<T)throw new Da(n.tradePlanId,`invoice does not survive strict FX caps`)}let d=Ua(e,t).pool;M=d.baseCurrencyId===k?E*d.spotRateQuotePerBase:E/d.spotRateQuotePerBase,lo(M,`MID invoice`),fo(p,u,g,o,E,v,`FX output`,n.tradePlanId),N=t}let P=C.controllerStateId,F=0,I=0;if(P!==null){let e=t.phase1ConsumptionTaxes,n=e?.ratesByDestinationStateGood.get(qa(P,i.goodId)),r=e?.collectionEfficiencyByState.get(P);if(e?.tick!==t.tick||n===void 0||r===void 0||!Number.isFinite(n)||n<0||n>1||!Number.isFinite(r)||r<0||r>1)throw Error(`Phase-7 actual lot missing current destination tax policy`);F=co((M+O)*i.estimatedTariffRate*r,`import tariff`),I=x.actor.type===`STATE`&&x.actor.stateId===P&&x.purpose===`PUBLIC_PROCUREMENT`?0:co(M*n*r,`consumption tax`)}else if(i.estimatedTariffRate!==0)throw Error(`Phase-7 actual lot cannot charge a tariff without treasury`);let L=lo(j+O+F+I,`buyer debit`);if(O+F+I>0&&L===j||Math.abs(L-i.landedGrossUnitCostDest*T)>v)throw Error(`Phase-7 actual lot does not reconcile reserved landed cash`);let ee=qi(n.buyer,A),te=s.get(ee),ne=c.get(n.buyerIntentId);if(te===void 0||ne===void 0)throw Error(`Phase-7 actual lot missing buyer money authority`);fo(d,s,m,ee,L,v,`buyer wallet`,n.tradePlanId),fo(f,c,h,n.buyerIntentId,L,v,`buyer intent spend`,n.tradePlanId);let R=_.get(n.tradePlanId)??{quantity:0,buyerDebit:0};_.set(n.tradePlanId,{quantity:R.quantity+T,buyerDebit:R.buyerDebit+L}),b.push({lot:n,originCurrencyId:k,destinationCurrencyId:A,destinationTreasuryStateId:P,transportFeeReceiver:D.receiver,fxPairId:N,sourceSellerNetUnitPrice:i.sourceSellerNetUnitPrice,sellerInvoiceSource:E,goodsPaymentDest:j,invoiceMidDest:M,transportFeeDest:O,importTariffDest:F,consumptionTaxDest:I,buyerDebitDest:L})}for(let e of i.aggregate.reservations){let t=_.get(e.tradePlanId)??{quantity:0,buyerDebit:0};if(!Number.isFinite(t.quantity)||!Number.isFinite(t.buyerDebit)||Math.abs(t.quantity-e.allocatedQuantity)>y||Math.abs(t.buyerDebit-e.buyerCashReservedDest)>v)throw Error(`Phase-7 actual lot bundle cannot reconcile aggregate reservation`)}return b}function ho(e,t){if(!Number.isFinite(e)||e<=0)throw Error(`Phase-7 committed residual ${t} must be finite and positive`)}function go(e,t,n,r,i,a=W(t)){if(t>e&&G(a,i)>0)throw Error(`Phase-7 committed residual ${n} exceeds remaining intent budget`);let o=Math.max(0,e-t),s=e-o;if(!Number.isFinite(o)||o<0||o>=e||!Number.isFinite(s)||Math.abs(s-t)>r)throw Error(`Phase-7 committed residual ${n} loses binary64 debit precision`);return o}function _o(e,t){ho(e.buyerTotalDebitDest,`buyerTotalDebitDest`);let n=W(e.buyerTotalDebitDest),r=e.buyerDebitAmountsDest;if(r===void 0)return n;if(!Array.isArray(r)||r.length===0)throw Error(`Phase-7 committed residual requires named buyer debit amounts`);let i=U;for(let e of r)ho(e,`buyerDebitAmountsDest`),i=_i(i,W(e));let a=yi(i,n),o=W(t);if(G(a,o)>0||G(a,vi(o))<0)throw Error(`Phase-7 committed residual named buyer debit differs from observed gross`);return i}function vo(e,t,n){e.set(t,_i(e.get(t)??U,W(n)))}function yo(e,t,n,r){if(![e,t,r].every(Number.isFinite)||e<0||t<0||r<0||G(n,U)<0)throw Error(`Phase-7 invalid exact dispatch quantity envelope`);let i=yi(W(t),n);if(G(i,U)<0)throw Error(`Phase-7 prior dispatch exceeds exact intent quantity`);let a=W(e);if(G(a,i)<=0)return e;if(G(yi(a,i),W(r))>0)throw Error(`Phase-7 prepared lot materially exceeds exact remaining intent quantity`);return bo(i)}function bo(e){let t=xi(e);if(G(W(t),e)>0){let e=new DataView(new ArrayBuffer(8));e.setFloat64(0,t),e.setBigUint64(0,e.getBigUint64(0)-1n),t=e.getFloat64(0)}return t}function xo(e,t,n,r){let i=yi(W(e),n);if(G(i,U)<0)return t;let a=yi(i,W(t));return G(a,U)>=0&&G(a,W(r))<=0?t:bo(i)}function So(e,t,n,r,i,a,o){let s=W(e);if(G(n,s)>0){let r=e=>({coefficient:e.coefficient.toString(),exponent:e.exponent}),c=o.filter(e=>i===`seller quantity`?e.sellerIntentId===a:e.buyerIntentId===a),l={intentId:a,opening:e,roundedResidual:t,exactOpening:r(s),exactCommitted:r(n),exactExcess:r(yi(n,s)),receipts:c.map(e=>({shipmentId:e.shipmentId,dispatchedQuantity:e.dispatchedQuantity,buyerTotalDebitDest:e.buyerTotalDebitDest}))};throw Error(`Phase-7 committed residual ${i} exceeds exact opening intent budget: ${JSON.stringify(l)}`)}let c=yi(yi(s,W(t)),n),l=W(r);if(G(c,l)>0||G(c,vi(l))<0)throw Error(`Phase-7 committed residual ${i} cumulative binary64 debit precision`)}function Co(e,t,n){if(!n||!Number.isFinite(n.quantityEpsilon)||n.quantityEpsilon<0||!Number.isFinite(n.moneyEpsilon)||n.moneyEpsilon<0)throw Error(`Phase-7 committed residual requires finite nonnegative quantity and money precision`);let r=new Map;for(let t of e){if(De(t),r.has(t.id))throw Error(`Phase-7 committed residual duplicate MarketIntent ${t.id}`);r.set(t.id,{...t})}let i=new Map(r),a=new Map,o=new Map,c=new Set,l=s(t,e=>e.shipmentId);for(let e of l){if(typeof e.shipmentId!=`string`||!e.shipmentId.startsWith(`sh:`)||c.has(e.shipmentId))throw Error(`Phase-7 committed residual requires unique persistent shipment IDs`);c.add(e.shipmentId),ho(e.dispatchedQuantity,`dispatchedQuantity`);let t=_o(e,n.moneyEpsilon),s=r.get(e.sellerIntentId),l=r.get(e.buyerIntentId);if(!s||!l||s.side!==`SELL`||l.side!==`BUY`||s.goodId!==e.goodId||l.goodId!==e.goodId||s.regionId!==e.originRegionId||l.regionId!==e.destinationRegionId||e.originRegionId===e.destinationRegionId)throw Error(`Phase-7 committed residual shipment ${e.shipmentId} has stale intent, good or region evidence`);if(l.maxSpend===void 0)throw Error(`Phase-7 committed residual BUY intent is missing maxSpend`);let u=go(s.desiredQuantity,e.dispatchedQuantity,`seller quantity`,n.quantityEpsilon,yi(W(i.get(s.id).desiredQuantity),a.get(s.id)??U)),d=go(l.desiredQuantity,e.dispatchedQuantity,`buyer quantity`,n.quantityEpsilon,yi(W(i.get(l.id).desiredQuantity),a.get(l.id)??U)),f=go(l.maxSpend,e.buyerTotalDebitDest,`buyer destination-currency spend`,n.moneyEpsilon,yi(W(i.get(l.id).maxSpend),o.get(l.id)??U),t);r.set(s.id,{...s,desiredQuantity:u}),r.set(l.id,{...l,desiredQuantity:d,maxSpend:f}),vo(a,s.id,e.dispatchedQuantity),vo(a,l.id,e.dispatchedQuantity),o.set(l.id,_i(o.get(l.id)??U,t))}for(let[e,t]of a){let a=i.get(e),o=r.get(e);if(!a||!o)throw Error(`Phase-7 committed residual lost intent during reconciliation`);let s=xo(a.desiredQuantity,o.desiredQuantity,t,n.quantityEpsilon);So(a.desiredQuantity,s,t,n.quantityEpsilon,a.side===`SELL`?`seller quantity`:`buyer quantity`,e,l),r.set(e,{...o,desiredQuantity:s})}for(let[e,t]of o){let a=i.get(e),o=r.get(e);if(!a||!o||a.maxSpend===void 0||o.maxSpend===void 0)throw Error(`Phase-7 committed residual lost BUY cash during reconciliation`);let s=xo(a.maxSpend,o.maxSpend,t,n.moneyEpsilon);So(a.maxSpend,s,t,n.moneyEpsilon,`buyer destination-currency spend`,e,l),r.set(e,{...o,maxSpend:s})}return s(r.values(),e=>e.id)}var wo=(1n<<52n)-1n,To=1n<<52n,Eo=new DataView(new ArrayBuffer(8));function Do(e){Eo.setFloat64(0,e);let t=Eo.getBigUint64(0),n=Number(t>>52n&2047n),r=t&wo;return n===0?r:(To|r)<<BigInt(n-1)}function Oo(e,t){let n=e.sum+t;Math.abs(e.sum)>=Math.abs(t)?e.correction+=e.sum-n+t:e.correction+=t-n+e.sum,e.sum=n}function ko(e,t){let n=Do(t);e.exactUnits+=n,e.smallestUnits=e.smallestUnits===void 0||n<e.smallestUnits?n:e.smallestUnits,Oo(e,t)}function Ao(e){return e.sum+e.correction}function jo(e,t){let n=Ao(e);if(!Number.isFinite(n))return Po(`gross money leg amount cannot be represented without precision loss`);let r=Do(n),i=e.exactUnits>=r?e.exactUnits-r:r-e.exactUnits;return i>Do(t)||e.smallestUnits!==void 0&&i*2n>=e.smallestUnits?Po(`gross money leg amount cannot be represented without precision loss`):n}function Mo(){return{sum:0,correction:0,exactUnits:0n}}function No(e,t){return e<t?-1:+(e>t)}function Po(e){throw Error(`Phase-7 money bundle: `+e)}function Fo(e,t){if(!Number.isFinite(t)||t<=0)return Po(`moneyEpsilon must be finite and positive`);let n=Mo();for(let t of e){if(!Number.isFinite(t)||t<0)return Po(`preflight money amount must be finite and nonnegative`);t>0&&ko(n,t)}return jo(n,t)}function Io(e,n){if(!Array.isArray(n)||n.length===0)return Po(`bundle must contain at least one money leg`);let r=e.simulationConfig.numeric.moneyEpsilon??1e-9;if(!Number.isFinite(r)||r<=0)return Po(`moneyEpsilon must be finite and positive`);let i=[...n].sort((e,t)=>No(e.legId,t.legId)),a=new Set,o=new Map,s=(e,n,r,i)=>{let a=JSON.stringify([t(e),n]),s=o.get(a);s||(s={key:a,actor:e,currencyId:n,debits:Mo(),credits:Mo()},o.set(a,s));let c=s[i];ko(c,r)};for(let n of i){if(typeof n.legId!=`string`||n.legId.trim()===``||a.has(n.legId))return Po(`missing or duplicate legId`);if(a.add(n.legId),!Number.isFinite(n.amount)||n.amount<=0)return Po(`money leg amount must be finite and positive`);if(!e.currencies.has(n.currencyId))return Po(`money leg currency is not in the live currency registry`);if(t(n.from)===t(n.to))return Po(`self-payment cannot authorize a journal transfer`);ct(e,n.from),ct(e,n.to),s(n.from,n.currencyId,n.amount,`debits`),s(n.to,n.currencyId,n.amount,`credits`)}let c=[],l=new Map,u=new Map;for(let t of[...o.values()].sort((e,t)=>No(e.key,t.key))){let n=jo(t.debits,r),i=jo(t.credits,r),a=ct(e,t.actor).get(t.currencyId)??0;if(![n,i,a].every(e=>Number.isFinite(e)&&e>=0))return Po(`non-finite or negative opening/gross money amount`);if(n>a)return Po(`gross debit exceeds opening money; inbound legs cannot fund outflow`);let o=a-n,s=o+i,d=i-n,f=a+d;if(![o,s,d,f].every(Number.isFinite)||f<0||n>0&&(o===a||Math.abs(a-o-n)>r)||i>0&&(s===o||Math.abs(s-o-i)>r)||d!==0&&f===a||Math.abs(s-f)>r||Math.abs(f-a-d)>r)return Po(`money leg cannot be represented without silent stock loss or creation`);let p=l.get(t.currencyId);p||(p=Mo(),l.set(t.currencyId,p)),Oo(p,f-a),u.set(t.key,f),d!==0&&c.push({actor:t.actor,currencyId:t.currencyId,delta:d})}for(let[e,t]of l)if(!Number.isFinite(Ao(t))||Math.abs(Ao(t))>r)return Po(`non-conserving observed cash in currency `+e);let d=lt(e,c,`Phase-7 money bundle`);for(let e of o.values()){let t=e.key;if((ct(d,e.actor).get(e.currencyId)??0)!==u.get(t))return Po(`committed balance differs from the verified preflight`)}return d}function Lo(e){throw Error(`Phase-7 cross-currency lot sizing: `+e)}function Ro(e,t){(!Number.isFinite(e)||e<0)&&Lo(t+` must be finite and nonnegative`)}function zo(e,t){(!Number.isFinite(e)||e<=0)&&Lo(t+` must be finite and positive`)}function Bo(e){if(!(e>0)||!Number.isFinite(e))return 0;let t=new DataView(new ArrayBuffer(8));return t.setFloat64(0,e),t.setBigUint64(0,t.getBigUint64(0)-1n),t.getFloat64(0)}function Vo(e,n){if(!Number.isSafeInteger(n.tick)||n.tick<0)return Lo(`tick must be a nonnegative safe integer`);for(let e of[`plannedQuantity`,`sellerAvailableQuantity`,`remainingCargoWeight`,`transportFeePerUnitDest`,`tariffPerUnitDest`,`consumptionTaxPerUnitDest`])Ro(n[e],e);zo(n.cargoWeightPerUnit,`cargoWeightPerUnit`),zo(n.sourceSellerNetUnitPrice,`sourceSellerNetUnitPrice`);let r=e.regions.get(n.originRegionId),i=e.regions.get(n.destinationRegionId);if(!r||!i||n.originRegionId===n.destinationRegionId)return Lo(`two distinct live regions are required`);let a=r.settlementCurrencyId,o=i.settlementCurrencyId;if(a===o)return Lo(`same-currency lots must bypass FX`);let{pool:s}=Ua(e,n.pairId),c=o===s.baseCurrencyId&&a===s.quoteCurrencyId?`BASE_TO_QUOTE`:o===s.quoteCurrencyId&&a===s.baseCurrencyId?`QUOTE_TO_BASE`:null;if(!c)return Lo(`FX pair does not match live regional currencies`);let l=n.reservation;if(!l||l.tick!==n.tick||!l.requestId?.trim()||l.payerKey!==t(n.buyer)||l.quote.pairId!==n.pairId||l.quote.direction!==c||l.quote.spotRate!==s.spotRateQuotePerBase||l.quote.spread!==s.transactionSpread)return Lo(`stale or mismatched Phase-7 FX reservation`);if(Ro(l.quote.feasibleOutputAmount,`reserved FX output`),Ro(l.quote.requiredInputForFeasibleOutput,`reserved FX input`),l.quote.feasibleOutputAmount>l.quote.desiredOutputAmount||l.quote.feasibleOutputAmount>0&&l.quote.requiredInputForFeasibleOutput===0)return Lo(`invalid FX reservation bound`);let u=ct(e,n.buyer).get(o)??0;Ro(u,`buyer opening destination cash`);let d=e.simulationConfig.numeric.quantityEpsilon??1e-9,f=e.simulationConfig.trade.shipmentMinimumQuantity??0;zo(d,`quantityEpsilon`),Ro(f,`shipmentMinimumQuantity`);let p=Math.min(n.plannedQuantity,n.sellerAvailableQuantity,n.remainingCargoWeight/n.cargoWeightPerUnit,l.quote.feasibleOutputAmount/n.sourceSellerNetUnitPrice);if(!Number.isFinite(p)||p<0)return Lo(`quantity cap is not representable`);let m=e.simulationConfig.numeric.moneyEpsilon??1e-9;zo(m,`moneyEpsilon`);let h=Va(s,o,a,n.sourceSellerNetUnitPrice).requiredInputAmountAtDesiredOutput,g=Fo([h,n.transportFeePerUnitDest,n.tariffPerUnitDest,n.consumptionTaxPerUnitDest],m);zo(g,`destination unit gross`);let _=Math.min(p,u/g);for(let e=0;e<24;e++){if(_<=d||_<f)return null;let e=_*n.sourceSellerNetUnitPrice,t=_*n.transportFeePerUnitDest,r=_*n.tariffPerUnitDest,i=_*n.consumptionTaxPerUnitDest;zo(e,`source invoice`);for(let[e,n]of[[`transport fee`,t],[`tariff`,r],[`consumption tax`,i]])Ro(n,e);if(n.transportFeePerUnitDest>0&&t===0||n.tariffPerUnitDest>0&&r===0||n.consumptionTaxPerUnitDest>0&&i===0)return Lo(`positive per-unit charge vanished at numeric precision`);let c=Va(s,o,a,e,{maxInputAmount:Math.min(u,l.quote.requiredInputForFeasibleOutput)});if(c.feasibleOutputAmount<e){if(c.feasibleOutputAmount<=0)return null;_=Bo(Math.min(_,c.feasibleOutputAmount/n.sourceSellerNetUnitPrice));continue}if(c.requiredInputForFeasibleOutput>l.quote.requiredInputForFeasibleOutput||c.feasibleOutputAmount>l.quote.feasibleOutputAmount)return Lo(`live quote exceeds the tick-local FX reservation`);let p=Fo([c.requiredInputForFeasibleOutput,t,r,i],m);if(p>u)_=Bo(u/p*_);else return{quantity:_,sourceInvoiceAmount:e,destinationGoodsFxInputAmount:c.requiredInputForFeasibleOutput,transportFeeAmountDest:t,tariffAmountDest:r,consumptionTaxAmountDest:i,buyerGrossDebitDest:p,inputCurrencyId:o,outputCurrencyId:a,quote:c,reservationRequestId:l.requestId}}return Lo(`numerically unstable FX/fee quantity boundary`)}function Ho(e,t,n=!1){if(!Number.isFinite(e)||e<0||n&&e===0)throw Error(`settleFx: `+t+` must be finite and `+(n?`positive`:`nonnegative`))}function Uo(e,t,n){if(typeof e!=`string`||!e.trim()||n!==void 0&&!e.startsWith(n))throw Error(`settleFx: invalid `+t)}function Wo(e,t,n,r){if(Ho(e,r+` opening`),!Number.isFinite(t))throw Error(`settleFx: nonfinite `+r+` delta`);let i=e+t;if(!Number.isFinite(i)||i<0||Math.abs(i-e-t)>n)throw Error(`settleFx: `+r+` cannot post at money precision`);return i}function Go(e,n,r){if(Uo(n.settlementId,`settlementId`,`fxs:`),Uo(n.pairId,`pairId`),Uo(n.originatingBundleId,`originatingBundleId`,`tb:`),!Number.isSafeInteger(r.tick)||r.tick<0)throw Error(`settleFx: tick must be a nonnegative safe integer`);if(!r.recipientAcceptsOutputCurrency)throw Error(`settleFx: recipient does not accept output currency`);if(n.inputCurrencyId===n.outputCurrencyId)throw Error(`settleFx: same-currency payment must use direct settlement`);if(![`TRADE_GOODS`,`FOREIGN_BOND`,`OWNER_TRANSFER`,`OTHER_EXPLICIT_PAYMENT`].includes(n.purpose))throw Error(`settleFx: unsupported payment purpose`);if(Ho(n.desiredOutputAmount,`desiredOutputAmount`,!0),Ho(n.maxInputAmount,`maxInputAmount`),!Array.isArray(r.priorTransactions))throw Error(`settleFx: priorTransactions must be a committed journal`);let i=Me(`tx:fx:`+n.settlementId+`:input`),a=Me(`tx:fx:`+n.settlementId+`:output`);if(r.priorTransactions.some(e=>e.fxSettlementId===n.settlementId||e.transactionId===i||e.transactionId===a))throw Error(`settleFx: duplicate settlement or transaction identity`);let o=t(n.payer),s=r.reservation;if(!s||!Number.isSafeInteger(s.tick)||s.tick!==r.tick)throw Error(`settleFx: expired or mismatched Phase-7 reservation tick`);let{owningAuthorityId:c,pool:l}=Ua(e,n.pairId),u=n.inputCurrencyId===l.baseCurrencyId&&n.outputCurrencyId===l.quoteCurrencyId?`BASE_TO_QUOTE`:n.inputCurrencyId===l.quoteCurrencyId&&n.outputCurrencyId===l.baseCurrencyId?`QUOTE_TO_BASE`:null;if(!u)throw Error(`settleFx: currencies do not match FX pair`);if(!s||!s.requestId?.trim()||s.payerKey!==o||s.quote.pairId!==n.pairId||s.quote.direction!==u||s.quote.spotRate!==l.spotRateQuotePerBase||s.quote.spread!==l.transactionSpread)throw Error(`settleFx: missing, mismatched or stale Phase-7 reservation`);if(r.priorTransactions.some(e=>e.tick===r.tick&&e.fxReservationRequestId===s.requestId))throw Error(`settleFx: Phase-7 reservation already redeemed in this tick`);if(Ho(s.quote.desiredOutputAmount,`reserved desired output`),Ho(s.quote.feasibleOutputAmount,`reserved output`),Ho(s.quote.requiredInputForFeasibleOutput,`reserved input`),s.quote.feasibleOutputAmount>s.quote.desiredOutputAmount||s.quote.feasibleOutputAmount===0!=(s.quote.requiredInputForFeasibleOutput===0))throw Error(`settleFx: invalid reserved amount`);let d=s.quote,f=e=>Va(l,n.inputCurrencyId,n.outputCurrencyId,e,{maxInputAmount:0}).requiredInputAmountAtDesiredOutput;if(d.requiredInputForFeasibleOutput!==f(d.feasibleOutputAmount)||d.requiredInputAmountAtDesiredOutput!==f(d.desiredOutputAmount))throw Error(`settleFx: reservation input differs from canonical quote`);let p=ct(e,n.payer).get(n.inputCurrencyId)??0,m=ct(e,n.recipient).get(n.outputCurrencyId)??0;Ho(p,`payer input cash`),Ho(m,`recipient output cash`);let h=Math.min(n.maxInputAmount,s.quote.requiredInputForFeasibleOutput,p),g=Math.min(n.desiredOutputAmount,s.quote.feasibleOutputAmount),_=Va(l,n.inputCurrencyId,n.outputCurrencyId,g,{maxInputAmount:h}),v=_.requiredInputForFeasibleOutput,y=_.feasibleOutputAmount;if(y===0)return null;if(v===0||v>h||v>s.quote.requiredInputForFeasibleOutput||y>s.quote.feasibleOutputAmount)throw Error(`settleFx: settlement exceeds its reservation`);let b=e.simulationConfig.numeric.moneyEpsilon??1e-9;Ho(b,`moneyEpsilon`,!0);let x=l.cash.get(n.inputCurrencyId),S=l.cash.get(n.outputCurrencyId);if(x===void 0||S===void 0)throw Error(`settleFx: missing live FX reserve`);let C=Wo(p,-v,b,`payer debit`),w=Wo(x,v,b,`pool input credit`),T=Wo(S,-y,b,`pool output debit`),E=Wo(m,y,b,`recipient credit`);if(T<(u===`BASE_TO_QUOTE`?l.minOperationalReserveQuote:l.minOperationalReserveBase))throw Error(`settleFx: pool output would violate operational floor`);if(Math.abs(C-p+(w-x))>b||Math.abs(T-S+(E-m))>b)throw Error(`settleFx: non-conserving observed currency transfer`);let D=lt(e,[{actor:n.payer,currencyId:n.inputCurrencyId,delta:-v},{actor:n.recipient,currencyId:n.outputCurrencyId,delta:y}],`settleFx`),O=D.monetaryAuthorities.get(c);if(!O)throw Error(`settleFx: canonical owning authority disappeared`);let k=new Map(l.cash);k.set(n.inputCurrencyId,w),k.set(n.outputCurrencyId,T);let A=new Map(D.monetaryAuthorities);A.set(c,{...O,fxPools:new Map(O.fxPools).set(n.pairId,{...l,cash:k})});let j={...D,monetaryAuthorities:A},M={type:`ACTOR`,actor:n.payer},N={type:`ACTOR`,actor:n.recipient},P={type:`FX_POOL`,owningAuthorityId:c,pairId:n.pairId},F={tick:r.tick,phase:7,type:`FX_INPUT`,transactionId:i,bundleId:n.originatingBundleId,fxSettlementId:n.settlementId,fxReservationRequestId:s.requestId,source:n.payer,currencyId:n.inputCurrencyId,moneyAmount:v,amount:v,fromAccount:M,toAccount:P,reason:n.purpose},I={tick:r.tick,phase:7,type:`FX_OUTPUT`,transactionId:a,bundleId:n.originatingBundleId,fxSettlementId:n.settlementId,fxReservationRequestId:s.requestId,destination:n.recipient,currencyId:n.outputCurrencyId,moneyAmount:y,amount:y,fromAccount:P,toAccount:N,reason:n.purpose};return{world:j,receipt:{settlementId:n.settlementId,pairId:n.pairId,inputCurrencyId:n.inputCurrencyId,outputCurrencyId:n.outputCurrencyId,inputAmount:v,outputAmount:y,desiredOutputAmount:n.desiredOutputAmount,fillRatio:y/n.desiredOutputAmount,spotRate:l.spotRateQuotePerBase,spread:l.transactionSpread,reserveLimited:_.reserveLimited},ledgerLegs:[F,I],transactions:[...r.priorTransactions,F,I]}}function Ko(e,t,n){let r=e.transportLinks.get(t.transportLinkId);if(!r)throw Error(`M5 routine loss: missing directed transport link`);let i=r.seed.routinePhysicalLossRate??e.simulationConfig.trade.shipmentLossFromOrdinaryTrade??0;if(!Number.isFinite(i)||i<0||i>=1)throw Error(`M5 routine loss: rate must be finite in [0,1)`);if(i===0)return{survivingShipment:t,destroyedQuantity:0,destruction:null};let a=e.simulationConfig.numeric.quantityEpsilon??1e-9,o=t.quantity;if(!Number.isFinite(a)||a<=0||!Number.isFinite(o)||o<=a)throw Error(`M5 routine loss: invalid physical quantity precision`);let s=o*i,c=o-s,l=o-c;if(!Number.isFinite(s)||!Number.isFinite(c)||!Number.isFinite(l)||c<=a||c>=o||l<=0||Math.abs(c+l-o)>a||Math.abs(l-s)>Math.max(a,2*2**-52*Math.max(1,Math.abs(o))))throw Error(`M5 routine loss: unrepresentable surviving/destroyed split`);return{survivingShipment:{...t,quantity:c},destroyedQuantity:l,destruction:{tick:t.departureTick,phase:7,type:`GOODS_TRANSPORT_LOSS`,transactionId:Me(`tx:`+n+`:loss`),bundleId:n,source:t.beneficialOwner,goodId:t.goodId,quantity:l,amount:l,sourceRegionId:t.originRegionId,destinationRegionId:t.destinationRegionId,reason:`DISPATCH_ROUTINE_PHYSICAL_LOSS:`+t.id}}}function q(e){throw Error(`Phase-7 same-currency dispatch: `+e)}function qo(e,t){(!Number.isFinite(e)||e<0)&&q(t+` must be finite and nonnegative`)}function Jo(e){let t=(e,t)=>e!==void 0&&(typeof e!=`string`||!e.startsWith(t)||e.slice(t.length).trim().length===0);return t(e.bundleId,`tb:`)||t(e.originatingTransactionId,`tx:`)||t(e.fxSettlementId,`fxs:`)}function Yo(e,t){return t.currencyId!==void 0&&!e.currencies.has(t.currencyId)||t.goodId!==void 0&&!Object.prototype.hasOwnProperty.call(e.definitionRegistry.goods,t.goodId)}function Xo(e,t){let n=t=>{if(t===void 0)return!1;if(typeof t!=`object`||!t)return!0;switch(t.type){case`COHORT`:return!e.cohorts.has(t.cohortId);case`CLAN`:return!e.clans.has(t.clanId);case`STATE`:return!e.states.has(t.stateId);case`PRODUCTION_UNIT`:return!e.productionUnits.has(t.productionUnitId);case`MONETARY_AUTHORITY`:return!e.monetaryAuthorities.has(t.authorityId);default:return!0}};return n(t.source)||n(t.destination)||t.sourceRegionId!==void 0&&!e.regions.has(t.sourceRegionId)||t.destinationRegionId!==void 0&&!e.regions.has(t.destinationRegionId)}function Zo(e,t,n,r,i){let a=e.regions.get(n);if(a||q(i+` region missing`),t.type===`COHORT`){if(e.cohorts.get(t.cohortId)?.seed.regionKey===a.seed.key)return}else if(t.type===`PRODUCTION_UNIT`){if(e.productionUnits.get(t.productionUnitId)?.seed.regionKey===a.seed.key)return}else if(t.type===`STATE`&&e.states.has(t.stateId)&&r.get(n)===t.stateId)return;q(i+` cannot use goods located in the specified region`)}function Qo(e,t,n,r,i){if(t.type===`COHORT`){let a=e.cohorts.get(t.cohortId);return!a||n!==`GENERAL`?q(`invalid cohort goods endpoint`):{...e,cohorts:new Map(e.cohorts).set(t.cohortId,{...a,householdInventory:new Map(a.householdInventory).set(r,i)})}}if(t.type===`STATE`){let a=e.states.get(t.stateId);return!a||n!==`GENERAL`?q(`invalid State goods endpoint`):{...e,states:new Map(e.states).set(t.stateId,{...a,publicInventory:new Map(a.publicInventory).set(r,i)})}}if(t.type===`PRODUCTION_UNIT`){let a=e.productionUnits.get(t.productionUnitId);if(!a||n===`GENERAL`)return q(`invalid ProductionUnit goods endpoint`);let o=n===`INPUT`?`inputInventory`:n===`OUTPUT`?`outputInventory`:`investmentInventory`;return{...e,productionUnits:new Map(e.productionUnits).set(t.productionUnitId,{...a,[o]:new Map(a[o]).set(r,i)})}}return q(`seller has no physical inventory`)}function $o(e,n){let{shipment:r,tick:i,bundleId:a}=n;if(!Number.isSafeInteger(i)||i<0||r.departureTick!==i)return q(`shipment departure tick differs from current Phase-7 tick`);if(typeof a!=`string`||!a.startsWith(`tb:`)||a.slice(3).trim().length===0)return q(`invalid transaction bundle ID`);if(!Array.isArray(n.priorTransactions))return q(`priorTransactions must be the committed journal`);if(!(e.shipments instanceof Map))return q(`canonical shipment registry missing`);ei(e),$r(e,r);let o=e.definitionRegistry.goods[r.goodId];if(!o||!o.tradable||!Number.isFinite(o.cargoWeightPerUnit)||o.cargoWeightPerUnit<=0||n.cargoWeightPerUnit!==o.cargoWeightPerUnit)return q(`cargo weight must equal canonical tradable GoodDefinition`);let s=Ko(e,r,a);if($r(e,s.survivingShipment),e.shipments.has(r.id))return q(`duplicate shipment identity`);if(t(r.seller)===t(r.buyer))return q(`seller and buyer must be distinct goods owners`);let c=e.regions.get(r.originRegionId),l=e.regions.get(r.destinationRegionId),u=c.settlementCurrencyId;if(l.settlementCurrencyId!==u||r.invoiceCurrencyId!==u||r.buyerPaymentCurrencyId!==u||r.fxSettlementId!==void 0)return q(`same-currency dispatch must use both regions' live settlement currency and no FX`);if(!(n.phase1EligibleDirectedLinkIds instanceof Set)||!n.phase1EligibleDirectedLinkIds.has(r.transportLinkId))return q(`directed link not authorized by current Phase-1 law`);if(!(n.effectiveJurisdictionByRegion instanceof Map)||!n.effectiveJurisdictionByRegion.has(r.originRegionId)||!n.effectiveJurisdictionByRegion.has(r.destinationRegionId))return q(`current-tick effective jurisdiction is missing`);Zo(e,r.seller,r.originRegionId,n.effectiveJurisdictionByRegion,`seller`),Zo(e,r.buyer,r.destinationRegionId,n.effectiveJurisdictionByRegion,`buyer`);let d=e.simulationConfig.numeric.quantityEpsilon??1e-9,f=e.simulationConfig.numeric.moneyEpsilon??1e-9;if(!Number.isFinite(d)||d<=0||!Number.isFinite(f)||f<=0)return q(`canonical quantity/money epsilon must be finite and positive`);if(r.quantity<=d)return q(`shipment below quantity epsilon`);let p=Ze(e,r.seller,n.sellerInventoryBucket,`seller`).get(r.goodId)??0;if(qo(p,`seller opening goods`),r.quantity>p)return q(`insufficient seller goods`);let m=p-r.quantity;if(m<0||m===p||Math.abs(p-m-r.quantity)>d)return q(`seller goods removal loses physical quantity precision`);let h=r.quantity*r.sellerNetUnitPrice,g=Math.abs(h-r.buyerGoodsPaymentAmount),_=Math.min(f,2**-52*Math.max(Math.abs(h),Math.abs(r.buyerGoodsPaymentAmount)));if(!Number.isFinite(h)||r.sellerNetUnitPrice>0&&(h===0||r.buyerGoodsPaymentAmount===0)||g>_)return q(`buyer goods payment contradicts the seller invoice`);if(!(n.remainingCargoWeightByLink instanceof Map))return q(`missing current residual cargo-capacity map`);let v=n.remainingCargoWeightByLink.get(r.transportLinkId);if(v===void 0)return q(`missing link residual capacity`);qo(v,`available cargo capacity`);let y=Ti(r.quantity,n.cargoWeightPerUnit);if(y<=0||y>v)return q(`insufficient transport capacity`);let b=v-y;if(b<0||b===v||Math.abs(v-b-y)>d)return q(`cargo use loses physical capacity precision`);let x=n.effectiveJurisdictionByRegion.get(r.originRegionId),S=n.effectiveJurisdictionByRegion.get(r.destinationRegionId);if(x!==null&&!e.states.has(x))return q(`origin jurisdiction State is missing`);if(S!==null&&!e.states.has(S))return q(`destination jurisdiction State is missing`);if(n.effectiveJurisdictionByRegion.size!==e.regions.size||[...e.regions.keys()].some(t=>{if(!n.effectiveJurisdictionByRegion.has(t))return!0;let r=n.effectiveJurisdictionByRegion.get(t);return r!==null&&(r===void 0||!e.states.has(r))}))return q(`current-tick jurisdiction snapshot is incomplete or references an unknown State`);if(x===S&&r.tariffAmount!==0)return q(`same-State route cannot charge an import tariff`);if(S===null&&(r.tariffAmount!==0||r.consumptionTaxAmount!==0))return q(`uncontrolled destination cannot collect State tariff or tax`);let C=S===null?null:{type:`STATE`,stateId:S},w=e.transportLinks.get(r.transportLinkId);if(w.travelTicks===void 0||!Number.isSafeInteger(w.travelTicks)||w.travelTicks<0||!Number.isSafeInteger(i+w.travelTicks)||r.arrivalTick!==i+w.travelTicks)return q(`shipment arrival tick must match current directed link travel duration`);let T=w.feeReceiver??null;if(r.transportFeeAmount>0&&T===null)return q(`positive transport fee has no explicit recipient`);let E=[{suffix:`goods`,type:`TRADE_GOODS_SALE`,amount:r.buyerGoodsPaymentAmount,receiver:r.seller},{suffix:`transport`,type:`TRANSPORT_FEE`,amount:r.transportFeeAmount,receiver:T},{suffix:`tariff`,type:`IMPORT_TARIFF`,amount:r.tariffAmount,receiver:C},{suffix:`tax`,type:`CONSUMPTION_TAX`,amount:r.consumptionTaxAmount,receiver:C}],D=e=>Me(`tx:`+a+`:`+e),O=E.filter(e=>e.amount>0).map(e=>D(e.suffix));if(O.push(D(`dispatch`)),s.destruction&&O.push(s.destruction.transactionId),O.includes(D(`goods`))||O.push(D(`goods`)),n.priorTransactions.some(e=>!e||typeof e.transactionId!=`string`||!e.transactionId.startsWith(`tx:`)||e.transactionId.slice(3).trim().length===0))return q(`malformed committed journal transaction identity`);if(n.priorTransactions.some(Jo))return q(`malformed committed journal reference identity`);if(n.priorTransactions.some(t=>Yo(e,t)))return q(`committed journal references unknown good or currency`);if(n.priorTransactions.some(t=>Xo(e,t)))return q(`committed journal references unknown actor or region`);if(n.priorTransactions.some(e=>e.tick!==i||!Number.isSafeInteger(e.phase)||e.phase<0||e.phase>7))return q(`committed journal contains an out-of-tick or future-phase transaction`);if(n.priorTransactions.some(e=>!Number.isFinite(e.amount)||[e.quantity,e.unitPrice,e.moneyAmount,e.grossMoneyAmount,e.assessedTaxAmount,e.taxAmount].some(e=>e!==void 0&&!Number.isFinite(e))))return q(`committed journal contains non-finite economic amount`);let k=new Set(n.priorTransactions.map(e=>e.transactionId));if(k.size!==n.priorTransactions.length)return q(`duplicate committed journal transaction identity`);if(n.priorTransactions.some(e=>e.bundleId===a)||O.some(e=>k.has(e)))return q(`reused bundle or transaction identity`);let A=E.filter(e=>e.amount>0).map(e=>e.receiver?{legId:D(e.suffix),from:r.buyer,to:e.receiver,currencyId:u,amount:e.amount}:q(`positive money amount missing recipient`)),j=Qo(A.length===0?e:Io(e,A),r.seller,n.sellerInventoryBucket,r.goodId,m),M=Object.freeze({...s.survivingShipment,travelTicksAtDispatch:w.travelTicks,routeLinkIds:Object.freeze([...r.routeLinkIds]),seller:Object.freeze({...r.seller}),buyer:Object.freeze({...r.buyer}),beneficialOwner:Object.freeze({...r.beneficialOwner})}),N={...j,shipments:new Map(j.shipments).set(r.id,M)},P=E.filter(e=>e.amount>0||e.suffix===`goods`).map(e=>({tick:i,phase:7,type:e.type,transactionId:D(e.suffix),bundleId:a,source:r.buyer,...e.receiver?{destination:e.receiver}:{},currencyId:u,...e.suffix===`goods`?{goodId:r.goodId,quantity:r.quantity,unitPrice:r.sellerNetUnitPrice}:{},sourceRegionId:r.originRegionId,destinationRegionId:r.destinationRegionId,moneyAmount:e.amount,amount:e.amount,reason:`PHASE7_PREPRICED_TRADE`}));return P.push({tick:i,phase:7,type:`SHIPMENT_DISPATCH`,transactionId:D(`dispatch`),bundleId:a,source:r.seller,destination:r.buyer,goodId:r.goodId,quantity:M.quantity,amount:M.quantity,sourceRegionId:r.originRegionId,destinationRegionId:r.destinationRegionId,reason:`PHASE7_TRANSFER_TO_IN_TRANSIT_STOCK`}),s.destruction&&P.push(s.destruction),{world:N,remainingCargoWeightByLink:new Map(n.remainingCargoWeightByLink).set(r.transportLinkId,b),newTransactions:P,transactions:[...n.priorTransactions,...P]}}function J(e){throw Error(`Phase-7 cross-currency dispatch: `+e)}function es(e,t){(!Number.isFinite(e)||e<0)&&J(t+` must be finite and nonnegative`)}function ts(e,t,n){typeof e==`string`&&e.startsWith(t)&&e.slice(t.length).trim().length!==0||J(`invalid `+n)}function ns(e,n){if(!Number.isSafeInteger(n.tick)||n.tick<0)return J(`tick must be a nonnegative safe integer`);if(ts(n.bundleId,`tb:`,`bundle ID`),ts(n.settlementId,`fxs:`,`FX settlement ID`),ts(n.shipmentId,`sh:`,`shipment ID`),!Array.isArray(n.priorTransactions))return J(`priorTransactions must be the committed journal`);if(!(e.shipments instanceof Map))return J(`persistent shipment registry missing`);if(ei(e),e.shipments.has(n.shipmentId)||n.priorTransactions.some(e=>e.bundleId===n.bundleId||e.fxSettlementId===n.settlementId))return J(`replayed shipment, bundle or FX settlement`);if([...e.shipments.values()].some(e=>e.fxSettlementId===n.settlementId))return J(`FX settlement ID already belongs to in-transit shipment`);if(t(n.seller)===t(n.buyer))return J(`buyer and seller must be distinct goods owners`);let r=e.regions.get(n.originRegionId),i=e.regions.get(n.destinationRegionId);if(!r||!i||n.originRegionId===n.destinationRegionId||r.settlementCurrencyId===i.settlementCurrencyId)return J(`two distinct regions with different live currencies are required`);if(!(n.phase1EligibleDirectedLinkIds instanceof Set)||!n.phase1EligibleDirectedLinkIds.has(n.transportLinkId))return J(`directed transport link is not eligible under current Phase-1 law`);if(!(n.effectiveJurisdictionByRegion instanceof Map)||!n.effectiveJurisdictionByRegion.has(n.originRegionId)||!n.effectiveJurisdictionByRegion.has(n.destinationRegionId))return J(`current-tick jurisdiction is missing`);Zo(e,n.seller,n.originRegionId,n.effectiveJurisdictionByRegion,`seller`),Zo(e,n.buyer,n.destinationRegionId,n.effectiveJurisdictionByRegion,`buyer`);let a=e.transportLinks.get(n.transportLinkId);if(!a||a.fromRegionId!==n.originRegionId||a.toRegionId!==n.destinationRegionId)return J(`directed link endpoints contradict the shipment regions`);if(!(n.remainingCargoWeightByLink instanceof Map))return J(`missing current cargo residuals`);let o=n.remainingCargoWeightByLink.get(n.transportLinkId);if(o===void 0)return J(`missing directed link cargo residual`);es(o,`available cargo`);let s=e.definitionRegistry.goods[n.goodId];if(!s||!s.tradable||!Number.isFinite(s.cargoWeightPerUnit)||s.cargoWeightPerUnit<=0||n.cargoWeightPerUnit!==s.cargoWeightPerUnit)return J(`cargo weight must equal canonical tradable GoodDefinition`);let c=Ze(e,n.seller,n.sellerInventoryBucket,`seller`).get(n.goodId)??0;es(c,`seller opening goods`);let l=n.effectiveJurisdictionByRegion.get(n.originRegionId),u=n.effectiveJurisdictionByRegion.get(n.destinationRegionId);if(l!==null&&!e.states.has(l))return J(`current origin controller State is missing`);if(u!==null&&!e.states.has(u))return J(`current destination controller State is missing`);if(n.effectiveJurisdictionByRegion.size!==e.regions.size||[...e.regions.keys()].some(t=>{if(!n.effectiveJurisdictionByRegion.has(t))return!0;let r=n.effectiveJurisdictionByRegion.get(t);return r!==null&&(r===void 0||!e.states.has(r))}))return J(`incomplete or invalid world-wide Phase-1 jurisdiction`);if(u===null&&(n.tariffPerUnitDest!==0||n.consumptionTaxPerUnitDest!==0))return J(`uncontrolled destination cannot charge State taxes`);if(l===u&&n.tariffPerUnitDest!==0)return J(`same-State cross-currency route cannot charge an import tariff`);let d=Vo(e,{tick:n.tick,originRegionId:n.originRegionId,destinationRegionId:n.destinationRegionId,buyer:n.buyer,pairId:n.fxPairId,plannedQuantity:n.plannedQuantity,sellerAvailableQuantity:c,remainingCargoWeight:o,cargoWeightPerUnit:n.cargoWeightPerUnit,sourceSellerNetUnitPrice:n.sourceSellerNetUnitPrice,transportFeePerUnitDest:n.transportFeePerUnitDest,tariffPerUnitDest:n.tariffPerUnitDest,consumptionTaxPerUnitDest:n.consumptionTaxPerUnitDest,reservation:n.reservation});if(d===null)return null;let f=e.simulationConfig.numeric.quantityEpsilon??1e-9,p=e.simulationConfig.numeric.moneyEpsilon??1e-9,m=c-d.quantity;if(!Number.isFinite(m)||m<0||m===c||Math.abs(c-m-d.quantity)>f)return J(`seller goods debit loses physical precision`);let h=Ti(d.quantity,n.cargoWeightPerUnit),g=o-h;if(!Number.isFinite(g)||g<0||h<=0||g===o||Math.abs(o-g-h)>f)return J(`transport capacity debit loses physical precision`);if(a.travelTicks===void 0||!Number.isSafeInteger(a.travelTicks)||a.travelTicks<0||!Number.isSafeInteger(n.tick+a.travelTicks))return J(`invalid current link travel time`);let _={id:n.shipmentId,goodId:n.goodId,quantity:d.quantity,originRegionId:n.originRegionId,destinationRegionId:n.destinationRegionId,seller:n.seller,buyer:n.buyer,beneficialOwner:n.buyer,routeLinkIds:[n.transportLinkId],transportLinkId:n.transportLinkId,departureTick:n.tick,arrivalTick:n.tick+a.travelTicks,travelTicksAtDispatch:a.travelTicks,status:`IN_TRANSIT`,invoiceCurrencyId:d.outputCurrencyId,buyerPaymentCurrencyId:d.inputCurrencyId,sellerNetUnitPrice:n.sourceSellerNetUnitPrice,buyerGoodsPaymentAmount:d.destinationGoodsFxInputAmount,transportFeeAmount:d.transportFeeAmountDest,tariffAmount:d.tariffAmountDest,consumptionTaxAmount:d.consumptionTaxAmountDest,fxSettlementId:n.settlementId,destinationInventoryBucket:n.destinationInventoryBucket};$r(e,_);let v=Ko(e,_,n.bundleId);$r(e,v.survivingShipment);let y=u===null?null:{type:`STATE`,stateId:u},b=a.feeReceiver??null;if(d.transportFeeAmountDest>0&&b===null)return J(`positive transport fee has no explicit recipient`);let x=e=>Me(`tx:`+n.bundleId+`:`+e),S=x(`goods`),C=x(`dispatch`),w=[{suffix:`transport`,type:`TRANSPORT_FEE`,amount:d.transportFeeAmountDest,receiver:b},{suffix:`tariff`,type:`IMPORT_TARIFF`,amount:d.tariffAmountDest,receiver:y},{suffix:`tax`,type:`CONSUMPTION_TAX`,amount:d.consumptionTaxAmountDest,receiver:y}],T=[S,C,...w.map(e=>x(e.suffix)),...v.destruction?[v.destruction.transactionId]:[]];if(n.priorTransactions.some(e=>!e||typeof e.transactionId!=`string`||!e.transactionId.startsWith(`tx:`)||e.transactionId.slice(3).trim().length===0))return J(`malformed committed journal transaction identity`);if(n.priorTransactions.some(Jo))return J(`malformed committed journal reference identity`);if(n.priorTransactions.some(t=>Yo(e,t)))return J(`committed journal references unknown good or currency`);if(n.priorTransactions.some(t=>Xo(e,t)))return J(`committed journal references unknown actor or region`);if(n.priorTransactions.some(e=>e.tick!==n.tick||!Number.isSafeInteger(e.phase)||e.phase<0||e.phase>7))return J(`committed journal contains an out-of-tick or future-phase transaction`);if(n.priorTransactions.some(e=>!Number.isFinite(e.amount)||[e.quantity,e.unitPrice,e.moneyAmount,e.grossMoneyAmount,e.assessedTaxAmount,e.taxAmount].some(e=>e!==void 0&&!Number.isFinite(e))))return J(`committed journal contains non-finite economic amount`);let E=new Set(n.priorTransactions.map(e=>e.transactionId));if(E.size!==n.priorTransactions.length)return J(`duplicate committed journal transaction identity`);if(T.some(e=>E.has(e)))return J(`reused journal transaction identity`);let D=w.filter(e=>e.amount>0).map(e=>e.receiver?{legId:x(e.suffix),from:n.buyer,to:e.receiver,currencyId:d.inputCurrencyId,amount:e.amount}:J(`positive destination charge lacks a recipient`));if(Fo([d.destinationGoodsFxInputAmount,...w.map(e=>e.amount)],p)!==d.buyerGrossDebitDest)return J(`staged destination debits contradict approved FX sizing`);let O=Go(e,{settlementId:n.settlementId,payer:n.buyer,recipient:n.seller,pairId:n.fxPairId,inputCurrencyId:d.inputCurrencyId,outputCurrencyId:d.outputCurrencyId,desiredOutputAmount:d.sourceInvoiceAmount,maxInputAmount:d.destinationGoodsFxInputAmount,purpose:`TRADE_GOODS`,originatingBundleId:n.bundleId},{tick:n.tick,reservation:n.reservation,recipientAcceptsOutputCurrency:!0,priorTransactions:n.priorTransactions});if(O===null)return null;if(O.receipt.outputAmount!==d.sourceInvoiceAmount||O.receipt.inputAmount!==d.destinationGoodsFxInputAmount)return J(`FX underfill or re-quote changed the full seller payment`);let k=ct(O.world,n.buyer).get(d.inputCurrencyId)??0;if(Fo(w.map(e=>e.amount),p)>k)return J(`FX leaves insufficient actual cash for destination fees`);let A=Qo(D.length?Io(O.world,D):O.world,n.seller,n.sellerInventoryBucket,n.goodId,m),j=Object.freeze({...v.survivingShipment,seller:Object.freeze({..._.seller}),buyer:Object.freeze({..._.buyer}),beneficialOwner:Object.freeze({..._.beneficialOwner}),routeLinkIds:Object.freeze([..._.routeLinkIds])}),M={...A,shipments:new Map(A.shipments).set(_.id,j)},N={tick:n.tick,phase:7,type:`TRADE_GOODS_SALE`,transactionId:S,bundleId:n.bundleId,source:n.buyer,destination:n.seller,currencyId:d.outputCurrencyId,goodId:_.goodId,quantity:_.quantity,unitPrice:_.sellerNetUnitPrice,moneyAmount:d.sourceInvoiceAmount,amount:d.sourceInvoiceAmount,sourceRegionId:_.originRegionId,destinationRegionId:_.destinationRegionId,fxSettlementId:n.settlementId,reason:`PHASE7_FX_INVOICE_REFERENCE_NONPOSTING`},P=w.filter(e=>e.amount>0).map(e=>({tick:n.tick,phase:7,type:e.type,transactionId:x(e.suffix),bundleId:n.bundleId,source:n.buyer,...e.receiver?{destination:e.receiver}:{},currencyId:d.inputCurrencyId,moneyAmount:e.amount,amount:e.amount,...e.suffix===`tax`?{originatingTransactionId:S}:{},sourceRegionId:_.originRegionId,destinationRegionId:_.destinationRegionId,reason:`PHASE7_PREPRICED_DESTINATION_CHARGE`})),F={tick:n.tick,phase:7,type:`SHIPMENT_DISPATCH`,transactionId:C,bundleId:n.bundleId,source:n.seller,destination:n.buyer,goodId:_.goodId,quantity:j.quantity,amount:j.quantity,sourceRegionId:_.originRegionId,destinationRegionId:_.destinationRegionId,reason:`PHASE7_TRANSFER_TO_IN_TRANSIT_STOCK`},I=[N,...O.ledgerLegs,...P,F,...v.destruction?[v.destruction]:[]];return{world:M,shipment:j,sizing:d,fxReceipt:O.receipt,remainingCargoWeightByLink:new Map(n.remainingCargoWeightByLink).set(n.transportLinkId,g),newTransactions:I,transactions:[...n.priorTransactions,...I]}}function Y(e){throw Error(`Phase-7 prepared FX execution: `+e)}function rs(e,n){return e===void 0||n===void 0?e===n:t(e)===t(n)}function is(e,t){return e===void 0||t===void 0?e===t:e.type===`ACTOR`&&t.type===`ACTOR`?rs(e.actor,t.actor):e.type===`FX_POOL`&&t.type===`FX_POOL`&&e.owningAuthorityId===t.owningAuthorityId&&e.pairId===t.pairId}function as(e,t,n,r,i,a){let o=t.newTransactions;(t.transactions.length!==e.length+o.length||e.some((e,n)=>t.transactions[n]!==e)||o.some((n,r)=>t.transactions[e.length+r]!==n))&&Y(a+`: committed journal is not the exact prior prefix plus new dispatch rows`);let s=[`TRADE_GOODS_SALE`,`FX_INPUT`,`FX_OUTPUT`,`TRANSPORT_FEE`,`IMPORT_TARIFF`,`CONSUMPTION_TAX`],c=o.filter(e=>s.includes(e.type)),l=new Set(e.map(e=>e.transactionId));return(o.some(e=>l.has(e.transactionId)?!0:(l.add(e.transactionId),e.bundleId!==r||e.tick!==n||e.phase!==7||!s.includes(e.type)&&(e.type!==`SHIPMENT_DISPATCH`&&e.type!==`GOODS_TRANSPORT_LOSS`||e.moneyAmount!==void 0||e.currencyId!==void 0||e.grossMoneyAmount!==void 0||e.assessedTaxAmount!==void 0||e.taxAmount!==void 0)))||c.length!==i.length||i.some(e=>{let t=c.filter(t=>t.type===e.type),n=t[0];if(t.length!==1||!n)return!0;let r=n;return n.transactionId!==e.id||n.currencyId!==e.currencyId||n.moneyAmount!==e.amount||n.amount!==e.amount||!Number.isFinite(e.amount)||e.amount<0||!rs(n.source,e.source)||!rs(n.destination,e.destination)||n.sourceRegionId!==e.sourceRegionId||n.destinationRegionId!==e.destinationRegionId||n.fxSettlementId!==e.fxSettlementId||r.fxReservationRequestId!==e.fxReservationRequestId||!is(r.fromAccount,e.fromAccount)||!is(r.toAccount,e.toAccount)||n.goodId!==e.goodId||n.quantity!==e.quantity||n.unitPrice!==e.unitPrice||n.originatingTransactionId!==e.originatingTransactionId||n.grossMoneyAmount!==void 0||n.assessedTaxAmount!==void 0||n.taxAmount!==void 0}))&&Y(a+`: committed named payment does not match frozen dispatch leg`),c.filter(e=>i.some(t=>t.type===e.type&&t.buyerDebit)).map(e=>e.moneyAmount)}function os(e,t,n,r,i,a){let o=e.transportLinks.get(t.transportLinkId);o&&o.travelTicks!==void 0||Y(`physical receipt lacks frozen travel time`);let s=Ko(e,{...t,travelTicksAtDispatch:o.travelTicks},n),c=s.survivingShipment,l=[`id`,`goodId`,`quantity`,`originRegionId`,`destinationRegionId`,`transportLinkId`,`departureTick`,`arrivalTick`,`travelTicksAtDispatch`,`status`,`invoiceCurrencyId`,`buyerPaymentCurrencyId`,`sellerNetUnitPrice`,`buyerGoodsPaymentAmount`,`transportFeeAmount`,`tariffAmount`,`consumptionTaxAmount`,`fxSettlementId`,`destinationInventoryBucket`],u=e=>!!e&&l.every(t=>e[t]===c[t])&&rs(e.seller,c.seller)&&rs(e.buyer,c.buyer)&&rs(e.beneficialOwner,c.beneficialOwner)&&Array.isArray(e.routeLinkIds)&&e.routeLinkIds.length===c.routeLinkIds.length&&c.routeLinkIds.every((t,n)=>e.routeLinkIds[n]===t);(!u(a.world.shipments?.get(t.id))||t.fxSettlementId!==void 0&&!u(a.shipment))&&Y(`committed physical shipment does not match frozen dispatch`);let d=i.get(t.transportLinkId),f=a.remainingCargoWeightByLink;(d===void 0||!(f instanceof Map)||f.size!==i.size||f.get(t.transportLinkId)!==d-Ti(t.quantity,r)||[...i].some(([e,n])=>e!==t.transportLinkId&&(!f.has(e)||!Object.is(f.get(e),n))))&&Y(`committed cargo capacity does not match frozen dispatch`);let p=(e,t)=>{let n=e;return e.type===t.type&&e.transactionId===t.transactionId&&e.bundleId===t.bundleId&&e.tick===t.tick&&e.phase===t.phase&&e.goodId===t.goodId&&e.quantity===t.quantity&&e.amount===t.amount&&e.reason===t.reason&&e.sourceRegionId===t.sourceRegionId&&e.destinationRegionId===t.destinationRegionId&&rs(e.source,t.source)&&rs(e.destination,t.destination)&&e.currencyId===void 0&&e.moneyAmount===void 0&&e.grossMoneyAmount===void 0&&e.assessedTaxAmount===void 0&&e.taxAmount===void 0&&e.unitPrice===void 0&&e.fxSettlementId===void 0&&e.originatingTransactionId===void 0&&n.fxReservationRequestId===void 0&&n.fromAccount===void 0&&n.toAccount===void 0},m=a.newTransactions.filter(e=>e.type===`SHIPMENT_DISPATCH`),h=a.newTransactions.filter(e=>e.type===`GOODS_TRANSPORT_LOSS`),g={type:`SHIPMENT_DISPATCH`,transactionId:Me(`tx:${n}:dispatch`),bundleId:n,tick:t.departureTick,phase:7,goodId:t.goodId,quantity:c.quantity,amount:c.quantity,source:t.seller,destination:t.buyer,sourceRegionId:t.originRegionId,destinationRegionId:t.destinationRegionId,reason:`PHASE7_TRANSFER_TO_IN_TRANSIT_STOCK`};(m.length!==1||!p(m[0],g)||h.length!==+!!s.destruction||s.destruction&&!p(h[0],s.destruction))&&Y(`committed physical journal does not match frozen dispatch`)}function ss(e,t){(!Number.isFinite(e)||e<0)&&Y(t+` must be finite and nonnegative`)}function cs(e,t,n){return Number.isFinite(e)&&Number.isFinite(t)&&Math.abs(e-t)<=n}function ls(e,t){return us(e,t,!0)}function us(e,n,r){(!Number.isSafeInteger(n.tick)||n.tick<0)&&Y(`invalid tick`);let i=r?n.sameCurrencyTermsByTradePlanId:void 0;r&&!(i instanceof Map)&&Y(`mixed plan requires explicit same-currency frozen quotes`);let a=n.quotedFxTermsByLotOrdinal,o=r?n.quotedSameCurrencyTermsByLotOrdinal:void 0;(a!==void 0&&!(a instanceof Map)||o!==void 0&&!(o instanceof Map))&&Y(`lot-specific quotes must be keyed by matched ordinal`),Array.isArray(n.priorTransactions)&&n.termsByTradePlanId instanceof Map&&n.fxReservationByLotOrdinal instanceof Map&&n.effectiveJurisdictionByRegion instanceof Map&&n.remainingCargoWeightByLink instanceof Map||Y(`missing frozen quote, FX reservations, jurisdiction, capacity or journal`);let s=wa(e,e.simulationConfig,n.planInput),c=new Map(s.rankedCandidates.map(e=>[e.tradePlanId,e])),l=new Map(n.planInput.opportunities.map(e=>[e.planId,e])),u=new Map(s.aggregate.reservations.map(e=>[e.tradePlanId,e])),d=e.simulationConfig.numeric.quantityEpsilon,f=e.simulationConfig.numeric.moneyEpsilon;(d===void 0||f===void 0||!Number.isFinite(d)||d<0||!Number.isFinite(f)||f<0)&&Y(`unresolved canonical numeric tolerances`);for(let e of s.aggregate.reservations){if(e.allocatedQuantity<=0)continue;let t=c.get(e.tradePlanId);(!t||!r&&t.sourceCurrencyId===t.destinationCurrencyId)&&Y(`reserved domestic lot requires the mixed-currency coordinator`)}let p=new Map(n.phase8MainIntents.map(e=>[e.id,e])),m=new Set,h=new Set;for(let[e,r]of s.actorMatches.lots.entries()){let i=p.get(r.sellerIntentId),a=p.get(r.buyerIntentId);i&&a&&t(i.actor)===t(r.seller)&&t(a.actor)===t(r.buyer)&&(i.inventoryBucket??`GENERAL`)===r.sellerInventoryBucket&&(a.inventoryBucket??`GENERAL`)===r.buyerInventoryBucket||Y(`stale Phase-8 MAIN intent actor/owner or inventory bucket`);let o=c.get(r.tradePlanId);if(o||Y(`matched lot lacks a ranked candidate`),o.sourceCurrencyId!==o.destinationCurrencyId){h.add(e);let t=n.fxReservationByLotOrdinal.get(e);(!t||m.has(t.requestId))&&Y(`missing or duplicated lot-specific FX reservation`),m.add(t.requestId)}}[...n.fxReservationByLotOrdinal.keys()].some(e=>!Number.isSafeInteger(e)||e<0||!h.has(e))&&Y(`orphan or domestic-bound FX lot reservation`);let g=s.actorMatches.lots.length;a&&(a.size!==h.size||[...a.keys()].some(e=>!h.has(e)))&&Y(`lot-specific FX quotes must cover every FX match, with no orphans`),o&&(o.size!==g-h.size||[...o.keys()].some(e=>!Number.isSafeInteger(e)||e<0||e>=g||h.has(e)))&&Y(`lot-specific domestic quotes must cover every domestic match, with no orphans`);for(let e of[...a?.values()??[],...o?.values()??[]])(!e||!Number.isFinite(e.buyerDebitDest)||e.buyerDebitDest<=0)&&Y(`lot-specific quoted buyer debit must be positive and finite`);if(a||o){let e=new Map,t=new Map;for(let[r,i]of s.actorMatches.lots.entries()){let s=h.has(r)?a?.get(r):o?.get(r),c=l.get(i.tradePlanId);c||Y(`lot-specific quote lacks prepared opportunity`);let u=s?.buyerDebitDest??i.quantity*c.landedGrossUnitCostDest,d=e.get(i.tradePlanId)??0,p=d+u;(!Number.isFinite(p)||u>0&&p===d)&&Y(`lot-specific aggregate buyer debit loses money precision`),e.set(i.tradePlanId,p);let m=n.planInput.actorsByTradePlanId.get(i.tradePlanId)?.buyers.find(e=>e.intent.id===i.buyerIntentId)?.remainingBuyerSpend;(m===void 0||!Number.isFinite(m)||m<0)&&Y(`lot-specific BUY intent lacks verified remaining spend`);let g=t.get(i.buyerIntentId)??0,_=g+u;(!Number.isFinite(_)||u>0&&_===g||Math.abs(_-g-u)>f)&&Y(`lot-specific cumulative BUY intent debit loses money precision`),_>m&&!cs(_,m,f)&&Y(`lot-specific buyer debit exceeds matched BUY intent remaining spend`),t.set(i.buyerIntentId,_)}for(let t of s.aggregate.reservations)cs(e.get(t.tradePlanId)??0,t.buyerCashReservedDest,f)||Y(`lot-specific buyer debits disagree with accepted aggregate reservation`)}let _=e,v=n.priorTransactions,y=n.remainingCargoWeightByLink,b=[],x=new Map,S=new Map,C=(e,t)=>{let r=_o(e,f),i=_i(S.get(e.buyerIntentId)??U,r),a=n.planInput.actorsByTradePlanId.get(t)?.buyers.find(t=>t.intent.id===e.buyerIntentId)?.remainingBuyerSpend;(a===void 0||!Number.isFinite(a)||a<0||G(i,W(a))>0)&&Y(`buyer destination-currency spend exceeds exact matched BUY intent budget`),S.set(e.buyerIntentId,i),b.push(e);let o=W(e.dispatchedQuantity);for(let t of[e.sellerIntentId,e.buyerIntentId])x.set(t,_i(x.get(t)??U,o))},w=[];for(let[e,m]of s.actorMatches.lots.entries()){let s=c.get(m.tradePlanId),h=l.get(m.tradePlanId),g=u.get(m.tradePlanId);if(s&&h&&g||Y(`matched lot lacks an authorized candidate or opportunity`),s.sourceCurrencyId===s.destinationCurrencyId){r||Y(`domestic lot requires mixed coordinator`);let a=o?.get(e),c=a?.terms??i.get(m.tradePlanId);c||Y(`matched domestic lot lacks frozen price terms`);for(let[e,t]of Object.entries(c))typeof t!=`number`&&Y(e+` must be numeric`),ss(t,e);c.sellerNetUnitPrice!==s.sourceSellerNetUnitPrice&&Y(`domestic seller invoice differs from ranked candidate`);let l=c.sellerNetUnitPrice+c.transportFeePerUnitDest+c.tariffPerUnitDest+c.consumptionTaxPerUnitDest,u=a?.buyerDebitDest??m.quantity*h.landedGrossUnitCostDest,d=u/m.quantity,p=Math.min(f,2**-52*Math.max(1,l,d));(!Number.isFinite(l)||l<=0||!cs(l,d,p))&&Y(`domestic charges disagree with planner's gross quote`);let g=_.transportLinks.get(s.linkId);g&&g.travelTicks!==void 0||Y(`domestic trade lacks travel-time evidence`);let b=m.quantity*c.sellerNetUnitPrice,x=m.quantity*c.transportFeePerUnitDest,S=m.quantity*c.tariffPerUnitDest,w=m.quantity*c.consumptionTaxPerUnitDest,T=b+x+S+w,E=u;(![b,x,S,w,T,E].every(Number.isFinite)||T<=0||!cs(T,E,f))&&Y(`domestic buyer debit loses numeric precision`);let D=`sh:m5:${n.tick}:${s.tradePlanId}:${e}`,O=Ne(`tb:m5:${n.tick}:${s.tradePlanId}:${e}`),k={id:D,originRegionId:s.originRegionId,destinationRegionId:s.destinationRegionId,transportLinkId:s.linkId,routeLinkIds:[s.linkId],goodId:s.goodId,quantity:m.quantity,seller:m.seller,buyer:m.buyer,beneficialOwner:m.buyer,destinationInventoryBucket:m.buyerInventoryBucket,departureTick:n.tick,arrivalTick:n.tick+g.travelTicks,status:`IN_TRANSIT`,invoiceCurrencyId:s.sourceCurrencyId,buyerPaymentCurrencyId:s.destinationCurrencyId,sellerNetUnitPrice:c.sellerNetUnitPrice,buyerGoodsPaymentAmount:b,transportFeeAmount:x,tariffAmount:S,consumptionTaxAmount:w},A=$o(_,{tick:n.tick,bundleId:O,shipment:k,sellerInventoryBucket:m.sellerInventoryBucket,cargoWeightPerUnit:h.cargoWeightPerUnit,phase1EligibleDirectedLinkIds:n.planInput.eligibleDirectedLinkIdsAtPhase1,effectiveJurisdictionByRegion:n.effectiveJurisdictionByRegion,remainingCargoWeightByLink:y,priorTransactions:v}),j=A.world.shipments?.get(D),M=A.newTransactions.filter(e=>e.bundleId===O&&e.type===`TRADE_GOODS_SALE`),N=A.newTransactions.filter(e=>e.bundleId===O&&e.type===`SHIPMENT_DISPATCH`);j&&M.length===1&&N.length===1&&M[0].quantity===m.quantity&&M[0].goodId===s.goodId&&t(M[0].source)===t(m.buyer)&&t(M[0].destination)===t(m.seller)&&N[0].quantity===j.quantity&&t(j.seller)===t(m.seller)&&t(j.buyer)===t(m.buyer)&&t(j.beneficialOwner)===t(m.buyer)&&j.destinationInventoryBucket===m.buyerInventoryBucket&&t(N[0].source)===t(m.seller)&&t(N[0].destination)===t(m.buyer)||Y(`committed domestic shipment, owner or journal does not match prepared lot`),os(_,k,O,h.cargoWeightPerUnit,y,A);let P=n.effectiveJurisdictionByRegion.get(s.destinationRegionId),F=P==null?void 0:{type:`STATE`,stateId:P},I={source:m.buyer,currencyId:s.destinationCurrencyId,sourceRegionId:s.originRegionId,destinationRegionId:s.destinationRegionId,buyerDebit:!0},L=[{...I,type:`TRADE_GOODS_SALE`,id:`tx:${O}:goods`,destination:m.seller,amount:b,goodId:s.goodId,quantity:m.quantity,unitPrice:c.sellerNetUnitPrice},{...I,type:`TRANSPORT_FEE`,id:`tx:${O}:transport`,destination:g.feeReceiver??void 0,amount:x},{...I,type:`IMPORT_TARIFF`,id:`tx:${O}:tariff`,destination:F,amount:S},{...I,type:`CONSUMPTION_TAX`,id:`tx:${O}:tax`,destination:F,amount:w}],ee=as(v,A,n.tick,O,L.filter(e=>e.type===`TRADE_GOODS_SALE`||e.amount>0),`actual domestic buyer debit contradicts gross quote`),te=ee.reduce((e,t)=>e+t,0);cs(te,T,f)||Y(`actual domestic buyer debit contradicts gross quote`),C({shipmentId:D,sellerIntentId:m.sellerIntentId,buyerIntentId:m.buyerIntentId,originRegionId:s.originRegionId,destinationRegionId:s.destinationRegionId,goodId:s.goodId,dispatchedQuantity:m.quantity,buyerTotalDebitDest:te,buyerDebitAmountsDest:ee},m.tradePlanId),_=A.world,v=A.transactions,y=A.remainingCargoWeightByLink;continue}let b=a?.get(e),S=b?.terms??n.termsByTradePlanId.get(m.tradePlanId),T=n.planInput.fxPairIdByTradePlanId?.get(m.tradePlanId),E=n.fxReservationByLotOrdinal.get(e);S&&T&&E||Y(`matched FX lot lacks a pair, FX promise or frozen quote`);for(let[e,t]of Object.entries(S))typeof t!=`number`&&Y(e+` must be numeric`),ss(t,e);(S.sourceSellerNetUnitPrice<=0||S.sourceSellerNetUnitPrice!==s.sourceSellerNetUnitPrice)&&Y(`seller invoice differs from ranked candidate`);let{pool:D,owningAuthorityId:O}=Ua(_,T),k=Va(D,s.destinationCurrencyId,s.sourceCurrencyId,S.sourceSellerNetUnitPrice).requiredInputAmountAtDesiredOutput+S.transportFeePerUnitDest+S.tariffPerUnitDest+S.consumptionTaxPerUnitDest;(!Number.isFinite(k)||k<=0||!cs(k,(b?.buyerDebitDest??m.quantity*h.landedGrossUnitCostDest)/m.quantity,f))&&Y(`actual FX charges disagree with planner's gross quote`);let A=`sh:m5fx:${n.tick}:${s.tradePlanId}:${e}`,j=Ne(`tb:m5fx:${n.tick}:${s.tradePlanId}:${e}`),M=Pe(`fxs:m5fx:${n.tick}:${s.tradePlanId}:${e}`),N=yo(m.quantity,p.get(m.sellerIntentId).desiredQuantity,x.get(m.sellerIntentId)??U,d),P=yo(m.quantity,p.get(m.buyerIntentId).desiredQuantity,x.get(m.buyerIntentId)??U,d),F=Math.min(N,P),I=ns(_,{tick:n.tick,bundleId:j,settlementId:M,shipmentId:A,originRegionId:s.originRegionId,destinationRegionId:s.destinationRegionId,transportLinkId:s.linkId,goodId:s.goodId,seller:m.seller,buyer:m.buyer,sellerInventoryBucket:m.sellerInventoryBucket,destinationInventoryBucket:m.buyerInventoryBucket,plannedQuantity:F,sourceSellerNetUnitPrice:S.sourceSellerNetUnitPrice,cargoWeightPerUnit:h.cargoWeightPerUnit,transportFeePerUnitDest:S.transportFeePerUnitDest,tariffPerUnitDest:S.tariffPerUnitDest,consumptionTaxPerUnitDest:S.consumptionTaxPerUnitDest,fxPairId:T,reservation:E,phase1EligibleDirectedLinkIds:n.planInput.eligibleDirectedLinkIdsAtPhase1,effectiveJurisdictionByRegion:n.effectiveJurisdictionByRegion,remainingCargoWeightByLink:y,priorTransactions:v});if(I===null){w.push(e);continue}let L=I.newTransactions.filter(e=>e.type===`TRADE_GOODS_SALE`),ee=I.newTransactions.filter(e=>e.type===`FX_INPUT`),te=I.newTransactions.filter(e=>e.type===`FX_OUTPUT`),ne=I.newTransactions.filter(e=>e.type===`SHIPMENT_DISPATCH`),R=I.world.shipments?.get(I.shipment.id),z=I.sizing.quantity;(L.length!==1||ee.length!==1||te.length!==1||ne.length!==1||!R||z<=0||z>F||L[0].quantity!==z||L[0].goodId!==s.goodId||t(L[0].source)!==t(m.buyer)||t(L[0].destination)!==t(m.seller)||t(ee[0].source)!==t(m.buyer)||t(te[0].destination)!==t(m.seller)||ee[0].fxSettlementId!==M||te[0].fxSettlementId!==M||t(R.seller)!==t(m.seller)||t(R.buyer)!==t(m.buyer)||t(R.beneficialOwner)!==t(m.buyer)||R.destinationInventoryBucket!==m.buyerInventoryBucket||ne[0].quantity!==R.quantity||t(ne[0].source)!==t(m.seller)||t(ne[0].destination)!==t(m.buyer))&&Y(`committed FX shipment, owner or journal does not match prepared lot`);let re=_.transportLinks.get(s.linkId);re||Y(`committed FX shipment lacks directed link`);let ie=n.effectiveJurisdictionByRegion.get(s.destinationRegionId),ae=ie==null?void 0:{type:`STATE`,stateId:ie},oe=z*S.sourceSellerNetUnitPrice,se=Va(D,s.destinationCurrencyId,s.sourceCurrencyId,oe).requiredInputAmountAtDesiredOutput,ce=z*S.transportFeePerUnitDest,le=z*S.tariffPerUnitDest,ue=z*S.consumptionTaxPerUnitDest;re.travelTicks===void 0&&Y(`committed FX shipment lacks travel-time evidence`);let de={id:A,goodId:s.goodId,quantity:z,originRegionId:s.originRegionId,destinationRegionId:s.destinationRegionId,seller:m.seller,buyer:m.buyer,beneficialOwner:m.buyer,routeLinkIds:[s.linkId],transportLinkId:s.linkId,departureTick:n.tick,arrivalTick:n.tick+re.travelTicks,travelTicksAtDispatch:re.travelTicks,status:`IN_TRANSIT`,invoiceCurrencyId:s.sourceCurrencyId,buyerPaymentCurrencyId:s.destinationCurrencyId,sellerNetUnitPrice:S.sourceSellerNetUnitPrice,buyerGoodsPaymentAmount:se,transportFeeAmount:ce,tariffAmount:le,consumptionTaxAmount:ue,fxSettlementId:M,destinationInventoryBucket:m.buyerInventoryBucket};os(_,de,j,h.cargoWeightPerUnit,y,I);let fe={type:`FX_POOL`,owningAuthorityId:O,pairId:T},pe={source:m.buyer,currencyId:s.destinationCurrencyId,sourceRegionId:s.originRegionId,destinationRegionId:s.destinationRegionId,buyerDebit:!0},me=[{...pe,type:`TRADE_GOODS_SALE`,id:`tx:${j}:goods`,destination:m.seller,currencyId:s.sourceCurrencyId,amount:oe,goodId:s.goodId,quantity:z,unitPrice:S.sourceSellerNetUnitPrice,fxSettlementId:M,buyerDebit:!1},{type:`FX_INPUT`,id:`tx:fx:${M}:input`,amount:se,source:m.buyer,currencyId:s.destinationCurrencyId,fxSettlementId:M,fxReservationRequestId:E.requestId,fromAccount:{type:`ACTOR`,actor:m.buyer},toAccount:fe,buyerDebit:!0},{type:`FX_OUTPUT`,id:`tx:fx:${M}:output`,amount:oe,destination:m.seller,currencyId:s.sourceCurrencyId,fxSettlementId:M,fxReservationRequestId:E.requestId,fromAccount:fe,toAccount:{type:`ACTOR`,actor:m.seller},buyerDebit:!1},{...pe,type:`TRANSPORT_FEE`,id:`tx:${j}:transport`,destination:re.feeReceiver??void 0,amount:ce},{...pe,type:`IMPORT_TARIFF`,id:`tx:${j}:tariff`,destination:ae,amount:le},{...pe,type:`CONSUMPTION_TAX`,id:`tx:${j}:tax`,destination:ae,amount:ue,originatingTransactionId:`tx:${j}:goods`}],he=as(v,I,n.tick,j,me.filter(e=>![`TRANSPORT_FEE`,`IMPORT_TARIFF`,`CONSUMPTION_TAX`].includes(e.type)||e.amount>0),`actual destination buyer cash debit contradicts FX receipt`),ge=he.reduce((e,t)=>e+t,0);(!cs(ge,I.sizing.buyerGrossDebitDest,f)||b&&z===m.quantity&&!cs(ge,b.buyerDebitDest,f))&&Y(`actual destination buyer cash debit contradicts FX receipt`),C({shipmentId:I.shipment.id,sellerIntentId:m.sellerIntentId,buyerIntentId:m.buyerIntentId,originRegionId:s.originRegionId,destinationRegionId:s.destinationRegionId,goodId:s.goodId,dispatchedQuantity:z,buyerTotalDebitDest:ge,buyerDebitAmountsDest:he},m.tradePlanId),_=I.world,v=I.transactions,y=I.remainingCargoWeightByLink}let T=Co(n.phase8MainIntents,b,{quantityEpsilon:d,moneyEpsilon:f});return{world:_,prepared:s,transactions:v,remainingCargoWeightByLink:y,committedLots:b,unfilledLotOrdinals:w,phase8MainIntents:T}}function ds(e,t,n){return Number.isFinite(e)&&Number.isFinite(t)&&Math.abs(e-t)<=Math.min(n,8*2**-52*Math.max(1,Math.abs(e),Math.abs(t)))}function fs(e,t,n,r){if(!Number.isSafeInteger(t.tick)||t.tick<0||t.phase!==7||!(t.effectiveJurisdictionByRegion instanceof Map))throw Error(`Phase-7 live actual-lot execution requires current tick and jurisdiction`);let i=t.effectiveJurisdictionByRegion,a=r.effectiveJurisdictionByRegion;if(!(a instanceof Map)||a.size!==i.size||[...i].some(([e,t])=>!a.has(e)||a.get(e)!==t))throw Error(`Phase-7 live actual-lot execution cannot replace current Phase-1 jurisdiction`);let o=po(e,t,n),s=ao(e,t,n),c=new Map(o.preparedPlan.rankedCandidates.map(e=>[e.tradePlanId,e])),l=e.simulationConfig.numeric.moneyEpsilon;if(l===void 0||!Number.isFinite(l)||l<0)throw Error(`Phase-7 live actual-lot execution needs resolved money precision`);let u=new Map,d=new Map,f=new Map,p=new Map;for(let[e,t]of o.quotes.entries()){let n=c.get(t.lot.tradePlanId),r=t.lot.quantity;if(!n||!Number.isFinite(r)||r<=0||!ds(r*n.sourceSellerNetUnitPrice,t.sellerInvoiceSource,l))throw Error(`Phase-7 live actual-lot invoice disagrees with matched seller`);let i={transportFeePerUnitDest:t.transportFeeDest/r,tariffPerUnitDest:t.importTariffDest/r,consumptionTaxPerUnitDest:t.consumptionTaxDest/r};if(!Object.values(i).every(e=>Number.isFinite(e)&&e>=0))throw Error(`Phase-7 live actual-lot charges cannot be represented per unit`);if(t.fxPairId===null){if(t.originCurrencyId!==t.destinationCurrencyId)throw Error(`Phase-7 live actual-lot cross-currency quote lacks FX`);let r={sellerNetUnitPrice:n.sourceSellerNetUnitPrice,...i};u.set(t.lot.tradePlanId,r),f.set(e,{terms:r,buyerDebitDest:t.buyerDebitDest})}else{if(t.originCurrencyId===t.destinationCurrencyId)throw Error(`Phase-7 live actual-lot same-currency route cannot use FX`);let r={sourceSellerNetUnitPrice:n.sourceSellerNetUnitPrice,...i};d.set(t.lot.tradePlanId,r),p.set(e,{terms:r,buyerDebitDest:t.buyerDebitDest})}}return ls(e,{...r,tick:t.tick,planInput:{...s,concreteQuantityCeilings:o.concreteQuantityCeilings},termsByTradePlanId:d,sameCurrencyTermsByTradePlanId:u,quotedFxTermsByLotOrdinal:p,quotedSameCurrencyTermsByLotOrdinal:f})}function X(e){throw Error(`M5 shipment delivery: `+e)}function ps(e,t,n){let r=t.beneficialOwner,i=t.destinationInventoryBucket,a=Ze(e,r,i,`buyer`),o=a.get(t.goodId)??0,s=o+t.quantity,c=s-o;if(!Number.isFinite(o)||o<0||!Number.isFinite(s)||s<=o||!Number.isFinite(c)||Math.abs(c-t.quantity)>n)return X(`destination goods credit loses quantity precision or overflows`);let l=new Map(a).set(t.goodId,s);switch(r.type){case`COHORT`:{if(i!==`GENERAL`)return X(`cohort requires GENERAL destination stock`);let t=e.cohorts.get(r.cohortId);return t?{...e,cohorts:new Map(e.cohorts).set(r.cohortId,{...t,householdInventory:l})}:X(`missing destination cohort`)}case`STATE`:{if(i!==`GENERAL`)return X(`State requires GENERAL destination stock`);let t=e.states.get(r.stateId);return t?{...e,states:new Map(e.states).set(r.stateId,{...t,publicInventory:l})}:X(`missing destination State`)}case`PRODUCTION_UNIT`:{let t=e.productionUnits.get(r.productionUnitId);if(!t)return X(`missing destination ProductionUnit`);if(i===`GENERAL`)return X(`ProductionUnit requires named stock bucket`);let n=i===`INPUT`?`inputInventory`:i===`OUTPUT`?`outputInventory`:`investmentInventory`;return{...e,productionUnits:new Map(e.productionUnits).set(r.productionUnitId,{...t,[n]:l})}}default:return X(`beneficial owner has no goods inventory`)}}function ms(e,n){if(!Number.isSafeInteger(n.tick)||n.tick<0||n.phase!==1&&n.phase!==7||!Array.isArray(n.priorTransactions))return X(`invalid tick, phase or committed journal`);let r=e.simulationConfig.numeric.quantityEpsilon??1e-9;if(!Number.isFinite(r)||r<=0)return X(`invalid canonical quantity precision`);let i=e.shipments;if(!(i instanceof Map))return X(`missing canonical shipment registry`);ei(e);let a=[];for(let e of i.values()){if(e.departureTick>n.tick||n.phase===1&&e.departureTick===n.tick)return X(`shipment exists before its dispatch phase (Phase-7 close)`);if(e.arrivalTick<n.tick)return X(`overdue shipment was not delivered`);if(e.arrivalTick===n.tick){if(n.phase===1&&e.departureTick>=n.tick)return X(`same-tick shipment must be delivered in Phase-7 close`);if(n.phase===7&&e.departureTick!==n.tick)return X(`earlier-tick shipment must be delivered in Phase 1`);a.push(e)}}a.sort((e,t)=>e.arrivalTick-t.arrivalTick||(e.id<t.id?-1:+(e.id>t.id)));let o=new Set;for(let e of n.priorTransactions){if(!e||typeof e.transactionId!=`string`||!e.transactionId.startsWith(`tx:`)||e.transactionId.slice(3).trim().length===0)return X(`malformed prior transaction identity`);if(o.has(e.transactionId))return X(`duplicate prior transaction identity`);if(!Number.isSafeInteger(e.tick)||e.tick<0||e.tick>n.tick||!Number.isSafeInteger(e.phase)||e.phase<0||e.phase>15||e.tick===n.tick&&e.phase>n.phase||typeof e.type!=`string`||e.type.trim().length===0||typeof e.amount!=`number`||!Number.isFinite(e.amount)||e.amount<0)return X(`malformed prior transaction record`);for(let t of[`quantity`,`unitPrice`,`moneyAmount`,`grossMoneyAmount`,`assessedTaxAmount`,`taxAmount`]){let n=e[t];if(n!==void 0&&(typeof n!=`number`||!Number.isFinite(n)||n<0))return X(`malformed prior transaction flow amount: `+t)}if(e.bundleId!==void 0&&(typeof e.bundleId!=`string`||!e.bundleId.startsWith(`tb:`)||e.bundleId.slice(3).trim().length===0))return X(`malformed prior transaction bundle identity`);for(let[t,n]of[[`originatingTransactionId`,`tx:`],[`fxSettlementId`,`fxs:`]]){let r=e[t];if(r!==void 0&&(typeof r!=`string`||!r.startsWith(n)||r.slice(n.length).trim().length===0))return X(`malformed prior transaction linked identity: `+t)}o.add(e.transactionId)}let s=new Set(n.priorTransactions.map(e=>e.bundleId)),c=W(r),l=vi(c),u=new Map,d=e,f=[];for(let e of a){let i=Me(`tx:delivery:`+e.id),a=Ne(`tb:delivery:`+e.id);if(o.has(i)||s.has(a))return X(`duplicate delivery transaction or bundle identity`);let c=t(e.beneficialOwner)+`|`+e.destinationInventoryBucket+`|`+e.goodId,l=Ze(d,e.beneficialOwner,e.destinationInventoryBucket,`buyer`).get(e.goodId)??0,p=u.get(c)??{goodId:e.goodId,first:l,sum:U,last:l};d=ps(d,e,r);let m=Ze(d,e.beneficialOwner,e.destinationInventoryBucket,`buyer`).get(e.goodId)??0;u.set(c,{goodId:e.goodId,first:p.first,sum:_i(p.sum,W(e.quantity)),last:m}),f.push({tick:n.tick,phase:n.phase,type:`SHIPMENT_DELIVERY`,transactionId:i,bundleId:a,destination:e.beneficialOwner,goodId:e.goodId,quantity:e.quantity,amount:e.quantity,sourceRegionId:e.originRegionId,destinationRegionId:e.destinationRegionId,reason:`IN_TRANSIT_TO_`+e.destinationInventoryBucket+`_STOCK:`+e.id})}let p=new Map;for(let{goodId:e,first:t,last:n,sum:r}of u.values()){let i=yi(yi(W(n),W(t)),r);if(G(i,c)>0||G(i,l)<0)return X(`cumulative destination goods credit loses quantity precision`);p.set(e,_i(p.get(e)??U,i))}for(let e of p.values())if(G(e,c)>0||G(e,l)<0)return X(`aggregate destination goods credit loses quantity precision`);if(a.length>0){let e=new Map(d.shipments);for(let t of a)e.delete(t.id);d={...d,shipments:e},ei(d)}return{world:d,deliveredShipmentIds:a.map(e=>e.id),newTransactions:f,transactions:[...n.priorTransactions,...f]}}function hs(e){throw Error(`Phase-7 automatic FX reservation: `+e)}function gs(e,n,r,i){if(!Number.isSafeInteger(n)||n<0||!Array.isArray(r))return hs(`invalid tick or matched quotes`);let a=e.simulationConfig.numeric.moneyEpsilon;if(a===void 0||!Number.isFinite(a)||a<0)return hs(`unresolved money precision`);let o=new Map,s=new Map;for(let[i,a]of r.entries()){if(!a||!a.lot)return hs(`missing matched lot evidence`);if(a.fxPairId===null){if(a.originCurrencyId!==a.destinationCurrencyId)return hs(`cross-currency lot lacks canonical FX pair`);continue}if(!a.fxPairId||a.originCurrencyId===a.destinationCurrencyId||!Number.isFinite(a.sellerInvoiceSource)||a.sellerInvoiceSource<=0||!Number.isFinite(a.goodsPaymentDest)||a.goodsPaymentDest<=0||!Number.isFinite(a.buyerDebitDest)||a.buyerDebitDest<a.goodsPaymentDest)return hs(`invalid cross-currency invoice or FX pair`);let r=Ua(e,a.fxPairId).pool;if(![r.baseCurrencyId,r.quoteCurrencyId].includes(a.originCurrencyId)||![r.baseCurrencyId,r.quoteCurrencyId].includes(a.destinationCurrencyId))return hs(`matched lot currencies differ from canonical FX pool`);let c=t(a.lot.buyer),l=a.destinationCurrencyId,u=Aa(c,l),d=ct(e,a.lot.buyer).get(l)??0;if(!Number.isFinite(d)||d<0||a.buyerDebitDest>d)return hs(`buyer lacks live destination cash for quoted lot`);if(s.has(u)&&s.get(u)!==d)return hs(`inconsistent opening buyer cash authority`);s.set(u,d);let f={requestId:`fx:req:m5:`+n+`:`+i,payerKey:c,priority:-i,fromCurrencyId:l,toCurrencyId:a.originCurrencyId,desiredOutputAmount:a.sellerInvoiceSource,maxInputAmount:d},p=o.get(a.fxPairId)??[];p.push({ordinal:i,quote:a,request:f}),o.set(a.fxPairId,p)}let c=new Map,l=new Map,u=new Map;for(let t of[...o.keys()].sort()){let r=o.get(t),d=new Map;for(let{request:e}of r){let t=Aa(e.payerKey,e.fromCurrencyId),n=s.get(t),r=c.get(t)??0,i=n-r;if(!Number.isFinite(i)||i<0||r>0&&i===n)return hs(`buyer input cash budget loses precision across FX pools`);d.set(t,i)}let f=Ha(Ua(e,t).pool,r.map(e=>e.request),d,n),p=new Map(r.map(e=>[e.request.requestId,e]));for(let e of f.reservations){let t=p.get(e.requestId);if(!t)return hs(`reservation has no matched lot`);if(!i&&(e.quote.feasibleOutputAmount!==t.quote.sellerInvoiceSource||Math.abs(e.quote.requiredInputForFeasibleOutput-t.quote.goodsPaymentDest)>a))return hs(`FX liquidity requires quantity shrink and re-quote before dispatch`);u.set(t.ordinal,e)}for(let[e,t]of f.reservedInputByPayerCurrency){let n=c.get(e)??0,r=n+t,i=s.get(e),o=r-n,u=-(n-(r-o)+(t-o)),d=l.get(e)??{sum:0,correction:0},f=d.sum+u,p=d.correction+(Math.abs(d.sum)>=Math.abs(u)?d.sum-f+u:u-f+d.sum);if(i===void 0||!Number.isFinite(r)||r>i||t>0&&r===n||!Number.isFinite(u)||Math.abs(u)>a||!Number.isFinite(f)||!Number.isFinite(p)||Math.abs(f+p)>a)return hs(`cumulative FX payer reservation cannot reconcile across pools`);l.set(e,{sum:f,correction:p}),c.set(e,r)}}return new Map([...u].sort(([e],[t])=>e-t))}function _s(e,t,n){return gs(e,t,n,!1)}function vs(e,t){if(!Number.isFinite(e)||e<=0)throw Error(`Phase-7 desired FX `+t+` must be finite and positive`);return e}function ys(e,t,n,r,i){if(!Number.isSafeInteger(t)||t<0)throw Error(`Phase-7 desired FX invalid tick`);let a=new Map;for(let e of r){if(!e.tradePlanId||a.has(e.tradePlanId))throw Error(`Phase-7 desired FX duplicate or missing candidate ID`);a.set(e.tradePlanId,e)}let o=e.simulationConfig.numeric.quantityEpsilon;if(o===void 0||!Number.isFinite(o)||o<0)throw Error(`Phase-7 desired FX requires resolved quantity epsilon`);let s=m(o),c=new Map,l=new Set;return Object.freeze(n.map(n=>{let r=a.get(n.tradePlanId),o=i.get(n.tradePlanId);if(!r||!o||!n.sellerIntentId||!n.buyerIntentId||n.sourceCurrencyId===n.destinationCurrencyId||n.sourceCurrencyId!==r.sourceCurrencyId||n.destinationCurrencyId!==r.destinationCurrencyId)throw Error(`Phase-7 desired FX missing or mismatched route evidence`);let u=JSON.stringify([n.tradePlanId,n.sellerIntentId,n.buyerIntentId]);if(l.has(u))throw Error(`Phase-7 desired FX duplicate lot provenance`);l.add(u);let d=vs(n.desiredQuantity,`quantity`),f=vs(r.desiredOwnQuantity,`candidate bound`),p=(c.get(n.tradePlanId)??0n)+m(d);if(p>m(f)+s)throw Error(`Phase-7 desired FX aggregate lots exceed candidate bound`);c.set(n.tradePlanId,p);let h=vs(d*vs(r.sourceSellerNetUnitPrice,`source NET price`),`invoice`),g=Wa(e,o,n.destinationCurrencyId,n.sourceCurrencyId,h,{maxInputAmount:0}),_=vs(g.requiredInputAmountAtDesiredOutput,`required input`);return Object.freeze({tradePlanId:n.tradePlanId,sellerIntentId:n.sellerIntentId,buyerIntentId:n.buyerIntentId,sourceCurrencyId:n.sourceCurrencyId,destinationCurrencyId:n.destinationCurrencyId,desiredQuantity:d,tick:t,pairId:g.pairId,direction:g.direction,desiredOutputAmount:h,requiredInputAmountAtDesiredOutput:_})}))}function bs(e,t,n){let r=t.effectiveJurisdictionByRegion;if(!Number.isSafeInteger(t.tick)||t.tick<0||t.phase!==1||!(r instanceof Map)||typeof n!=`function`)throw Error(`Phase-1 trade permission capture requires current Phase-1 law authority`);if(r.size!==e.regions.size)throw Error(`Phase-1 trade permission capture has incomplete jurisdiction`);for(let[t,n]of[...e.regions].sort(([e],[t])=>xs(e,t)))if(!r.has(t)||r.get(t)!==n.controllerStateId||n.controllerStateId!==null&&!e.states.has(n.controllerStateId))throw Error(`Phase-1 trade permission capture has stale jurisdiction`);let i=Object.entries(e.definitionRegistry.goods).filter(([,e])=>e.tradable).sort(([e],[t])=>xs(e,t)),a=new Map;for(let[r,o]of[...e.transportLinks].sort(([e],[t])=>xs(e,t))){let s=e.regions.get(o.fromRegionId),c=e.regions.get(o.toRegionId);if(o.linkId!==r||!s||!c)throw Error(`Phase-1 trade permission capture references an invalid directed link`);let l=new Map;for(let[e]of i){let i=e,a=n(Object.freeze({tick:t.tick,linkId:r,originRegionId:s.regionId,destinationRegionId:c.regionId,originControllerStateId:s.controllerStateId,destinationControllerStateId:c.controllerStateId,goodId:i}));if(a!==void 0){if(a!==null&&(typeof a!=`number`||!Number.isFinite(a)||a<0))throw Error(`Phase-1 trade permission capture requires a finite nonnegative legal cap`);l.set(i,a)}}l.size>0&&a.set(r,l)}return{tick:t.tick,permittedGoodsByDirectedLink:a}}function xs(e,t){return e<t?-1:+(e>t)}function Ss(e,t){if(!Number.isFinite(e)||e<0)throw Error(`Phase-7 route discovery `+t+` must be finite and non-negative`)}function Cs(e,t,n,r){let i=e+t;if(!Number.isFinite(i)||t>0&&(i===e||Math.abs(i-e-t)>n))throw Error(`Phase-7 route discovery `+r+` lost numeric precision`);return i}function ws(e,t){return JSON.stringify([e,t])}function Ts(e,t){let{actor:n,regionId:r}=t.intent,i=e.regions.get(r);if(!i)throw Error(`Phase-7 route discovery intent references an unknown Region`);if(n.type===`COHORT`){let t=e.cohorts.get(n.cohortId);if(!t||t.seed.regionKey!==i.seed.key)throw Error(`Phase-7 route discovery Cohort/Region ownership mismatch`)}else if(n.type===`PRODUCTION_UNIT`){let t=e.productionUnits.get(n.productionUnitId);if(!t||t.seed.regionKey!==i.seed.key)throw Error(`Phase-7 route discovery ProductionUnit/Region ownership mismatch`)}else if(n.type===`STATE`&&!e.states.has(n.stateId))throw Error(`Phase-7 route discovery references an unknown State actor`)}function Es(e,n,r,i,a){if(!Number.isSafeInteger(n.tick)||n.tick<0||n.phase!==7||!(n.effectiveJurisdictionByRegion instanceof Map)||!i||i.tick!==n.tick||!(i.permittedGoodsByDirectedLink instanceof Map)||!(a instanceof Map))throw Error(`Phase-7 route discovery requires current frozen Phase-1 legal and capacity evidence`);let o=n.effectiveJurisdictionByRegion;if(o.size!==e.regions.size||[...e.regions].some(([t,n])=>!o.has(t)||o.get(t)!==n.controllerStateId||n.controllerStateId!==null&&!e.states.has(n.controllerStateId)))throw Error(`Phase-7 route discovery has stale/invalid Phase-1 jurisdiction`);let s=e.simulationConfig.numeric.quantityEpsilon,c=e.simulationConfig.numeric.moneyEpsilon,l=e.simulationConfig.trade.shipmentMinimumQuantity;if(s===void 0||c===void 0||l===void 0||!Number.isFinite(s)||s<0||!Number.isFinite(c)||c<0||!Number.isFinite(l)||l<=0)throw Error(`Phase-7 route discovery needs resolved numeric/shipment config`);let u=new Map,d=new Map,f=new Map,p=new Set,m=[...r].sort((e,n)=>xs(e.intent.regionId,n.intent.regionId)||xs(e.intent.goodId,n.intent.goodId)||xs(e.intent.side,n.intent.side)||xs(t(e.intent.actor),t(n.intent.actor))||xs(e.intent.id,n.intent.id));for(let t of m){let{intent:n,residualQuantity:r}=t;if(De(n),Ts(e,t),p.has(n.id))throw Error(`Phase-7 route discovery duplicate residual intent ID`);if(p.add(n.id),Ss(r,`residual quantity`),r>n.desiredQuantity)throw Error(`Phase-7 route discovery residual quantity exceeds original intent`);let i=ws(n.regionId,n.goodId);if(n.side===`SELL`){if(t.remainingBuyerSpend!==void 0)throw Error(`Phase-7 route discovery SELL cannot carry buyer spend`);r>s&&u.set(i,Cs(u.get(i)??0,r,s,`seller quantity`))}else{if(t.remainingBuyerSpend===void 0)throw Error(`Phase-7 route discovery BUY missing committed remaining spend`);if(Ss(t.remainingBuyerSpend,`remaining buyer spend`),t.remainingBuyerSpend>n.maxSpend)throw Error(`Phase-7 route discovery remaining spend exceeds original BUY budget`);r>s&&t.remainingBuyerSpend>c&&(d.set(i,Cs(d.get(i)??0,r,s,`buyer quantity`)),f.set(i,Cs(f.get(i)??0,t.remainingBuyerSpend,c,`buyer spend`)))}}let h=[];for(let[t,r]of[...i.permittedGoodsByDirectedLink].sort(([e],[t])=>xs(e,t))){let i=e.transportLinks.get(t);if(!i||!(r instanceof Map))throw Error(`Phase-7 route discovery permission references an invalid directed link`);let o=e.regions.get(i.fromRegionId),p=e.regions.get(i.toRegionId);if(!o||!p||!n.effectiveJurisdictionByRegion.has(o.regionId)||!n.effectiveJurisdictionByRegion.has(p.regionId)||n.effectiveJurisdictionByRegion.get(o.regionId)!==o.controllerStateId||n.effectiveJurisdictionByRegion.get(p.regionId)!==p.controllerStateId||o.controllerStateId!==null&&!e.states.has(o.controllerStateId)||p.controllerStateId!==null&&!e.states.has(p.controllerStateId))throw Error(`Phase-7 route discovery has stale/invalid Phase-1 jurisdiction`);if(!a.has(t))throw Error(`Phase-7 route discovery missing independently owned infrastructure factor`);let m=a.get(t),g=wi(i,e.simulationConfig,m),_=Ci(i,m);for(let[n,i]of[...r].sort(([e],[t])=>xs(e,t))){i!==null&&Ss(i,`legal quantity cap`);let r=e.definitionRegistry.goods[n];if(!r)throw Error(`Phase-7 route discovery permission references unknown GoodDefinition`);if(!r.tradable)continue;if(!Number.isFinite(r.cargoWeightPerUnit)||r.cargoWeightPerUnit<=0)throw Error(`Phase-7 route discovery requires positive canonical cargo weight`);let a=u.get(ws(o.regionId,n))??0,m=d.get(ws(p.regionId,n))??0,v=f.get(ws(p.regionId,n))??0,y=u.get(ws(p.regionId,n))??0;if(!g||a<=s||m<=s||v<=c)continue;let b=Math.min(a,m,_/r.cargoWeightPerUnit,i??1/0);if(!Number.isFinite(b)||b<0)throw Error(`Phase-7 route discovery invalid candidate physical cap`);if(b<=s||b<l)continue;let x=(m-Math.min(m,y))/m;if(!Number.isFinite(x)||x<0||x>1)throw Error(`Phase-7 route discovery invalid projected shortage rate`);h.push({planId:JSON.stringify([`m5:route`,t,n]),linkId:t,originRegionId:o.regionId,destinationRegionId:p.regionId,goodId:n,sourceResidualQuantity:a,destinationResidualQuantity:m,destinationRemainingBuyerSpend:v,shortageRateDestination:x,cargoWeightPerUnit:r.cargoWeightPerUnit,physicalQuantityCap:b,...i===null?{}:{legalQuantityCap:i}})}}return h.sort((e,t)=>xs(e.originRegionId,t.originRegionId)||xs(e.destinationRegionId,t.destinationRegionId)||xs(e.goodId,t.goodId)||xs(e.linkId,t.linkId))}function Ds(e,t,n,r){if(!(t instanceof Map)||!(n instanceof Set)||!(r instanceof Map))throw Error(`Phase-7 discovered cargo capacity requires explicit Map/Set evidence`);let i=new Map;for(let a of[...n].sort()){let n=e.transportLinks.get(a);if(!n||!t.has(a)||!r.has(a))throw Error(`Phase-7 discovered route missing current-tick capacity evidence`);let o=r.get(a);if(!Number.isFinite(o)||o<0)throw Error(`Phase-7 discovered remaining cargo must be finite and non-negative`);let s=Ci(n,t.get(a));i.set(a,Math.min(o,s))}return i}function Os(e,t,n,r,i,a){let o=Es(e,t,n,r,i),s=a===null?o.map(e=>({planId:e.planId,linkId:e.linkId,originRegionId:e.originRegionId,destinationRegionId:e.destinationRegionId,goodId:e.goodId,authorizedAtPhase1:!0,cargoWeightPerUnit:e.cargoWeightPerUnit,shortageRateDestination:e.shortageRateDestination,destinationReferenceGrossUnitPrice:NaN,landedGrossUnitCostDest:NaN,estimatedTransportUnitCostDest:NaN,estimatedTariffRate:0,estimatedFxInputPerSourceCurrency:NaN})):a;if(!Array.isArray(s))throw Error(`Phase-7 route bridge requires explicit quotes or canonical auto-generation`);let c=new Map;for(let e of s){if(!e||typeof e.planId!=`string`||!e.planId||c.has(e.planId))throw Error(`Phase-7 route bridge duplicate or malformed route quote identity`);c.set(e.planId,e)}if(c.size!==o.length)throw Error(`Phase-7 route bridge requires complete discovered route/good quote coverage`);let l=new Set;return{opportunityQuotes:o.map(e=>{let t=c.get(e.planId);if(!t||t.linkId!==e.linkId||t.originRegionId!==e.originRegionId||t.destinationRegionId!==e.destinationRegionId||t.goodId!==e.goodId)throw Error(`Phase-7 route bridge quote does not match authorized directed route/good`);l.add(e.linkId);let{legalQuantityCap:n,shortageRateDestination:r,...i}=t;return{...i,planId:e.planId,linkId:e.linkId,originRegionId:e.originRegionId,destinationRegionId:e.destinationRegionId,goodId:e.goodId,authorizedAtPhase1:!0,cargoWeightPerUnit:e.cargoWeightPerUnit,shortageRateDestination:e.shortageRateDestination,...e.legalQuantityCap===void 0?{}:{legalQuantityCap:e.legalQuantityCap}}}),eligibleDirectedLinkIdsAtPhase1:l}}function ks(e,t,n,r){if(!Number.isSafeInteger(t.tick)||t.tick<0||t.phase!==7||!Array.isArray(t.transactions))throw Error(`Phase-7 canonical cargo requires a live current-tick Phase-7 journal`);if(!(e.shipments instanceof Map))throw Error(`Phase-7 canonical cargo requires a persistent shipment registry`);if(!(n instanceof Map)||!(r instanceof Set))throw Error(`Phase-7 canonical cargo requires explicit infrastructure and Phase-1 eligibility`);if(t.transactions.some(e=>!e||e.tick!==t.tick||!Number.isSafeInteger(e.phase)||e.phase<0||e.phase>t.phase))throw Error(`Phase-7 canonical cargo requires current-tick chronological journal evidence`);if(t.transactions.some(e=>e.type===`SHIPMENT_DISPATCH`))throw Error(`Phase-7 canonical cargo cannot infer earlier same-tick dispatch capacity use`);for(let n of e.shipments.values()){if(!Number.isSafeInteger(n.departureTick)||n.departureTick<0||n.departureTick>t.tick)throw Error(`Phase-7 canonical cargo cannot trust invalid or future shipment departure tick`);if(n.departureTick===t.tick)throw Error(`Phase-7 canonical cargo cannot infer earlier same-tick shipment capacity use`)}let i=new Map;for(let t of[...r].sort()){let r=e.transportLinks.get(t);if(!r||!n.has(t))throw Error(`Phase-7 canonical cargo missing directed link or infrastructure factor`);i.set(t,Ci(r,n.get(t)))}return i}function As(e,t){return e<t?-1:+(e>t)}function js(e,t,n){let r=t.effectiveJurisdictionByRegion;if(!Number.isSafeInteger(t.tick)||t.tick<0||t.phase!==1||!(r instanceof Map)||typeof n!=`function`)throw Error(`Phase-1 tariff capture requires current Phase-1 law authority`);if(r.size!==e.regions.size||[...e.regions].some(([t,n])=>!r.has(t)||r.get(t)!==n.controllerStateId||n.controllerStateId!==null&&!e.states.has(n.controllerStateId)))throw Error(`Phase-1 tariff capture has incomplete/stale jurisdiction`);let i=new Set;for(let[t,n]of[...e.transportLinks].sort(([e],[t])=>As(e,t))){let r=e.regions.get(n.fromRegionId),a=e.regions.get(n.toRegionId);if(n.linkId!==t||!r||!a)throw Error(`Phase-1 tariff capture references an invalid directed link`);let o=a.controllerStateId;o!==null&&o!==r.controllerStateId&&i.add(o)}let a=Object.entries(e.definitionRegistry.goods).filter(([,e])=>e.tradable).map(([e])=>e).sort(As),o=new Map;for(let e of[...i].sort(As))for(let r of a){let i=n(Object.freeze({tick:t.tick,destinationStateId:e,goodId:r}));if(i!==void 0){if(typeof i!=`number`||!Number.isFinite(i)||i<0||i>1)throw Error(`Phase-1 tariff capture requires a finite statutory rate in [0, 1]`);o.set(Ja(e,r),i)}}return{tick:t.tick,ratesByDestinationStateGood:o}}function Ms(e,t){return e<t?-1:+(e>t)}function Ns(e,t,n){if(!Number.isSafeInteger(t.tick)||t.tick<0||t.phase!==1||!(t.effectiveJurisdictionByRegion instanceof Map)||!n||typeof n.getConsumptionTaxRate!=`function`||typeof n.getCollectionEfficiency!=`function`)throw Error(`Phase-1 consumption-tax capture requires explicit current-tick policy`);let r=t.effectiveJurisdictionByRegion;if(r.size!==e.regions.size||[...e.regions].some(([t,n])=>!r.has(t)||r.get(t)!==n.controllerStateId||n.controllerStateId!==null&&!e.states.has(n.controllerStateId)))throw Error(`Phase-1 consumption-tax capture has incomplete/stale jurisdiction`);let i=new Set;for(let[t,n]of[...e.transportLinks].sort(([e],[t])=>Ms(e,t))){let r=e.regions.get(n.fromRegionId),a=e.regions.get(n.toRegionId);if(n.linkId!==t||!r||!a)throw Error(`Phase-1 consumption-tax capture references an invalid directed link`);a.controllerStateId!==null&&i.add(a.controllerStateId)}let a=Object.entries(e.definitionRegistry.goods).filter(([,e])=>e.tradable).map(([e])=>e).sort(Ms),o=new Map,s=new Map;for(let e of[...i].sort(Ms)){let t=n.getCollectionEfficiency(e);if(typeof t!=`number`||!Number.isFinite(t)||t<0||t>1)throw Error(`Phase-1 consumption-tax capture needs explicit finite collection efficiency in [0, 1]`);s.set(e,t);for(let t of a){let r=n.getConsumptionTaxRate(e,t);if(typeof r!=`number`||!Number.isFinite(r)||r<0||r>1)throw Error(`Phase-1 consumption-tax capture needs explicit finite statutory rate in [0, 1]`);o.set(qa(e,t),r)}}return{tick:t.tick,ratesByDestinationStateGood:o,collectionEfficiencyByState:s}}function Ps(e,t){return JSON.stringify([e,t].sort())}function Fs(e,t){return e<t?-1:+(e>t)}function Is(e,t){if(!Array.isArray(t))throw Error(`Phase-7 canonical FX pair lookup needs discovered routes`);let n=new Map;for(let[t,r]of[...e.monetaryAuthorities].sort(([e],[t])=>Fs(e,t)))for(let[i,a]of[...r.fxPools].sort(([e],[t])=>Fs(e,t))){let o=Ps(a.baseCurrencyId,a.quoteCurrencyId),s=n.get(o)??[];if(s.push(i),n.set(o,s),a.baseCurrencyId===a.quoteCurrencyId||!e.currencies.has(a.baseCurrencyId)||!e.currencies.has(a.quoteCurrencyId)||!t||!r.authorityId)throw Error(`Phase-7 canonical FX pair registry has invalid currencies or owner`)}let r=new Map,i=new Set;for(let a of[...t].sort((e,t)=>Fs(e.planId,t.planId))){if(!a||typeof a.planId!=`string`||!a.planId||i.has(a.planId))throw Error(`Phase-7 canonical FX pair lookup duplicate or missing plan ID`);i.add(a.planId);let t=e.regions.get(a.originRegionId),o=e.regions.get(a.destinationRegionId);if(!t||!o)throw Error(`Phase-7 canonical FX pair lookup references an unknown Region`);let s=t.settlementCurrencyId,c=o.settlementCurrencyId;if(s===c)continue;let l=n.get(Ps(s,c))??[];if(l.length!==1)throw Error(`Phase-7 canonical FX pair lookup requires exactly one live pool per currency pair`);let u=l[0];Ua(e,u),Wa(e,u,c,s,0),r.set(a.planId,u)}return r}function Ls(e,t,n){if(!Array.isArray(t)||!(n instanceof Map))throw Error(`Phase-7 canonical FX output requires discovered routes and pair identities`);let r=new Map,i=new Set,a=0;for(let o of[...t].sort((e,t)=>Fs(e.planId,t.planId))){if(!o||typeof o.planId!=`string`||!o.planId||i.has(o.planId))throw Error(`Phase-7 canonical FX output duplicate or missing plan ID`);i.add(o.planId);let t=e.regions.get(o.originRegionId),s=e.regions.get(o.destinationRegionId);if(!t||!s)throw Error(`Phase-7 canonical FX output references an unknown Region`);let c=t.settlementCurrencyId,l=s.settlementCurrencyId,u=n.get(o.planId);if(c===l){if(u!==void 0)throw Error(`Phase-7 canonical same-currency route must not reserve FX`);continue}if(a++,typeof u!=`string`||!u.trim())throw Error(`Phase-7 canonical FX output requires a resolved live pool`);let d=Wa(e,u,l,c,0).maxOutputByPoolReserve;if(!Number.isFinite(d)||d<0)throw Error(`Phase-7 canonical FX output pool ceiling is invalid`);let f=oa(u,c);if(r.has(f)&&r.get(f)!==d)throw Error(`Phase-7 canonical FX output inconsistent shared pool ceiling`);r.set(f,d)}if(n.size!==a)throw Error(`Phase-7 canonical FX output contains surplus pair identities`);return r}function Rs(e,t,n,r,i){let a=e.simulationConfig,o=ao(e,t,n),s=Ni(e,a,o.opportunities,o.infrastructureFactors,o.eligibleDirectedLinkIdsAtPhase1,o.scorePolicy),c=new Map(o.opportunities.map(e=>[e.planId,e])),l=new Map(r.rankedCandidates.map(e=>[e.tradePlanId,e])),u=new Map(r.aggregate.reservations.map(e=>[e.tradePlanId,e])),d=o.fxPairIdByTradePlanId??new Map,f=s.map(({desiredOwnQuantity:e,...t})=>{let n=c.get(t.tradePlanId);if(!n)throw Error(`Phase-7 actual demand lacks frozen quote`);let r=d.get(t.tradePlanId);return{candidate:{...t,maximumOwnQuantity:e},cargoWeightPerUnit:n.cargoWeightPerUnit,landedGrossUnitCostDest:n.landedGrossUnitCostDest,...r===void 0?{}:{fxPoolPairId:r}}}),p=xa(ya(e,a,f,o.aggregateBudgets,o.infrastructureFactors,o.eligibleDirectedLinkIdsAtPhase1,new Map(s.map(e=>[e.tradePlanId,l.get(e.tradePlanId)?.maximumOwnQuantity??0])),void 0,i),r.rankedCandidates.map(e=>{let t=e.tradePlanId,n=o.actorsByTradePlanId.get(t),r=c.get(t),a=u.get(t);if(!n||!r||!a)throw Error(`Phase-7 actual demand lacks finite owner evidence`);let s=i.get(t);return{candidate:s===void 0?e:{...e,maximumOwnQuantity:s},reservation:a,...n,landedGrossUnitCostDest:r.landedGrossUnitCostDest}}),f.map(e=>{let t=o.actorsByTradePlanId.get(e.candidate.tradePlanId);if(!t)throw Error(`Phase-7 actual demand lacks pre-FX actor evidence`);return{candidate:e.candidate,...t,landedGrossUnitCostDest:e.landedGrossUnitCostDest,desiredRegionalQuantity:e.candidate.maximumOwnQuantity}}),o.actorBudgets,a);return ys(e,t.tick,p,s,d)}function zs(e,t,n){return e!==void 0&&t!==void 0&&e.tick===n&&t.tick===n&&t.ratesByDestinationStateGood instanceof Map&&e.ratesByDestinationStateGood.size===t.ratesByDestinationStateGood.size&&[...e.ratesByDestinationStateGood].every(([e,n])=>t.ratesByDestinationStateGood.get(e)===n)}function Bs(e){return{tick:e.tick,ratesByDestinationStateGood:new Map(e.ratesByDestinationStateGood)}}function Vs(e){return{tick:e.tick,ratesByDestinationStateGood:new Map(e.ratesByDestinationStateGood),collectionEfficiencyByState:new Map(e.collectionEfficiencyByState)}}function Hs(e,t,n){return e!==void 0&&t!==void 0&&e.tick===n&&t.tick===n&&t.ratesByDestinationStateGood instanceof Map&&t.collectionEfficiencyByState instanceof Map&&e.ratesByDestinationStateGood.size===t.ratesByDestinationStateGood.size&&e.collectionEfficiencyByState.size===t.collectionEfficiencyByState.size&&[...e.ratesByDestinationStateGood].every(([e,n])=>t.ratesByDestinationStateGood.has(e)&&Object.is(t.ratesByDestinationStateGood.get(e),n))&&[...e.collectionEfficiencyByState].every(([e,n])=>t.collectionEfficiencyByState.has(e)&&Object.is(t.collectionEfficiencyByState.get(e),n))}function Us(e,t){return e===void 0||t===void 0?e===t:Hs(e,t,e.tick)}function Ws(e){return{tick:e.tick,permittedGoodsByDirectedLink:new Map([...e.permittedGoodsByDirectedLink].map(([e,t])=>[e,new Map(t)]))}}function Gs(e,t,n){return e!==void 0&&t!==void 0&&e.tick===n&&t.tick===n&&t.permittedGoodsByDirectedLink instanceof Map&&e.permittedGoodsByDirectedLink.size===t.permittedGoodsByDirectedLink.size&&[...e.permittedGoodsByDirectedLink].every(([e,n])=>{let r=t.permittedGoodsByDirectedLink.get(e);return r instanceof Map&&r.size===n.size&&[...n].every(([e,t])=>r.has(e)&&r.get(e)===t)})}function Ks(e,t){return e===void 0||t===void 0?e===t:zs(e,t,e.tick)}function qs(e,t){return e===void 0||t===void 0?e===t:Gs(e,t,e.tick)}function Js(e,t){if(!Array.isArray(e.plan.opportunityQuotes))throw Error(`Phase-7 captured trade law requires explicit route quotes`);for(let n of e.plan.opportunityQuotes){let e=t.permittedGoodsByDirectedLink.get(n.linkId);if(!(e instanceof Map)||!e.has(n.goodId))throw Error(`Phase-7 quote lacks captured Phase-1 directed trade permission`);let r=e.get(n.goodId);if(n.legalQuantityCap!==(r===null?void 0:r))throw Error(`Phase-7 quote cannot override captured Phase-1 legal quantity cap`)}}function Ys(e,t){return t instanceof Map&&e.size===t.size&&[...e].every(([e,n])=>t.has(e)&&Object.is(t.get(e),n))}function Xs(e,t){return t instanceof Map&&e.size===t.size&&[...e].every(([e,n])=>t.has(e)&&Object.is(t.get(e),n))}function Zs(e){return{...e.productionMarketIntents===void 0?{}:{productionMarketIntents:e.productionMarketIntents.map(e=>({...e,actor:{...e.actor}}))},...e.householdMarketIntents===void 0?{}:{householdMarketIntents:e.householdMarketIntents.map(e=>({...e,actor:{...e.actor}}))},...e.phase4MarketAllocations===void 0?{}:{phase4MarketAllocations:e.phase4MarketAllocations.map(e=>({...e,seller:{...e.seller},buyer:{...e.buyer}}))}}}function Qs(e,t){return Wr(e.productionMarketIntents,t.productionMarketIntents)&&Wr(e.householdMarketIntents,t.householdMarketIntents)&&Wr(e.phase4MarketAllocations,t.phase4MarketAllocations)}function $s(e,t,n,r,i,a,o,s,c,l){let u,d,f,p=new Map;for(let[t,n]of e.shipments??[])p.set(t,Gr(n));let m=[],h=[],g=e.shipments===void 0?e:{...e,shipments:new Map(p)},_=Fr(g,t,n,r,a,(e,n,r)=>{qr(p,n.shipments);let a=n,g=r;if(e===7){if(c!==void 0&&!Hs(f,r.phase1ConsumptionTaxes,r.tick))throw Error(`Phase-7 requires unmodified current-tick Phase-1 consumption taxes`);if(s!==void 0&&!Gs(d,r.phase1DirectedTradePermissions,r.tick))throw Error(`Phase-7 requires unmodified current-tick Phase-1 trade permissions`);if(o!==void 0&&!zs(u,r.phase1ImportTariffs,r.tick))throw Error(`M5 Phase-7 requires unmodified current-tick Phase-1 tariff evidence`);let e=new Map(r.marketPrices),n=new Map(r.effectiveJurisdictionByRegion),m=r.phase1ImportTariffs===void 0?void 0:Bs(r.phase1ImportTariffs),_=r.phase1DirectedTradePermissions===void 0?void 0:Ws(r.phase1DirectedTradePermissions),v=r.phase1ConsumptionTaxes===void 0?void 0:Vs(r.phase1ConsumptionTaxes),y=Zs(r),b={...r,...Zs(r),marketPrices:new Map(e),effectiveJurisdictionByRegion:new Map(n),...m===void 0?{}:{phase1ImportTariffs:Bs(m)},..._===void 0?{}:{phase1DirectedTradePermissions:Ws(_)},...v===void 0?{}:{phase1ConsumptionTaxes:Vs(v)}},x=i(a,b);if(qr(p,a.shipments),!Qs(y,b)||!Qs(y,r))throw Error(`M5 Phase-7 request builder cannot modify Phase-2/4/5 intent or allocation evidence`);if(!Ks(m,b.phase1ImportTariffs)||!Ks(m,r.phase1ImportTariffs))throw Error(`M5 Phase-7 request builder cannot modify Phase-1 tariffs`);if(!qs(_,b.phase1DirectedTradePermissions)||!qs(_,r.phase1DirectedTradePermissions))throw Error(`M5 Phase-7 request builder cannot modify Phase-1 trade permissions`);if(!Us(v,b.phase1ConsumptionTaxes)||!Us(v,r.phase1ConsumptionTaxes))throw Error(`M5 Phase-7 request builder cannot modify Phase-1 consumption taxes`);if(!Ys(e,b.marketPrices)||!Ys(e,r.marketPrices))throw Error(`M5 Phase-7 request builder cannot modify Phase-6 market prices`);if(!Xs(n,b.effectiveJurisdictionByRegion)||!Xs(n,r.effectiveJurisdictionByRegion))throw Error(`M5 Phase-7 request builder cannot modify Phase-1 jurisdictions`);if(x!==null){if(s!==void 0&&Js(x,d),o!==void 0&&x.policy.phase1ImportTariffs!==void 0)throw Error(`M5 Phase-7 cannot override captured Phase-1 tariffs with caller policy`);if(c!==void 0&&x.policy.phase1ConsumptionTaxes!==void 0)throw Error(`M5 Phase-7 cannot override captured Phase-1 consumption taxes with caller policy`);let i={tick:r.tick,phase:r.phase,marketPrices:e,effectiveJurisdictionByRegion:n,phase1ImportTariffs:o===void 0?x.policy.phase1ImportTariffs:u,phase1ConsumptionTaxes:c===void 0?x.policy.phase1ConsumptionTaxes:f,transportFeeCostPolicy:x.policy.transportFeeCostPolicy},m=x.dispatch.autoReserveFx===!0||l!==void 0?po(a,i,x.plan):void 0,_=l===void 0?void 0:Rs(a,i,x.plan,m.preparedPlan,m.concreteQuantityCeilings),v;if(x.dispatch.autoReserveFx===!0){if(`fxReservationByLotOrdinal`in x.dispatch)throw Error(`Phase-7 auto FX mode cannot accept external reservations`);v=_s(a,r.tick,m.quotes)}else{if(!(x.dispatch.fxReservationByLotOrdinal instanceof Map))throw Error(`Phase-7 dispatch requires explicit FX reservations or auto mode`);v=x.dispatch.fxReservationByLotOrdinal}let y={fxReservationByLotOrdinal:v,remainingCargoWeightByLink:x.dispatch.remainingCargoWeightByLink,phase8MainIntents:x.dispatch.phase8MainIntents,effectiveJurisdictionByRegion:n,priorTransactions:r.transactions},b=fs(a,i,x.plan,y);_!==void 0&&l(new Map(_.map((e,t)=>[t,e]))),a=b.world,h=b.committedLots.map(({shipmentId:e})=>{let n=a.shipments?.get(e);if(!n||n.id!==e||n.departureTick!==t||p.has(n.id))throw Error(`M5 shipment registry disagrees with committed lot `+e);let r=Gr(n);return p.set(r.id,r),r}).sort((e,t)=>e.id<t.id?-1:+(e.id>t.id)),g={...r,transactions:b.transactions,phase7MainIntents:b.phase8MainIntents,phase7CommittedLots:Object.freeze(b.committedLots.map(e=>Object.freeze({...e}))),phase7FxReservations:Object.freeze([...v.entries()].sort(([e],[t])=>e-t).map(([,e])=>Object.freeze({...e,quote:Object.freeze({...e.quote})})))}}qr(p,a.shipments),g={...g,phase7DispatchedShipments:Object.freeze(h)}}if(e===1||e===7){let t=ms(a,{tick:g.tick,phase:e,priorTransactions:g.transactions});for(let e of t.deliveredShipmentIds)p.delete(e);for(let e of t.newTransactions)m.push({...e,destination:{...e.destination}});a=t.world,g={...g,transactions:t.transactions}}return e===1&&o!==void 0&&(u=js(a,g,o),g={...g,phase1ImportTariffs:{tick:u.tick,ratesByDestinationStateGood:new Map(u.ratesByDestinationStateGood)}}),e===1&&s!==void 0&&(d=bs(a,g,s),g={...g,phase1DirectedTradePermissions:Ws(d)}),e===1&&c!==void 0&&(f=Ns(a,g,c),g={...g,phase1ConsumptionTaxes:Vs(f)}),{world:a,context:g}});if(_.reconciliationErrors===null){if(qr(p,_.world.shipments),!Wr(h,_.context.phase7DispatchedShipments)||!Wr(m,_.context.transactions.filter(e=>e.type===`SHIPMENT_DELIVERY`)))throw Error(`M5 shipment dispatch or delivery evidence changed`);if(_.world===g)return qr(p,e.shipments),{..._,world:e}}return _}function ec(e,t,n,r,i,a,o,s,c,l,u){return $s(e,t,l===void 0?n:Fe(n,li(l)),r,(e,t)=>{let n=s===void 0||t.phase1DirectedTradePermissions===void 0?void 0:Ws(t.phase1DirectedTradePermissions),r=i(e,t);if(r===null)return null;if(s!==void 0){if(r.authorizedRouteDiscovery===void 0)throw Error(`Captured Phase-1 trade law requires canonical route discovery`);if(r.authorizedRouteDiscovery.permissions!==void 0)throw Error(`Caller cannot replace captured Phase-1 trade permissions`)}else if(r.authorizedRouteDiscovery!==void 0&&r.authorizedRouteDiscovery.permissions===void 0)throw Error(`Route discovery requires explicit Phase-1 law without provider`);let a=si(e,t),o=r.authorizedRouteDiscovery?.autoGenerateCanonicalRouteQuotes===!0;if(o&&(!Array.isArray(r.plan.opportunityQuotes)||r.plan.opportunityQuotes.length!==0))throw Error(`Phase-7 canonical quote generation cannot accept external route quotes`);let c=r.authorizedRouteDiscovery===void 0?void 0:Os(e,t,a.residualIntents,n??r.authorizedRouteDiscovery.permissions,r.plan.infrastructureFactors,o?null:r.plan.opportunityQuotes),l=r.authorizedRouteDiscovery?.autoResolveCanonicalFxPairs===!0,u=r.authorizedRouteDiscovery?.autoDeriveCanonicalFxOutputBudgets===!0;if(l&&r.plan.fxPairIdByTradePlanId!==void 0)throw Error(`Phase-7 canonical FX discovery cannot accept a caller FX pair map`);if(u){if(!l||r.dispatch.autoReserveFx!==!0)throw Error(`Phase-7 canonical FX output discovery requires canonical pairs and auto reservations`);if(r.plan.fxOutputByPairCurrency!==void 0)throw Error(`Phase-7 canonical FX output discovery cannot accept a caller FX budget`)}let d=(l?Is(e,c.opportunityQuotes):void 0)??r.plan.fxPairIdByTradePlanId;if(d===void 0)throw Error(`Phase-7 canonical intake requires explicit or discovered FX pair identity`);let f=u?Ls(e,c.opportunityQuotes,d):r.plan.fxOutputByPairCurrency;if(!(f instanceof Map))throw Error(`Phase-7 canonical intake requires explicit or discovered FX output budgets`);let p=r.authorizedRouteDiscovery?.autoDeriveCanonicalCargoCapacity===!0;if(p&&r.dispatch.remainingCargoWeightByLink!==void 0)throw Error(`Phase-7 canonical cargo discovery cannot accept caller cargo residuals`);if(!p&&!(r.dispatch.remainingCargoWeightByLink instanceof Map))throw Error(`Phase-7 canonical intake requires explicit cargo residuals or canonical cargo discovery`);let m=p?ks(e,t,r.plan.infrastructureFactors,c.eligibleDirectedLinkIdsAtPhase1):c===void 0?r.dispatch.remainingCargoWeightByLink:Ds(e,r.plan.infrastructureFactors,c.eligibleDirectedLinkIdsAtPhase1,r.dispatch.remainingCargoWeightByLink);return{policy:r.policy,plan:{...r.plan,...c===void 0?{}:c,fxPairIdByTradePlanId:d,fxOutputByPairCurrency:f,residualIntents:a.residualIntents},dispatch:{...r.dispatch,remainingCargoWeightByLink:m,phase8MainIntents:a.phase8MainIntents}}},a,o,s,c,u)}function Z(e){throw Error(`M5 FX close: ${e}`)}var tc=(e,t)=>[...e].sort((e,n)=>t(e)<t(n)?-1:+(t(e)>t(n)));function Q(e,t,n=0,r=Number.MAX_VALUE){return(!Number.isFinite(e)||e<n||e>r)&&Z(`invalid ${t}`),e}function nc(e){Q(e,`cash`);let t=new DataView(new ArrayBuffer(8));t.setFloat64(0,e,!1);let n=t.getBigUint64(0,!1),r=Number(n>>52n&2047n),i=n&(1n<<52n)-1n;return r===0?i:(1n<<52n|i)<<BigInt(r-1)}function rc(e){let t=new Map,n=n=>{for(let[r,i]of n)e.currencies.has(r)||Z(`wallet names unknown currency`),t.set(r,(t.get(r)??0n)+nc(i))};for(let t of e.cohorts.values())n(t.wallet);for(let t of e.productionUnits.values())n(t.wallet);for(let t of e.clans.values())n(t.treasury);for(let t of e.states.values())n(t.treasury);for(let t of e.monetaryAuthorities.values())for(let e of t.fxPools.values())n(e.cash);return t}function ic(e,t){let n=rc(t),r=nc(e.moneyEpsilon);for(let t of new Set([...e.money.keys(),...n.keys()])){let i=(n.get(t)??0n)-(e.money.get(t)??0n);(i>r||i<-r)&&Z(`per-currency conservation mismatch: ${t}`)}}function ac(e){let t=new Set;for(let n of e.monetaryAuthorities.values())for(let e of n.fxPools.keys())t.has(e)&&Z(`duplicate pool ID`),t.add(e);let n=new Set;return tc(t,String).map(t=>{let r=Ua(e,t),i=r.pool,a=JSON.stringify([i.baseCurrencyId,i.quoteCurrencyId].sort());(i.baseCurrencyId===i.quoteCurrencyId||n.has(a))&&Z(`duplicate or identical currency pair`),n.add(a),e.currencies.has(i.quoteCurrencyId)||Z(`unknown quote currency`),Q(i.spotRateQuotePerBase,`spot`,Number.MIN_VALUE),Q(i.transactionSpread,`spread`,0,1-2**-52/2),Q(i.targetBaseReserveShare,`target reserve share`,0,1),Q(i.flowPressureEma,`flow EMA`,-1,1),Q(i.maxRateMovePerTick,`pool max log move`),Q(i.minOperationalReserveBase,`base reserve floor`),Q(i.minOperationalReserveQuote,`quote reserve floor`),i.cash.has(i.baseCurrencyId)&&i.cash.has(i.quoteCurrencyId)||Z(`missing reserve currency`);for(let[e,t]of i.cash)Q(t,`reserve`),e!==i.baseCurrencyId&&e!==i.quoteCurrencyId&&Z(`foreign reserve currency`);return(i.cash.get(i.baseCurrencyId)<i.minOperationalReserveBase||i.cash.get(i.quoteCurrencyId)<i.minOperationalReserveQuote)&&Z(`pool below reserve floor`),{owningAuthorityId:r.owningAuthorityId,pool:{...i,cash:new Map(i.cash)}}})}function oc(e,t){(!Number.isSafeInteger(t)||t<0||!Number.isSafeInteger(t+1))&&Z(`invalid tick`);let n=e.simulationConfig.numeric.moneyEpsilon;return n===void 0&&Z(`missing canonical moneyEpsilon`),Q(n,`moneyEpsilon`,Number.MIN_VALUE),{tick:t,pools:ac(e),money:rc(e),moneyEpsilon:n}}function sc(e,t){let n=e.pool,r=t.pool;return e.owningAuthorityId===t.owningAuthorityId&&n.pairId===r.pairId&&n.baseCurrencyId===r.baseCurrencyId&&n.quoteCurrencyId===r.quoteCurrencyId&&n.spotRateQuotePerBase===r.spotRateQuotePerBase&&n.transactionSpread===r.transactionSpread&&n.targetBaseReserveShare===r.targetBaseReserveShare&&n.flowPressureEma===r.flowPressureEma&&n.maxRateMovePerTick===r.maxRateMovePerTick&&n.minOperationalReserveBase===r.minOperationalReserveBase&&n.minOperationalReserveQuote===r.minOperationalReserveQuote}function cc(e,n){let r=new Set;for(let t of e)r.has(t.transactionId)&&Z(`duplicate transaction ID`),r.add(t.transactionId);return tc(e.filter(e=>e.type===`FX_INPUT`||e.type===`FX_OUTPUT`),e=>`${e.phase.toString().padStart(2,`0`)}:${e.transactionId}`).map(e=>{let r=e;return(r.tick!==n||!Number.isInteger(r.phase)||r.phase<0||r.phase>10||!r.fxSettlementId||!r.fxReservationRequestId||!r.bundleId||!r.currencyId||!r.fromAccount||!r.toAccount)&&Z(`incomplete or late FX ledger leg`),Q(r.moneyAmount,`posted FX money`,Number.MIN_VALUE),r.amount!==r.moneyAmount&&Z(`FX amount disagrees with moneyAmount`),r.type===`FX_INPUT`?r.fromAccount.type===`ACTOR`&&r.toAccount.type===`FX_POOL`&&r.source&&t(r.source)===t(r.fromAccount.actor)||Z(`invalid FX input endpoints`):r.fromAccount.type===`FX_POOL`&&r.toAccount.type===`ACTOR`&&r.destination&&t(r.destination)===t(r.toAccount.actor)||Z(`invalid FX output endpoints`),r})}function lc(e){return JSON.stringify(e.map(e=>[e.transactionId,e.tick,e.phase,e.type,e.fxSettlementId,e.fxReservationRequestId,e.bundleId,e.currencyId,e.moneyAmount,e.fromAccount.type===`ACTOR`?t(e.fromAccount.actor):[e.fromAccount.owningAuthorityId,e.fromAccount.pairId],e.toAccount.type===`ACTOR`?t(e.toAccount.actor):[e.toAccount.owningAuthorityId,e.toAccount.pairId]]))}function uc(e,t){let n=Math.max(e,t);return n===0?0:(e/n-t/n)/(e/n+t/n)}function dc(e,t,n){if(e===0)return t===0?.5:0;if(t===0)return 1;let r=Math.log(t)-Math.log(e)-Math.log(n);return r>=0?Math.exp(-r)/(1+Math.exp(-r)):1/(1+Math.exp(r))}function fc(e,n,r,i){(r.tick!==e.tick||r.phase!==11)&&Z(`requires this tick's Phase 11`),Q(i.flowPressureAlpha,`flow alpha`,0,1),Q(i.flowCoefficient,`flow coefficient`),Q(i.reserveCoefficient,`reserve coefficient`),Q(i.maxAbsoluteLogMovePerTick,`max log move`);let a=ac(n);(a.length!==e.pools.length||a.some((t,n)=>!sc(e.pools[n],t)))&&Z(`pool membership, ownership or opening quote changed before close`),ic(e,n);let o=cc(r.transactions,r.tick),s=new Map;for(let e of o)s.set(e.fxSettlementId,[...s.get(e.fxSettlementId)??[],e]);let c=new Map;for(let t of r.phase7FxReservations??[]){(t.tick!==r.tick||c.has(t.requestId))&&Z(`stale or duplicate reservation evidence`);let n=t.quote;Q(n.desiredOutputAmount,`reserved desired FX output`),Q(n.feasibleOutputAmount,`reserved feasible FX output`),Q(n.requiredInputForFeasibleOutput,`reserved feasible FX input`),(n.feasibleOutputAmount>n.desiredOutputAmount||n.feasibleOutputAmount===0!=(n.requiredInputForFeasibleOutput===0))&&Z(`inconsistent FX reservation bounds`);let i=e.pools.find(e=>e.pool.pairId===n.pairId)?.pool;(!i||n.spotRate!==i.spotRateQuotePerBase||n.spread!==i.transactionSpread||n.direction!==`BASE_TO_QUOTE`&&n.direction!==`QUOTE_TO_BASE`)&&Z(`reservation quote differs from opening pool`);let a=n.direction===`BASE_TO_QUOTE`,o=Va(i,a?i.baseCurrencyId:i.quoteCurrencyId,a?i.quoteCurrencyId:i.baseCurrencyId,n.feasibleOutputAmount,{maxInputAmount:0});n.requiredInputForFeasibleOutput!==o.requiredInputAmountAtDesiredOutput&&Z(`reservation feasible input differs from canonical quote`),c.set(t.requestId,t)}let l=new Set,u=new Map;for(let{pool:t}of e.pools)u.set(t.pairId,{demand:0,supply:0,settlements:0,base:0n,quote:0n});for(let n of s.values()){let r=n.find(e=>e.type===`FX_INPUT`),i=n.find(e=>e.type===`FX_OUTPUT`);n.length===2&&r&&i&&r.bundleId===i.bundleId&&r.phase===i.phase&&r.fxReservationRequestId===i.fxReservationRequestId&&r.toAccount.type===`FX_POOL`&&i.fromAccount.type===`FX_POOL`&&r.toAccount.pairId===i.fromAccount.pairId&&r.toAccount.owningAuthorityId===i.fromAccount.owningAuthorityId||Z(`orphan or mismatched FX pair of legs`);let a=r.toAccount.pairId,o=e.pools.find(e=>e.pool.pairId===a),s=u.get(a);o&&s&&o.owningAuthorityId===r.toAccount.owningAuthorityId||Z(`unknown FX pool endpoint`);let d=o.pool,f=r.currencyId===d.baseCurrencyId&&i.currencyId===d.quoteCurrencyId,p=r.currencyId===d.quoteCurrencyId&&i.currencyId===d.baseCurrencyId;!f&&!p&&Z(`FX legs name incorrect currencies`);let m=c.get(r.fxReservationRequestId);(!m||l.has(m.requestId)||m.quote.pairId!==a||m.payerKey!==t(r.source)||m.quote.direction!==(f?`BASE_TO_QUOTE`:`QUOTE_TO_BASE`)||m.quote.spotRate!==d.spotRateQuotePerBase||m.quote.spread!==d.transactionSpread||r.moneyAmount>m.quote.requiredInputForFeasibleOutput||i.moneyAmount>m.quote.feasibleOutputAmount)&&Z(`FX settlement lacks a matching unspent reservation`);let h=Va(d,r.currencyId,i.currencyId,i.moneyAmount,{maxInputAmount:0});r.moneyAmount!==h.requiredInputAmountAtDesiredOutput&&Z(`FX legs disagree with opening spot/spread`),l.add(m.requestId),s.settlements+=1,f?(s.supply=Q(s.supply+r.moneyAmount,`filled base supply`),s.base+=nc(r.moneyAmount),s.quote-=nc(i.moneyAmount)):(s.demand=Q(s.demand+i.moneyAmount,`filled base demand`),s.base-=nc(i.moneyAmount),s.quote+=nc(r.moneyAmount))}let d=(t,n)=>{let i=e.pools.find(e=>e.pool.pairId===n.pairId)?.pool;i&&n.tick===r.tick||Z(`unknown pool or stale desired FX evidence`),n.direction!==`QUOTE_TO_BASE`&&n.direction!==`BASE_TO_QUOTE`&&Z(`unknown reservation direction`),Q(n.desiredOutputAmount,`desired FX output`),Q(n.requiredInputAmountAtDesiredOutput,`required desired FX input`);let a=n.direction===`BASE_TO_QUOTE`,o=Va(i,a?i.baseCurrencyId:i.quoteCurrencyId,a?i.quoteCurrencyId:i.baseCurrencyId,n.desiredOutputAmount,{maxInputAmount:0});n.requiredInputAmountAtDesiredOutput!==o.requiredInputAmountAtDesiredOutput&&Z(`reservation desired input differs from canonical quote`);let s=t.get(n.pairId)??{demand:0,supply:0,demandUnits:0n,supplyUnits:0n};a?(s.supply=Q(s.supply+n.requiredInputAmountAtDesiredOutput,`desired base supply`),s.supplyUnits+=nc(n.requiredInputAmountAtDesiredOutput)):(s.demand=Q(s.demand+n.desiredOutputAmount,`desired base demand`),s.demandUnits+=nc(n.desiredOutputAmount)),t.set(n.pairId,s)},f=new Map;for(let t of tc(c.values(),e=>e.requestId)){let n=t.quote,r=e.pools.find(e=>e.pool.pairId===n.pairId)?.pool;r&&n.spotRate===r.spotRateQuotePerBase&&n.spread===r.transactionSpread||Z(`reservation quote differs from opening pool`),d(f,{...n,tick:t.tick})}let p=f,m=r.phase7DesiredFxFlowByLotOrdinal;if(m!==void 0){m instanceof Map||Z(`invalid original desired FX evidence map`),p=new Map;for(let[e,t]of[...m.entries()].sort(([e],[t])=>e-t))(!Number.isSafeInteger(e)||e<0)&&Z(`invalid original FX lot ordinal`),d(p,t);let t=nc(e.moneyEpsilon);for(let[e,n]of f){let r=p.get(e);(!r||n.demandUnits-r.demandUnits>t||n.supplyUnits-r.supplyUnits>t)&&Z(`original desired FX evidence does not cover final reservations`)}}let h=nc(e.moneyEpsilon),g=a.map((t,n)=>{let r=t.pool,a=e.pools[n].pool,o=u.get(r.pairId),s=r.cash.get(r.baseCurrencyId),c=r.cash.get(r.quoteCurrencyId);for(let[e,t,n]of[[nc(s),nc(a.cash.get(r.baseCurrencyId)),o.base],[nc(c),nc(a.cash.get(r.quoteCurrencyId)),o.quote]]){let i=e-t-n;(i>h||i<-h)&&Z(`pool cash does not match FX journal: ${r.pairId}`)}let l=uc(o.demand,o.supply),d=r.targetBaseReserveShare-dc(s,c,r.spotRateQuotePerBase),f=o.settlements===0?r.flowPressureEma:(1-i.flowPressureAlpha)*r.flowPressureEma+i.flowPressureAlpha*l,m=o.settlements===0?0:i.flowCoefficient*f+i.reserveCoefficient*d;Q(m,`raw log move`,-Number.MAX_VALUE);let g=Math.min(i.maxAbsoluteLogMovePerTick,r.maxRateMovePerTick),_=Math.min(g,Math.max(-g,m)),v=Q(r.spotRateQuotePerBase*Math.exp(_),`next spot`,Number.MIN_VALUE);return Object.freeze({pairId:r.pairId,owningAuthorityId:t.owningAuthorityId,baseCurrencyId:r.baseCurrencyId,quoteCurrencyId:r.quoteCurrencyId,baseReserve:s,quoteReserve:c,desiredDemandForBase:p.get(r.pairId)?.demand??0,desiredSupplyOfBase:p.get(r.pairId)?.supply??0,filledDemandForBase:o.demand,filledSupplyOfBase:o.supply,netFlowPressure:l,reserveImbalance:d,previousFlowPressureEma:r.flowPressureEma,nextFlowPressureEma:f,currentSpot:r.spotRateQuotePerBase,nextSpot:v,logMove:_,maxLogMove:g,settlements:o.settlements})});return Object.freeze({tick:r.tick,activateTick:r.tick+1,pools:Object.freeze(g),fxJournal:lc(o)})}function pc(e,t,n,r){(n.phase!==15||n.tick!==e.tick||r.tick!==n.tick||r.activateTick!==n.tick+1)&&Z(`invalid next-tick quote activation`),lc(cc(n.transactions,n.tick))!==r.fxJournal&&Z(`FX journal changed after Phase 11`),ic(e,t);let i=ac(t);(i.length!==r.pools.length||i.length!==e.pools.length||i.some((t,n)=>!sc(e.pools[n],t)))&&Z(`stale FX close`);let a=new Map(t.monetaryAuthorities),o=new Set;for(let e of r.pools){o.has(e.pairId)&&Z(`duplicate prospective close`),o.add(e.pairId),Q(e.nextSpot,`prospective spot`,Number.MIN_VALUE),Q(e.nextFlowPressureEma,`prospective EMA`,-1,1);let t=i.find(t=>t.pool.pairId===e.pairId);t&&t.owningAuthorityId===e.owningAuthorityId&&t.pool.baseCurrencyId===e.baseCurrencyId&&t.pool.quoteCurrencyId===e.quoteCurrencyId&&t.pool.spotRateQuotePerBase===e.currentSpot&&t.pool.cash.get(e.baseCurrencyId)===e.baseReserve&&t.pool.cash.get(e.quoteCurrencyId)===e.quoteReserve||Z(`pool cash changed after Phase 11`);let n=a.get(e.owningAuthorityId),r=new Map(n.fxPools);r.set(e.pairId,{...t.pool,cash:n.fxPools.get(e.pairId).cash,spotRateQuotePerBase:e.nextSpot,flowPressureEma:e.nextFlowPressureEma}),a.set(n.authorityId,{...n,fxPools:r})}return{...t,monetaryAuthorities:a}}function mc(e,t,n,r,i,a){if(!(i.infrastructureFactors instanceof Map))throw Error(`M5 autonomous regional trade requires explicit infrastructure factors`);let o=new Map(i.infrastructureFactors),s={...i.scorePolicy},c={...i.transportFeeCostPolicy},l=i.closeFxAtPhase11===void 0?void 0:{...i.closeFxAtPhase11},u=l===void 0?void 0:oc(e,t),d,f,p=i.planHouseholdNeedsInPhase2===!0?Sn({taxPolicy:i.procurement.taxPolicy}):null,m=(e,t,r)=>{let i=n(e,t,r);if(t.phase!==2||p===null)return i;if(t.householdMarketIntents!==void 0||t.householdConsumptionPlans!==void 0||i.householdMarketIntents!==void 0||i.householdConsumptionPlans!==void 0)throw Error(`M5 canonical household Phase-2 forbids externally supplied household plans/intents`);return p(e,i,r)},h=i.settleLaborAndProductionInPhase5===!0?{phase2:an(),phase3:Fn(),wage:qn({taxPolicy:i.procurement.wageTaxPolicy}),production:lr()}:null,g=Ur((e,t,n)=>{let r=m(e,t,n);if(h===null)return r;if(t.phase===2){if(t.laborSupplyPlans!==void 0||r.laborSupplyPlans!==void 0)throw Error(`M5 autonomous labor forbids externally supplied Phase-2 labor supply`);return h.phase2(e,r,n)}if(t.phase===3){if(t.laborAllocations!==void 0||r.laborAllocations!==void 0)throw Error(`M5 autonomous labor forbids externally supplied Phase-3 labor allocations`);return h.phase3(e,r,n)}if(t.phase===5){if(t.wageSettlements!==void 0||r.wageSettlements!==void 0||t.productionExecutions!==void 0||r.productionExecutions!==void 0||r.productionOutputIntents!==void 0)throw Error(`M5 autonomous labor forbids externally supplied Phase-5 settlement/production`);let i=h.wage(e,r,n);return h.production(e,i,n)}return r},r,i.procurement),_=i.settleMainMarketInPhase8===!0?hr({getFixtureIntents:(e,t)=>{if(!Array.isArray(t.phase7MainIntents))throw Error(`M5 autonomous Phase-8 requires committed Phase-7 residual intents`);return[...t.phase7MainIntents]},taxPolicy:i.procurement.taxPolicy,enforceLiveWalletBudgets:!0,...i.procurement.collectMarketTelemetry===void 0?{}:{collectTelemetry:i.procurement.collectMarketTelemetry}}):null,v=i.realizeHouseholdConsumptionInPhase9===!0?Vr():null,y=(e,t,n)=>{if(t.phase===11&&l!==void 0&&u!==void 0){if(t.fxMonetaryClose!==void 0||t.phase7DesiredFxFlowByLotOrdinal!==void 0)throw Error(`M5 FX close forbids externally supplied monetary close evidence`);if(f===void 0)throw Error(`M5 FX close requires original Phase-7 desired flow evidence`);let n={...t,phase7DesiredFxFlowByLotOrdinal:new Map(f)};return d=fc(u,e,n,l),{...n,fxMonetaryClose:d}}if(t.phase===9&&v!==null)return v(e,t,n);if(t.phase!==8||_===null)return g.handler(e,t,n);let r=_(e,t,n),i={value:0},a=r.marketAllocations.flatMap(e=>{let n=Ge(e,t.tick,8,i);return n.consumptionTaxTransaction===null||n.consumptionTaxTransaction===void 0?[n.marketSaleTransaction]:[n.marketSaleTransaction,n.consumptionTaxTransaction]});return{...r,transactions:[...r.transactions,...a]}},b=e=>{if(!(e instanceof Map)||f===void 0||e.size!==f.size||[...f].some(([t,n])=>e.get(t)!==n))throw Error(`M5 FX close original desired flow evidence changed after Phase 11`)},x=ec(e,t,y,(e,t,n)=>{if(u!==void 0&&e===11)return t;if(u!==void 0&&e===15){if(d===void 0||n.fxMonetaryClose!==d)throw Error(`M5 FX close requires its own Phase-11 evidence at publication`);b(n.phase7DesiredFxFlowByLotOrdinal);let r=g.applyPhaseTransition(e,t,n);return b(n.phase7DesiredFxFlowByLotOrdinal),pc(u,r,n,d)}if(e===5&&h!==null){if(!Array.isArray(n.wageSettlements)||!Array.isArray(n.productionExecutions)||!Array.isArray(n.laborAllocations)||!Array.isArray(n.productionPlans))throw Error(`M5 autonomous labor requires canonical Phase-5 settlement/production evidence`);return sr(Kn(t,n.wageSettlements,n.tick,n),n.productionExecutions,n.tick,{productionPlans:n.productionPlans,laborAllocations:n.laborAllocations})}if(e===9&&v!==null){if(!Array.isArray(n.householdConsumptionExecutions))throw Error(`M5 autonomous Phase-9 requires canonical household execution evidence`);return Nr(t,n.householdConsumptionExecutions,n.tick)}return e!==8||_===null?g.applyPhaseTransition(e,t,n):pt(dt(t,n),n)},()=>({policy:{transportFeeCostPolicy:c},plan:{opportunityQuotes:[],eligibleDirectedLinkIdsAtPhase1:new Set,infrastructureFactors:o,scorePolicy:s},dispatch:{autoReserveFx:!0},authorizedRouteDiscovery:{autoGenerateCanonicalRouteQuotes:!0,autoResolveCanonicalFxPairs:!0,autoDeriveCanonicalFxOutputBudgets:!0,autoDeriveCanonicalCargoCapacity:!0}}),a,i.phase1TariffLawProvider,i.phase1TradeLawProvider,i.procurement.taxPolicy,i.procurement.priceConfig,l===void 0?void 0:e=>{if(f!==void 0)throw Error(`M5 FX close received duplicate original Phase-7 desired flow evidence`);f=new Map(e)});return u!==void 0&&x.reconciliationErrors===null&&b(x.context.phase7DesiredFxFlowByLotOrdinal),x}function hc(e,t){let n=e.recipes[t];return n?Object.entries(n.investmentGoodsPerCapitalUnit??{}).filter(([,e])=>Number.isFinite(e)&&e>0).map(([e,t])=>[e,t]):[]}function gc(e){return{goods:e.goods,recipes:e.recipes,eventDefinitions:e.eventDefinitions,metricDefinitions:e.metricDefinitions,...e.needCategories===void 0?{}:{needCategories:e.needCategories}}}var _c={Region:`r`,State:`s`,Clan:`c`,Cohort:`pc`,ProductionUnit:`pu`,Market:`m`,TransportLink:`tl`,Currency:`cur`,MonetaryAuthority:`ma`,Shipment:`sh`,Bond:`bond`,EventInstance:`ev`,Good:`good`};function vc(e){if(typeof e!=`string`||!Object.prototype.hasOwnProperty.call(_c,e))throw Error(`unknown id kind: ${JSON.stringify(e)}`)}function yc(e){if(typeof e!=`string`||e.length===0)throw Error(`creationKey must be a non-empty string, got ${JSON.stringify(e)}`)}function bc(){let e=new Map,t=new Map,n=new Set,r=new Set;return{allocate(i,a){vc(i),yc(a);let o=t.get(i);if(o===void 0&&(o=new Set,t.set(i,o)),o.has(a))throw Error(`duplicate creation key ${JSON.stringify(a)} for id kind \"${i}\": each creation key may allocate at most one identity per run`);let s=(e.get(i)??0)+1,c=`${_c[i]}:${s}`;if(n.has(c)||r.has(c))throw Error(`internal allocator error: id \"${c}\" is already in use`);return e.set(i,s),n.add(c),o.add(a),c},retire(e,t){let i=`${_c[e]}:`;if(!t.startsWith(i))throw Error(`id \"${t}\" does not belong to id kind \"${e}\"`);if(!n.has(t))throw Error(`cannot retire id \"${t}\": it was never allocated by this allocator`);if(r.has(t))throw Error(`cannot retire id \"${t}\": it is already retired`);r.add(t)},isRetired(e){return r.has(e)},isAllocated(e){return n.has(e)},hasCreationKey(e,n){return vc(e),yc(n),t.get(e)?.has(n)??!1}}}var xc=`UNCONVERTED`;function Sc(e){return e===void 0?xc:String(e)}var Cc=`NO_REGION`;function wc(e){return e===void 0?Cc:String(e)}var Tc=`NO_BUCKET`;function Ec(e){return e===void 0?Tc:e}function Dc(e,t,n,r){return`${e}:${wc(t)}:${Ec(n)}:${r}`}function Oc(e){return e?t(e):`NONE`}function kc(e,t,n){let r=n.numeric.reconciliationRelativeTolerance??1e-9,i=new Map,a=new Map,o=new Map,s=new Map,c=new Map;t.records.forEach(e=>{switch(e.type){case`MONEY_ENDOWMENT`:if(e.owner){let t=`${Oc(e.owner)}:${String(e.currencyId)}`,n=i.get(t)??0;i.set(t,n+e.amount)}break;case`FX_POOL_OPENING`:{let t=`FX_POOL:${e.sourceSeedKey}:${e.currencyId}`,n=i.get(t)??0;i.set(t,n+e.amount);break}case`BOND_OPENING_POSITION`:break;case`GOOD_ENDOWMENT`:if(e.owner){let t=Dc(Oc(e.owner),e.regionId,e.inventoryBucket,String(e.goodId)),n=a.get(t)??0;a.set(t,n+e.amount)}break;case`CAPITAL_ENDOWMENT`:if(e.owner){let t=`${Oc(e.owner)}:${Sc(e.goodId)}`,n=o.get(t)??0;o.set(t,n+e.amount)}break;case`POPULATION_ENDOWMENT`:{let t=`POP:${Oc(e.owner)}:${wc(e.regionId)}`,n=s.get(t)??0;s.set(t,n+e.amount);break}case`RESOURCE_ENDOWMENT`:{let t=`RES:${String(e.regionId)}:${String(e.goodId)}`,n=c.get(t)??0;c.set(t,n+e.amount);break}}});let l=new Map,u=new Map,d=new Map,f=new Map,p=new Map,m=new Map;e.regions.forEach((e,t)=>{m.set(e.seed.key,t)}),e.states.forEach(t=>{Object.entries(t.seed.treasury??{}).forEach(([n,r])=>{if(typeof r==`number`){let i=Array.from(e.currencies.entries()).find(([e,t])=>t.seed.key===n)?.[0];if(i){let e=`${`STATE:${t.stateId}`}:${i}`,n=l.get(e)??0;l.set(e,n+r)}}}),Object.entries(t.seed.publicInventory??{}).forEach(([e,n])=>{if(typeof n==`number`){let r=Dc(`STATE:${t.stateId}`,void 0,void 0,e),i=u.get(r)??0;u.set(r,i+n)}})}),e.monetaryAuthorities.forEach(t=>{t.fxPools.forEach((e,n)=>{if(n!==e.pairId||e.baseCurrencyId===e.quoteCurrencyId||e.baseCurrencyId!==t.currencyId||e.cash.size!==2||!e.cash.has(e.baseCurrencyId)||!e.cash.has(e.quoteCurrencyId))throw Error(`Invalid canonical FX pool state under ${t.seed.key}: ${n}`);for(let[r,i]of[[`base`,e.baseCurrencyId],[`quote`,e.quoteCurrencyId]]){let a=e.cash.get(i),o=`FX_POOL:${t.seed.key}.fxPool.${n}.${r}:${i}`;l.set(o,(l.get(o)??0)+a)}}),Object.entries(t.seed.wallet??{}).forEach(([n,r])=>{if(typeof r==`number`){let i=Array.from(e.currencies.entries()).find(([e,t])=>t.seed.key===n)?.[0];if(i){let e=`${`AUTHORITY:${t.authorityId}`}:${i}`,n=l.get(e)??0;l.set(e,n+r)}}})}),e.clans.forEach(t=>{Object.entries(t.seed.treasury??{}).forEach(([n,r])=>{if(typeof r==`number`){let i=Array.from(e.currencies.entries()).find(([e,t])=>t.seed.key===n)?.[0];if(i){let e=`${`CLAN:${t.clanId}`}:${i}`,n=l.get(e)??0;l.set(e,n+r)}}})}),e.cohorts.forEach(t=>{let n={type:`COHORT`,cohortId:t.cohortId},r=m.get(t.seed.regionKey);if(t.seed.population>0){let e=`POP:${Oc(n)}:${wc(r)}`,i=f.get(e)??0;f.set(e,i+t.seed.population)}Object.entries(t.seed.wallet??{}).forEach(([t,r])=>{if(typeof r==`number`){let i=Array.from(e.currencies.entries()).find(([e,n])=>n.seed.key===t)?.[0];if(i){let e=`${Oc(n)}:${i}`,t=l.get(e)??0;l.set(e,t+r)}}}),Object.entries(t.seed.householdInventory??{}).forEach(([e,t])=>{if(typeof t==`number`){let i=Dc(Oc(n),r,void 0,e),a=u.get(i)??0;u.set(i,a+t)}})}),e.productionUnits.forEach(t=>{Object.entries(t.seed.wallet??{}).forEach(([n,r])=>{if(typeof r==`number`){let i=Array.from(e.currencies.entries()).find(([e,t])=>t.seed.key===n)?.[0];if(i){let e=`${`PU:${t.productionUnitId}`}:${i}`,n=l.get(e)??0;l.set(e,n+r)}}});let n=Oc({type:`PRODUCTION_UNIT`,productionUnitId:t.productionUnitId}),r=m.get(t.seed.regionKey),i=(e,t)=>{Object.entries(t??{}).forEach(([t,i])=>{if(typeof i==`number`){let a=Dc(n,r,e,t),o=u.get(a)??0;u.set(a,o+i)}})};if(i(`INPUT`,t.seed.inputInventory),i(`OUTPUT`,t.seed.outputInventory),i(`INVESTMENT`,t.seed.investmentInventory),t.installedCapital>0){let n=`PU:${t.productionUnitId}`,r=hc(e.definitionRegistry,t.seed.recipeId);if(r.length>0)r.forEach(([e,r])=>{let i=`${n}:${Sc(e)}`,a=d.get(i)??0;d.set(i,a+t.installedCapital*r)});else{let e=`${n}:${xc}`,r=d.get(e)??0;d.set(e,r+t.installedCapital)}}}),e.regions.forEach((e,t)=>{e.resourceDeposits.forEach((e,n)=>{let r=`RES:${String(t)}:${String(n)}`,i=p.get(r)??0;p.set(r,i+e)})});let h=e=>{let t=i.get(e)??0,n=l.get(e)??0,a=Math.abs(t-n),o=r*Math.max(Math.abs(t),Math.abs(n),1);return!Number.isFinite(r)||!Number.isFinite(t)||!Number.isFinite(n)||!Number.isFinite(o)||!Number.isFinite(a)?{success:!1,errorMessage:`Money reconciliation failed for ${e}: non-finite reconciliation evidence`,details:{category:`MONEY`,key:e,expected:t,actual:n,tolerance:o,residual:a}}:a>o?{success:!1,errorMessage:`Money reconciliation failed for ${e}`,details:{category:`MONEY`,key:e,expected:t,actual:n,tolerance:o,residual:a}}:null},g=e=>{let t=a.get(e)??0,n=u.get(e)??0,i=Math.abs(t-n),o=r*Math.max(Math.abs(t),Math.abs(n),1);return i>o?{success:!1,errorMessage:`Good reconciliation failed for ${e}`,details:{category:`GOOD`,key:e,expected:t,actual:n,tolerance:o,residual:i}}:null},_=e=>{let t=o.get(e)??0,n=d.get(e)??0,i=Math.abs(t-n),a=r*Math.max(Math.abs(t),Math.abs(n),1);return i>a?{success:!1,errorMessage:`Capital reconciliation failed for ${e}`,details:{category:`CAPITAL`,key:e,expected:t,actual:n,tolerance:a,residual:i}}:null};for(let e of i.keys()){let t=h(e);if(t)return t}for(let e of l.keys())if(!i.has(e)){let t=h(e);if(t)return t}for(let e of a.keys()){let t=g(e);if(t)return t}for(let e of u.keys())if(!a.has(e)){let t=g(e);if(t)return t}for(let e of o.keys()){let t=_(e);if(t)return t}for(let e of d.keys())if(!o.has(e)){let t=_(e);if(t)return t}for(let e of s.keys()){let t=s.get(e)??0,n=f.get(e)??0,i=Math.abs(t-n),a=r*Math.max(Math.abs(t),Math.abs(n),1);if(i>a)return{success:!1,errorMessage:`Population reconciliation failed for ${e}`,details:{category:`POPULATION`,key:e,expected:t,actual:n,tolerance:a,residual:i}}}for(let e of f.keys())if(!s.has(e)){let t=s.get(e)??0,n=f.get(e)??0,i=Math.abs(t-n),a=r*Math.max(Math.abs(t),Math.abs(n),1);if(i>a)return{success:!1,errorMessage:`Population reconciliation failed for ${e}`,details:{category:`POPULATION`,key:e,expected:t,actual:n,tolerance:a,residual:i}}}let v=e=>{let t=c.get(e)??0,n=p.get(e)??0,i=Math.abs(t-n),a=r*Math.max(Math.abs(t),Math.abs(n),1);return!Number.isFinite(r)||!Number.isFinite(t)||!Number.isFinite(n)||!Number.isFinite(a)||!Number.isFinite(i)?{success:!1,errorMessage:`Resource reconciliation failed for ${e}: non-finite reconciliation evidence`,details:{category:`RESOURCE`,key:e,expected:t,actual:n,tolerance:a,residual:i}}:i>a?{success:!1,errorMessage:`Resource reconciliation failed for ${e}`,details:{category:`RESOURCE`,key:e,expected:t,actual:n,tolerance:a,residual:i}}:null};for(let e of c.keys()){let t=v(e);if(t)return t}for(let e of p.keys())if(!c.has(e)){let t=v(e);if(t)return t}return{success:!0}}function Ac(e,t,n){e.set(t,(e.get(t)??0)+n)}function jc(e){return e.inventoryBucket??`SOLE`}function Mc(e){let n=new Map,r=new Map;for(let i of e.records)if(i.type===`MONEY_ENDOWMENT`){let e=t(i.owner),r=n.get(e);r||(r=new Map,n.set(e,r)),Ac(r,i.currencyId,i.amount)}else if(i.type===`GOOD_ENDOWMENT`){let e=t(i.owner),n=r.get(e);n||(n=new Map,r.set(e,n));let a=jc(i),o=n.get(a);o||(o=new Map,n.set(a,o)),Ac(o,i.goodId,i.amount)}return{money:n,goods:r}}function Nc(e,t){return e.get(t)??new Map}function Pc(e,t,n){return e.get(t)?.get(n)??new Map}function Fc(e,n){let{money:r,goods:i}=Mc(e);for(let[e,i]of n.clans){let a=t({type:`CLAN`,clanId:e});n.clans.set(e,{...i,treasury:Nc(r,a)})}for(let[e,a]of n.cohorts){let o=t({type:`COHORT`,cohortId:e});n.cohorts.set(e,{...a,wallet:Nc(r,o),householdInventory:Pc(i,o,`SOLE`)})}for(let[e,a]of n.productionUnits){let o=t({type:`PRODUCTION_UNIT`,productionUnitId:e});n.productionUnits.set(e,{...a,wallet:Nc(r,o),inputInventory:Pc(i,o,`INPUT`),outputInventory:Pc(i,o,`OUTPUT`),investmentInventory:Pc(i,o,`INVESTMENT`)})}for(let[e,a]of n.states){let o=t({type:`STATE`,stateId:e});n.states.set(e,{...a,treasury:Nc(r,o),publicInventory:Pc(i,o,`SOLE`)})}}function Ic(e){let t=new Map(e.currencies.map(e=>[e.key,e])),n=new Map,r=new Set;for(let i of e.monetaryAuthorities)for(let e of i.fxPools??[]){let a=`FxPool \"${e.key}\" of MonetaryAuthority \"${i.key}\"`;if(typeof e.key!=`string`||e.key.trim().length===0)throw Error(`MonetaryAuthority \"${i.key}\" has an FX pool without a nonempty key`);if(r.has(e.key))throw Error(`FX pool key \"${e.key}\" is declared more than once`);if(r.add(e.key),!t.has(e.baseCurrencyKey))throw Error(`${a}: baseCurrencyKey \"${e.baseCurrencyKey}\" references an unknown Currency`);if(!t.has(e.quoteCurrencyKey))throw Error(`${a}: quoteCurrencyKey \"${e.quoteCurrencyKey}\" references an unknown Currency`);if(e.baseCurrencyKey===e.quoteCurrencyKey)throw Error(`${a}: baseCurrencyKey and quoteCurrencyKey must be distinct`);if(i.currencyKey!==e.baseCurrencyKey||t.get(e.baseCurrencyKey)?.issuerAuthorityKey!==i.key)throw Error(`${a}: the FX pool must belong to the issuing authority of its baseCurrencyKey`);let o=JSON.stringify([e.baseCurrencyKey,e.quoteCurrencyKey]),s=n.get(o);if(s!==void 0)throw Error(`${a}: duplicate oriented FX pair already declared by ${s}`);if(n.set(o,a),typeof e.cash!=`object`||e.cash===null||Array.isArray(e.cash))throw Error(`${a}: cash must be a wallet keyed by base and quote currencies`);let c=Object.keys(e.cash);if(c.length!==2||!c.includes(e.baseCurrencyKey)||!c.includes(e.quoteCurrencyKey))throw Error(`${a}: cash must have exactly baseCurrencyKey and quoteCurrencyKey entries`);for(let t of c){let n=e.cash[t];if(typeof n!=`number`||!Number.isFinite(n)||n<0)throw Error(`${a}: cash[\"${t}\"] must be non-negative and finite`)}if(!Number.isFinite(e.spotRateQuotePerBase)||e.spotRateQuotePerBase<=0)throw Error(`${a}: spotRateQuotePerBase must be positive and finite`);if(!Number.isFinite(e.transactionSpread)||e.transactionSpread<0||e.transactionSpread>=1)throw Error(`${a}: transactionSpread must be in [0,1) and finite`);if(!Number.isFinite(e.targetBaseReserveShare)||e.targetBaseReserveShare<0||e.targetBaseReserveShare>1)throw Error(`${a}: targetBaseReserveShare must be in [0,1] and finite`);if(!Number.isFinite(e.flowPressureEma))throw Error(`${a}: flowPressureEma must be finite`);for(let t of[`minOperationalReserveBase`,`minOperationalReserveQuote`,`maxRateMovePerTick`]){let n=e[t];if(!Number.isFinite(n)||n<0)throw Error(`${a}: ${t} must be non-negative and finite`)}}}new Set(be);function Lc(e){let t=new Set(Object.keys(e.goods??{}));for(let[t,n]of Object.entries(e.goods??{}))if(!i(n.cargoWeightPerUnit)||n.cargoWeightPerUnit<=0)throw Error(`GoodDefinition \"${t}\": cargoWeightPerUnit must be a strictly positive finite number, got ${$(n.cargoWeightPerUnit)}`);Wc(e.needCategories,t),Object.entries(e.recipes??{}).forEach(([e,n])=>{if(!t.has(n.outputGoodId))throw Error(`RecipeDefinition \"${e}\": outputGoodId \"${n.outputGoodId}\" references a Good the DefinitionPack does not declare`);if(!i(n.outputPerBatch)||n.outputPerBatch<=0)throw Error(`RecipeDefinition \"${e}\": outputPerBatch must be a positive finite number, got ${$(n.outputPerBatch)}`);if(n.inputsPerBatch&&Object.entries(n.inputsPerBatch).forEach(([n,r])=>{if(!t.has(n))throw Error(`RecipeDefinition \"${e}\": inputsPerBatch[\"${n}\"] references a Good the DefinitionPack does not declare`);if(!i(r)||r<=0)throw Error(`RecipeDefinition \"${e}\": inputsPerBatch[\"${n}\"] must be a strictly positive finite number, got ${$(r)}`)}),!i(n.laborPerBatch)||n.laborPerBatch<0)throw Error(`RecipeDefinition \"${e}\": laborPerBatch must be a non-negative finite number, got ${$(n.laborPerBatch)}`);if(!i(n.batchesPerCapitalUnit)||n.batchesPerCapitalUnit<=0)throw Error(`RecipeDefinition \"${e}\": batchesPerCapitalUnit must be a positive finite number, got ${$(n.batchesPerCapitalUnit)}`);if(!i(n.minimumStartupCapital)||n.minimumStartupCapital<0)throw Error(`RecipeDefinition \"${e}\": minimumStartupCapital must be a non-negative finite number, got ${$(n.minimumStartupCapital)}`);if(n.minimumInfrastructureFactor!==void 0&&(!i(n.minimumInfrastructureFactor)||n.minimumInfrastructureFactor<0||n.minimumInfrastructureFactor>1))throw Error(`RecipeDefinition \"${e}\": minimumInfrastructureFactor must be a finite number in [0,1] when present, got ${$(n.minimumInfrastructureFactor)}`);let r=n.extractionResourceId!==void 0,a=n.extractedResourcePerBatch!==void 0;if(r&&!a)throw Error(`RecipeDefinition \"${e}\": extractionResourceId \"${n.extractionResourceId}\" is present but extractedResourcePerBatch is missing — both must be present together`);if(a&&!r)throw Error(`RecipeDefinition \"${e}\": extractedResourcePerBatch is present but extractionResourceId is missing — both must be present together`);if(n.extractedResourcePerBatch!==void 0&&(!i(n.extractedResourcePerBatch)||n.extractedResourcePerBatch<=0))throw Error(`RecipeDefinition \"${e}\": extractedResourcePerBatch must be a positive finite number when present, got ${$(n.extractedResourcePerBatch)}`);if(!i(n.baseThroughputFactor)||n.baseThroughputFactor<=0)throw Error(`RecipeDefinition \"${e}\": baseThroughputFactor must be a positive finite number, got ${$(n.baseThroughputFactor)}`);if(!i(n.depreciationRatePerTick)||n.depreciationRatePerTick<0||n.depreciationRatePerTick>=1)throw Error(`RecipeDefinition \"${e}\": depreciationRatePerTick must be a finite number in [0,1), got ${$(n.depreciationRatePerTick)}`);n.investmentGoodsPerCapitalUnit&&Object.entries(n.investmentGoodsPerCapitalUnit).forEach(([n,r])=>{if(!t.has(n))throw Error(`RecipeDefinition \"${e}\": investmentGoodsPerCapitalUnit[\"${n}\"] references a Good the DefinitionPack does not declare`);if(!i(r)||r<=0)throw Error(`RecipeDefinition \"${e}\": investmentGoodsPerCapitalUnit[\"${n}\"] must be a strictly positive finite number, got ${$(r)}`)})})}var Rc=3;function zc(e){for(let t of[`baseTargetUtilization`,`minTargetUtilization`,`maxTargetUtilization`,`targetSellThrough`,`liquidityBufferShare`,`investmentUtilizationThreshold`,`investmentPropensity`,`maxInvestmentShareOfExcessCash`,`productionSignalAlpha`,`mothballUtilizationThreshold`])Kc(`ProductionConfig`,t,e[t]);for(let t of[`marginResponse`,`sellThroughResponse`,`inventoryResponse`,`outputCoverageTicks`,`inputCoverageTicks`,`inputSafetyCoverageTicks`,`minOperatingCash`,`maxCapitalGrowthPerReview`])qc(`ProductionConfig`,t,e[t]);for(let t of[`maxInputCriticality`,`minimumLifecycleScale`])Jc(`ProductionConfig`,t,e[t]);for(let t of[`investmentReviewCadenceTicks`,`lifecycleReviewCadenceTicks`,`mothballAfterReviews`,`reactivateAfterReviews`,`closeAfterReviews`])Yc(`ProductionConfig`,t,e[t]);Xc(`ProductionConfig`,`closingGraceReviews`,e.closingGraceReviews);for(let t of[`minimumInvestmentMargin`,`mothballMarginThreshold`,`reactivateMarginThreshold`])Gc(`ProductionConfig`,t,e[t]);if(Zc(`ProductionConfig`,`minTargetUtilization`,e.minTargetUtilization,`maxTargetUtilization`,e.maxTargetUtilization),i(e.mothballMarginThreshold)&&i(e.reactivateMarginThreshold)&&e.mothballMarginThreshold>e.reactivateMarginThreshold)throw Error(`ProductionConfig.mothballMarginThreshold (${e.mothballMarginThreshold}) must not exceed reactivateMarginThreshold (${e.reactivateMarginThreshold}), or a unit would mothball and reactivate on the same margin`)}function Bc(e){for(let t of[`baselineParticipationRate`,`wageAdjustmentSpeed`])Kc(`LaborConfig`,t,e[t]);for(let t of[`laborWageAttractivenessElasticity`,`unemploymentWagePressure`,`vacancyWagePressure`,`unitVacancyResponse`,`minimumWorkingHealthFactor`,`maximumWorkingHealthFactor`])qc(`LaborConfig`,t,e[t]);for(let t of[`minWageWeight`,`maxWageWeight`,`startingReferenceWage`,`maxLogWageStep`,`maxTightnessSignal`])Jc(`LaborConfig`,t,e[t]);Zc(`LaborConfig`,`minWageWeight`,e.minWageWeight,`maxWageWeight`,e.maxWageWeight),Zc(`LaborConfig`,`minimumWorkingHealthFactor`,e.minimumWorkingHealthFactor,`maximumWorkingHealthFactor`,e.maximumWorkingHealthFactor),Vc(e.allowedLaborCategories)}function Vc(e){if(e===void 0)return;if(!Array.isArray(e))throw Error(`LaborConfig.allowedLaborCategories must be an array of category names when present, got ${$(e)}`);if(e.length===0)throw Error(`LaborConfig.allowedLaborCategories must declare at least one category, got an empty array`);if(e.length>Rc)throw Error(`LaborConfig.allowedLaborCategories must declare at most ${Rc} categories in v1, got ${e.length}`);let t=new Set;for(let n of e){if(typeof n!=`string`||n.length===0)throw Error(`LaborConfig.allowedLaborCategories must contain non-empty category names, got ${$(n)}`);if(t.has(n))throw Error(`LaborConfig.allowedLaborCategories declares \"${n}\" more than once`);t.add(n)}}function Hc(e){for(let t of[`liquidityFloorShare`,`minParticipation`,`maxParticipation`,`wageSignalAdjustmentSpeed`,`prosperityAlpha`,`essentialAlpha`,`incomeAlpha`,`employmentAlpha`,`healthMaintenanceThreshold`,`serviceBaseline`])Kc(`PopulationConfig`,t,e[t]);for(let t of[`minHouseholdCashPerCapita`,`minHealthParticipationFactor`,`maxHealthParticipationFactor`,`minWeakOpportunityFactor`,`maxWeakOpportunityFactor`,`healthRecoveryRate`,`serviceHealthRate`])qc(`PopulationConfig`,t,e[t]);for(let t of[`scenarioRealIncomeScale`,`maxWageSignalStep`])Jc(`PopulationConfig`,t,e[t]);Zc(`PopulationConfig`,`minParticipation`,e.minParticipation,`maxParticipation`,e.maxParticipation),Zc(`PopulationConfig`,`minHealthParticipationFactor`,e.minHealthParticipationFactor,`maxHealthParticipationFactor`,e.maxHealthParticipationFactor),Zc(`PopulationConfig`,`minWeakOpportunityFactor`,e.minWeakOpportunityFactor,`maxWeakOpportunityFactor`,e.maxWeakOpportunityFactor),Uc(e.baseParticipationByStratum)}function Uc(e){if(e!==void 0){if(typeof e!=`object`||!e||Array.isArray(e))throw Error(`PopulationConfig.baseParticipationByStratum must be a plain object keyed by stratum when present, got ${$(e)}`);for(let[t,n]of Object.entries(e))Kc(`PopulationConfig`,`baseParticipationByStratum[\"${t}\"]`,n)}}function Wc(e,t){if(e===void 0)return;if(typeof e!=`object`||!e||Array.isArray(e))throw Error(`DefinitionPack.needCategories must be a plain object keyed by category id when present, got ${$(e)}`);let n=new Set;for(let[r,i]of Object.entries(e)){let e=`NeedCategoryDefinition \"${r}\"`;if(typeof i!=`object`||!i||Array.isArray(i))throw Error(`${e}: must be a plain object, got ${$(i)}`);if(i.id!==r)throw Error(`${e}: id \"${i.id}\" does not match the key it is declared under`);if(n.has(i.id))throw Error(`${e}: id \"${i.id}\" is declared more than once`);if(n.add(i.id),qc(e,`perCapitaTarget`,i.perCapitaTarget),qc(e,`priceSensitivity`,i.priceSensitivity),qc(e,`inventoryCarryoverTicks`,i.inventoryCarryoverTicks),Gc(e,`priority`,i.priority),Kc(e,`minimumBudgetShare`,i.minimumBudgetShare),!Array.isArray(i.substitutionGoods))throw Error(`${e}: substitutionGoods must be an array, got ${$(i.substitutionGoods)}`);if(i.substitutionGoods.length===0)throw Error(`${e}: substitutionGoods must declare at least one candidate good, got an empty array — section 5 normalizes demand shares over this list, so a category with no candidate can never be satisfied`);let a=new Set;for(let n of i.substitutionGoods){let r=n.goodId;if(!t.has(r))throw Error(`${e}: substitutionGoods goodId \"${r}\" references a Good the DefinitionPack does not declare`);if(a.has(r))throw Error(`${e}: substitutionGoods declares goodId \"${r}\" more than once`);a.add(r),Jc(e,`substitutionGoods[\"${r}\"].basePreference`,n.basePreference),Jc(e,`substitutionGoods[\"${r}\"].qualityFactor`,n.qualityFactor)}}for(let e of on)if(!n.has(e))throw Error(`DefinitionPack.needCategories must declare the baseline category \"${e}\": section 4 requires exactly ${on.join(`, `)}`);let r=new Set(on);for(let e of n)if(!r.has(e))throw Error(`DefinitionPack.needCategories declares \"${e}\", which is not one of the four baseline categories ${on.join(`, `)}`)}function Gc(e,t,n){if(n!==void 0&&!i(n))throw Error(`${e}.${t} must be a finite number, got ${$(n)}`)}function Kc(e,t,n){if(n!==void 0&&(!i(n)||n<0||n>1))throw Error(`${e}.${t} must be a finite number in [0, 1], got ${$(n)}`)}function qc(e,t,n){if(n!==void 0&&(!i(n)||n<0))throw Error(`${e}.${t} must be a non-negative finite number, got ${$(n)}`)}function Jc(e,t,n){if(n!==void 0&&(!i(n)||n<=0))throw Error(`${e}.${t} must be a positive finite number, got ${$(n)}`)}function Yc(e,t,n){if(n!==void 0&&(!i(n)||!Number.isInteger(n)||n<=0))throw Error(`${e}.${t} must be a positive integer, got ${$(n)}`)}function Xc(e,t,n){if(n!==void 0&&(!i(n)||!Number.isInteger(n)||n<0))throw Error(`${e}.${t} must be a non-negative integer, got ${$(n)}`)}function Zc(e,t,n,r,a){if(i(n)&&i(a)&&n>a)throw Error(`${e}.${t} (${n}) must not exceed ${r} (${a})`)}function $(e){return e===null?`null`:Array.isArray(e)?`an array`:typeof e==`number`&&Number.isNaN(e)?`NaN`:typeof e==`number`&&!Number.isFinite(e)?e>0?`Infinity`:`-Infinity`:typeof e==`object`?`an object`:typeof e==`string`?JSON.stringify(e):String(e)}function Qc(e,t){let n=new Set((e.geography??[]).map(e=>e.key)),r=new Set((e.productionUnits??[]).map(e=>e.key)),a=xe().labor,o=new Set(t.allowedLaborCategories??a.allowedLaborCategories??[]);for(let t of e.states??[]){let e=t.policy?.m4ProductionPlanning;if(e===void 0)continue;if(!tl(e))throw Error(`StateSeed \"${t.key}\": policy.m4ProductionPlanning must be a non-null plain object`);let a=$c(t.key,`minimumWageFloorByRegionKey`,e.minimumWageFloorByRegionKey),s=$c(t.key,`mandatoryKnownCashByProductionUnitKey`,e.mandatoryKnownCashByProductionUnitKey);for(let[e,r]of Object.entries(a)){if(!n.has(e))throw Error(`StateSeed \"${t.key}\": policy.m4ProductionPlanning.minimumWageFloorByRegionKey[\"${e}\"] references a non-existent Region`);let a=el(t.key,e,r);for(let[n,r]of Object.entries(a)){if(!o.has(n))throw Error(`StateSeed \"${t.key}\": policy.m4ProductionPlanning.minimumWageFloorByRegionKey[\"${e}\"][\"${n}\"] references a labor category not allowed by LaborConfig.allowedLaborCategories`);if(!i(r)||r<0)throw Error(`StateSeed \"${t.key}\": policy.m4ProductionPlanning.minimumWageFloorByRegionKey[\"${e}\"][\"${n}\"] must be a non-negative finite number, got ${nl(r)}`)}}for(let[e,n]of Object.entries(s)){if(!r.has(e))throw Error(`StateSeed \"${t.key}\": policy.m4ProductionPlanning.mandatoryKnownCashByProductionUnitKey[\"${e}\"] references a non-existent ProductionUnit`);if(!i(n)||n<0)throw Error(`StateSeed \"${t.key}\": policy.m4ProductionPlanning.mandatoryKnownCashByProductionUnitKey[\"${e}\"] must be a non-negative finite number, got ${nl(n)}`)}}}function $c(e,t,n){if(!tl(n))throw Error(`StateSeed \"${e}\": policy.m4ProductionPlanning.${t} must be present as a non-null plain object map`);return n}function el(e,t,n){if(!tl(n))throw Error(`StateSeed \"${e}\": policy.m4ProductionPlanning.minimumWageFloorByRegionKey[\"${t}\"] must be a non-null plain object map`);return n}function tl(e){if(typeof e!=`object`||!e||Array.isArray(e))return!1;let t=Object.getPrototypeOf(e);return t===Object.prototype||t===null}function nl(e){return typeof e==`number`?Number.isNaN(e)?`NaN`:e===1/0?`+Infinity`:e===-1/0?`-Infinity`:String(e):JSON.stringify(e)??String(e)}function rl(e,t,i,a){fl(e,t,i),Ic(e),Lc(t);let o=il(e,bc()),c=n(),l=new Map((e.currencies??[]).map(e=>[o.currencyIds.get(e.key),sl(e,o)])),u=new Map;(e.monetaryAuthorities??[]).forEach(e=>{let t=o.authorityIds.get(e.key),n=cl(e,o);u.set(t,n),(e.fxPools??[]).forEach(t=>{let n=o.currencyIds.get(t.baseCurrencyKey),i=o.currencyIds.get(t.quoteCurrencyKey);if(n&&t.cash){let i=t.cash[t.baseCurrencyKey];if(typeof i==`number`&&i>0){let a={type:`FX_POOL_OPENING`,currencyId:n,amount:i,sourceSeedKey:`${e.key}.fxPool.${t.key}.base`};c=r(c,a)}}if(i&&t.cash){let n=t.cash[t.quoteCurrencyKey];if(typeof n==`number`&&n>0){let a={type:`FX_POOL_OPENING`,currencyId:i,amount:n,sourceSeedKey:`${e.key}.fxPool.${t.key}.quote`};c=r(c,a)}}}),Object.entries(e.wallet??{}).forEach(([n,i])=>{if(typeof i==`number`&&i>0){let a=o.currencyIds.get(n);if(a){let o={type:`MONEY_ENDOWMENT`,owner:{type:`MONETARY_AUTHORITY`,authorityId:t},currencyId:a,amount:i,sourceSeedKey:`${e.key}.wallet.${n}`};c=r(c,o)}}})});let d=new Map((e.geography??[]).map(e=>{let t=o.regionIds.get(e.key),n=al(e,o);return(e.deposits??[]).forEach(n=>{if(n.initialQuantity>0){let i=n.resourceId,a={type:`RESOURCE_ENDOWMENT`,regionId:t,goodId:i,amount:n.initialQuantity,sourceSeedKey:`${e.key}.deposit.${n.resourceId}`};c=r(c,a)}}),[t,n]})),f=new Map(s(e.transportLinks??[],e=>e.key).flatMap(e=>ul(e,o,i.trade.defaultTransitTicksPerLink??1).map(e=>[e.linkId,e]))),p=dl(f),m=new Map;(e.states??[]).forEach(e=>{let t=o.stateIds.get(e.key),n=ol(e,o);m.set(t,n),Object.entries(e.treasury??{}).forEach(([n,i])=>{if(typeof i==`number`&&i>0){let a=o.currencyIds.get(n);if(a){let o={type:`MONEY_ENDOWMENT`,owner:{type:`STATE`,stateId:t},currencyId:a,amount:i,sourceSeedKey:`${e.key}.treasury.${n}`};c=r(c,o)}}}),Object.entries(e.publicInventory??{}).forEach(([n,i])=>{if(typeof i==`number`&&i>0){let a={type:`GOOD_ENDOWMENT`,owner:{type:`STATE`,stateId:t},goodId:n,amount:i,sourceSeedKey:`${e.key}.publicInventory.${n}`};c=r(c,a)}})}),d.forEach(e=>{let t={...e,controllerStateId:e.seed.controllerStateKey?o.stateIds.get(e.seed.controllerStateKey)??null:null};d.set(e.regionId,t)});let h=new Map;(e.clans??[]).forEach(e=>{let t=o.clanIds.get(e.key??``);h.set(t,{clanId:t,seed:e,treasury:new Map}),Object.entries(e.treasury??{}).forEach(([n,i])=>{if(typeof i==`number`&&i>0){let a=o.currencyIds.get(n);if(a){let o={type:`MONEY_ENDOWMENT`,owner:{type:`CLAN`,clanId:t},currencyId:a,amount:i,sourceSeedKey:`${e.key}.treasury.${n}`};c=r(c,o)}}})});let g=new Map;(e.cohorts??[]).forEach(e=>{let t=o.cohortIds.get(e.key??``),n=o.regionIds.get(e.regionKey),i=o.clanIds.get(e.clanKey??``);g.set(t,{cohortId:t,clanId:i,seed:e,wallet:new Map,householdInventory:new Map});let a={type:`COHORT`,cohortId:t};if(e.population>0){let t={type:`POPULATION_ENDOWMENT`,owner:a,regionId:n,amount:e.population,sourceSeedKey:`${e.key}.population`};c=r(c,t)}Object.entries(e.wallet??{}).forEach(([t,n])=>{if(typeof n==`number`&&n>0){let i=o.currencyIds.get(t);if(i){let o={type:`MONEY_ENDOWMENT`,owner:a,currencyId:i,amount:n,sourceSeedKey:`${e.key}.wallet.${t}`};c=r(c,o)}}}),Object.entries(e.householdInventory??{}).forEach(([t,i])=>{if(typeof i==`number`&&i>0){let o={type:`GOOD_ENDOWMENT`,owner:a,regionId:n,goodId:t,amount:i,sourceSeedKey:`${e.key}.householdInventory.${t}`};c=r(c,o)}})});let _=new Map((e.markets??[]).map(e=>{let n=o.marketIds.get(e.regionKey??``);return[n,ll(e,n,t)]})),v=new Map;(e.productionUnits??[]).forEach(e=>{let n=o.productionUnitIds.get(e.key??``),a=o.regionIds.get(e.regionKey);v.set(n,{productionUnitId:n,seed:e,status:e.status,wallet:new Map,inputInventory:new Map,outputInventory:new Map,investmentInventory:new Map,wageOffer:mt(e.wageOffer,i.labor),installedCapital:e.installedCapital,signals:yt(i.production),lastLifecycleReviewTick:-1});let s={type:`PRODUCTION_UNIT`,productionUnitId:n};if(Object.entries(e.wallet??{}).forEach(([t,n])=>{if(typeof n==`number`&&n>0){let i=o.currencyIds.get(t);if(i){let a={type:`MONEY_ENDOWMENT`,owner:s,currencyId:i,amount:n,sourceSeedKey:`${e.key}.wallet.${t}`};c=r(c,a)}}}),Object.entries(e.inputInventory??{}).forEach(([t,n])=>{if(typeof n==`number`&&n>0){let i={type:`GOOD_ENDOWMENT`,owner:s,regionId:a,goodId:t,amount:n,inventoryBucket:`INPUT`,sourceSeedKey:`${e.key}.inputInventory.${t}`};c=r(c,i)}}),Object.entries(e.outputInventory??{}).forEach(([t,n])=>{if(typeof n==`number`&&n>0){let i={type:`GOOD_ENDOWMENT`,owner:s,regionId:a,goodId:t,amount:n,inventoryBucket:`OUTPUT`,sourceSeedKey:`${e.key}.outputInventory.${t}`};c=r(c,i)}}),Object.entries(e.investmentInventory??{}).forEach(([t,n])=>{if(typeof n==`number`&&n>0){let i={type:`GOOD_ENDOWMENT`,owner:s,regionId:a,goodId:t,amount:n,inventoryBucket:`INVESTMENT`,sourceSeedKey:`${e.key}.investmentInventory.${t}`};c=r(c,i)}}),e.installedCapital>0){let n=hc(t,e.recipeId);if(n.length>0)n.forEach(([t,n])=>{let i={type:`CAPITAL_ENDOWMENT`,owner:s,regionId:a,goodId:t,amount:e.installedCapital*n,sourceSeedKey:`${e.key}.installedCapital.${t}`};c=r(c,i)});else{let t={type:`CAPITAL_ENDOWMENT`,owner:s,regionId:a,amount:e.installedCapital,sourceSeedKey:`${e.key}.installedCapital`};c=r(c,t)}}});let y=gc(t),b=Object.freeze(i);ml(d,m,l,u,h,g,v,_,f),Fc(c,{clans:h,cohorts:g,productionUnits:v,states:m}),v.forEach(e=>xt(e));let x=kc({configVersion:i.configVersion,scenarioId:e.id,seed:a,definitionRegistry:y,simulationConfig:b,lastProductionExecutionTransitionTick:-1,lastWageSettlementTransitionTick:-1,lastHouseholdConsumptionTransitionTick:-1,lastCapitalFormationTransitionTick:-1,pendingTransitions:Pr(),worldGenesisLedger:c,regions:d,states:m,currencies:l,monetaryAuthorities:u,clans:h,cohorts:g,productionUnits:v,markets:_,transportLinks:f,shipments:new Map},c,b);if(!x.success)throw Error(`Genesis reconciliation failed: ${x.errorMessage}\\nCategory: ${x.details?.category}, Key: ${x.details?.key}, Expected: ${x.details?.expected}, Actual: ${x.details?.actual}, Residual: ${x.details?.residual}`);let S={configVersion:i.configVersion,scenarioId:e.id,seed:a,definitionRegistry:y,simulationConfig:b,worldGenesisLedger:c,regions:d,states:m,currencies:l,monetaryAuthorities:u,clans:h,cohorts:g,productionUnits:v,markets:_,transportLinks:f,shipments:new Map,outgoingTransportLinkIdsByRegion:p,lastProductionExecutionTransitionTick:-1,lastWageSettlementTransitionTick:-1,lastHouseholdConsumptionTransitionTick:-1,lastCapitalFormationTransitionTick:-1,pendingTransitions:Pr()};return ei(S),Object.freeze(S)}function il(e,t){let n=new Map;s(e.geography??[],e=>e.key).forEach(e=>{n.set(e.key,t.allocate(`Region`,e.key))});let r=new Map;s(e.states??[],e=>e.key).forEach(e=>{r.set(e.key,t.allocate(`State`,e.key))});let i=new Map;s(e.currencies??[],e=>e.key).forEach(e=>{i.set(e.key,t.allocate(`Currency`,e.key))});let a=new Map;s(e.monetaryAuthorities??[],e=>e.key).forEach(e=>{a.set(e.key,t.allocate(`MonetaryAuthority`,e.key))});let o=new Map;s(e.clans??[],e=>e.key??``).forEach((e,n)=>{o.set(e.key??``,t.allocate(`Clan`,e.key??`clan-${n}`))});let c=new Map;s(e.cohorts??[],e=>e.key??``).forEach((e,n)=>{c.set(e.key??``,t.allocate(`Cohort`,e.key??`cohort-${n}`))});let l=new Map;s(e.productionUnits??[],e=>e.key??``).forEach((e,n)=>{l.set(e.key??``,t.allocate(`ProductionUnit`,e.key??`pu-${n}`))});let u=new Map;s(e.markets??[],e=>e.regionKey??``).forEach((e,n)=>{u.set(e.regionKey??``,t.allocate(`Market`,e.regionKey??`market-${n}`))});let d=new Map;return s(e.transportLinks??[],e=>e.key).forEach(e=>{d.set(`${e.key}→0`,t.allocate(`TransportLink`,`${e.key}→0`)),e.bidirectional!==!1&&d.set(`${e.key}→1`,t.allocate(`TransportLink`,`${e.key}→1`))}),{regionIds:n,stateIds:r,currencyIds:i,authorityIds:a,clanIds:o,cohortIds:c,productionUnitIds:l,marketIds:u,transportLinkIds:d}}function al(e,t){let n=t.currencyIds.get(e.settlementCurrencyKey);if(!n)throw Error(`Region ${e.key} references missing currency ${e.settlementCurrencyKey}`);let r=new Map;for(let t of s(e.deposits??[],e=>e.resourceId)){let n=(r.get(t.resourceId)??0)+t.initialQuantity;a(n,`Region ${e.key} resource ${t.resourceId} aggregate initial quantity`),r.set(t.resourceId,n)}return{regionId:t.regionIds.get(e.key),seed:e,controllerStateId:null,settlementCurrencyId:n,resourceDeposits:r}}function ol(e,t){let n=t.currencyIds.get(e.effectiveCurrencyRegime.currencyKey);if(!n)throw Error(`State ${e.key} references missing currency ${e.effectiveCurrencyRegime.currencyKey}`);let r=e.effectiveCurrencyRegime.policyAuthorityKey;return{stateId:t.stateIds.get(e.key),seed:e,effectiveCurrencyId:n,memberAuthorityId:r?t.authorityIds.get(r)??null:null,treasury:new Map,publicInventory:new Map}}function sl(e,t){return{currencyId:t.currencyIds.get(e.key),seed:e,issuerAuthorityId:e.issuerAuthorityKey?t.authorityIds.get(e.issuerAuthorityKey)??null:null}}function cl(e,t){let n=(e.memberStateKeys??[]).map(e=>t.stateIds.get(e)).filter(e=>e!==void 0),r=new Map(s(e.fxPools??[],e=>e.key).map(e=>{let n=t.currencyIds.get(e.baseCurrencyKey),r=t.currencyIds.get(e.quoteCurrencyKey);return[e.key,{pairId:e.key,baseCurrencyId:n,quoteCurrencyId:r,cash:new Map([[n,e.cash[e.baseCurrencyKey]],[r,e.cash[e.quoteCurrencyKey]]]),spotRateQuotePerBase:e.spotRateQuotePerBase,targetBaseReserveShare:e.targetBaseReserveShare,flowPressureEma:e.flowPressureEma,transactionSpread:e.transactionSpread,minOperationalReserveBase:e.minOperationalReserveBase,minOperationalReserveQuote:e.minOperationalReserveQuote,maxRateMovePerTick:e.maxRateMovePerTick}]}));return{authorityId:t.authorityIds.get(e.key),seed:e,currencyId:t.currencyIds.get(e.currencyKey),memberStateIds:n,fxPools:r}}function ll(e,t,n){let r=new Map,i=new Map;return e.initialPriceByGood,Object.entries(e.initialPriceByGood??{}).forEach(([e,t])=>{r.set(e,t),i.set(e,{observationCount:0,expectedUseEma:0,shortageEma:0,surplusEma:0,lastEffectiveDemand:0,lastOfferedQuantity:0,lastClearedQuantity:0})}),{marketId:t,seed:e,priceByGood:r,expectationsByGood:i}}function ul(e,t,n){let r=e.transitTicks??n;if(!Number.isSafeInteger(r)||r<0)throw Error(`TransportLinkSeed \"${e.key}\": travelTicks must be a non-negative safe integer`);let i=e.feeReceiverStateKey;if(i!=null&&(typeof i!=`string`||i.trim().length===0))throw Error(`TransportLinkSeed \"${e.key}\": feeReceiverStateKey must be a nonempty State key or null`);let a=i==null?null:t.stateIds.get(i);if(i!=null&&!a)throw Error(`TransportLinkSeed \"${e.key}\": feeReceiverStateKey \"${i}\" references missing State`);let o=a===null?null:{type:`STATE`,stateId:a},s=t.regionIds.get(e.fromRegionKey),c=t.regionIds.get(e.toRegionKey);if(!s||!c)throw Error(`Transport link ${e.key} references missing regions`);let l=[{linkId:t.transportLinkIds.get(`${e.key}→0`),seed:e,fromRegionId:s,toRegionId:c,travelTicks:r,feeReceiver:o}];if(e.bidirectional!==!1){let n={linkId:t.transportLinkIds.get(`${e.key}→1`),seed:e,fromRegionId:c,toRegionId:s,travelTicks:r,feeReceiver:o};l.push(n)}return l}function dl(e){let t=new Map;for(let n of s([...e.values()],e=>e.linkId)){let e=t.get(n.fromRegionId)??[];e.push(n.linkId),t.set(n.fromRegionId,e)}let n=new Map;for(let[e,r]of s([...t.entries()],([e])=>e))n.set(e,Object.freeze([...r]));return n}function fl(e,t,n){if(!e.id||!e.version)throw Error(`Scenario must have id and version`);let r=new Set,i=(e,t)=>{(e??[]).forEach(e=>{if(e.key){if(r.has(e.key))throw Error(`Duplicate key ${e.key} in ${t}`);r.add(e.key)}})};i(e.geography,`regions`),i(e.states,`states`),i(e.currencies,`currencies`),i(e.monetaryAuthorities,`authorities`),(e.currencies??[]).forEach(e=>{if(!e.key||!e.code)throw Error(`Currency must have key and code`)}),(e.states??[]).forEach(t=>{let n=t.effectiveCurrencyRegime.currencyKey;if(!(e.currencies??[]).some(e=>e.key===n))throw Error(`State ${t.key} references missing currency ${n}`)}),(e.geography??[]).forEach(t=>{let n=t.settlementCurrencyKey;if(!(e.currencies??[]).some(e=>e.key===n))throw Error(`Region ${t.key} references missing currency ${n}`)}),zc(n.production),Bc(n.labor),Hc(n.population),ye(n.trade),Qc(e,n.labor),pl(e,t)}function pl(e,t){let n=new Set;(e.geography??[]).forEach(e=>{(e.deposits??[]).forEach(e=>{n.add(e.resourceId)})});let r=new Set;(e.productionUnits??[]).forEach(e=>{e.status===`ACTIVE`&&r.add(e.recipeId)});for(let i of Array.from(r).sort()){let r=t.recipes?.[i]?.extractionResourceId;if(r!==void 0&&!n.has(r))throw Error(`RecipeDefinition \"${i}\": extractionResourceId \"${r}\" is absent from every Region deposit in scenario \"${e.id}\", but the scenario starts at least one ACTIVE ProductionUnit on that recipe`)}}function ml(e,t,n,r,i,a,o,s,c){s.forEach((e,t)=>{if(e.marketId!==t)throw Error(`Market invariant violation: registry key ${t} does not match market.marketId ${e.marketId}`)}),e.forEach(e=>{if(e.controllerStateId&&!t.has(e.controllerStateId))throw Error(`Region ${e.regionId} references non-existent state`)}),t.forEach(e=>{if(!n.has(e.effectiveCurrencyId))throw Error(`State ${e.stateId} references non-existent currency`)})}var hl=e=>.1+.26*(e-78)/67;function gl({towns:e,roads:t}){let n={};for(let t of e)n[t.id]={state:t.frontier?`wild`:`active`,founded:0,distress:0,mobility:0,lastWorks:t.frontier?0:hl(t.population),draining:!1};return{sites:n,roads:t.map(({from:e,to:t,distance:r})=>({factor:n[e].state===`active`&&n[t].state===`active`?Math.max(.4,.8-r/2200):0,work:0}))}}function _l(e,t,n){let r=new Map(e),i=new Map(t);for(let[a,o]of e){let e=o*n;r.set(a,o-e),i.set(a,(t.get(a)??0)+e)}return[r,i]}var vl=e=>Math.min(e.coverage.stone,e.coverage.tools),yl=e=>({state:e.state,founded:e.founded,population:0,cash:0,netMigration:0,prosperity:0,works:0,stage:0,growth:0,coverage:{food:0,stone:0,tools:0,cloth:0}});function bl(e,t,n,r,i){let a=Object.fromEntries(Object.entries(t.sites).map(([e,t])=>[e,{...t}])),o=t.roads.map(e=>({...e})),s=new Map(e.cohorts),c=new Map(e.regions),l=new Map(e.productionUnits),u=[],d=new Map(n.towns.map(e=>[e.id,e])),f=e=>`region:`+e,p=new Map([...e.cohorts.values()].map(e=>[e.seed.regionKey,e])),m=e=>a[e].state===`active`,h=new Map([...e.markets.values()].map(e=>[e.seed.regionKey,e.priceByGood])),g=[...e.shipments?.values()??[]].map(t=>({from:e.regions.get(t.originRegionId).seed.key,to:e.regions.get(t.destinationRegionId).seed.key,quantity:t.quantity})),_=new Set,v=e=>{let t=r[e];return t.prosperity+.4*t.works-.25*t.population/d.get(e).population};for(let{id:e}of n.towns){let t=a[e],n=r[e]??=yl(t);m(e)&&(t.distress=Math.max(0,t.distress+.78-n.prosperity+.24*(.15-n.works)),Math.abs(t.lastWorks-n.works)>=.2&&(u.push({kind:n.works>t.lastWorks?`growth`:`decline`,from:e,to:e,people:0,reason:n.works>t.lastWorks?`supply`:`upkeep`}),t.lastWorks=n.works))}function y(e,t,n,o,c){let d=r[e],m=r[t],h=n===d.population,g=m.population===0,v=m.state===`wild`,y=n/d.population,b=p.get(f(e)),x=p.get(f(t)),[S,C]=_l(b.wallet,x.wallet,y),[w,T]=_l(b.householdInventory,x.householdInventory,y);if(s.set(b.cohortId,{...b,wallet:S,householdInventory:w}),s.set(x.cohortId,{...x,wallet:C,householdInventory:T}),u.push({from:e,to:t,people:n,reason:o,...c&&{decision:c},kind:h?`abandonment`:g?v?`founding`:`return`:`migration`}),_.add(e),_.add(t),d.netMigration-=n,m.netMigration+=n,m.prosperity=(m.prosperity*m.population+d.prosperity*n)/(m.population+n),d.population-=n,m.population+=n,h&&(delete a[e].exitDecision,a[e]={...a[e],state:`ruins`,distress:0,mobility:0,lastWorks:0,draining:!1},r[e]={...yl(a[e]),netMigration:-n,growth:d.growth}),g&&(m.state=`active`,m.founded=i,a[t]={...a[t],state:`active`,founded:i}),g||h)for(let[n,r]of l){if(r.seed.regionKey!==f(e))continue;if(h){l.set(n,{...r,status:`MOTHBALLED`});continue}let i=[...l.values()].find(e=>e.seed.regionKey===f(t)&&e.seed.recipeId===r.seed.recipeId);if(!v){l.set(i.productionUnitId,{...i,status:`ACTIVE`});continue}let[a,o]=_l(r.wallet,i.wallet,y),[s,c]=_l(r.inputInventory,i.inputInventory,y),[u,d]=_l(r.outputInventory,i.outputInventory,y),p=r.installedCapital*y;l.set(n,{...r,wallet:a,inputInventory:s,outputInventory:u,installedCapital:r.installedCapital-p}),l.set(i.productionUnitId,{...i,status:`ACTIVE`,wallet:o,inputInventory:c,outputInventory:d,installedCapital:i.installedCapital+p})}}for(let{id:e}of n.towns){if(!m(e)||_.has(e))continue;let t=a[e],s=r[e],c=n.roads.flatMap((t,n)=>o[n].factor?t.from===e?[t.to]:t.to===e?[t.from]:[]:[]).filter(e=>m(e)&&!_.has(e)&&!a[e].draining).sort((e,t)=>v(t)-v(e))[0];if(!c){t.draining=!1,delete t.exitDecision;continue}let l=v(c)-v(e),u=t.distress>9&&s.works<.08&&s.population<d.get(e).population*.8;t.draining||u&&l>.08||s.population<12?(t.draining||(t.exitDecision={trigger:s.population<12?`population`:`distress`,turn:i,distress:t.distress,works:s.works,population:s.population,gap:l}),t.draining=!0,g.some(t=>t.from===f(e)||t.to===f(e))||y(e,c,s.population,`upkeep`,t.exitDecision)):(t.mobility=Math.max(0,t.mobility+l-.14),t.mobility>=3&&l>.14&&(y(e,c,Math.max(2,Math.round(.06*s.population)),s.coverage.food<.8?`supply`:`jobs`,{trigger:`prospects`,gap:l,mobility:t.mobility,fromProsperity:s.prosperity,toProsperity:r[c].prosperity}),t.mobility=0))}n.roads.forEach(({from:e,to:t,distance:n},i)=>{let s=o[i],c=r[e],l=r[t];if(!m(e)||!m(t)){if(s.factor&&=(u.push({kind:`disuse`,from:e,to:t,people:0,reason:`upkeep`}),s.work=0),m(e)===m(t)||_.has(e)||_.has(t))return;let i=m(e)?e:t,o=i===e?t:e,c=r[i],l=d.get(o);if(a[i].draining||c.population<65)return;let f=Math.max(...Object.values(l.resources)),p=c.population/d.get(i).population,h=Math.max(0,p-.7+.6*f-n/1600);if(s.work+=h*vl(c),s.work<18)return;y(i,o,Math.round(c.population*.3),f>.65?`resources`:`land`),s.factor=.4,s.work=0,u.push({kind:`road`,from:i,to:o,people:0,reason:`land`});return}let p=g.reduce((n,r)=>n+(r.from===f(e)&&r.to===f(t)||r.from===f(t)&&r.to===f(e)?r.quantity:0),0),v=(vl(c)+vl(l))/2;if(s.factor){let r=.4+.25*(c.works+l.works)+.2*Math.min(1,p/5)+.2*v-n/2400;s.factor=Math.min(1,Math.max(.4,s.factor+.045*(r-s.factor))),s.work=p>0?0:s.work+(1-v),s.work>24&&(s.factor=s.work=0,u.push({kind:`disuse`,from:e,to:t,people:0,reason:`trade`}))}else{let r=Math.max(...[...h.get(f(e))].map(([e,n])=>Math.abs(Math.log(n/h.get(f(t)).get(e)))));s.work+=v*Math.min(1,r),s.work>n/35&&(s.factor=.4,s.work=0,u.push({kind:`road`,from:e,to:t,people:0,reason:`trade`}))}});for(let[e,t]of s){let n=r[t.seed.regionKey.slice(7)];s.set(e,{...t,seed:{...t.seed,population:n.population,prosperityEma:n.prosperity}})}for(let[e,t]of c){let n=r[t.seed.key.slice(7)];c.set(e,{...t,seed:{...t.seed,settlementLevel:n.works}})}return{world:{...e,cohorts:s,regions:c,productionUnits:l,frontier:{sites:a,roads:o}},events:u}}var xl=`currency:crown`,Sl=`state:valley`,Cl=`authority:valley`,wl=`clan:valley`,Tl=e=>`region:`+e,El=e=>`good:`+e,Dl=e=>e.slice(7),Ol=e=>`resource:`+e,kl={food:{batch:38,workers:10,price:5,need:`ESSENTIAL_FOOD`},grain:{batch:32,workers:11,price:2,need:null},wood:{batch:12,workers:5,price:3,need:null},stone:{batch:12,workers:7,price:5,need:`COMFORT`},iron:{batch:8,workers:6,price:10,need:null},copper:{batch:4,workers:4,price:9,need:null},tools:{batch:10,workers:6,price:20,need:`SERVICES`},cloth:{batch:10,workers:9,price:9,need:`BASIC_GOODS`}},Al=(e,t=1)=>Object.fromEntries(Object.entries(ge[e]).map(([e,n])=>[El(e),n*t]));function jl(e,t){return{id:kl[e].need,perCapitaTarget:e===`tools`?.08:kl[e].batch/100,priority:t,priceSensitivity:1,inventoryCarryoverTicks:1,substitutionGoods:[{goodId:El(e),basePreference:1,qualityFactor:1}]}}var Ml={id:`living-world`,version:`1`,goods:Object.fromEntries(me.map(e=>[El(e),{id:El(e),name:e,unitLabel:`units`,cargoWeightPerUnit:1,spoilageRatePerTick:e===`food`?.04:0,consumerNeedCategory:kl[e].need,referencePrice:kl[e].price/100,tradable:!0}])),recipes:Object.fromEntries(me.map(e=>[`recipe:`+e,{id:`recipe:`+e,outputGoodId:El(e),outputPerBatch:kl[e].batch,laborCategory:`GENERAL`,laborPerBatch:kl[e].workers*.75,batchesPerCapitalUnit:1,inputsPerBatch:Al(e),investmentGoodsPerCapitalUnit:{},minimumStartupCapital:0,baseThroughputFactor:1,infrastructureCategory:e,depreciationRatePerTick:0,...he.some(t=>t===e)?{extractionResourceId:Ol(e),extractedResourcePerBatch:kl[e].batch}:{}}])),needCategories:{ESSENTIAL_FOOD:jl(`food`,4),BASIC_GOODS:jl(`cloth`,3),SERVICES:jl(`tools`,2),COMFORT:jl(`stone`,1)},eventDefinitions:{},metricDefinitions:{}};function Nl(e,t,n){return te({seed:e,tick:t,phase:`valley`,key:n})}function Pl(e,t){let n=e.resources;return t===`food`?.35+.35*n.grain:t===`cloth`?.2+.55*n.grain+.1*n.wood:t===`tools`?.2+.35*n.iron+.25*n.copper+.1*n.wood:n[t]}function Fl(e){let{seed:t,towns:n,roads:r}=e,i=e=>Nl(t,0,e)*2-1,a={id:`world`,name:`Tradecraft`,description:`Regional markets`,version:`1`,definitionPackId:Ml.id,states:[{key:Sl,name:`Valley`,treasury:{},publicInventory:{},policy:{m4ProductionPlanning:{minimumWageFloorByRegionKey:{},mandatoryKnownCashByProductionUnitKey:{}}},effectiveCurrencyRegime:{currencyKey:xl,policyAuthorityKey:Cl,regimeType:`INDEPENDENT_FLOAT`}}],currencies:[{key:xl,code:`CRN`,issuerAuthorityKey:Cl}],monetaryAuthorities:[{key:Cl,currencyKey:xl,memberStateKeys:[Sl],wallet:{},fxPools:[]}],clans:[{key:wl,name:`Valley`,treasury:{},preferences:{}}],geography:n.map(e=>({key:Tl(e.id),name:e.name.en,controllerStateKey:Sl,settlementCurrencyKey:xl,settlementLevel:e.frontier?0:hl(e.population),infrastructure:Object.fromEntries(me.map(e=>[e,1])),climateHabitabilityInputs:{fertility:e.resources.grain,forest:e.resources.wood},deposits:he.map(t=>({resourceId:Ol(t),initiallyKnown:!0,initialQuantity:Math.round(kl[t].batch*(32e3+14e4*e.resources[t]))}))})),markets:n.map(e=>({regionKey:Tl(e.id),initialPriceByGood:Object.fromEntries(me.map(t=>[El(t),kl[t].price/100*(1.3-.6*Pl(e,t)+.13*i(`price:`+e.id+t))]))})),transportLinks:r.map((e,t)=>({key:`link:`+t,fromRegionKey:Tl(e.from),toRegionKey:Tl(e.to),bidirectional:!0,distance:e.distance,baseCapacity:32,condition:1,baseTransportCost:0,transitTicks:1,routinePhysicalLossRate:0,feeReceiverStateKey:Sl})),cohorts:n.map(e=>({key:`cohort:`+e.id,regionKey:Tl(e.id),clanKey:wl,ageBand:`WORKING`,stratum:`WORKING_MIDDLE`,laborCategory:`GENERAL`,population:e.frontier?0:e.population,wallet:{[xl]:e.frontier?0:e.population*2e3/100},householdInventory:{},healthIndex:1,prosperityEma:.85,essentialSatisfactionEma:1,realIncomePerCapitaEma:10,employmentRateEma:1,migrationPressureEma:0,mobilityAccumulator:0,wageSignal:10})),productionUnits:n.flatMap(e=>me.map(t=>({key:`unit:`+e.id+`-`+t,regionKey:Tl(e.id),recipeId:`recipe:`+t,owner:{type:`CLAN`,key:wl},status:e.frontier?`MOTHBALLED`:`ACTIVE`,wallet:{[xl]:e.frontier?0:3e4},wageOffer:15/100,inputInventory:e.frontier?{}:Al(t,e.population/100),outputInventory:{},installedCapital:e.frontier?0:e.population/100*(1.45+.72*Pl(e,t)+.06*i(`capital:`+e.id+t)),condition:1})))},o=xe();return{...rl(a,Ml,{...o,population:{...o.population,minHouseholdCashPerCapita:0,liquidityFloorShare:0},production:{...o.production,maxInputCriticality:1,inputCoverageTicks:.85}},t),frontier:gl(e)}}function Il(e,t,n){let r=e.simulationConfig.markets,i=new Map([...e.markets.values()].map(e=>[Dl(e.seed.regionKey),e.priceByGood])),a=new Map;t.roads.forEach(({from:e,to:t},r)=>{a.set(e+`/`+t,n[r]),a.set(t+`/`+e,n[r])});let o=new Map([...e.transportLinks].map(([t,n])=>{let r=t=>Dl(e.regions.get(t).seed.key);return[t,r(n.fromRegionId)+`/`+r(n.toRegionId)]})),s=new Map;for(let e of me){let r=El(e),a=t.roads.map(({from:e,to:t},a)=>{let o=i.get(t).get(r)/i.get(e).get(r);return{from:o>1?e:t,to:o>1?t:e,score:Math.abs(Math.log(o))*n[a],factor:n[a]}}).filter(e=>e.factor>0).sort((e,t)=>t.score-e.score),o=new Set,c=new Set;for(let t of a){if(o.has(t.from)||c.has(t.to))continue;o.add(t.from),c.add(t.to);let n=Math.max(1,Math.round(Math.min(4,kl[e].batch*.22)*t.factor));s.set(t.from+`/`+t.to+r,n)}}return{procurement:{taxPolicy:{getConsumptionTaxRate:()=>0,getCollectionEfficiency:()=>1},wageTaxPolicy:{assessWageIncomeTax:()=>0,getCollectionEfficiency:()=>1},priceConfig:{shortageSignalWeight:r.shortageSignalWeight,inventorySignalWeight:r.inventorySignalWeight,basePriceAdjustmentSpeed:r.basePriceAdjustmentSpeed,maxAbsoluteLogPriceMovePerTick:r.maxAbsoluteLogPriceMovePerTick,targetInventoryCoverageTicks:r.targetInventoryCoverageTicks,minimumPrice:.5/100,maximumPrice:60/100}},scorePolicy:{tradeProfitWeight:1,shortageWeight:0,minimumTradeScore:.12,maximumShortagePremiumShare:0},transportFeeCostPolicy:{minimumConditionForCost:.01,maximumConditionCostMultiplier:10},infrastructureFactors:new Map([...o].map(([e,t])=>[e,a.get(t)])),phase1TradeLawProvider:e=>s.get(o.get(e.linkId)+e.goodId),phase1TariffLawProvider:()=>0,planHouseholdNeedsInPhase2:!0,settleLaborAndProductionInPhase5:!0,settleMainMarketInPhase8:!0,realizeHouseholdConsumptionInPhase9:!0}}function Ll(e,t){let n=new Map(e.regions);for(let[r,i]of n){let a=[...e.markets.values()].find(e=>e.seed.regionKey===i.seed.key).priceByGood,o=Object.fromEntries(me.map((n,r)=>{let o=Math.sin(2*Math.PI*(t/48+r/8)),s=Nl(e.seed,Math.floor(t/4),i.seed.key+n)-.5,c=a.get(El(n))*100/kl[n].price,l=.63+.16*o+.2*s+.6*Math.log(c)+.13*i.seed.settlementLevel;return[n,Math.max(.25,Math.min(1,Math.round(l*1e8)/1e8))]}));n.set(r,{...i,seed:{...i.seed,infrastructure:o}})}return{...e,regions:n}}function Rl(e,t,n,r,i,a){let{food:o,cloth:s,stone:c,tools:l}=i,u=Math.min(c,l),d=o*.52+s*.24+u*.24,f=r*.88+d*.12,p=.6+.34*n,m=Math.max(0,Math.min(1,n+(u-p)*.035)),h=e.population*(.79+m*.68)*(1+1.1*(f-.87)),g=Math.max(1,Math.round(t*.025)),_=a%12?0:Math.max(-g,Math.min(g,Math.round((h-t)*.15)));return{population:t+_,growth:_,works:m,prosperity:f,stage:Math.min(4,Math.floor(m*5)),coverage:i}}function zl(e,t,n){let r=Ll(e,t),i=mc(r,t,(e,t)=>t.phase===1?{...t,effectiveJurisdictionByRegion:new Map([...e.regions].map(([e,t])=>[e,t.controllerStateId]))}:t,(e,t)=>t,Il(r,n,e.frontier.roads.map((t,r)=>{let{from:i,to:a}=n.roads[r];return e.frontier.sites[i].draining||e.frontier.sites[a].draining?0:t.factor})));if(i.reconciliationErrors!==null)throw Error(JSON.stringify(i.reconciliationErrors));let{world:a,context:o}=i,s={};for(let r of o.householdConsumptionExecutions){let i=a.cohorts.get(r.cohortId),o=[...a.regions.values()].find(e=>e.seed.key===i.seed.regionKey),c=Dl(o.seed.key),l=n.towns.find(e=>e.id===c),u=e=>r.categories.find(t=>t.categoryId===kl[e].need).coverage;s[c]={...Rl(l,i.seed.population,o.seed.settlementLevel,i.seed.prosperityEma,{food:u(`food`),cloth:u(`cloth`),stone:u(`stone`),tools:u(`tools`)},t),state:`active`,founded:e.frontier.sites[c].founded,netMigration:0,cash:0}}let c=bl(a,e.frontier,n,s,t);for(let e of c.world.cohorts.values()){let t=s[Dl(e.seed.regionKey)];t.cash=t.population?[...e.wallet.values()].reduce((e,t)=>e+t,0)*100/t.population:0}return{...c,context:o,settlements:s,roadCapacity:c.world.frontier.roads.map(e=>e.factor*32)}}function Bl({world:e,context:t,settlements:n,roadCapacity:r,events:i}){let a={};for(let n of e.markets.values()){let e=Dl(n.seed.regionKey);a[e]=Object.fromEntries(me.map(e=>{let r=El(e),i=t.marketClearingAggregates.get(I(n.marketId,r));return[e,{price:n.priceByGood.get(r)*100,supply:i?.offeredQuantity??0,demand:i?.effectiveDemandQuantity??0,traded:i?.clearedQuantity??0,produced:0,stock:0,used:0,imported:0,exported:0}]}))}for(let n of t.productionExecutions){let t=e.productionUnits.get(n.unitId),r=a[Dl(t.seed.regionKey)],i=me.find(e=>El(e)===n.outputGoodId);r[i].produced+=n.outputProducedQuantity;for(let e of me){let i=El(e);r[e].stock+=(t.outputInventory.get(i)??0)+(t.inputInventory.get(i)??0),r[e].used+=n.inputConsumedByGood[i]??0}}for(let n of t.householdConsumptionExecutions){let t=a[Dl(e.cohorts.get(n.cohortId).seed.regionKey)];for(let e of me)t[e].used+=n.consumedByGood[El(e)]??0}for(let t of e.cohorts.values()){let e=a[Dl(t.seed.regionKey)];for(let n of me)e[n].stock+=t.householdInventory.get(El(n))??0}let o=[];for(let t of e.shipments?.values()??[]){let n=me.find(e=>El(e)===t.goodId),r=Dl(e.regions.get(t.originRegionId).seed.key),i=Dl(e.regions.get(t.destinationRegionId).seed.key);a[r][n].exported+=t.quantity,a[i][n].imported+=t.quantity,o.push({from:r,to:i,good:n,quantity:t.quantity})}return{turn:t.tick,markets:a,settlements:n,cargo:o,roadCapacity:r,events:i}}function Vl(e,t=pe(e)){let n=Fl(t),r=0;return()=>{let e=zl(n,r+1,t);return n=e.world,r+=1,Bl(e)}}var Hl;self.onmessage=({data:e})=>{e!==null&&(Hl=Vl(e)),self.postMessage(Hl())}})();"], { type: "text/javascript" }));
	var frames = [];
	var firstFounding = /* @__PURE__ */ new Map();
	var query = new URLSearchParams(location.search);
	var requestedSeed = parseSeed(query.get("seed") ?? "");
	var requestedTurn = parseSeed(query.get("turn") ?? "");
	var requestedTown = query.get("town") ?? "";
	var bookmark = requestedSeed !== void 0 && /^c\d{1,2}$/.test(requestedTown) && requestedTurn && requestedTurn <= 1200 ? requestedTurn : 0;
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
		byId("links").innerHTML = `<button id="seed" title="${t("Change seed", "Изменить сид")}">${icon("dice")}
    <span>${t("Seed", "Сид")}</span><b id="seed-value">${seed}</b>${icon("down")}</button>
    <a href="./research.html" aria-label="${t("Research", "Исследования")}"><span>${t("Research", "Исследования")}</span> ${icon("external")}</a>
    <button id="info" aria-label="${t("About the simulation", "О симуляции")}">${icon("info")}</button>
    <div class="langs"><button id="lang-en" lang="en" aria-label="English" aria-pressed="${!ru}">EN</button>
    <button id="lang-ru" lang="ru" aria-label="Русский" aria-pressed="${ru}">RU</button></div>`;
		byId("atlas").setAttribute("aria-label", t("Trade map", "Карта торговли"));
		byId("zoom").innerHTML = control("plus", t("Zoom in", "Приблизить"), "zoom-in") + control("minus", t("Zoom out", "Отдалить"), "zoom-out") + control("center", t("Fit map", "Вся карта"));
		byId("layers").innerHTML = icon("layers") + `<select id="layer" aria-label="${t("Map layer", "Слой карты")}">${Object.entries(layers()).map(([k, v]) => `<option value="${k}" ${k === layer ? "selected" : ""}>${v}</option>`).join("")}</select>` + icon("down");
		byId("detail").innerHTML = `<button id="market-view">${t("Market", "Рынок")}</button>
    <button id="development-view">${t("Development", "Развитие")}</button>
    <button id="city-book" aria-haspopup="dialog">${t("City record", "О городе")} ${icon("external")}</button>`;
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
		const stamp = [
			seed,
			city,
			s.state,
			s.stage,
			camp
		].join("/");
		if (portrait.dataset.stamp !== stamp) {
			portrait.dataset.stamp = stamp;
			portrait.innerHTML = skyline(town, s, seed, camp) + heraldry(town, seed);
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
		const key = {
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
				return showTown();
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
		current.postMessage(seed);
		drawWorld(geo);
		setPlayback(true);
	}
	function seekTo(position) {
		index = Math.max(0, Math.min(frames.length - 1, position));
		setPlayback(false);
	}
	function showTown() {
		if (!frames.length) return;
		openDossier(dialog, frames.slice(0, index + 1), geo.towns.find((town) => town.id === city), seed, firstFounding.get(city) ?? 0, names(), commodities(), ru);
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
       <p>Переключайте слои карты и выбирайте цены в таблице. Нажмите на график, чтобы изучить любой из последних 180 ходов. Линии в таблице показывают до 30 ходов.</p>`) + `<a href="./research.html">${t("Research runs", "Исследовательские прогоны")}</a>`;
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
			development = layer !== "prices" && layer !== "trade";
			dialog.close();
			seekTo(Number(data.jump) - frames[0].turn);
			byId("atlas").scrollIntoView({ block: "nearest" });
			return;
		}
		switch (button.id) {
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
		if (data.city) city = data.city;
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
