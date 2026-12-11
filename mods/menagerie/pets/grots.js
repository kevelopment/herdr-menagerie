// Grots: the "grots" pet style (Menagerie: Grots in the palette). Hand-placed 24×24 pixels in the
// species format of sprites.js: a round yellow blob seen side on, facing right, one tall shark fin
// leaning back, two small spikes down its back, a spiral tail, a pill visor sticking out past its
// face whose screen shows a waveform or equalizer instead of eyes, a small smile, fin arms and two
// stumpy legs. Each variant adds a twist as pixels over the base. Pure data.
//
// Keys: b body (auto-shaded), c crest (fin and spikes), d crest shade, v visor, n screen, a arms,
// k ink, w white; the rest are a variant's own. In overlays "." leaves a pixel, "_" clears it.

const BASE = [
  "........................",
  "........................",
  "........cc..............",
  "........cccc............",
  ".........cccc...........",
  ".........ccccc..........",
  ".....cc..dcccccbb.......",
  "......ccdbbbbbbbbb......",
  ".......dbbbbbbbbbbbb....",
  ".......bbbbbbbbbbbbbb...",
  "....ccbbbbbbkkkkkkkkkk..",
  ".....dbbbbbkvvnnnnnnnnv.",
  "......bbbbbkvvnnnnnnnnv.",
  "......bbbbbkvvnnnnnnnnv.",
  "......bbbbbbkkkkkkkkkk..",
  "..bb..bbbbbbbbbbbbbbbb..",
  ".b..b.bbbbbkabbkbbbbkb..",
  ".b.bb.bbbbkaabbbkkkkbba.",
  ".b.....bbbbkaabbbbbbbaa.",
  "..bbbbbbbbbbkkbbbbbb....",
  ".........bbbbbbbbbb.....",
  "..........bbb..bbb......",
  "..........bbb..bbb......",
  "........................",
];

// What the 8×3 screen shows, by the eye style a pet rolls, and by mood. g glyph, x alarm.
const SCREENS = {
  dot: ["..g.....", "g.g...g.", "g.g.g.g."], // equalizer
  star: ["..g...g.", ".g.g.g.g", "g...g..."], // waveform
  cross: ["........", "gg.ggg.g", "........"], // the classic bars
  ring: [".gg..gg.", ".gg..gg.", "........"],
  swirl: ["gg.ggg..", "...gg.gg", "ggg.g..."], // code
  round: ["....g...", "...g.g..", "ggg...gg"], // heartbeat
  sleep: ["........", "........", ".ggg.ggg"],
  happy: [".g...g..", "g.g.g.g.", "........"],
  alarm: ["...x....", "..x.x...", "xxx..xxx"],
};

const CLASSIC = { b: "#fac20c", c: "#ef6122", d: "#b93a1c", v: "#5545ef", n: "#1d1240", a: "#f99f10" };
const at = (x, y, ...rows) => ["px", x, y, rows];

// crest(y, key, x): the crest pixel's new key ("_" clears it), or undefined to keep it.
const grot = (id, name, pal, { px = [], crest, hatX = 17, hatless = false, eyeColor = "#d6d3ff", quip }) => ({
  id: `grot-${id}`, name, hatX, hatless, eyes: [], screenAt: [14, 11], screens: SCREENS, eyeColor,
  pal: { ...CLASSIC, ...pal },
  shapes: [["px", 0, 0, crest ? BASE.map((r, y) => r.replace(/[cd]/g, (ch, x) => crest(y, ch, x) ?? ch)) : BASE], ...px],
  quip,
});
// The big fin gone, the head rounded off where it stood; the back spikes stay.
const noFin = (y, ch, x) => (x < 8 || y > 6 ? undefined : y === 6 && x >= 12 ? "b" : "_");
// The fin and the spikes gone.
const bare = (y, ch, x) => noFin(y, ch, x) ?? "_";

export const GROTS = [
  grot("classic", "Grot", {}, { quip: "Have you tried turning the dashboard off and on again?" }),

  // A pennant on a pole, held up high: the fleet's flagship.
  grot("captain", "Captain Grot", { m: "#9aa4b5", f: "#ef6122" }, {
    crest: (y, ch, x) => (x < 8 ? "_" : undefined),
    px: [at(1, 2,
      "....wwm",
      "..wwwwm",
      "wwffwwm",
      "..wwwwm",
      "....wwm",
      "......m",
      "......m",
      "......m",
      "......m",
      "......m",
      ".....kkk",
      ".....aak",
      ".....aak",
      "......mk",
      "......m"),
      at(10, 16, "bbbb", "bbbb", "bbbb", "bbbb")],
    quip: "All hands on deck: the build is green." }),

  // A red bandana under the fin, a patch over half the screen, a gold tooth.
  grot("pirate", "Pirate Grot", { r: "#e5484d", R: "#a8272d", x: "#0b0b12", y: "#ffcf3d" }, {
    crest: (y, ch, x) => (x < 9 && y <= 8 ? "_" : undefined),
    px: [at(9, 7, "rrwrrrwrr"), at(6, 8, "Rrrrrwrrrrwrrr"), at(4, 7, "RR"), at(3, 9, "RRR"),
      at(14, 9, ".xx.", "xxxx", "xxxx", "xxxx", "xxxx", ".xx."), at(15, 16, "kwywwk")],
    quip: "Arr, the logs be cursed." }),

  // An afro over the fin, gold mirror shades, a medallion.
  grot("disco", "Disco Grot", { b: "#f36aa9", a: "#d94d8c", c: "#3a2216", h: "#6b4430", v: "#ffcf3d", n: "#4a3300", y: "#ffcf3d", Y: "#c99400" }, {
    crest: bare,
    px: [at(4, 2,
      "....ccccccc",
      "..cchcccchccc",
      ".cccccchccccch",
      ".chcccccccchccc",
      "ccccchcccccccc",
      "chcccccccchcc",
      "cccchccccc",
      ".cccccc"),
      at(14, 18, "y....y", ".yYYy", "..YY")],
    hatless: true, eyeColor: "#ffe98a", quip: "Stayin' alive at p99." }),

  // A horned helmet where the fin was and a braided ginger beard.
  grot("viking", "Viking Grot", { m: "#a9b2c3", M: "#6b7589", q: "#f4e9c8", Q: "#c9b98f", f: "#e8892a", F: "#b8641c", y: "#ffcf3d" }, {
    crest: (y) => (y <= 8 ? "_" : undefined),
    px: [at(7, 2, "Q...........Q", "q...........q", "qq.........qq", ".qqmmmmmmmqq"),
      at(9, 6, "mmmmmmmmm"), at(8, 7, "mmmmmmmmmmm"), at(7, 8, "mmmmmmmmmmmmm"), at(6, 9, "MMyMMMMyMMMMyMMM"),
      at(14, 15, "ffffffff"), at(14, 16, "fffkkkfff"), at(15, 17, "ffffffff"), at(16, 18, "fFfFf"),
      at(17, 19, "Ff"), at(17, 20, "yy")],
    hatless: true, quip: "Valhalla is just prod on a Friday." }),

  // A curled handlebar moustache and a red bow tie.
  grot("dapper", "Dapper Grot", { x: "#3a2216", r: "#e5484d", R: "#9e2a30" }, {
    px: [at(14, 16, "xbxxxxbx", "bxxbbxxb"), at(14, 18, "rr.rr", "rrRrr", "rr.rr")],
    quip: "Indubitably, a regression." }),

  // Green, a sprout where the fin was, leafy spikes and a blush.
  grot("sprout", "Sprout Grot", { b: "#9be07a", a: "#5fb84a", c: "#3f9a4a", d: "#2a7035", e: "#6fd36a", E: "#2a7035", p: "#ff8fa3" }, {
    crest: noFin,
    px: [at(11, 2, "ee...ee", ".eeEee", "...E", "...E"), at(13, 15, "pp")],
    hatless: true, quip: "Growing on you, like tech debt." }),

  // Pink, a golden horn, a rainbow mane down its back.
  grot("unicorn", "Unicorn Grot", { b: "#ffb3d4", a: "#f387b8", y: "#ffd84a", u: "#e6a800", 1: "#ff5d5d", 2: "#ffa53d", 3: "#ffd84a", 4: "#5fd38a", 5: "#5fb3ff", 6: "#9b7bff" }, {
    crest: (y) => "__1234566123"[y] ?? "6",
    px: [at(16, 3, "...y", "..uy", ".uy", "uy")],
    hatless: true, quip: "Rainbows are just colourful alerts." }),

  // Blue, the visor a diving mask, an orange snorkel and bubbles.
  grot("snorkel", "Snorkel Grot", { b: "#8fd0ff", a: "#4fa0e8", c: "#2a6fc0", d: "#1d4f8f", v: "#ffcf3d", n: "#d8f6ff", s: "#ff7a2e", S: "#c94f1a", q: "#ffffff" }, {
    px: [at(18, 3, "SS", "ss", "ss", "ss", "ss", "ss", "ss"), at(16, 3, "q"), at(15, 5, "q")],
    eyeColor: "#1d4f8f", hatless: true, quip: "Deep-diving into the traces." }),

  // A spiky magenta mohawk and a studded belt.
  grot("punk", "Punk Grot", { q: "#ff3fa4", Q: "#b51f6e", i: "#2b2b36", w: "#e8eaf2" }, {
    crest: (y, ch, x) => noFin(y, ch, x) ?? (ch === "c" ? "q" : "Q"),
    px: [at(8, 2, "q..q..q..", "Qq.Qq.Qq.", ".Qq.Qq.Qq", ".QqqQqqQq", "..Qqqqqqq"), at(8, 19, "iwiiwiiwiiwi")],
    hatX: 19, quip: "No SLOs, no masters." }),

  // Hugging a sprinkled donut, crumbs everywhere.
  grot("snacky", "Snacky Grot", { o: "#ff7aa8", s: "#fff3a0", t: "#5fd3ff", f: "#b8743a" }, {
    px: [at(8, 15, ".oooo.", "ostoso", "oo__oo", "otooso", ".ffffb"), at(14, 16, "a", "a"), at(19, 18, "f"), at(17, 19, "f")],
    quip: "Big data, bigger snacks." }),

  // A white space suit, an oxygen tank for spikes, an orange glass visor, an antenna.
  grot("astro", "Astro Grot", { b: "#e9eef7", a: "#b4bdd0", c: "#9aa4b5", d: "#6b7589", v: "#f99f10", n: "#ffe0a8", m: "#5b6478", y: "#ffe27a", r: "#e5484d", u: "#3d6fe0" }, {
    crest: bare,
    px: [at(2, 7, ".cc.", "cccd", "mmmm", "cccd", "cccd", "mmmm", ".cd."), at(13, 2, "ywy", ".m.", ".m.", ".m."),
      at(14, 18, "mmmm", "ruym")],
    eyeColor: "#7a3a00", quip: "Houston, we have a cardinality problem." }),
];
