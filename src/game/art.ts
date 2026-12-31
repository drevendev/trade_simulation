const drawings = {
  dice: '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 8h.1M16 8h.1M12 12h.1M8 16h.1M16 16h.1" stroke-width="2.8"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  spring: '<path d="M12 21v-7C12 8 15 4 22 4c0 6-3 10-10 10ZM12 17C4 17 2 12 2 8c5 0 10 3 10 9Z"/>',
  summer: '<circle cx="12" cy="12" r="5"/><path d="M12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5m13 13L20 20M4 20l1.5-1.5m13-13L20 4"/>',
  autumn: '<path d="M4 21 15 10M6 19C-2 4 14 7 20 2c1 10-1 20-14 17Z"/>',
  winter: '<path d="M12 1v22M3 7l18 10M3 17 21 7M9 3l3 3 3-3M9 21l3-3 3 3M3 11l5-2-1-5M21 13l-5 2 1 5M3 13l5 2-1 5M21 11l-5-2 1-5"/>',
  layers: '<path d="m2 8 10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5"/>',
  people: '<circle cx="9" cy="8" r="3.7"/><path d="M2 20v-1a6 6 0 0 1 6-5h2a6 6 0 0 1 6 5v1M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 4 5v1"/>',
  food: '<path d="M3 16C-1 8 11 2 17 5q6 2 5 9c-1 5-15 7-19 2ZM6 8l2 3m2-5 2 3m2-4 2 3M5 16q9 1 14-3"/>',
  iron: '<path d="m2 15 10-9 7 1 3 5-10 8-10-1Zm0 0 8 1 9-9m-9 9 2 4M2 15v4"/>',
  copper: '<path d="M3 10 12 3l8 3 2 9-7 6-9-2zM3 10l9 1 8-5m-8 5 3 10m-3-10V3M6 19l6-8"/>',
  stone: '<path d="M2 17 6 9l8-5 6 4 2 10-7 2-6-2zM6 9l7 3 7-4M9 18l4-6 2 8"/>',
  cloth: '<path d="M4 13V6a3 3 0 0 1 3-3h12l2 4v13H7a3 3 0 0 1-3-6h14a3 3 0 1 1-3 3h3M8 3v11m3-11v11m6-11v11"/>',
  grain: '<path d="M3 21 18 6m-4 4c-4-1-4-5-3-7 4 2 4 4 3 7Zm0 0c1 4 5 4 7 3-2-4-4-4-7-3ZM9 15c-4-1-4-5-3-7 4 2 4 4 3 7Zm0 0c1 4 5 4 7 3-2-4-4-4-7-3ZM16 8c0-4 2-5 5-6 0 4-2 6-5 6Z"/>',
  wood: '<path d="m8 2-5 8h2l-4 7h14l-4-7h2zM8 17v5m8-16 4 6h-2l4 6h-5m0 0v4"/>',
  tools: '<path d="m3 17 10-10 4 4L7 21zM9 5l3-3 9 9-3 3zM14 17l4 4 3-3-4-4M7 10 3 6l-1-4 4 1 4 4"/>',
  play: '<path d="M6 4v16l14-8z" fill="currentColor"/>',
  pause: '<path d="M8 5v14m8-14v14" stroke-width="3.6" stroke-linecap="butt"/>',
  step: '<path d="M4 5v14l11-7z" fill="currentColor"/><path d="M19 5v14" stroke-width="2"/>',
  back: '<path d="M20 5v14L9 12z" fill="currentColor"/><path d="M5 5v14" stroke-width="2"/>',
  rewind: '<path d="M4 11a8 8 0 1 0 2-4l-2 3m0-6v6h6"/>',
  plus: '<path d="M4 12h16M12 4v16"/>',
  minus: '<path d="M4 12h16"/>',
  center: '<path d="M3 9V4h5m8 0h5v5M3 15v5h5m13-5v5h-5"/><circle cx="12" cy="12" r="3"/>',
  arrow: '<path d="M3 12h17m-6-6 6 6-6 6"/>',
  research: '<path d="M9 3h6m-5 0v7L4 19q-1 2 2 2h12q3 0 2-2l-6-9V3M7 15h10"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.4" stroke-width="2.3"/>',
  close: '<path d="m5 5 14 14m0-14L5 19"/>',
};
export type Icon = keyof typeof drawings;

export function icon(name: Icon) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${drawings[name]}</svg>`;
}

export function control(glyph: Icon, label: string, id: string = glyph) {
  return `<button id="${id}" aria-label="${label}" title="${label}">${icon(glyph)}</button>`;
}
