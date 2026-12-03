import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { loaderActive } from "@/lib/loader";
import { useReducedMotionPref } from "@/lib/use-media";
import { realmStore } from "@/lib/realm";
import { play } from "@/lib/sound";
import { grab } from "./cat-drag";

/*
  A pixel cat that lives at the edges of the page. Every so often it peeks in from the bottom,
  the top (hanging upside down by its paws), or around the left or right edge: ears and eyes
  first, a look around, then the paws. Its eyes follow the pointer, it blinks and flicks an ear,
  and after a few seconds it ducks back out.
  Catch it (click or tap) and it meows, hearts pop, it says something and dashes off. Catches
  are counted; on the third in one visit it gives up and moves in: it curls up asleep in the
  bottom-right corner for the rest of the visit, and petting it purrs.
  Drag it instead and it holds on to its edge: it stretches toward the pointer, squeezes its eyes
  shut and cries (tears, a wail, "let go!"). Let go and it springs back, sulks and leaves. Pull
  hard enough and it loses its grip and is thrown: it does not stay on the pointer but flies off
  as hard as it was dragged, spinning, falling and still crying (cat-drag.ts). The sleeper can be thrown too;
  it comes back to its corner a little later.
  It never comes while a case study, a dialog or the phone menu is open, while the tab is hidden,
  over a control, over the pointer or over the hero copy. Reduced motion: no cat.
  The sprite is drawn from pixel maps as SVG rects filled with theme tokens, so it is a white cat
  on the dark theme and a black cat on the light one. Motion is transform and opacity only.
*/

/* o outline, b fur, i inner ear, m stripes and whiskers, e eye, n nose */
const HEAD = [
  ".oo..................oo.",
  ".obo................obo.",
  ".obbo..............obbo.",
  ".obibo............obibo.",
  ".obiibo..........obiibo.",
  ".obiiiboooooooooobiiibo.",
  "obbiiibbbbbbbbbbbbiiibbo",
  "obbbbbbbbmbbbbmbbbbbbbbo",
  "obbbbbbbbbmbbmbbbbbbbbbo",
  "obbbbbbbbbbbbbbbbbbbbbbo",
  "obbeeebbbbbbbbbbbbeeebbo",
  "obbeeebbbbbbbbbbbbeeebbo",
  "obbeeebbbbbbbbbbbbeeebbo",
  "ommbbbbbbbbnnbbbbbbbbmmo",
  "obbmmbbbbobooboobbbmmbbo",
  "obbbbbbbbbobbobbbbbbbbbo",
  ".obbbbbbbbbbbbbbbbbbbbo.",
  "..ooooobbbbbbbbbbooooo..",
  ".obbbbbobbbbbbbbobbbbbo.",
  "obobobobbbbbbbbbbobobobo",
  "obbbbbbobbbbbbbbobbbbbbo",
];
const SLEEP = [
  "...o.....o..............",
  "..obo...obo.............",
  "..obbo.obbo.............",
  ".obbbbobbbboooooooo.....",
  ".obbbbbbbbbbbbbmbbbo....",
  "obbbbbbbbbbbbbbbmbbbo...",
  "obobbbbobbbbbbbbbmbbbo..",
  "obboobboobbbbbbbbbbbbo..",
  "obbbbbnbbbbbbbbbbbbbbbo.",
  ".obbbbbbbbbbbbbbbbbbbbo.",
  "..oooobbbbbbbbbbbbbbbbbo",
  ".ommmmoooooooooobbbbbbbo",
  ".ommmmmmmmmmmmmmmobbbbbo",
  "..oooooooooooooooooooooo",
];
const HEART = [".oo.oo.", "ooooooo", "ooooooo", ".ooooo.", "..ooo..", "...o..."];
const ZED = ["ooo", ".o.", "ooo"];

const FILL: Record<string, string> = {
  o: "var(--canvas)",
  b: "var(--ink)",
  i: "var(--muted)",
  m: "var(--muted)",
  e: "var(--accent)",
  n: "var(--accent)",
};

type Run = { x: number; y: number; w: number; c: string };

/* one rect per horizontal run of a color */
function toRuns(map: string[], x0 = 0, x1 = Infinity, y0 = 0, y1 = Infinity): Run[] {
  const out: Run[] = [];
  map.forEach((row, y) => {
    if (y < y0 || y > y1) return;
    let x = Math.max(0, x0);
    const end = Math.min(row.length - 1, x1);
    while (x <= end) {
      const c = row[x];
      let w = 1;
      while (x + w <= end && row[x + w] === c) w++;
      if (c !== ".") out.push({ x, y, w, c });
      x += w;
    }
  });
  return out;
}

const HEAD_BODY = toRuns(HEAD, 0, Infinity, 5);
const EAR_L = toRuns(HEAD, 0, 11, 0, 4);
const EAR_R = toRuns(HEAD, 12, 23, 0, 4);
const SLEEP_EAR = toRuns(SLEEP, 0, 11, 0, 2);
const SLEEP_REST = [...toRuns(SLEEP, 0, Infinity, 3), ...toRuns(SLEEP, 12, Infinity, 0, 2)];
const HEART_RUNS = toRuns(HEART);
const ZED_RUNS = toRuns(ZED);

/* each run overlaps the next by a sliver: stretched or tilted (dragged, thrown), abutting crisp
   rects leave hairline gaps between the rows; the later rect paints over the overlap */
function Rects({ runs, fill }: { runs: Run[]; fill?: string }) {
  return runs.map((r) => <rect key={`${r.x}-${r.y}`} x={r.x} y={r.y} width={r.w + 0.12} height={1.12} fill={fill ?? FILL[r.c]} />);
}

/* the eyes: left at columns 3-5, right at 18-20, rows 10-12 */
const EYES = [3, 18];

type Edge = "bottom" | "top" | "left" | "right";
type Peek = { id: number; edge: Edge; x: number; y: number; px: number };
type Home = { id: number; px: number };
type Bubble = { id: number; text: string; note?: string; style: CSSProperties };

const ANGLE: Record<Edge, number> = { bottom: 0, top: 180, left: 90, right: -90 };
const INWARD: Record<Edge, [number, number]> = { bottom: [0, -1], top: [0, 1], left: [1, 0], right: [-1, 0] };
const LINES = [
  "mrrp! you found me",
  "ok ok, I’ll go",
  "no bugs here, I checked",
  "meow. that’s “hire him” in cat",
  "I approve this portfolio",
  "pspsps? rude.",
  "you’re quick",
];
const PURRS = ["purrrr", "five more minutes", "mrrrp", "zzz, hire him, zzz"];
const CRIES = ["nooo", "let go!", "mrrRAOW", "not the tail!", "I was only looking", "put me down"];
const WAILS = ["waaaaah!", "mrrROWWW", "byeeeee"];

const COUNT_KEY = "pixel-cat-catches";
const HOME_KEY = "pixel-cat-home";
const SESSION_KEY = "pixel-cat-session";

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T,>(items: T[]) => items[Math.floor(Math.random() * items.length)];

/* storage can throw (private modes, sandboxed frames): the cat then just forgets */
type Kind = "local" | "session";
const storage = (k: Kind) => (k === "local" ? localStorage : sessionStorage);
function readNumber(k: Kind, key: string) {
  try {
    return Number(storage(k).getItem(key)) || 0;
  } catch {
    return 0;
  }
}
function write(k: Kind, key: string, value: string | null) {
  try {
    if (value === null) storage(k).removeItem(key);
    else storage(k).setItem(key, value);
  } catch {
    /* private mode */
  }
}

/* runs a WAAPI animation and keeps its end state as inline style */
async function run(el: Element | null, frames: Keyframe[], opts: KeyframeAnimationOptions) {
  if (!el) return;
  const a = el.animate(frames, { fill: "forwards", ...opts });
  try {
    await a.finished;
    a.commitStyles();
  } catch {
    /* cancelled */
  }
  a.cancel();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* the page is busy with something the cat should not interrupt */
function blocked() {
  return (
    document.hidden ||
    realmStore.get() ||
    loaderActive() ||
    !!document.querySelector("dialog[open], [aria-controls='mobile-menu'][aria-expanded='true']")
  );
}

const AVOID = "a[href], button, input, textarea, select, summary, label, [role='button'], [data-hero-copy], [data-hero-name], [data-cat-avoid]";
/* never covered, whatever their size */
const HARD = "[data-hero-copy], [data-hero-name], [data-cat-avoid]";

/* a control the cat would hide: anything small; a full-width row only where its own small parts (an icon, a chip) sit */
function covers(hit: Element | null) {
  if (!hit) return false;
  const control = hit.closest(AVOID);
  if (!control) return false;
  if (control.matches(HARD)) return true;
  return control.getBoundingClientRect().width < 480 || hit.getBoundingClientRect().width < 160;
}

/* is there a line of text right at this point (not just inside a text block's box) */
function onText(hit: Element | null, x: number, y: number) {
  if (!hit) return false;
  for (const n of hit.childNodes) {
    if (n.nodeType !== Node.TEXT_NODE || !n.textContent?.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    for (const b of range.getClientRects()) if (x >= b.left - 6 && x <= b.right + 6 && y >= b.top - 6 && y <= b.bottom + 6) return true;
  }
  return false;
}

export default function PixelCat() {
  const reduce = useReducedMotionPref();
  const layerRef = useRef<HTMLDivElement>(null);
  const fxRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const catRef = useRef<HTMLButtonElement>(null);
  const pupilsRef = useRef<SVGGElement>(null);
  const lidsRef = useRef<SVGGElement>(null);
  const happyRef = useRef<SVGGElement>(null);
  const cryRef = useRef<SVGGElement>(null);
  const earLRef = useRef<SVGGElement>(null);
  const earRRef = useRef<SVGGElement>(null);
  const homeRef = useRef<HTMLButtonElement>(null);
  const zedsRef = useRef<HTMLDivElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);

  const [peek, setPeek] = useState<Peek | null>(null);
  const [home, setHome] = useState<Home | null>(null);
  const [bubble, setBubble] = useState<Bubble | null>(null);
  const [status, setStatus] = useState("");

  // shared between the scheduler, the peek and the click handlers
  const life = useRef({
    busy: false,
    caught: false,
    leave: null as null | (() => void),
    pointer: { x: -1e4, y: -1e4 },
    done: () => {},
    session: 0,
    home: false,
    // a drag in progress, the press that started one (so its click is not a catch), what the
    // peek does once a drag lets go, and the cleanup for a drag or a throw still flying
    grabbed: false,
    dragged: false,
    afterHold: null as null | (() => void),
    stopHold: null as null | (() => void),
    comeBack: 0,
  });
  const tearAt = useRef(0);

  /* scheduler: counts time only while nothing blocks, then picks a free spot on an edge */
  useEffect(() => {
    if (reduce) return;
    const L = life.current;
    L.session = readNumber("session", SESSION_KEY);
    L.home = readNumber("session", HOME_KEY) > 0;
    let elapsed = 0;
    let next = rand(5000, 9000);
    let id = 0;
    let homeTimer = 0;
    let settled = false;
    const moveIn = (delay: number) => {
      if (settled) return;
      settled = true;
      homeTimer = window.setTimeout(() => setHome({ id: Date.now(), px: innerWidth >= 768 ? 4 : 3 }), delay);
    };

    const onMove = (e: PointerEvent) => {
      L.pointer.x = e.clientX;
      L.pointer.y = e.clientY;
    };
    document.addEventListener("pointermove", onMove, { passive: true });

    const spot = (forced?: Edge): Peek | null => {
      const layer = layerRef.current;
      if (!layer) return null;
      const vw = layer.clientWidth;
      const vh = layer.clientHeight;
      const px = vw >= 1280 ? 5 : vw >= 768 ? 4 : 3;
      const W = 24 * px;
      const H = 21 * px;
      // first look for a spot with no text under it; failing that, any spot that keeps off headings
      for (let tries = 0; tries < 24; tries++) {
        const strict = tries < 14;
        const r = Math.random();
        const edge: Edge = forced ?? (r < 0.34 ? "bottom" : r < 0.58 ? "top" : r < 0.79 ? "left" : "right");
        const along = edge === "top" || edge === "bottom";
        const x = along ? Math.round(rand(0.12, 0.88) * vw) : edge === "left" ? 0 : vw;
        const y = along ? (edge === "top" ? 0 : vh) : Math.round(rand(0.22, 0.78) * vh);
        // where the cat will be, in viewport coordinates
        const box = along
          ? { l: x - W / 2, t: edge === "top" ? 0 : vh - H, w: W, h: H }
          : { l: edge === "left" ? 0 : vw - H, t: y - W / 2, w: H, h: W };
        if (along ? box.l < 4 || box.l + box.w > vw - 4 : box.t < 64 || box.t + box.h > vh - 4) continue;
        // not under the pointer
        const p = L.pointer;
        if (p.x > box.l - 70 && p.x < box.l + box.w + 70 && p.y > box.t - 70 && p.y < box.t + box.h + 70) continue;
        // not over a control, the focused element or the hero copy
        let clear = true;
        for (let i = 0; i < 4 && clear; i++) {
          for (let j = 0; j < 4 && clear; j++) {
            const hx = box.l + ((i + 0.5) / 4) * box.w;
            const hy = box.t + ((j + 0.5) / 4) * box.h;
            const hit = document.elementFromPoint(hx, hy);
            const focused = document.activeElement;
            if (covers(hit) || (hit && focused?.matches(AVOID) && focused.contains(hit))) clear = false;
            else if (onText(hit, hx, hy) && (strict || hit?.closest("h1, h2, h3"))) clear = false;
          }
        }
        if (clear) return { id: ++id, edge, x, y, px };
      }
      return null;
    };

    const tick = window.setInterval(() => {
      if (L.busy) {
        if (blocked()) L.leave?.();
        return;
      }
      if (L.home || blocked()) return;
      elapsed += 500;
      if (elapsed < next) return;
      const s = spot();
      if (!s) {
        next = elapsed + 2000;
        return;
      }
      L.busy = true;
      setPeek(s);
    }, 500);

    L.done = () => {
      L.busy = false;
      L.leave = null;
      elapsed = 0;
      next = rand(10000, 18000);
      setPeek(null);
      if (L.home) moveIn(700);
    };

    // a visit that already caught it three times: it is asleep in its corner
    if (L.home) moveIn(2500);

    if (import.meta.env.DEV) {
      const w = window as unknown as Record<string, unknown>;
      w.__peekCat = (edge?: Edge) => {
        if (L.busy || L.home) return "busy";
        const s = spot(edge);
        if (!s) return "no free spot";
        L.busy = true;
        setPeek(s);
        return s;
      };
      w.__catHome = () => {
        L.home = true;
        moveIn(0);
      };
      w.__catReset = () => {
        write("local", COUNT_KEY, null);
        write("session", HOME_KEY, null);
        write("session", SESSION_KEY, null);
        clearTimeout(homeTimer);
        L.home = false;
        L.session = 0;
        settled = false;
        setHome(null);
      };
    }

    return () => {
      clearInterval(tick);
      clearTimeout(homeTimer);
      document.removeEventListener("pointermove", onMove);
      L.leave = null;
      L.busy = false;
      if (import.meta.env.DEV) {
        const w = window as unknown as Record<string, unknown>;
        delete w.__peekCat;
        delete w.__catHome;
        delete w.__catReset;
      }
    };
  }, [reduce]);

  /* one peek: rise, look around, duck out; the eyes follow the pointer the whole time */
  useEffect(() => {
    if (!peek) return;
    const L = life.current;
    const cat = catRef.current;
    const wrap = wrapRef.current;
    if (!cat || !wrap) return;
    let alive = true;
    const timers: number[] = [];
    const later = (fn: () => void, ms: number) => timers.push(window.setTimeout(() => alive && fn(), ms));
    L.caught = false;

    // pupils: one pixel left or right, top or bottom of the eye, in the cat's own frame
    const angle = (ANGLE[peek.edge] * Math.PI) / 180;
    const look = (x: number, y: number) => {
      const r = wrap.getBoundingClientRect();
      const dx = x - (r.left + r.width / 2);
      const dy = y - (r.top + r.height / 2);
      const lx = dx * Math.cos(angle) + dy * Math.sin(angle);
      const ly = -dx * Math.sin(angle) + dy * Math.cos(angle);
      const px = Math.abs(lx) < 50 ? 0 : Math.sign(lx);
      const py = ly < -30 ? 0 : 1;
      pupilsRef.current?.setAttribute("transform", `translate(${px} ${py - 1})`);
    };
    const onMove = (e: PointerEvent) => look(e.clientX, e.clientY);
    document.addEventListener("pointermove", onMove, { passive: true });
    look(L.pointer.x, L.pointer.y);

    const blink = () => {
      if (L.caught) return;
      lidsRef.current?.animate({ opacity: [1, 1] }, { duration: 140 });
      later(blink, rand(1300, 3000));
    };
    const twitch = () => {
      if (L.caught) return;
      const ear = Math.random() < 0.5 ? earLRef.current : earRRef.current;
      const deg = ear === earLRef.current ? -14 : 14;
      ear?.animate({ transform: ["rotate(0deg)", `rotate(${deg}deg)`, "rotate(0deg)", `rotate(${deg * 0.6}deg)`, "rotate(0deg)"] }, { duration: 360, easing: "steps(5, jump-none)" });
      later(twitch, rand(1500, 3200));
    };

    let leaving = false;
    const leave = async (fast = false) => {
      if (leaving || L.grabbed) return;
      leaving = true;
      if (cat.contains(document.activeElement)) document.getElementById("main")?.focus({ preventScroll: true });
      await run(cat, [{ transform: getComputedStyle(cat).transform }, { transform: "translateY(100%)" }], {
        duration: fast ? 220 : 420,
        easing: "cubic-bezier(0.55, 0, 0.75, 0.2)",
      });
      if (!alive) return;
      // grabbed on its way out: it stays, held, and leaves again once let go
      if (L.grabbed) {
        leaving = false;
        return;
      }
      L.done();
    };
    L.leave = () => leave(true);
    // let go of after a drag: it sulks a moment, then goes
    L.afterHold = () => later(() => leave(), rand(900, 1400));

    (async () => {
      // ears and eyes first, a look around, then the paws on the edge
      await run(cat, [{ transform: "translateY(100%)" }, { transform: "translateY(46%)" }], { duration: 520, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
      if (!alive || L.caught || L.grabbed) return;
      later(blink, 380);
      later(twitch, 900);
      await sleep(rand(650, 1000));
      if (!alive || L.caught || L.grabbed) return;
      await run(cat, [{ transform: "translateY(46%)" }, { transform: "translateY(-6%)", offset: 0.7 }, { transform: "translateY(0%)" }], {
        duration: 460,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      });
      if (!alive || L.caught || L.grabbed) return;
      later(() => !L.caught && leave(), rand(2800, 4200));
    })();

    return () => {
      alive = false;
      L.afterHold = null;
      timers.forEach(clearTimeout);
      document.removeEventListener("pointermove", onMove);
    };
  }, [peek]);

  /* the sleeper: rises into its corner, and its Zs drift up for as long as it stays */
  useEffect(() => {
    if (home === null) return;
    const anims: Animation[] = [];
    run(homeRef.current, [{ transform: "translateY(100%)" }, { transform: "translateY(0%)" }], { duration: 700, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
    zedsRef.current?.querySelectorAll("svg").forEach((z, i) => {
      anims.push(
        z.animate(
          [
            { transform: "translate(0px, 0px) scale(0.6)", opacity: 0 },
            { transform: "translate(5px, -14px) scale(0.9)", opacity: 1, offset: 0.3 },
            { transform: "translate(14px, -38px) scale(1.15)", opacity: 0 },
          ],
          { duration: 2700, delay: 900 + i * 900, iterations: Infinity, easing: "linear" },
        ),
      );
    });
    return () => anims.forEach((a) => a.cancel());
  }, [home]);

  /* a throw still flying, or a sleeper on its way back, stops with the cat */
  useEffect(() => {
    const L = life.current;
    return () => {
      L.stopHold?.();
      clearTimeout(L.comeBack);
    };
  }, []);

  /* clear the bubble a moment after it appears */
  useEffect(() => {
    if (!bubble) return;
    const el = bubbleRef.current;
    if (el) {
      const r = el.getBoundingClientRect();
      const nudge = r.left < 12 ? 12 - r.left : r.right > innerWidth - 12 ? innerWidth - 12 - r.right : 0;
      if (nudge) el.style.marginLeft = `${nudge}px`;
      el.animate(
        [
          { transform: "scale(0.6)", opacity: 0 },
          { transform: "scale(1)", opacity: 1 },
        ],
        { duration: 200, easing: "steps(4, jump-end)" },
      );
    }
    const t = window.setTimeout(() => setBubble((b) => (b?.id === bubble.id ? null : b)), 1900);
    return () => clearTimeout(t);
  }, [bubble]);

  const hearts = (from: DOMRect, n: number, inward: [number, number]) => {
    const fx = fxRef.current;
    if (!fx) return;
    const cx = from.left + from.width / 2;
    const cy = from.top + from.height / 2;
    for (let i = 0; i < n; i++) {
      const s = Math.round(rand(2, 4));
      const el = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      el.setAttribute("viewBox", "0 0 7 6");
      el.setAttribute("width", String(7 * s));
      el.setAttribute("height", String(6 * s));
      el.setAttribute("shape-rendering", "crispEdges");
      el.style.cssText = `position:absolute;left:${cx - 3.5 * s}px;top:${cy - 3 * s}px;pointer-events:none`;
      el.innerHTML = HEART_RUNS.map((r) => `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="1" fill="var(--accent)"/>`).join("");
      fx.appendChild(el);
      // away from the edge the cat is on, in a fan
      const a = Math.atan2(inward[1], inward[0]) + rand(-1.1, 1.1);
      const d = rand(60, 140);
      const dx = Math.cos(a) * d;
      const dy = Math.sin(a) * d;
      el.animate(
        [
          { transform: "translate(0px, 0px) scale(0.4)", opacity: 0 },
          { transform: `translate(${dx * 0.5}px, ${dy * 0.5}px) scale(1)`, opacity: 1, offset: 0.35 },
          { transform: `translate(${dx}px, ${dy - 24}px) scale(0.9)`, opacity: 0 },
        ],
        { duration: rand(800, 1200), delay: i * 45, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "forwards" },
      ).finished.then(
        () => el.remove(),
        () => el.remove(),
      );
    }
  };

  /* the bubble sits next to the cat, upright, inside the screen */
  const bubbleAt = (r: DOMRect, edge: Edge | "home"): CSSProperties => {
    const gap = 10;
    if (edge === "bottom") return { left: r.left + r.width / 2, bottom: innerHeight - r.top + gap, translate: "-50% 0" };
    if (edge === "top") return { left: r.left + r.width / 2, top: r.bottom + gap, translate: "-50% 0" };
    if (edge === "left") return { left: r.right + gap, top: r.top + r.height / 2, translate: "0 -50%" };
    if (edge === "right") return { right: innerWidth - r.left + gap, top: r.top + r.height / 2, translate: "0 -50%" };
    return { right: innerWidth - r.right, bottom: innerHeight - r.top + gap };
  };

  const say = (text: string, note: string | undefined, style: CSSProperties) => {
    setBubble({ id: Date.now(), text, note, style });
    setStatus(note ? `${text}. ${note}` : text);
  };

  /* tears: pixel drops thrown off both eyes, falling in screen space (so a flying cat leaves a trail) */
  const weep = (root: Element | null, size: number, every: number) => {
    const fx = fxRef.current;
    if (!root || !fx) return;
    const now = performance.now();
    if (now - tearAt.current < every) return;
    tearAt.current = now;
    const face = root.getBoundingClientRect();
    root.querySelectorAll("[data-eye]").forEach((eye) => {
      const r = eye.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const dx = x - (face.left + face.width / 2);
      const side = (Math.abs(dx) > 2 ? Math.sign(dx) : Math.random() < 0.5 ? -1 : 1) * rand(0.03, 0.15);
      const lift = rand(-0.17, -0.04);
      const dur = rand(600, 900);
      const at = (t: number) => `translate(${side * t}px, ${lift * t + 0.00055 * t * t}px)`;
      const el = document.createElement("span");
      el.style.cssText = `position:absolute;left:${x - size / 2}px;top:${y}px;width:${size}px;height:${Math.round(size * 1.5)}px;background:var(--accent);pointer-events:none`;
      fx.appendChild(el);
      el.animate(
        [
          { transform: at(0), opacity: 1 },
          { transform: at(dur / 3), opacity: 1, offset: 1 / 3 },
          { transform: at((dur * 2) / 3), opacity: 0.8, offset: 2 / 3 },
          { transform: at(dur), opacity: 0 },
        ],
        { duration: dur, easing: "linear", fill: "forwards" },
      ).finished.then(
        () => el.remove(),
        () => el.remove(),
      );
    });
  };

  /* a bubble beside the cat, clear of where a pull stretches it */
  const bubbleBeside = (r: DOMRect, edge: Edge | "home"): CSSProperties => {
    const gap = 12;
    if (edge === "home") return { right: innerWidth - r.left + gap, bottom: innerHeight - r.bottom + 8 };
    if (edge === "left" || edge === "right") {
      const x = edge === "left" ? { left: r.left + 8 } : { right: innerWidth - r.right + 8 };
      return r.top > 90 ? { ...x, bottom: innerHeight - r.top + gap } : { ...x, top: r.bottom + gap };
    }
    const x = r.right + 220 < innerWidth ? { left: r.right + gap } : { right: innerWidth - r.left + gap };
    return edge === "bottom" ? { ...x, bottom: innerHeight - r.top - 28 } : { ...x, top: r.bottom - 28 };
  };

  /* press on the peeking cat: a click still catches it, a drag pulls it off its edge */
  const onCatDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const L = life.current;
    L.dragged = false;
    const cat = catRef.current;
    const wrap = wrapRef.current;
    if (!peek || !cat || !wrap || L.caught || L.grabbed || e.button !== 0) return;
    const p = peek;
    L.stopHold = grab(e.nativeEvent, {
      el: cat,
      frame: wrap,
      angle: ANGLE[p.edge],
      onStart: () => {
        L.grabbed = true;
        L.dragged = true;
        cryRef.current?.setAttribute("opacity", "1");
        play("cry");
        say(pick(CRIES), undefined, bubbleBeside(wrap.getBoundingClientRect(), p.edge));
      },
      onFrame: (state, k) => {
        if (state === "pull" && k > 0.45) play("cry");
        weep(cat, p.px, state === "fly" ? 60 : 240 - 150 * k);
      },
      onRelease: () => {
        L.grabbed = false;
        L.stopHold = null;
        say("hmph.", undefined, bubbleBeside(wrap.getBoundingClientRect(), p.edge));
        window.setTimeout(() => cryRef.current?.setAttribute("opacity", "0"), 500);
        L.afterHold?.();
      },
      onThrow: () => {
        L.caught = true;
        L.leave = null;
        play("cry", 2);
        say(pick(WAILS), undefined, bubbleBeside(cat.getBoundingClientRect(), p.edge));
      },
      onGone: () => {
        L.grabbed = false;
        L.stopHold = null;
        setStatus("The cat lost its grip and floated off the page");
        L.done();
      },
    });
  };

  /* the sleeper holds on too; thrown, it moves back into its corner a little later */
  const onHomeDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const L = life.current;
    L.dragged = false;
    const el = homeRef.current;
    const frame = el?.parentElement;
    if (!home || !el || !frame || L.grabbed || e.button !== 0) return;
    const hp = home.px;
    L.stopHold = grab(e.nativeEvent, {
      el,
      frame,
      angle: 0,
      onStart: () => {
        L.grabbed = true;
        L.dragged = true;
        if (zedsRef.current) zedsRef.current.style.opacity = "0";
        play("cry");
        say(pick(CRIES), undefined, bubbleBeside(el.getBoundingClientRect(), "home"));
      },
      onFrame: (state, k) => {
        if (state === "pull" && k > 0.45) play("cry");
        weep(el, hp, state === "fly" ? 60 : 240 - 150 * k);
      },
      onRelease: () => {
        L.grabbed = false;
        L.stopHold = null;
        say("hmph. zzz", undefined, bubbleBeside(el.getBoundingClientRect(), "home"));
        window.setTimeout(() => {
          if (zedsRef.current) zedsRef.current.style.opacity = "";
        }, 1200);
      },
      onThrow: () => {
        play("cry", 2);
        say(pick(WAILS), undefined, bubbleBeside(el.getBoundingClientRect(), "home"));
      },
      onGone: () => {
        L.grabbed = false;
        L.stopHold = null;
        setStatus("The cat lost its grip and floated off the page");
        setHome(null);
        L.comeBack = window.setTimeout(() => setHome({ id: Date.now(), px: innerWidth >= 768 ? 4 : 3 }), rand(20000, 32000));
      },
    });
  };

  const onCatch = async () => {
    const L = life.current;
    const cat = catRef.current;
    const wrap = wrapRef.current;
    // the click that ends a drag is not a catch
    if (L.dragged) {
      L.dragged = false;
      return;
    }
    if (!peek || !cat || !wrap || L.caught || L.grabbed) return;
    L.caught = true;
    L.leave = null;
    play("meow");
    const total = readNumber("local", COUNT_KEY) + 1;
    write("local", COUNT_KEY, String(total));
    L.session += 1;
    write("session", SESSION_KEY, String(L.session));
    const movingIn = L.session >= 3;
    const r = wrap.getBoundingClientRect();
    hearts(r, 9, INWARD[peek.edge]);
    say(movingIn ? "fine, I live here now" : LINES[(total - 1) % LINES.length], movingIn ? undefined : `caught ${L.session} of 3`, bubbleAt(r, peek.edge));
    happyRef.current?.setAttribute("opacity", "1");
    // a happy hop, then off it goes
    await run(cat, [{ transform: getComputedStyle(cat).transform }, { transform: "translateY(-16%)" }, { transform: "translateY(0%)" }], {
      duration: 320,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    });
    await sleep(movingIn ? 1100 : 700);
    if (movingIn) {
      L.home = true;
      write("session", HOME_KEY, "1");
    }
    if (cat.isConnected) {
      if (cat.contains(document.activeElement)) document.getElementById("main")?.focus({ preventScroll: true });
      await run(cat, [{ transform: "translateY(0%)" }, { transform: "translateY(100%)" }], { duration: 200, easing: "cubic-bezier(0.55, 0, 0.75, 0.2)" });
    }
    L.done();
  };

  const onPet = () => {
    const L = life.current;
    const el = homeRef.current;
    if (L.dragged) {
      L.dragged = false;
      return;
    }
    if (!el || L.grabbed) return;
    play("purr");
    const r = el.getBoundingClientRect();
    hearts(r, 6, [0, -1]);
    say(pick(PURRS), undefined, bubbleAt(r, "home"));
    el.querySelector("[data-cat-ear]")?.animate({ transform: ["rotate(0deg)", "rotate(-14deg)", "rotate(0deg)"] }, { duration: 260, easing: "steps(3, jump-none)" });
  };

  if (reduce) return null;

  const px = peek?.px ?? 4;
  const W = 24 * px;
  const H = 21 * px;
  const hp = home?.px ?? 4;

  return (
    <div ref={layerRef} className="pointer-events-none fixed inset-0 z-[45] overflow-hidden">
      {peek && (
        <div
          ref={wrapRef}
          className="absolute"
          style={{
            left: peek.x - W / 2,
            top: peek.y - H,
            width: W,
            height: H,
            transform: `rotate(${ANGLE[peek.edge]}deg)`,
            transformOrigin: "50% 100%",
          }}
        >
          <button
            ref={catRef}
            type="button"
            data-sound="self"
            aria-label="A pixel cat is peeking in. Catch it"
            data-cursor="dot"
            onClick={onCatch}
            onPointerDown={onCatDown}
            className="group pointer-events-auto block h-full w-full cursor-pointer touch-none select-none rounded-[4px]"
            style={{ transform: "translateY(100%)" }}
          >
            <svg
              viewBox="0 0 24 21"
              width={W}
              height={H}
              shapeRendering="crispEdges"
              aria-hidden="true"
              className="block overflow-visible transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:-translate-y-[6%] group-active:scale-95"
            >
              <g ref={earLRef} style={{ transformBox: "fill-box", transformOrigin: "50% 100%" }}>
                <Rects runs={EAR_L} />
              </g>
              <g ref={earRRef} style={{ transformBox: "fill-box", transformOrigin: "50% 100%" }}>
                <Rects runs={EAR_R} />
              </g>
              <Rects runs={HEAD_BODY} />
              <g ref={pupilsRef} transform="translate(0 0)">
                {EYES.map((x) => (
                  <rect key={x} x={x + 1} y={11} width={1} height={2} fill="var(--canvas)" />
                ))}
              </g>
              {/* a blink: the lids close to a line */}
              <g ref={lidsRef} opacity={0}>
                {EYES.map((x) => (
                  <g key={x}>
                    <rect x={x} y={10} width={3} height={3} fill="var(--ink)" />
                    <rect x={x} y={11} width={3} height={1} fill="var(--canvas)" />
                  </g>
                ))}
              </g>
              {/* where tears start: under each eye */}
              {EYES.map((x) => (
                <rect key={x} data-eye x={x + 1} y={12} width={1} height={1} fill="none" />
              ))}
              {/* caught: happy ^ ^ eyes */}
              <g ref={happyRef} opacity={0}>
                {EYES.map((x) => (
                  <g key={x} fill="var(--canvas)">
                    <rect x={x} y={10} width={3} height={3} fill="var(--ink)" />
                    <rect x={x} y={11} width={1} height={1} />
                    <rect x={x + 1} y={10} width={1} height={1} />
                    <rect x={x + 2} y={11} width={1} height={1} />
                  </g>
                ))}
              </g>
              {/* dragged: eyes squeezed shut > <, mouth open in a wail */}
              <g ref={cryRef} opacity={0}>
                {EYES.map((x, k) => (
                  <g key={x}>
                    <rect x={x} y={10} width={3} height={3} fill="var(--ink)" />
                    <g fill="var(--canvas)">
                      <rect x={k === 0 ? x : x + 1} y={10} width={2} height={1} />
                      <rect x={k === 0 ? x + 2 : x} y={11} width={1} height={1} />
                      <rect x={k === 0 ? x : x + 1} y={12} width={2} height={1} />
                    </g>
                  </g>
                ))}
                <rect x={9} y={14} width={7} height={2} fill="var(--ink)" />
                <rect x={10} y={14} width={4} height={3} fill="var(--canvas)" />
                <rect x={11} y={15} width={2} height={2} fill="var(--accent)" />
              </g>
            </svg>
          </button>
        </div>
      )}

      {home !== null && (
        <div className="absolute bottom-0 right-4 md:right-8" style={{ width: 24 * hp, height: 14 * hp }}>
          <div ref={zedsRef} aria-hidden="true" className="absolute left-[18%] top-0">
            {[0, 1, 2].map((i) => (
              <svg
                key={i}
                viewBox="0 0 3 3"
                width={3 * hp}
                height={3 * hp}
                shapeRendering="crispEdges"
                className="absolute left-0 top-0 opacity-0"
              >
                <Rects runs={ZED_RUNS} fill="var(--muted)" />
              </svg>
            ))}
          </div>
          <button
            ref={homeRef}
            type="button"
            data-sound="self"
            aria-label="The pixel cat moved in and is asleep. Pet it"
            data-cursor="dot"
            onClick={onPet}
            onPointerDown={onHomeDown}
            className="group pointer-events-auto block h-full w-full cursor-pointer touch-none select-none rounded-[4px]"
            style={{ transform: "translateY(100%)" }}
          >
            <svg
              viewBox="0 0 24 14"
              width={24 * hp}
              height={14 * hp}
              shapeRendering="crispEdges"
              aria-hidden="true"
              className="block transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:-translate-y-[4%] group-active:scale-95"
            >
              <g data-cat-ear style={{ transformBox: "fill-box", transformOrigin: "50% 100%" }}>
                <Rects runs={SLEEP_EAR} />
              </g>
              <Rects runs={SLEEP_REST} />
              <rect data-eye x={3} y={7} width={1} height={1} fill="none" />
              <rect data-eye x={8} y={7} width={1} height={1} fill="none" />
            </svg>
          </button>
        </div>
      )}

      {bubble && (
        <div
          key={bubble.id}
          ref={bubbleRef}
          aria-hidden="true"
          className="absolute bg-ink px-3 py-2 font-mono text-[0.78rem] leading-snug text-canvas"
          style={{
            ...bubble.style,
            // stepped corners, like the sprite
            clipPath:
              "polygon(0 4px, 4px 4px, 4px 0, calc(100% - 4px) 0, calc(100% - 4px) 4px, 100% 4px, 100% calc(100% - 4px), calc(100% - 4px) calc(100% - 4px), calc(100% - 4px) 100%, 4px 100%, 4px calc(100% - 4px), 0 calc(100% - 4px))",
          }}
        >
          <p className="whitespace-nowrap">{bubble.text}</p>
          {bubble.note && <p className="mt-0.5 whitespace-nowrap opacity-60">{bubble.note}</p>}
        </div>
      )}

      <div ref={fxRef} aria-hidden="true" />
      <p role="status" className="sr-only">
        {status}
      </p>
    </div>
  );
}
