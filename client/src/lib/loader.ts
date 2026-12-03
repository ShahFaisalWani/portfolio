import { toolbox } from "@/content/site";

/*
  The first visit of a session opens on a loader that does real work: while it runs, the hero's
  particles are compiled and drawn once, the keycap desk's physics and logos arrive, the tunnel's
  photos go up to the GPU and the type loads. Nothing on the page is then built on the go.

  It is the site's idea in miniature, signal resolving into meaning: the name, at the exact spot
  and size of the hero's, starts as static on a dot grid and resolves dot by dot (an ordered
  dither, swept left to right like a transcript) as the work completes, while a boot log
  decodes the tasks. When everything is in, the screen breaks up cell by cell along an accent
  front, the pixel name blows away as dust and the real name rises out of it, and the hero
  boots underneath.

  The inline script in index.html decides before first paint (html[data-loading]): first visit
  of the session, the home page without a hash, motion allowed. Everything here is a no-op
  otherwise. html[data-loading] pauses the hero's CSS intros (index.css); revealed() lets the
  rest wait for the handoff.
*/

type Task = { label: string; detail: string; w: number; p: number; required: boolean };

const doc = typeof document !== "undefined" ? document.documentElement : null;
let active = !!doc?.hasAttribute("data-loading");
const waiters: (() => void)[] = [];
const tasks = new Map<string, Task>([
  ["portrait", { label: "portrait", detail: "particles", w: 40, p: 0, required: true }],
  ["keycaps", { label: "keycaps", detail: `${toolbox.length} tools`, w: 15, p: 0, required: true }],
  ["tunnel", { label: "tunnel", detail: "photos", w: 35, p: 0, required: false }],
  ["type", { label: "type", detail: "Mona Sans", w: 10, p: 0, required: true }],
]);

/* true from first paint until the handoff starts */
export const loaderActive = () => active;

/* resolves when the page is handed over (at once when there is no loader) */
export function revealed() {
  return active ? new Promise<void>((r) => waiters.push(r)) : Promise.resolve();
}

/* progress of one of the loader's tasks, 0 to 1; detail replaces its second column */
export function report(name: "portrait" | "keycaps" | "tunnel" | "type", p: number, detail?: string) {
  const t = tasks.get(name);
  if (!t) return;
  t.p = Math.max(t.p, Math.min(1, p));
  if (detail) t.detail = detail;
}

/* ---------------------------------------------------------------------------------------- */

const MIN_MS = 1700; // the name takes at least this long to resolve, however warm the cache
const SOFT_CAP = 6500; // after this, only the hero, keys and type are waited for
const GRACE = 2500; // and once those are in, the tunnel gets at most this much longer
const HARD_CAP = 11000; // and after this, nothing
const EXIT_MS = 1500;
const GLYPHS = "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789#%&*+=<>/";

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/* 8x8 ordered dither threshold, 0 to 63/64 */
function bayer(x: number, y: number) {
  let v = 0;
  for (let bit = 0; bit < 3; bit++) {
    const xb = (x >> bit) & 1;
    const yb = (y >> bit) & 1;
    v |= ((xb ^ yb) << (2 * (2 - bit) + 1)) | (yb << (2 * (2 - bit)));
  }
  return v / 64;
}
function hash(n: number) {
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function color(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888";
}

/* the name as a grid of cells: which are glyph, when each resolves, where each flies */
type Name = {
  x: number; // device px of the grid's corner
  y: number;
  cols: number;
  rows: number;
  cell: number; // device px
  dot: number;
  ink: Uint8Array; // 1 where the glyphs cover the cell
  thr: Float32Array; // progress at which the cell resolves
  seed: Float32Array;
  on: Float32Array; // time it resolved, ms (0: not yet)
  delay: Float32Array; // exit: when it lets go, s
  vx: Float32Array; // exit: velocity, device px per s
  vy: Float32Array;
};

/* lays the name out from the hero's h1, with its intro animation lifted while measuring */
function measureName(dpr: number): Name | null {
  const h1 = document.querySelector<HTMLElement>("[data-hero-name] h1");
  if (!h1) return null;
  const chars = Array.from(h1.querySelectorAll<HTMLElement>("[data-char]"));
  if (!chars.length) return null;
  h1.setAttribute("data-measure", "");
  const boxes = chars.map((el) => ({ ch: el.textContent ?? "", r: el.getBoundingClientRect(), line: el.parentElement }));
  // (the resting font too: paused on its first frame, the intro has the letters thin and condensed)
  const cs = getComputedStyle(chars[0]);
  const font = { weight: cs.fontWeight, size: cs.fontSize, family: cs.fontFamily };
  h1.removeAttribute("data-measure");
  const fs = parseFloat(font.size);
  if (!fs || boxes.some((b) => !b.r.width)) return null;

  const css = Math.max(3, Math.round(fs / 58)); // a cell, css px
  const cell = Math.max(2, Math.round(css * dpr));
  const left = Math.min(...boxes.map((b) => b.r.left)) - css * 2;
  const top = Math.min(...boxes.map((b) => b.r.top)) - css * 2;
  const right = Math.max(...boxes.map((b) => b.r.right)) + css * 4;
  const bottom = Math.max(...boxes.map((b) => b.r.bottom)) + css * 2;
  const x = Math.round(left * dpr);
  const y = Math.round(top * dpr);
  const cols = Math.ceil(((right - left) * dpr) / cell);
  const rows = Math.ceil(((bottom - top) * dpr) / cell);

  // the glyphs drawn at one canvas pixel per cell: each pixel's alpha is the cell's coverage
  const mask = document.createElement("canvas");
  mask.width = cols;
  mask.height = rows;
  const m = mask.getContext("2d", { willReadFrequently: true })!;
  m.scale(dpr / cell, dpr / cell);
  m.font = `${font.weight} ${fs}px ${font.family}`;
  const mc = m as CanvasRenderingContext2D & { fontStretch?: string };
  if ("fontStretch" in mc) mc.fontStretch = "semi-expanded";
  const met = m.measureText("Fa");
  const asc = met.fontBoundingBoxAscent || fs * 0.95;
  const desc = met.fontBoundingBoxDescent || fs * 0.25;
  m.fillStyle = "#000";
  const lines = [...new Set(boxes.map((b) => b.line))];
  for (const b of boxes) {
    const baseline = b.r.top + (b.r.height - (asc + desc)) / 2 + asc;
    m.fillText(b.ch, b.r.left - left, baseline - top);
  }
  const alpha = m.getImageData(0, 0, cols, rows).data;

  const n = cols * rows;
  const name: Name = {
    x,
    y,
    cols,
    rows,
    cell,
    dot: cell >= 6 ? cell - 1 : cell,
    ink: new Uint8Array(n),
    thr: new Float32Array(n),
    seed: new Float32Array(n),
    on: new Float32Array(n),
    delay: new Float32Array(n),
    vx: new Float32Array(n),
    vy: new Float32Array(n),
  };
  // which line a cell's center sits in, by the lines' boxes
  const lineTops = lines.map((l) => l?.getBoundingClientRect().top ?? 0);
  const lineOf = (py: number) => lineTops.reduce((best, t, i) => (py >= t ? i : best), 0);
  for (let j = 0; j < rows; j++) {
    const line = lineOf(top + ((j + 0.5) * cell) / dpr);
    for (let i = 0; i < cols; i++) {
      const k = j * cols + i;
      const xn = i / cols;
      const r = hash(k * 7 + 13);
      name.ink[k] = alpha[k * 4 + 3] > 110 ? 1 : 0;
      // ordered dither, a little grain, and a sweep from the left like a transcript streaming in
      name.thr[k] = 0.55 * bayer(i, j) + 0.17 * r + 0.27 * xn;
      name.seed[k] = hash(k * 31 + 5) * 10;
      // the exit: each letter lets go about when its real one starts to rise (55ms a letter)
      name.delay[k] = 0.05 + xn * 0.32 + line * 0.26 + r * 0.08;
      const a = -Math.PI / 2 + (r - 0.5) * 2.4;
      const sp = (90 + hash(k * 3 + 1) * 420) * dpr;
      name.vx[k] = Math.cos(a) * sp + 60 * dpr;
      name.vy[k] = Math.sin(a) * sp;
    }
  }
  return name;
}

export function startLoader() {
  if (!active) return;
  let onResize = () => {};
  const el = document.getElementById("loader");
  const canvas = el?.querySelector("canvas");
  const ctx = canvas?.getContext("2d");
  const log = el?.querySelector<HTMLElement>("[data-log]");
  const count = el?.querySelector<HTMLElement>("[data-count]");
  const bar = el?.querySelector<HTMLElement>("[data-bar]");
  const title = el?.querySelector<HTMLElement>("[data-title]");
  const root = document.getElementById("root");
  if (!el || !canvas || !ctx || !log || !count || !bar || !title) return finish();
  if (root) root.inert = true;

  // the work that has no component to report it
  const fonts = Promise.all([
    document.fonts.load(`640 100px "Mona Sans Variable"`),
    document.fonts.load(`400 12px "Geist Mono Variable"`),
  ]).then(() => document.fonts.ready);
  let fontsIn = false;
  fonts
    .catch(() => {})
    .finally(() => {
      fontsIn = true;
      el.dataset.fonts = "";
      report("type", 1);
    });
  Promise.all([import("@/content/logos"), import("@/sections/toolbox/physics")])
    .catch(() => {})
    .finally(() => report("keycaps", 1));

  // the boot log: one row per task, decoding in one after another
  const rows = [...tasks.entries()].map(([, t], i) => {
    const li = document.createElement("li");
    li.innerHTML = `<span></span><span></span><span></span>`;
    log.appendChild(li);
    return { t, li, cells: [...li.children] as HTMLElement[], at: 140 + i * 130, shown: "" };
  });
  const decode = (text: string, k: number) =>
    [...text].map((ch, i) => (ch === " " || i < k * text.length ? ch : GLYPHS[(Math.random() * GLYPHS.length) | 0])).join("");

  let dpr = 1;
  let W = 0;
  let H = 0;
  let name: Name | null = null;
  const size = () => {
    dpr = Math.min(2, devicePixelRatio || 1);
    W = innerWidth;
    H = innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    name = fontsIn ? measureName(dpr) : null;
  };
  size();
  let resizeTimer = 0;
  onResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(size, 120);
  };
  addEventListener("resize", onResize);

  const pal = { ink: "", muted: "", accent: "", canvas: "" };
  const readColors = () => {
    pal.ink = color("--ink");
    pal.muted = color("--ink-muted");
    pal.accent = color("--accent");
    pal.canvas = color("--canvas");
  };
  readColors();

  const t0 = performance.now();
  let shown = 0; // the displayed progress
  let prev = t0;
  let doneAt = 0;
  let needAt = 0;
  let exitAt = 0;
  let exitCells: Float32Array | null = null;
  let exitCols = 0;
  let exitCell = 0;

  const target = (now: number) => {
    const e = now - t0;
    let sum = 0;
    let all = 0;
    let need = true;
    for (const t of tasks.values()) {
      sum += t.w * t.p;
      all += t.w;
      if (t.required && t.p < 1) need = false;
    }
    const p = sum / all;
    if (need && !needAt) needAt = now;
    if (p >= 1 || e > HARD_CAP || (need && (e > SOFT_CAP || now - needAt > GRACE))) return 1;
    return Math.min(p, 0.99);
  };

  const drawName = (now: number, p: number) => {
    const n = name!;
    const { cols, rows, cell, dot, ink, thr, seed, on } = n;
    const bucket = now / 90;
    const fresh: number[] = [];
    const noise: number[] = [];
    ctx.fillStyle = pal.ink;
    const quiet = 1 - p;
    for (let j = 0, k = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++, k++) {
        const px = n.x + i * cell;
        const py = n.y + j * cell;
        if (ink[k] && thr[k] < p) {
          if (!on[k]) on[k] = now;
          if (now - on[k] < 260) fresh.push(px, py);
          else ctx.fillRect(px, py, dot, dot);
          continue;
        }
        // unresolved: static, thicker inside the letters, thinning out as the signal clears
        const chance = ink[k] ? 0.05 + 0.16 * quiet : 0.07 * quiet * quiet;
        if (chance > 0 && hash((k << 8) ^ ((bucket + seed[k]) | 0)) < chance) noise.push(px, py);
      }
    }
    ctx.fillStyle = pal.accent;
    for (let i = 0; i < fresh.length; i += 2) ctx.fillRect(fresh[i], fresh[i + 1], dot, dot);
    ctx.globalAlpha = 0.45;
    ctx.fillStyle = pal.muted;
    for (let i = 0; i < noise.length; i += 2) ctx.fillRect(noise[i], noise[i + 1], dot, dot);
    ctx.globalAlpha = 1;
  };

  const startExit = (now: number) => {
    exitAt = now;
    // the screen as 24px cells; each drops out on a front spreading from the name, ragged by a dither
    exitCell = Math.round(24 * dpr);
    exitCols = Math.ceil(canvas.width / exitCell);
    const exitRows = Math.ceil(canvas.height / exitCell);
    exitCells = new Float32Array(exitCols * exitRows);
    const ox = name ? name.x + (name.cols * name.cell) * 0.3 : canvas.width * 0.25;
    const oy = name ? name.y + (name.rows * name.cell) * 0.6 : canvas.height * 0.8;
    const far = Math.hypot(Math.max(ox, canvas.width - ox), Math.max(oy, canvas.height - oy));
    for (let j = 0; j < exitRows; j++)
      for (let i = 0; i < exitCols; i++) {
        const d = Math.hypot(i * exitCell + exitCell / 2 - ox, j * exitCell + exitCell / 2 - oy) / far;
        exitCells[j * exitCols + i] = 0.02 + Math.pow(d, 0.85) * 0.62 + bayer(i, j) * 0.16 + hash(i * 977 + j) * 0.04;
      }
    el.dataset.exit = "";
    el.style.background = "transparent";
    // hand over: the hero's intros start now, under the breaking screen
    active = false;
    document.documentElement.removeAttribute("data-loading");
    if (root) root.inert = false;
    try {
      sessionStorage.setItem("loader-seen", "1");
    } catch {
      /* private mode: it shows again next time */
    }
    waiters.splice(0).forEach((r) => r());
  };

  const drawExit = (now: number) => {
    const t = (now - exitAt) / 1000;
    const cells = exitCells!;
    const front: number[] = [];
    ctx.fillStyle = pal.canvas;
    for (let k = 0; k < cells.length; k++) {
      const left = cells[k] - t;
      if (left <= 0) continue;
      const x = (k % exitCols) * exitCell;
      const y = ((k / exitCols) | 0) * exitCell;
      if (left < 0.07) front.push(x, y, left / 0.07);
      else ctx.fillRect(x, y, exitCell, exitCell);
    }
    // the front: cells about to go flash the accent and shrink into their centers
    ctx.fillStyle = pal.accent;
    for (let i = 0; i < front.length; i += 3) {
      const s = exitCell * front[i + 2];
      ctx.globalAlpha = 0.15 + 0.45 * front[i + 2];
      ctx.fillRect(front[i] + (exitCell - s) / 2, front[i + 1] + (exitCell - s) / 2, s, s);
    }
    ctx.globalAlpha = 1;

    // the pixel name lets go as dust, letter by letter, drifting up and fading
    if (name) {
      const n = name;
      for (let k = 0; k < n.ink.length; k++) {
        if (!n.ink[k]) continue;
        const life = t - n.delay[k];
        const i = k % n.cols;
        const j = (k / n.cols) | 0;
        let x = n.x + i * n.cell;
        let y = n.y + j * n.cell;
        let s = n.dot;
        if (life > 0) {
          const f = smooth(0, 0.85, life);
          if (f >= 1) continue;
          x += n.vx[k] * life + Math.sin(life * 6 + n.seed[k]) * 10 * dpr * life;
          y += n.vy[k] * life - 120 * dpr * life * life;
          s = Math.max(1, n.dot * (1 - 0.65 * f));
          ctx.globalAlpha = 1 - f;
          ctx.fillStyle = life < 0.22 ? pal.ink : pal.accent;
        } else {
          ctx.globalAlpha = 1;
          ctx.fillStyle = pal.ink;
        }
        ctx.fillRect(x, y, s, s);
      }
      ctx.globalAlpha = 1;
    }
    return t * 1000 < EXIT_MS;
  };

  const frame = (now: number) => {
    const dt = Math.min(0.1, (now - prev) / 1000);
    prev = now;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!name && fontsIn) name = measureName(dpr);

    if (exitAt) {
      if (!drawExit(now)) return finish();
      return requestAnimationFrame(frame);
    }

    const e = now - t0;
    const goal = Math.min(target(now), e / MIN_MS);
    shown += (goal - shown) * (1 - Math.exp(-dt / 0.22));
    if (goal >= 1 && shown > 0.996) shown = 1;
    const pct = Math.floor(shown * 100);
    count.textContent = String(pct);
    count.style.fontStretch = `${75 + shown * 50}%`;
    bar.style.transform = `scaleX(${shown})`;

    for (const r of rows) {
      const age = e - r.at;
      if (age < 0) continue;
      const k = clamp(age / 420);
      const status = r.t.p >= 1 ? "ok" : "|/-\\"[((e / 110) | 0) % 4];
      const text = `${r.t.label}|${r.t.detail}|${status}`;
      if (text === r.shown && k >= 1) continue;
      const [a, b, c] = text.split("|");
      r.cells[0].textContent = decode(a, k);
      r.cells[1].textContent = decode(b, k);
      r.cells[2].textContent = k >= 1 ? c : decode(c, k);
      r.cells[2].toggleAttribute("data-ok", r.t.p >= 1);
      r.shown = k >= 1 ? text : "";
    }

    if (name) drawName(now, shown);

    if (shown >= 1) {
      if (!doneAt) {
        doneAt = now;
        title.textContent = "Resolved.";
      }
      if (now - doneAt > 420) startExit(now);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  function finish() {
    removeEventListener("resize", onResize);
    if (active) {
      active = false;
      document.documentElement.removeAttribute("data-loading");
      if (root) root.inert = false;
      waiters.splice(0).forEach((r) => r());
    }
    el?.remove();
  }
}
