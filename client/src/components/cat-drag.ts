/*
  Dragging the pixel cat. Its paws hold the edge of the screen: pulled, it comes out, then
  stretches toward the pointer and shivers, and the further it is pulled the harder it resists
  (a rubber band). Let go early and it springs back onto its edge. Pull far enough, or yank it
  fast, and it loses its grip: from then on it no longer follows the pointer but is thrown, as
  hard as it was dragged (the pointer's speed, plus the snap of the stretch), spinning and
  falling under gravity, until it has left the screen: a flick sends it flying off, a slow pull
  makes it pop off and drop away.
  The cat is drawn in its own frame, rotated to the edge it is on, so the pull is turned into
  that frame: up is away from the edge. Transform only.
*/

export type Grab = {
  /* the cat: stretches in its own frame, from its paws */
  el: HTMLElement;
  /* its positioned holder, rotated by `angle`: flies in screen space once the cat is thrown */
  frame: HTMLElement;
  angle: number;
  /* the press became a drag */
  onStart: () => void;
  /* every frame while held (k: 0 to 1, how close it is to letting go) and while flying */
  onFrame: (state: "pull" | "fly", k: number) => void;
  /* let go before it lost its grip: it is back on its edge */
  onRelease: () => void;
  /* it lost its grip */
  onThrow: () => void;
  /* it has left the screen */
  onGone: () => void;
};

const SLOP = 6;
const GRAVITY = 0.0024; // px per ms², down the screen
const MAX_THROW = 7; // px per ms

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/* follows the pull 1:1 at first, then gives less and less, up to `r` */
const rubber = (x: number, r: number) => Math.sign(x) * r * (1 - Math.exp(-Math.abs(x) / r));

/* starts on pointerdown; returns a function that stops everything (unmount) */
export function grab(down: PointerEvent, g: Grab): () => void {
  const { el, frame } = g;
  const a = (g.angle * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  // screen to the cat's frame, and the screen direction away from its edge
  const local = (x: number, y: number) => [x * cos + y * sin, -x * sin + y * cos];
  const away = { x: sin, y: -cos };
  const W = el.offsetWidth;
  const H = el.offsetHeight;
  const LET_GO = H * 1.2;
  const x0 = down.clientX;
  const y0 = down.clientY;
  const ptr = { x: x0, y: y0, t: down.timeStamp, vx: 0, vy: 0, ix: 0, iy: 0 };
  let dragging = false;
  let thrown = false;
  let raf = 0;
  let base = 0; // how far below its edge the cat sat when it was grabbed
  const shape = { tx: 0, ty: 0, rot: 0, sx: 1, sy: 1 };
  let last = 0;

  try {
    el.setPointerCapture(down.pointerId);
  } catch {
    /* the pointer is already gone */
  }

  const begin = () => {
    dragging = true;
    // freeze it where it is (it may still be rising), then take over from the peek animation
    const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
    base = clamp(m.m42, 0, H);
    el.style.transformOrigin = "50% 100%";
    el.style.transform = `translate(0px, ${base}px)`;
    el.getAnimations().forEach((an) => an.cancel());
    shape.ty = base;
    g.onStart();
    last = performance.now();
    raf = requestAnimationFrame(pull);
  };

  const pull = (now: number) => {
    const dt = Math.min(40, now - last);
    last = now;
    const [lx, ly] = local(ptr.x - x0, ptr.y - y0);
    const up = -ly;
    // out of hiding freely, pushed back in only a little; past the edge it stretches instead
    const ty = up >= base ? 0 : up >= 0 ? base - up : Math.min(H, base + Math.min(H * 0.3, -up * 0.5));
    const out = Math.max(0, up - base);
    const sy = 1 + rubber(out, H * 0.5) / H;
    const k = Math.min(1, out / LET_GO);
    const target = {
      tx: rubber(lx, W * 0.3),
      ty,
      rot: clamp((lx / W) * 20, -24, 24),
      sx: 1 / Math.sqrt(sy),
      sy,
    };
    // a little lag, so it feels like it is being dragged against its will
    const f = 1 - Math.exp(-dt / 45);
    for (const key of ["tx", "ty", "rot", "sx", "sy"] as const) shape[key] += (target[key] - shape[key]) * f;
    // it shivers as it strains
    const strain = k > 0.12 ? k : 0;
    const rot = shape.rot + Math.sin(now / 22) * 2.4 * strain;
    const tx = shape.tx + Math.sin(now / 17) * 1.4 * strain;
    el.style.transform = `translate(${tx}px, ${shape.ty}px) rotate(${rot}deg) scale(${shape.sx}, ${shape.sy})`;
    g.onFrame("pull", k);

    // it lets go when pulled far enough, or yanked hard (the pointer still moving away fast)
    const fresh = performance.now() - ptr.t < 80;
    const [, vly] = local(ptr.vx, ptr.vy);
    if (out > LET_GO || (fresh && out > H * 0.3 && -vly > 1.6)) return fling();
    raf = requestAnimationFrame(pull);
  };

  const fling = () => {
    thrown = true;
    release();
    el.style.pointerEvents = "none";
    g.onThrow();
    // from here the holder flies: its center where the cat's center is, turned the way the cat is
    const r = el.getBoundingClientRect();
    const fx = frame.offsetLeft + frame.offsetWidth / 2;
    const fy = frame.offsetTop + frame.offsetHeight / 2;
    let X = r.left + r.width / 2 - fx;
    let Y = r.top + r.height / 2 - fy;
    let spin = g.angle + shape.rot;
    frame.style.transformOrigin = "50% 50%";
    frame.style.transform = `translate(${X}px, ${Y}px) rotate(${spin}deg)`;
    el.style.transformOrigin = "50% 50%";
    el.style.transform = "none";
    // it snaps back to its own shape as it pops off
    el.animate(
      [
        { transform: `scale(${shape.sx}, ${shape.sy})` },
        { transform: "scale(1.14, 0.86)", offset: 0.4 },
        { transform: "scale(0.96, 1.04)", offset: 0.7 },
        { transform: "scale(1, 1)" },
      ],
      { duration: 360, easing: "ease-out" },
    );

    // the throw: the drag's speed (the smoothed one lags the start of a yank, so the faster of
    // it and the last move), plus the snap of the stretch, always at least away from the edge
    const fresh = performance.now() - ptr.t < 80;
    const instant = Math.hypot(ptr.ix, ptr.iy) > Math.hypot(ptr.vx, ptr.vy);
    let vx = fresh ? (instant ? ptr.ix : ptr.vx) * 1.2 : 0;
    let vy = fresh ? (instant ? ptr.iy : ptr.vy) * 1.2 : 0;
    const snap = 0.7 + 0.6 * clamp((shape.sy - 1) / 0.5, 0, 1);
    const off = vx * away.x + vy * away.y;
    if (off < snap) {
      vx += away.x * (snap - off);
      vy += away.y * (snap - off);
    }
    const speed = Math.hypot(vx, vy);
    if (speed > MAX_THROW) {
      vx *= MAX_THROW / speed;
      vy *= MAX_THROW / speed;
    }
    // it spins with the sideways part of the throw, and faster the harder it is thrown
    const side = away.x * vy - away.y * vx;
    const turn = Math.sign(side) || (Math.random() < 0.5 ? -1 : 1);
    let w = clamp(side * 0.3, -1.4, 1.4) + turn * 0.08 * Math.min(speed, MAX_THROW);

    const t0 = performance.now();
    let prev = t0;
    const fly = (now: number) => {
      const dt = Math.min(40, now - prev);
      prev = now;
      const drag = Math.exp(-dt / 2500);
      vx *= drag;
      vy = vy * drag + GRAVITY * dt;
      X += vx * dt;
      Y += vy * dt;
      w *= Math.exp(-dt / 3000);
      spin += w * dt;
      frame.style.transform = `translate(${X}px, ${Y}px) rotate(${spin}deg)`;
      g.onFrame("fly", 1);
      const cx = fx + X;
      const cy = fy + Y;
      const m = Math.max(W, H);
      if (cx < -m || cx > innerWidth + m || cy < -m || cy > innerHeight + m || now - t0 > 9000) {
        raf = 0;
        g.onGone();
        return;
      }
      raf = requestAnimationFrame(fly);
    };
    raf = requestAnimationFrame(fly);
  };

  const onMove = (e: PointerEvent) => {
    if (thrown) return;
    const dt = e.timeStamp - ptr.t;
    if (dt > 0) {
      ptr.ix = (e.clientX - ptr.x) / dt;
      ptr.iy = (e.clientY - ptr.y) / dt;
      const k = Math.min(1, dt / 30);
      ptr.vx += (ptr.ix - ptr.vx) * k;
      ptr.vy += (ptr.iy - ptr.vy) * k;
    }
    ptr.x = e.clientX;
    ptr.y = e.clientY;
    ptr.t = e.timeStamp;
    if (!dragging && Math.hypot(ptr.x - x0, ptr.y - y0) > SLOP) begin();
  };

  const onUp = () => {
    release();
    if (!dragging || thrown) return;
    cancelAnimationFrame(raf);
    raf = 0;
    // back onto the edge with a wobble
    const from = el.style.transform;
    const squash = Math.min(0.14, (shape.sy - 1) * 0.3 + 0.06);
    el.animate(
      [
        { transform: from },
        { transform: `translate(0px, 0px) rotate(${-shape.rot * 0.35}deg) scale(${1 + squash}, ${1 - squash})`, offset: 0.35 },
        { transform: `translate(0px, 0px) rotate(${shape.rot * 0.12}deg) scale(${1 - squash * 0.4}, ${1 + squash * 0.4})`, offset: 0.65 },
        { transform: "translate(0px, 0px) rotate(0deg) scale(1, 1)" },
      ],
      { duration: 520, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    el.style.transform = "translateY(0%)";
    g.onRelease();
  };

  const release = () => {
    el.removeEventListener("pointermove", onMove);
    el.removeEventListener("pointerup", onUp);
    el.removeEventListener("pointercancel", onUp);
    el.removeEventListener("lostpointercapture", onUp);
    try {
      el.releasePointerCapture(down.pointerId);
    } catch {
      /* not captured */
    }
  };

  el.addEventListener("pointermove", onMove);
  el.addEventListener("pointerup", onUp);
  el.addEventListener("pointercancel", onUp);
  el.addEventListener("lostpointercapture", onUp);

  return () => {
    release();
    cancelAnimationFrame(raf);
  };
}
