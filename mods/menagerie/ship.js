// A pixel ship per task (hull hue from the task id, flag colour from its state, a theme colour), drawn as one SVG
// on a 48×24 grid and written once under data/menagerie/ships. Pure: no Herdr.

// Catppuccin-ish hulls: rosewater-brown, sapphire, mauve, teal, maroon, overlay.
const HULLS = [["#a0715a", "#7d5644"], ["#4f86c6", "#3a679c"], ["#8f6bc4", "#6e529a"], ["#3f9a8c", "#2f776c"], ["#b0566a", "#8a4253"], ["#6c7086", "#535669"]];

export function hashOf(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export const shipKey = (id, flag) => `v2-${hashOf(id) % HULLS.length}-${flag.replace("#", "")}`;

export function shipSvg(id, flag) {
  const [hull, keel] = HULLS[hashOf(id) % HULLS.length];
  const f = flag;
  const r = (x, y, w, h, c) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}"/>`;
  const parts = [
    // mast, flag, sails
    r(23, 1, 2, 17, "#4a3426"),
    r(25, 1, 6, 3, f), r(25, 4, 4, 1, f),
    r(13, 5, 10, 9, "#f2ede4"), r(14, 6, 8, 7, "#ffffff"), r(13, 13, 10, 1, "#d8d0c2"),
    r(25, 7, 9, 7, "#f2ede4"), r(25, 8, 7, 5, "#ffffff"), r(25, 13, 9, 1, "#d8d0c2"),
    // deck (crew stands here; the board draws pets above it), hull, portholes, keel
    r(4, 17, 40, 1, "#c9a27a"),
    r(4, 18, 40, 2, hull), r(6, 20, 36, 1, hull), r(8, 21, 32, 1, keel), r(11, 22, 26, 1, keel),
    r(12, 19, 2, 1, "#f1e3a8"), r(20, 19, 2, 1, "#f1e3a8"), r(28, 19, 2, 1, "#f1e3a8"), r(36, 19, 2, 1, "#f1e3a8"),
    // bow and stern
    r(2, 16, 3, 2, hull), r(43, 15, 3, 3, hull),
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 24" width="288" height="144" shape-rendering="crispEdges">${parts.join("")}</svg>`;
}

// Waves under a ship: two rows of crests, drawn wider than the card so a slow loop can slide them.
export function wavesSvg(color) {
  const crest = [];
  for (let x = 0; x < 96; x += 8) crest.push(`<rect x="${x}" y="1" width="4" height="1" fill="${color}"/><rect x="${x + 4}" y="2" width="4" height="1" fill="${color}" fill-opacity="0.6"/>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 4" width="576" height="24" shape-rendering="crispEdges">${crest.join("")}</svg>`;
}
