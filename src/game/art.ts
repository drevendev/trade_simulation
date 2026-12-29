const drawings = {
  food: '<path d="M3 21 18 6m-4 4c-4-1-4-5-3-7 4 2 4 4 3 7Zm0 0c1 4 5 4 7 3-2-4-4-4-7-3ZM9 15c-4-1-4-5-3-7 4 2 4 4 3 7Zm0 0c1 4 5 4 7 3-2-4-4-4-7-3ZM16 8c0-4 2-5 5-6 0 4-2 6-5 6Z"/>',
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
  external: '<path d="M5 19 19 5M6 5h13v13"/>',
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
