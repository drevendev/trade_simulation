// Built by npm run build:game. Source in src/game/.
(function() {
	// src/simulation/marketPricing.ts
	/**
	* Calculate market pressure from excess demand/supply and inventory gap.
	* Returns pressure value clamped to [-1, 1].
	*/
	function calculateMarketPressure(excessRatio, inventoryGapRatio, shortageSignalWeight, inventorySignalWeight) {
		return shortageSignalWeight * excessRatio + inventorySignalWeight * inventoryGapRatio;
	}
	/**
	* Calculate log-space price change bounded by maximum move per tick.
	* Returns the log change clamped to [-maxLogPriceStep, +maxLogPriceStep].
	*/
	function calculateLogPriceChange(pressure, basePriceAdjustmentSpeed, maxAbsoluteLogPriceMovePerTick) {
		const logChange = basePriceAdjustmentSpeed * pressure;
		return Math.max(-maxAbsoluteLogPriceMovePerTick, Math.min(maxAbsoluteLogPriceMovePerTick, logChange));
	}
	/**
	* Apply log-space change to price and enforce price bounds.
	* Returns new price clamped to [minPrice, maxPrice].
	*/
	function applyLogPriceChange(oldPrice, logChange, minPrice, maxPrice) {
		const newPrice = oldPrice * Math.exp(logChange);
		return Math.max(minPrice, Math.min(maxPrice, newPrice));
	}
	/**
	* Phase-6 price formation: bounded log-space repricing using demand/supply pressure and inventory gaps.
	*
	* For active market m and good g:
	* - If effectiveDemand ≈ 0 and sellable ≈ 0, price unchanged
	* - Otherwise, calculate pressure = wExcess × excess + wInventory × inventoryGap
	* - Apply bounded log-space adjustment: price_new = price_old × exp(logChange)
	* - Enforce price floor/ceiling bounds
	*
	* Returns updated price, or original price if no change needed.
	*/
	function repriceGoodInPhase6(currentPrice, effectiveDemand, sellableSupply, marketFacingStock, currentExpectation, quantityEpsilon, config) {
		const D = effectiveDemand;
		const S = sellableSupply;
		const V = Math.max(D + S, quantityEpsilon);
		if (D <= quantityEpsilon && S <= quantityEpsilon) return currentPrice;
		const excessRatio = Math.max(-1, Math.min(1, (D - S) / V));
		const inventoryCoverage = marketFacingStock / (currentExpectation.observationCount === 0 ? Math.max(D, quantityEpsilon) : Math.max(currentExpectation.expectedUseEma, quantityEpsilon));
		const targetCoverage = config.targetInventoryCoverageTicks;
		return applyLogPriceChange(currentPrice, calculateLogPriceChange(calculateMarketPressure(excessRatio, Math.max(-1, Math.min(1, (targetCoverage - inventoryCoverage) / Math.max(targetCoverage, quantityEpsilon))), config.shortageSignalWeight, config.inventorySignalWeight), config.basePriceAdjustmentSpeed, config.maxAbsoluteLogPriceMovePerTick), config.minimumPrice, config.maximumPrice);
	}
	// src/simulation/phase6MarketPriceFormation.ts
	var ZERO_EXPECTATION = {
		observationCount: 0,
		expectedUseEma: 0,
		shortageEma: 0,
		surplusEma: 0,
		lastEffectiveDemand: 0,
		lastOfferedQuantity: 0,
		lastClearedQuantity: 0
	};
	// src/game/economy.ts
	var cities = [
		"capital",
		"forest",
		"forge",
		"farm"
	];
	var goods = [
		"grain",
		"wood",
		"tools"
	];
	var goal = 2e3;
	var wagonLimit = 50;
	var profile = {
		capital: {
			grain: [13, 31],
			wood: [16, 27],
			tools: [23, 17]
		},
		forest: {
			grain: [12, 18],
			wood: [12, 24],
			tools: [23, 14]
		},
		forge: {
			grain: [13, 22],
			wood: [16, 24],
			tools: [18, 18]
		},
		farm: {
			grain: [9, 29],
			wood: [15, 18],
			tools: [22, 16]
		}
	};
	function eachMarket(value) {
		return Object.fromEntries(cities.map((city) => [city, Object.fromEntries(goods.map((good) => [good, value(city, good)]))]));
	}
	function newGame() {
		let game = {
			day: -9,
			cash: 1e3,
			markets: eachMarket((city, good) => {
				const [price, demand] = profile[city][good];
				return {
					price,
					demand,
					stock: 2 * demand,
					history: [price]
				};
			}),
			trips: []
		};
		while (game.day < 1) game = advance(game);
		return game;
	}
	var daysToCapital = {
		capital: 0,
		forest: 1,
		forge: 2,
		farm: 1
	};
	function duration(from, to) {
		return from === to ? 0 : daysToCapital[from] + daysToCapital[to];
	}
	function quote(game, from, to, good, qty) {
		const days = duration(from, to);
		const source = game.markets[from][good];
		const rate = 1 + days;
		const affordable = Math.floor(game.cash / (source.price + rate));
		const max = Math.min(wagonLimit, source.stock, affordable);
		const valid = Number.isInteger(qty) && qty > 0 && qty <= wagonLimit;
		const freight = valid ? rate * qty : 0;
		const cost = valid ? source.price * qty + freight : 0;
		const estimate = valid ? game.markets[to][good].price * qty : 0;
		let reason = null;
		if (from === to) reason = "same";
		else if (game.day + days > 30) reason = "late";
		else if (game.trips.filter((t) => t.revenue === null).length >= 3) reason = "full";
		else if (!valid) reason = "quantity";
		else if (qty > source.stock) reason = "stock";
		else if (qty > affordable) reason = "funds";
		return {
			cost,
			freight,
			estimate,
			days,
			max,
			reason
		};
	}
	function dispatch(game, from, to, good, qty) {
		const { cost, estimate, days, reason } = quote(game, from, to, good, qty);
		if (reason) return game;
		const source = game.markets[from];
		const market = {
			...source[good],
			stock: source[good].stock - qty
		};
		const trip = {
			from,
			to,
			good,
			qty,
			depart: game.day,
			arrival: game.day + days,
			cost,
			estimate,
			revenue: null
		};
		return {
			...game,
			cash: game.cash - cost,
			markets: {
				...game.markets,
				[from]: {
					...source,
					[good]: market
				}
			},
			trips: [...game.trips, trip]
		};
	}
	var cycle = [
		0,
		10,
		18,
		8,
		-8,
		-16,
		-12,
		-4,
		8,
		14,
		-10,
		-12
	];
	function nextMarket(market, city, good, day, imports) {
		const [unitCost, dailyUse] = profile[city][good];
		const phase = day + cycle.length + 3 * cities.indexOf(city) + 2 * goods.indexOf(good);
		const variation = (offset) => cycle[(phase + offset) % cycle.length] / 100;
		const demand = Math.round(dailyUse * (1 + variation(0)));
		const supply = Math.max(0, Math.round(dailyUse * (1 + 1.35 * (market.price / unitCost - 1) + variation(4)))) + imports;
		const stock = Math.max(0, market.stock + supply - demand);
		const price = Math.round(repriceGoodInPhase6(market.price, demand, supply, stock, ZERO_EXPECTATION, 1e-9, {
			shortageSignalWeight: .4,
			inventorySignalWeight: .6,
			basePriceAdjustmentSpeed: .27,
			maxAbsoluteLogPriceMovePerTick: .24,
			targetInventoryCoverageTicks: 2,
			minimumPrice: unitCost * .55,
			maximumPrice: unitCost * 1.6
		}));
		return {
			price,
			stock,
			demand,
			history: [...market.history, price]
		};
	}
	function advance(game) {
		if (game.day >= 30) return game;
		const day = game.day + 1;
		const imports = eachMarket(() => 0);
		for (const trip of game.trips) if (trip.arrival === day && trip.revenue === null) imports[trip.to][trip.good] += trip.qty;
		const markets = eachMarket((city, good) => nextMarket(game.markets[city][good], city, good, day, imports[city][good]));
		let cash = game.cash;
		const trips = game.trips.map((trip) => {
			if (trip.arrival !== day || trip.revenue !== null) return trip;
			const revenue = trip.qty * markets[trip.to][trip.good].price;
			cash += revenue;
			return {
				...trip,
				revenue
			};
		});
		return {
			day,
			cash,
			markets,
			trips
		};
	}
	// src/game/platform/tutorial.ts
	function validateTutorialSteps(steps) {
		if (steps.length === 0 || steps.length > 1e3 || new Set(steps.map((step) => step.id)).size !== steps.length || steps.some((step) => step.id.length === 0)) throw new Error("Tutorial needs 1–1000 steps with nonempty unique stable IDs.");
	}
	function startTutorial(steps) {
		validateTutorialSteps(steps);
		return {
			status: "active",
			stepId: steps[0]?.id ?? null,
			completedIds: []
		};
	}
	function position$1(steps, progress) {
		validateTutorialSteps(steps);
		if (new Set(progress.completedIds).size !== progress.completedIds.length) throw new Error("Duplicate completed tutorial IDs.");
		const index = steps.findIndex((step) => step.id === progress.stepId);
		if (progress.status === "active" && index < 0) throw new Error("Unknown saved tutorial step; provide an explicit game migration.");
		return index;
	}
	/** Durable completed IDs do not regress if a resource is later spent. Predicates must use authoritative game evidence. */
	function advanceTutorial(steps, progress, state) {
		let index = position$1(steps, progress);
		if (progress.status !== "active") return progress;
		const completed = new Set(progress.completedIds);
		while (index < steps.length) {
			const step = steps[index];
			if (!step) throw new Error("Missing tutorial step.");
			if (!completed.has(step.id) && (step.kind === "explanation" || !step.complete(state))) break;
			completed.add(step.id);
			index += 1;
		}
		const next = steps[index];
		if (next?.id === progress.stepId && completed.size === progress.completedIds.length) return progress;
		return {
			status: next ? "active" : "completed",
			stepId: next?.id ?? null,
			completedIds: [...completed]
		};
	}
	// src/game/save.ts
	var version = 1;
	function encode(game) {
		const orders = game.trips.map(({ depart, from, to, good, qty }) => [
			depart,
			from,
			to,
			good,
			qty
		]);
		return JSON.stringify({
			version,
			day: game.day,
			orders
		});
	}
	function decode(value) {
		const save = JSON.parse(value);
		if (!save || typeof save !== "object" || Object.keys(save).length !== 3 || !("version" in save) || save.version !== version || !("day" in save) || typeof save.day !== "number" || !Number.isInteger(save.day) || save.day < 1 || save.day > 30 || !("orders" in save) || !Array.isArray(save.orders) || save.orders.length > 3 * save.day) throw new Error("Invalid game save");
		let game = newGame();
		for (const order of save.orders) {
			if (!Array.isArray(order) || order.length !== 5) throw new Error("Invalid order");
			const [depart, from, to, good, qty] = order;
			if (!Number.isInteger(depart) || depart < game.day || depart > save.day || !cities.includes(from) || !cities.includes(to) || !goods.includes(good)) throw new Error("Invalid order");
			while (game.day < depart) game = advance(game);
			const next = dispatch(game, from, to, good, qty);
			if (next === game) throw new Error("Impossible order");
			game = next;
		}
		while (game.day < save.day) game = advance(game);
		return game;
	}
	// src/game/art.ts
	var drawings = {
		crown: "<path d=\"M4 16 2 6l6 5 4-8 4 8 6-5-2 10H4Zm1 4h14\"/>",
		pine: "<path d=\"m12 2-6 8h3l-5 7h16l-5-7h3zM12 17v5\"/>",
		forge: "<path d=\"M3 9h6V6h12v5c-7 0-9 5-4 8H8c2-3 3-6 0-6S4 12 3 9Z\"/>",
		grain: "<path d=\"M12 22v-9M12 3q-4 5 0 8 4-3 0-8ZM4 7q0 7 8 8-1-6-8-8Zm16 0q0 7-8 8 1-6 8-8ZM4 14q0 6 8 6-2-5-8-6Zm16 0q0 6-8 6 2-5 8-6Z\"/>",
		calendar: "<rect x=\"3\" y=\"5\" width=\"18\" height=\"16\" rx=\"2\"/><path d=\"M7 3v4m10-4v4M3 10h18M8 14h2m4 0h2m-8 3h2\"/>",
		play: "<path d=\"M6 3.8v16.4L20 12z\" fill=\"currentColor\"/>",
		pause: "<path d=\"M7 5v14m10-14v14\" stroke-width=\"4\"/>",
		step: "<path d=\"M4 5v14l11-7z\" fill=\"currentColor\"/><path d=\"M20 5v14\" stroke-width=\"2.6\"/>",
		help: "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M9 9a3 3 0 1 1 4 2.8c-1 .4-1 1-1 2.2m0 3h.01\"/>",
		reset: "<path d=\"M4 11a8 8 0 1 0 2-4l-2 3m0-6v6h6\"/>",
		plus: "<path d=\"M4 12h16M12 4v16\"/>",
		minus: "<path d=\"M4 12h16\"/>",
		focus: "<path d=\"M3 9V4h5m8 0h5v5M3 15v5h5m13-5v5h-5\"/><circle cx=\"12\" cy=\"12\" r=\"3\"/>",
		wagon: "<path d=\"M2 5h14l3 9H5L2 5ZM5 14v2h14l3-6M9 5l1 9m2-9 2 9\"/><circle cx=\"7\" cy=\"19\" r=\"2\"/><circle cx=\"17\" cy=\"19\" r=\"2\"/>",
		flag: "<path d=\"M5 22V3q4-2 8 0t7 0v10q-4 2-8 0t-7 0\"/>",
		market: "<path d=\"M3 9h18l-3-6H6L3 9Zm0 0q2 6 6 1 3 5 6 0 3 5 6-1M5 12v9h14v-9M9 21v-6h6v6\"/>",
		book: "<path d=\"M12 6Q8 3 2 4v15q6-1 10 2 4-3 10-2V4q-6-1-10 2v15\"/>",
		arrow: "<path d=\"M3 12h17m-6-6 6 6-6 6\"/>",
		route: "<circle cx=\"5\" cy=\"18\" r=\"3\"/><circle cx=\"19\" cy=\"6\" r=\"3\"/><path d=\"M8 18h10a3 3 0 0 0 0-6H6a3 3 0 0 1 0-6h10\"/>",
		close: "<path d=\"m5 5 14 14m0-14L5 19\"/>",
		chart: "<path d=\"M3 4v16h18M6 15l4-5 4 3 7-8\"/>",
		clock: "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 7v5l4 2\"/>",
		check: "<path d=\"m4 12 5 5L20 6\" stroke-width=\"2.6\"/>",
		target: "<circle cx=\"12\" cy=\"12\" r=\"9\"/><circle cx=\"12\" cy=\"12\" r=\"5\"/><path d=\"M12 12 22 2m-4 0v4h4\"/>",
		logo: "<path d=\"M3 6 12 2l9 4v7q0 5-9 9-9-4-9-9zM8 17h8m-4-1V5M5 9l7-2 7 2M7 9l-2 4h4L7 9Zm10 0-2 4h4l-2-4Z\" stroke-width=\"1.25\"/>"
	};
	function icon(name) {
		return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${drawings[name]}</svg>`;
	}
	var crest = {
		capital: "crown",
		forge: "forge",
		forest: "pine",
		farm: "grain"
	};
	var cargo = (good) => `<span aria-hidden="true" class="cargo ${good}"></span>`;
	var coin = "<img alt=\"\" class=\"coin\" src=\"./play/coin.webp\">";
	function trend(history) {
		const prices = history.slice(-11);
		const delta = prices.at(-1) - prices.at(-2);
		const min = Math.min(...prices);
		const range = Math.max(1, Math.max(...prices) - min);
		const points = prices.map((price, i) => `${i * 8},${21 - (price - min) * 18 / range}`).join(" ");
		return `<span class="trend ${delta > 0 ? "up" : delta < 0 ? "down" : ""}">
    <svg viewBox="-1 0 82 24" aria-hidden="true"><polyline points="${points}" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linejoin="round"/></svg>
    <span>${delta === 0 ? "—" : (delta > 0 ? "+" : "") + delta}</span></span>`;
	}
	// src/game/map.ts
	var position = {
		capital: [823, 557],
		forest: [320, 335],
		forge: [1334, 321],
		farm: [360, 760]
	};
	var roads = {
		forest: "M352 267 C455 323 311 373 447 392 S431 411 586 443 Q625 533 817 511",
		forge: "M1320 309 C1190 396 1322 354 1216 416 S1270 459 1083 508 Q1060 516 1061 541 L837 514",
		farm: "M452 649 C636 636 468 577 634 570 S704 520 812 515"
	};
	function route(from, to) {
		return [from, to].filter((c) => c !== "capital");
	}
	function paintMap(from, to, names, trips, day, launched) {
		const preview = route(from, to);
		const traffic = trips.flatMap((t) => route(t.from, t.to));
		const svg = document.querySelector("#roads");
		svg.innerHTML = Object.keys(roads).map((id) => {
			return `<g class="${traffic.includes(id) ? "moving" : preview.includes(id) ? "preview" : ""}">
      <path id="road-${id}" class="track" d="${roads[id]}"/>
      <path class="dashes" d="${roads[id]}"/>
    </g>`;
		}).join("");
		document.querySelector("#markers").innerHTML = cities.map((city) => {
			const [x, y] = position[city];
			return `<button id="city-${city}" data-city="${city}" class="marker ${city}" aria-pressed="${from === city}"
      style="left:${100 * x / 1672}%;top:${100 * y / 941}%">
        <span class="seal">${icon(crest[city])}</span>${names[city]}
        ${city === to ? icon("flag") : ""}
      </button>`;
		}).join("");
		const wagons = document.querySelector("#wagons");
		wagons.replaceChildren();
		const used = /* @__PURE__ */ new Map();
		for (const trip of trips) {
			const path = route(trip.from, trip.to);
			const elapsed = day - trip.depart;
			const firstLeg = path[0] === "forge" ? 2 : 1;
			const index = elapsed < firstLeg ? 0 : 1;
			const branch = path[index];
			const road = svg.querySelector("#road-" + branch);
			const fraction = (elapsed - index * firstLeg + .5) / (branch === "forge" ? 2 : 1);
			const count = used.get(branch) ?? 0;
			used.set(branch, count + 1);
			const wagon = document.createElement("span");
			wagon.className = "caravan";
			wagon.style.setProperty("--n", String(count));
			wagon.innerHTML = icon("wagon");
			wagons.append(wagon);
			const length = road.getTotalLength();
			function place(amount) {
				const progress = amount * fraction;
				const point = road.getPointAtLength(length * (branch === trip.from ? progress : 1 - progress));
				wagon.style.left = 100 * point.x / 1672 + "%";
				wagon.style.top = 100 * point.y / 941 + "%";
			}
			if (launched !== trip || matchMedia("(prefers-reduced-motion: reduce)").matches) {
				place(1);
				continue;
			}
			const start = performance.now();
			function travel(time) {
				if (!wagon.isConnected) return;
				const progress = Math.min(1, (time - start) / 800);
				place(1 - (1 - progress) ** 2);
				if (progress < 1) requestAnimationFrame(travel);
			}
			travel(start);
		}
	}
	var compass = `<svg class="compass" viewBox="-50 -50 100 100" aria-hidden="true">
  <circle r="30" fill="#16292c66" stroke="currentColor"/><circle r="26" fill="none" stroke="currentColor" stroke-dasharray="1 3.08" stroke-width="3"/>
  ${[
		0,
		90,
		180,
		270
	].map((deg) => `<g transform="rotate(${deg})" stroke="currentColor">
      <path d="M0 -39 7 0 0 0Z M0 0 17 17 7 0" fill="#f3d9a2"/>
      <path d="M0 -39 -7 0H0Z M0 0 17 17 0 7" fill="#54452f"/></g>`).join("")}
  <circle r="4" fill="#213339" stroke="currentColor"/>
  <path d="M-3 -41v-7l6 7v-7" fill="none" stroke="currentColor" stroke-width="1.5"/>
</svg>`;
	var atlas = document.querySelector("#atlas");
	var land = document.querySelector("#land");
	var zoom = 1;
	var x = 0;
	var y = 0;
	var dragging;
	function zoomMap(amount) {
		zoom = amount ? Math.max(1, Math.min(2.5, zoom + amount)) : 1;
		fit();
	}
	function fit() {
		const dx = (zoom - 1) * atlas.clientWidth / 2;
		const dy = (zoom - 1) * atlas.clientHeight / 2;
		x = Math.max(-dx, Math.min(dx, x));
		y = Math.max(-dy, Math.min(dy, y));
		land.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
		land.style.setProperty("--unzoom", String(1 / zoom));
		land.classList.toggle("zoomed", zoom > 1);
		document.querySelector("#zoom-in").disabled = zoom === 2.5;
		document.querySelector("#zoom-out").disabled = zoom === 1;
	}
	land.addEventListener("pointerdown", (e) => {
		if (zoom === 1 || e.target.closest("button")) return;
		land.setPointerCapture(e.pointerId);
		dragging = {
			x: e.clientX - x,
			y: e.clientY - y
		};
	});
	land.addEventListener("pointermove", (e) => {
		if (!dragging || !land.hasPointerCapture(e.pointerId)) return;
		x = e.clientX - dragging.x;
		y = e.clientY - dragging.y;
		fit();
	});
	land.addEventListener("lostpointercapture", () => {
		dragging = void 0;
	});
	window.addEventListener("resize", fit);
	// src/game/main.ts
	var byId = (id) => document.getElementById(id);
	var dialog = document.querySelector("dialog");
	var saveKey = "tradecraft.valley";
	var game = newGame();
	var from = "farm";
	var to = "capital";
	var good = "grain";
	var qty = 20;
	var view = "markets";
	var speed = 1;
	var timer;
	var en = false;
	var saveStatus = "ok";
	try {
		en = localStorage.getItem(saveKey + ".english") === "yes";
		const stored = localStorage.getItem(saveKey);
		if (stored) try {
			game = decode(stored);
		} catch {
			saveStatus = "broken";
		}
	} catch {
		saveStatus = "unavailable";
	}
	function save() {
		if (saveStatus === "broken") return;
		try {
			localStorage.setItem(saveKey, encode(game));
			saveStatus = "ok";
		} catch {
			saveStatus = "unavailable";
		}
	}
	var t = (ru, english) => en ? english : ru;
	var cityNames = () => en ? {
		capital: "Highcourt",
		forest: "Pinewood",
		forge: "Ironfell",
		farm: "Goldfield"
	} : {
		capital: "Вышеград",
		forest: "Сосновск",
		forge: "Горн",
		farm: "Златополь"
	};
	var goodsNames = () => en ? {
		grain: "Grain",
		wood: "Timber",
		tools: "Tools"
	} : {
		grain: "Зерно",
		wood: "Лес",
		tools: "Инструменты"
	};
	var specialty = {
		capital: "tools",
		forest: "wood",
		forge: "tools",
		farm: "grain"
	};
	var days = (n) => t(n === 1 ? "1 день" : n + " дня", n === 1 ? "1 day" : n + " days");
	var number = (n) => n.toLocaleString(en ? "en-US" : "ru-RU");
	var profit = (n) => `<b class="${n < 0 ? "loss" : "gain"}">${n > 0 ? "+" : ""}${number(n)}</b>`;
	var running = () => timer !== void 0;
	var onRoad = () => game.trips.filter((trip) => trip.revenue === null);
	var ended = () => game.day === 30;
	var labels = (text) => `aria-label="${text}" title="${text}"`;
	function paintHud() {
		const title = running() ? t("Пауза", "Pause") : t("Запустить время", "Run simulation");
		byId("hud").innerHTML = `
    <h1>${icon("logo")}Tradecraft</h1>
    <div class="wallet">${coin}<div><small>${t("Капитал", "Capital")}</small><strong id="gold">${number(game.cash)}</strong></div></div>
    <div class="goal">${icon(game.cash >= 2e3 ? "check" : "target")}<div><small>${t("Цель", "Goal")}</small><strong>${number(goal)}</strong></div></div>
    <div class="time">
      <span class="date">${icon("calendar")}<b>${t("День", "Day")} ${game.day}</b> / 30</span>
      <button id="run" ${labels(title)} aria-pressed="${running()}" ${ended() ? "disabled" : ""}>${icon(running() ? "pause" : "play")}</button>
      <button id="speed" ${labels(t("Скорость времени", "Time speed"))}>${speed}×</button>
      <button id="step" ${ended() ? "disabled" : ""}>${icon("step")}${t("День вперёд", "Next day")}</button>
    </div>
    <div class="actions">
      <button id="lang" ${labels(t("Switch to English", "Перейти на русский"))}>${t("EN", "RU")}</button>
      <button id="reset" ${labels(t("Новая игра", "New game"))}>${icon("reset")}</button>
      <button id="help" ${labels(t("Как играть", "How to play"))}>${icon("help")}</button>
    </div>`;
	}
	function guide() {
		if (saveStatus === "unavailable") return t("Сохранение недоступно. Игра идёт до закрытия страницы.", "Storage unavailable. Progress lasts until you close this page.");
		if (saveStatus === "broken") return t("Запись повреждена. Начните новую игру, чтобы заменить её.", "Invalid save. Start a new game to replace it.");
		if (ended()) return t("Торги завершены. Откройте итоги партии.", "Trading closed. Check your results.");
		const steps = [{
			id: "send",
			kind: "action",
			title: "",
			body: t("На карте выберите город закупки. Груз продастся по цене в день прибытия.", "Pick a supplier on the map. Cargo sells at the price on arrival."),
			complete: (s) => s.trips.length > 0
		}, {
			id: "sell",
			kind: "action",
			title: "",
			body: t("Нажмите «День вперёд». Груз продастся по цене прибытия.", "Choose Next day. Cargo sells at the price on arrival."),
			complete: (s) => s.trips.some((trip) => trip.revenue !== null)
		}];
		const progress = advanceTutorial(steps, startTutorial(steps), game);
		return steps.find((step) => step.id === progress.stepId)?.body ?? t("Цена меняется каждый день. Крупные поставки снижают её.", "Prices change daily. Large deliveries drive them down.");
	}
	function paintTrade() {
		const names = cityNames(), items = goodsNames();
		const role = {
			capital: t("Столица", "Capital city"),
			farm: t("Зерновой край", "Farmland"),
			forest: t("Лесной край", "Lumber town"),
			forge: t("Кузнечный край", "Ironworks")
		};
		byId("trade").innerHTML = `
    <div class="vista ${from}"><div>
      <small>${icon(crest[from])}${role[from]}</small><h2>${names[from]}</h2>
    </div></div>
    <div id="order">
      <div class="local">
        <h3>${t("Городской рынок", "Town market")}</h3>
        <div class="columns"><span>${t("Товар", "Goods")}</span><span>${t("Запас", "Stock")}</span><span>${t("Спрос", "Demand")}</span><span>${t("Цена", "Price")}</span></div>
        ${goods.map((g) => {
			const market = game.markets[from][g];
			return `<button id="good-${g}" class="columns" data-good="${g}" aria-pressed="${g === good}">
            <span>${cargo(g)}${items[g]}</span><span>${market.stock}</span><span>${market.demand}</span><b>${market.price} ${coin}</b>
          </button>`;
		}).join("")}
      </div>
      <div class="destinations">
        <h3>${t("Куда везём", "Destination")}</h3>
        <div class="targets">
        ${cities.filter((c) => c !== from).map((c) => `<button id="to-${c}" data-to="${c}" aria-pressed="${c === to}">
          <strong>${names[c]}</strong><span>${game.markets[c][good].price} ${coin}<i></i> ${days(duration(from, c))}</span>
        </button>`).join("")}
        </div>
      </div>
      <div class="load">
        <h3><label for="quantity">${t("Количество", "Quantity")}</label></h3>
        <div class="counter">
          <button id="less" ${labels(t("Уменьшить", "Decrease"))}>${icon("minus")}</button>
          <input type="number" id="quantity" min="1" max="50" value="${qty}" inputmode="numeric">
          <button id="more" ${labels(t("Увеличить", "Increase"))}>${icon("plus")}</button>
          <button id="max">${t("Макс.", "Max")}</button>
        </div>
      </div>
      <div id="bill"></div>
      <div class="guidance">${icon("book")}<span>${guide()}</span></div>
    </div>`;
		paintBill();
	}
	function paintBill() {
		const { cost, freight, estimate, reason, max } = quote(game, from, to, good, qty);
		const warning = {
			stock: t(`В наличии ${game.markets[from][good].stock}. Уменьшите партию.`, `Only ${game.markets[from][good].stock} in stock. Reduce quantity.`),
			funds: t(`Нужно ${number(cost)}, есть ${number(game.cash)}.`, `Need ${number(cost)}, have ${number(game.cash)}.`),
			quantity: t("Укажите от 1 до 50 единиц.", "Choose 1 to 50 units."),
			full: t("Все караваны в пути. Переведите день.", "All caravans are away. Advance a day."),
			late: t("Не успеет к 30-му дню.", "Cannot arrive by day 30."),
			same: t("Выберите другой город.", "Choose a different town.")
		};
		const button = byId("bill");
		button.innerHTML = `<div class="sum"><span>${t("Закупка", "Purchase")}</span><strong>${number(cost - freight)} ${coin}</strong></div>
      <div class="sum"><span>${t("Перевозка", "Freight")}</span><strong>${number(freight)} ${coin}</strong></div>
      <div class="sum forecast"><span>${t("Прогноз прибыли", "Est. profit")}</span><strong>${profit(estimate - cost)} ${coin}</strong></div>
      ${ended() ? `<button id="results" class="primary">${t("Итоги партии", "Results")}</button>` : `
      <button id="send" class="primary" ${reason ? "disabled" : ""}>
        ${icon("wagon")}${t("Отправить караван", "Send caravan")}<span>${number(cost)} ${coin}</span>
      </button>`}`;
		const note = document.querySelector(".guidance");
		note.classList.toggle("warning", !!reason && !ended());
		note.querySelector("span").textContent = reason && !ended() ? warning[reason] : guide();
		byId("max").disabled = !max;
		byId("more").disabled = qty >= 50;
		byId("less").disabled = qty <= 1;
	}
	function paintLedger() {
		const names = cityNames(), items = goodsNames();
		const traffic = onRoad();
		const tabs = [
			[
				"markets",
				icon("chart"),
				t("Цены в городах", "Market prices")
			],
			[
				"traffic",
				icon("wagon"),
				t("Караваны", "Caravans") + ` <em>${traffic.length}/3</em>`
			],
			[
				"log",
				icon("book"),
				t("Журнал", "Ledger")
			]
		];
		byId("tabs").innerHTML = tabs.map(([id, art, text]) => `<button id="tab-${id}" data-tab="${id}" aria-pressed="${view === id}">${art}${text}</button>`).join("") + `<a href="./research.html">${t("Исследования", "Research")} ${icon("arrow")}</a>`;
		const root = byId("table");
		if (view === "markets") root.innerHTML = `<table class="markets"><thead><tr><th>${t("Город", "Town")}</th>${goods.map((g) => `<th>${cargo(g)}${items[g]}</th>`).join("")}</tr></thead>
      <tbody>${cities.map((c) => `<tr class="${c === from ? "chosen" : ""}">
        <th><button id="row-${c}" data-city="${c}">${icon(crest[c])}${names[c]}</button></th>
        ${goods.map((g) => {
			const m = game.markets[c][g];
			return `<td><button id="cell-${c}-${g}" data-city="${c}" data-good="${g}" aria-pressed="${from === c && g === good}"
            title="${names[c]}, ${items[g]}"><b>${m.price}</b> ${trend(m.history)}</button></td>`;
		}).join("")}
      </tr>`).join("")}</tbody></table>`;
		else {
			const trips = view === "traffic" ? traffic : [...game.trips].reverse();
			const columns = [
				t("Маршрут", "Route"),
				t("Груз", "Cargo"),
				t("Дни", "Days"),
				t("Затраты", "Outlay"),
				t("Продажа", "Sale"),
				t("Прибыль", "Profit")
			];
			root.innerHTML = trips.length ? `<table class="receipts"><thead><tr>${columns.map((col) => `<th>${col}</th>`).join("")}</tr></thead>
      <tbody>${trips.map((trip) => `<tr>
        <th>${names[trip.from]} ${icon("arrow")} ${names[trip.to]}</th>
        <td>${cargo(trip.good)}${trip.qty} <span>${items[trip.good]}</span></td>
        <td data-label="${columns[2]}">${trip.depart} → ${trip.arrival}</td><td data-label="${columns[3]}">${number(trip.cost)}</td>
        ${trip.revenue === null ? `<td colspan="2">${t("В пути до дня ", "Arrives day ")}${trip.arrival}</td>` : `<td data-label="${columns[4]}">${number(trip.revenue)}</td><td data-label="${columns[5]}">${profit(trip.revenue - trip.cost)}</td>`}
      </tr>`).join("")}</tbody></table>` : `<p class="empty">${icon(view === "traffic" ? "wagon" : "book")}${view === "traffic" ? t("Все три каравана свободны. Выберите товар и город назначения.", "All three caravans are ready. Choose goods and a destination.") : t("Здесь появятся расходы на рейсы, выручка и прибыль.", "Your shipment costs, sales and profit will appear here.")}</p>`;
		}
	}
	function render(launched = false) {
		const focus = document.activeElement?.id;
		const scroll = byId("table").scrollTop;
		document.documentElement.lang = en ? "en" : "ru";
		document.title = "Tradecraft — " + t("Торговая долина", "Merchant Valley");
		paintHud();
		paintMap(from, to, cityNames(), onRoad(), game.day, launched ? game.trips.at(-1) : void 0);
		paintTrade();
		paintLedger();
		byId("table").scrollTop = scroll;
		if (focus) byId(focus)?.focus({ preventScroll: true });
	}
	function controls() {
		byId("map-tools").innerHTML = `<div class="zoom">
    <button id="zoom-in" ${labels(t("Приблизить", "Zoom in"))}>${icon("plus")}</button>
    <button id="zoom-out" ${labels(t("Отдалить", "Zoom out"))}>${icon("minus")}</button>
    <button id="center" ${labels(t("Вся карта", "Fit map"))}>${icon("focus")}</button>
  </div>${compass}`;
		zoomMap(0);
	}
	var hide;
	function notice(message) {
		const node = byId("notice");
		clearTimeout(hide);
		node.textContent = message;
		hide = window.setTimeout(() => {
			node.textContent = "";
		}, 4200);
	}
	function stop() {
		window.clearInterval(timer);
		timer = void 0;
	}
	function start() {
		stop();
		if (!ended()) timer = window.setInterval(nextDay, 3600 / speed);
	}
	function nextDay() {
		if (ended()) return;
		game = advance(game);
		const arriving = game.trips.filter((trip) => trip.arrival === game.day);
		if (arriving.length) {
			const received = arriving.reduce((sum, trip) => sum + trip.revenue, 0);
			const net = received - arriving.reduce((sum, trip) => sum + trip.cost, 0);
			notice(t(`Продано на ${number(received)}. Прибыль ${number(net)}.`, `Sales ${number(received)}. Profit ${number(net)}.`));
			if (view === "traffic" && !onRoad().length) view = "log";
		} else notice("");
		save();
		if (ended()) stop();
		render();
		if (ended()) modal("results");
	}
	function modal(kind) {
		notice("");
		const restart = kind === "reset";
		const won = game.cash >= goal;
		let title = restart ? t("Начать заново?", "Start over?") : won ? t("Цель достигнута!", "Goal reached!") : t("Торговый сезон окончен", "Season complete");
		let copy = restart ? t("Текущая партия и её сохранение будут заменены.", "This will replace the current game and save.") : `<p>${t("Итоговый капитал", "Final capital")} <strong>${number(game.cash)} ${coin}</strong></p>
    <p>${t("Цель", "Goal")} ${number(goal)} ${coin}</p>
    <p>${t("Доставлено караванов", "Caravans delivered")} ${game.trips.length}</p>
    <p>${t("Чистая прибыль", "Net profit")} ${profit(game.cash - 1e3)} ${coin}</p>`;
		if (kind === "help") {
			title = t("Как играть", "How to play");
			copy = t(`<p>К концу 30-го дня накопите <b>2 000 монет</b>. На старте у вас 1 000 монет и три каравана.</p>
      <p>Выберите на карте город закупки, затем товар и город продажи. В таблице цен можно сразу выбрать город и товар. Линии показывают последние 11 дней, числа рядом — изменение за день.</p>
      <p>За отправку сразу спишутся закупка и перевозка. Один караван везёт до 50 единиц. Перевозка за единицу стоит одну монету плюс ещё одну за каждый день пути.</p>
      <p>Переведите день или запустите часы. Груз продастся автоматически по <b>цене в день прибытия</b>. Чем больше привезёте, тем сильнее может упасть цена. Проверьте результат в журнале.</p>`, `<p>Finish day 30 with <b>2,000 coins</b>. You start with 1,000 coins and three caravans.</p>
      <p>Pick a town on the map, then cargo and a destination. Or choose a town and goods directly in the prices table. Lines show 11 days of prices. Figures beside them show the daily change.</p>
      <p>Pay for goods and freight at dispatch. A caravan holds 50 units. Freight per unit is one coin plus one per travel day.</p>
      <p>Step one day or run the clock. Cargo sells automatically at the <b>price on arrival</b>. Large deliveries can drive it down. Check your ledger for the result.</p>`) + `<a href="./research.html">${t("Открыть архив симуляций", "Open research runs")} →</a>`;
		}
		dialog.innerHTML = `<button id="close" ${labels(t("Закрыть", "Close"))}>${icon("close")}</button>
    <h2 id="modal-title">${title}</h2><div>${copy}</div>
    ${kind === "help" ? "" : `<button id="confirm" class="primary">${t("Новая игра", "New game")}</button>
      <button id="cancel">${restart ? t("Отмена", "Cancel") : t("К итогам на карте", "View map")}</button>`}`;
		dialog.showModal();
	}
	function send() {
		const next = dispatch(game, from, to, good, qty);
		if (next === game) return;
		game = next;
		const trip = game.trips.at(-1);
		const town = cityNames()[to];
		notice(t(`${town} ждёт груз на ${trip.arrival}-й день. Списано ${number(trip.cost)}.`, `Due at ${town} on day ${trip.arrival}. Paid ${number(trip.cost)}.`));
		view = "traffic";
		save();
	}
	document.addEventListener("focusin", (e) => {
		if (e.target.id === "quantity" && running()) {
			stop();
			paintHud();
		}
	});
	document.addEventListener("input", (e) => {
		const target = e.target;
		if (target.id !== "quantity") return;
		qty = target.valueAsNumber || 0;
		stop();
		paintHud();
		paintBill();
	});
	document.addEventListener("click", (e) => {
		const button = e.target.closest("button");
		if (!button || button.disabled) return;
		const { city, good: selected, to: destination, tab } = button.dataset;
		if (tab) {
			view = tab;
			byId("table").scrollTop = 0;
		} else if (city || selected || destination) {
			stop();
			if (city) {
				const previous = from;
				from = city;
				if (from === to) to = previous;
				good = specialty[from];
			}
			if (selected) good = selected;
			if (destination) to = destination;
			notice("");
		} else switch (button.id) {
			case "zoom-in": return zoomMap(.5);
			case "zoom-out": return zoomMap(-.5);
			case "center": return zoomMap(0);
			case "run":
				running() ? stop() : start();
				break;
			case "speed":
				speed = speed === 4 ? 1 : speed * 2;
				if (running()) start();
				break;
			case "step":
				stop();
				return nextDay();
			case "less":
			case "more":
			case "max":
				stop();
				qty = button.id === "max" ? quote(game, from, to, good, qty).max : Math.max(1, Math.min(50, Math.trunc(qty) + (button.id === "more" ? 1 : -1)));
				break;
			case "send":
				stop();
				send();
				break;
			case "lang":
				en = !en;
				try {
					localStorage.setItem(saveKey + ".english", en ? "yes" : "no");
				} catch {}
				notice("");
				controls();
				break;
			case "results":
			case "help":
			case "reset":
				stop();
				render();
				return modal(button.id);
			case "close":
			case "cancel": return dialog.close();
			case "confirm":
				dialog.close();
				game = newGame();
				from = "farm";
				to = "capital";
				good = "grain";
				qty = 20;
				speed = 1;
				view = "markets";
				zoomMap(0);
				saveStatus = "ok";
				save();
		}
		render(button.id === "send");
		if (tab || button.id === "send") byId("table").scrollTop = 0;
	});
	document.addEventListener("visibilitychange", () => {
		if (document.hidden && running()) {
			stop();
			render();
		}
	});
	controls();
	render();
})();
