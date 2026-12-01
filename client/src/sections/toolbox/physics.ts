import Matter from "matter-js";
import { play, soundStore } from "@/lib/sound";

/*
  The toolbox desk: keycaps strewn over a tray, seen from above. Matter.js slides them across
  it (no gravity, felt friction, they knock into each other); each key's height off the desk is
  integrated here, so keys rain down onto it, hop, get lifted over the others and thrown.
  A key is a wall with its cap sitting a few pixels up from it, always toward the top of the
  screen whatever angle the key lies at: that offset, the shadow and the scale with height are
  what make the flat DOM read as 3D. Only transforms and opacity change per frame.
  Loaded on demand.
*/

const { Engine, Bodies, Body, Composite, Mouse, MouseConstraint, Events } = Matter;

export type DeskHandle = {
  pause: () => void;
  resume: () => void;
  destroy: () => void;
  /* a hop: power 1 is a small jump, `delay` in ms */
  hop: (i: number, power?: number, delay?: number) => void;
  /* the key that was typed in full: a big spinning jump, and a ripple through the rest */
  cheer: (i: number) => void;
};

/* collision categories: the pointer can grab any key, keys in the air only meet the walls */
const MOUSE = 0x0001;
const KEY = 0x0002;
const WALL = 0x0004;
const GROUND = MOUSE | KEY | WALL;
const AIR = MOUSE | WALL;

const G = 14; // fall, in heights per second squared
const LIFT = 0.24; // a picked-up key's height

type K = {
  el: HTMLElement;
  cap: HTMLElement;
  shade: HTMLElement;
  body: Matter.Body;
  w: number;
  h: number;
  z: number;
  vz: number;
  depth: number;
  dropAt: number;
  shown: boolean;
  air: boolean;
  hover: boolean;
  press: boolean;
  lifted: boolean;
  litUntil: number;
  lit: boolean;
  hopAt: number;
  hopPower: number;
  kicked: number;
  last: string;
};

export function startDesk(
  container: HTMLElement,
  items: HTMLElement[],
  { draggable, onHover }: { draggable: boolean; onHover?: (i: number | null) => void },
): DeskHandle {
  const engine = Engine.create({ gravity: { x: 0, y: 0, scale: 0 }, positionIterations: 8, velocityIterations: 6 });
  const world = engine.world;
  const rand = (a: number, b: number) => a + Math.random() * (b - a);
  const unit = parseFloat(getComputedStyle(container).getPropertyValue("--u")) || 64;
  const D = unit * 0.085; // a resting cap's height over its wall, px

  let W = container.clientWidth;
  let H = container.clientHeight;
  const T = 400;
  const wall = (x: number, y: number, w: number, h: number) =>
    Bodies.rectangle(x, y, w, h, { isStatic: true, collisionFilter: { category: WALL, mask: KEY, group: 0 } });
  const walls = [wall(W / 2, H + T / 2, W + T * 2, T), wall(W / 2, -T / 2, W + T * 2, T), wall(-T / 2, H / 2, T, H + T * 2), wall(W + T / 2, H / 2, T, H + T * 2)];
  const placeWalls = () => {
    Body.setPosition(walls[0], { x: W / 2, y: H + T / 2 });
    Body.setPosition(walls[1], { x: W / 2, y: -T / 2 });
    Body.setPosition(walls[2], { x: -T / 2, y: H / 2 });
    Body.setPosition(walls[3], { x: W + T / 2, y: H / 2 });
  };
  Composite.add(world, walls);

  // keycaps come in standard widths: whole quarters of a unit, never less than one
  const quarter = unit / 4;
  items.forEach((el) => {
    el.style.width = "";
    const natural = el.offsetWidth;
    el.style.width = `${Math.max(unit, Math.ceil((natural - 0.5) / quarter) * quarter)}px`;
  });

  // where each key lands: the freest of a few dozen random spots, biggest keys placed first
  const placed: { x: number; y: number; w: number; h: number }[] = [];
  const spots: { x: number; y: number }[] = new Array(items.length);
  const bySize = items.map((el, i) => ({ i, area: el.offsetWidth * el.offsetHeight })).sort((a, b) => b.area - a.area);
  for (const { i } of bySize) {
    const w = items[i].offsetWidth;
    const h = items[i].offsetHeight;
    let best = { x: W / 2, y: H / 2 };
    let bestScore = Infinity;
    for (let n = 0; n < 48; n++) {
      const x = w + 16 > W ? W / 2 : rand(w / 2 + 8, W - w / 2 - 8);
      const y = rand(h / 2 + 8, Math.max(h / 2 + 9, H - h / 2 - 8));
      let score = 0;
      for (const p of placed) {
        const ox = Math.min(x + w / 2, p.x + p.w / 2) - Math.max(x - w / 2, p.x - p.w / 2) + 8;
        const oy = Math.min(y + h / 2, p.y + p.h / 2) - Math.max(y - h / 2, p.y - p.h / 2) + 8;
        if (ox > 0 && oy > 0) score += ox * oy;
      }
      if (score < bestScore) {
        bestScore = score;
        best = { x, y };
        if (score === 0) break;
      }
    }
    spots[i] = best;
    placed.push({ ...best, w, h });
  }

  const start = performance.now() + 60;
  const order = items.map((_, i) => i).sort(() => Math.random() - 0.5);
  const keys: K[] = items.map((el, i) => {
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const body = Bodies.rectangle(spots[i].x, spots[i].y, w, h, {
      chamfer: { radius: Math.min(w, h) * 0.2 },
      restitution: 0.35,
      friction: 0.08,
      frictionAir: 0.075,
      frictionStatic: 0.2,
      density: 0.002,
      collisionFilter: { category: KEY, mask: 0, group: 0 },
    });
    Body.setAngle(body, rand(-0.32, 0.32));
    return {
      el,
      cap: el.querySelector<HTMLElement>("[data-cap]")!,
      shade: el.querySelector<HTMLElement>("[data-shade]")!,
      body,
      w,
      h,
      z: rand(1.5, 2.1),
      vz: 0,
      depth: D,
      dropAt: start + order.indexOf(i) * 36,
      shown: false,
      air: true,
      hover: false,
      press: false,
      lifted: false,
      litUntil: 0,
      lit: false,
      hopAt: 0,
      hopPower: 0,
      kicked: 0,
      last: "",
    };
  });
  Composite.add(
    world,
    keys.map((k) => k.body),
  );
  const byBody = new Map(keys.map((k) => [k.body, k]));

  items.forEach((el) => {
    el.style.opacity = "0";
  });

  // with sound on, keys knock as they meet: a wooden tap scaled by how hard (throttled in lib/sound)
  Events.on(engine, "collisionStart", (e) => {
    if (!soundStore.get()) return;
    let hardest = 0;
    for (const pair of e.pairs) {
      if (pair.bodyA.isStatic || pair.bodyB.isStatic) continue;
      const a = pair.bodyA.velocity;
      const b = pair.bodyB.velocity;
      hardest = Math.max(hardest, Math.hypot(a.x - b.x, a.y - b.y));
    }
    if (hardest > 1.6) play("collide", hardest / 16);
  });

  /* pointer: grab and throw with a mouse; a press without moving pushes the key down */
  const ptr = { x: -1e4, y: -1e4, px: -1e4, py: -1e4, down: false, sx: 0, sy: 0, held: null as K | null };
  let mouseConstraint: Matter.MouseConstraint | null = null;
  const listeners: [EventTarget, string, EventListener][] = [];
  const on = (t: EventTarget, type: string, fn: EventListener) => {
    t.addEventListener(type, fn, { passive: true });
    listeners.push([t, type, fn]);
  };
  if (draggable) {
    const mouse = Mouse.create(container);
    // Matter listens to the wheel and blocks page scroll; give the wheel back to the page
    const m = mouse as unknown as { mousewheel: EventListener };
    container.removeEventListener("wheel", m.mousewheel);
    container.removeEventListener("mousewheel", m.mousewheel);
    container.removeEventListener("DOMMouseScroll", m.mousewheel);
    mouseConstraint = MouseConstraint.create(engine, { mouse, constraint: { stiffness: 0.2, damping: 0.1 } });
    mouseConstraint.collisionFilter = { category: MOUSE, mask: KEY, group: 0 };
    Composite.add(world, mouseConstraint);
    Events.on(mouseConstraint, "startdrag", (e) => {
      const k = byBody.get((e as unknown as { body: Matter.Body }).body);
      if (!k) return;
      ptr.held = k;
      ptr.sx = ptr.x;
      ptr.sy = ptr.y;
      k.press = true;
      k.el.dataset.drag = "true";
      container.dataset.dragging = "true";
      play("key", 0.7);
    });
    Events.on(mouseConstraint, "enddrag", (e) => {
      const k = byBody.get((e as unknown as { body: Matter.Body }).body);
      ptr.held = null;
      delete container.dataset.dragging;
      if (!k) return;
      delete k.el.dataset.drag;
      // a press springs back up with a little hop; a carried key just drops
      if (k.press) k.vz = 1.5;
      k.press = false;
      k.lifted = false;
      k.litUntil = performance.now() + 500;
    });
    const rect = () => container.getBoundingClientRect();
    on(container, "pointermove", ((e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const r = rect();
      ptr.x = e.clientX - r.left;
      ptr.y = e.clientY - r.top;
    }) as EventListener);
    on(container, "pointerleave", () => {
      ptr.x = ptr.px = -1e4;
      ptr.y = ptr.py = -1e4;
    });
    items.forEach((el, i) => {
      on(el, "pointerenter", ((e: PointerEvent) => {
        if (e.pointerType !== "mouse") return;
        keys[i].hover = true;
        onHover?.(i);
      }) as EventListener);
      on(el, "pointerleave", () => {
        keys[i].hover = false;
        onHover?.(null);
      });
    });
  }

  // a tap, Enter or Space flicks the key: it hops and slides off. `click` never fires for a touch
  // that turned into a page scroll, and mouse clicks belong to the drag above.
  const flicks = items.map((el, i) => {
    const flick = (e: Event) => {
      if (draggable && (e as PointerEvent).pointerType === "mouse") return;
      const k = keys[i];
      if (!k.shown) return;
      Body.setVelocity(k.body, { x: rand(-9, 9), y: rand(-9, 9) });
      Body.setAngularVelocity(k.body, rand(-0.25, 0.25));
      hop(i, 1.3);
    };
    el.addEventListener("click", flick);
    return flick;
  });

  const hop = (i: number, power = 1, delay = 0) => {
    const k = keys[i];
    if (!k?.shown || k.lifted) return;
    k.hopAt = performance.now() + delay;
    k.hopPower = power;
  };

  const ro = new ResizeObserver(() => {
    W = container.clientWidth;
    H = container.clientHeight;
    placeWalls();
  });
  ro.observe(container);

  let raf = 0;
  let last = 0;
  const step = (now: number) => {
    raf = requestAnimationFrame(step);
    const ms = Math.min(32, last ? now - last : 16.67);
    last = now;
    const dt = ms / 1000;
    Engine.update(engine, Math.min(ms, 1000 / 60));

    // a fast swipe through the desk shoves whatever it passes over
    const mvx = ptr.x - ptr.px;
    const mvy = ptr.y - ptr.py;
    const speed = ptr.px < -1e3 ? 0 : Math.hypot(mvx, mvy) / ms;
    ptr.px = ptr.x;
    ptr.py = ptr.y;
    if (ptr.held?.press && Math.hypot(ptr.x - ptr.sx, ptr.y - ptr.sy) > 5) {
      ptr.held.press = false;
      ptr.held.lifted = true;
    }

    for (const k of keys) {
      const b = k.body;
      if (now < k.dropAt) continue;
      if (!k.shown) {
        k.shown = true;
        b.collisionFilter.mask = AIR;
      }

      if (speed > 2.2 && !ptr.held && k.z < 0.05 && now - k.kicked > 220) {
        // distance from the key to this frame's stretch of pointer path
        const ax = ptr.x - mvx;
        const ay = ptr.y - mvy;
        const len2 = mvx * mvx + mvy * mvy || 1;
        const t = Math.max(0, Math.min(1, ((b.position.x - ax) * mvx + (b.position.y - ay) * mvy) / len2));
        const d = Math.hypot(b.position.x - (ax + mvx * t), b.position.y - (ay + mvy * t));
        if (d < Math.min(k.w, k.h) * 0.55 + 6) {
          k.kicked = now;
          const f = Math.min(2.4, speed) * 0.55;
          Body.setVelocity(b, { x: b.velocity.x + (mvx / Math.sqrt(len2)) * f * 9, y: b.velocity.y + (mvy / Math.sqrt(len2)) * f * 9 });
          Body.setAngularVelocity(b, b.angularVelocity + rand(-0.12, 0.12));
          k.vz = Math.max(k.vz, 1.1);
          k.litUntil = now + 450;
        }
      }

      if (k.hopAt && now >= k.hopAt) {
        k.hopAt = 0;
        k.vz = Math.max(k.vz, 2.2 * k.hopPower);
        k.litUntil = Math.max(k.litUntil, now + 380 + 400 * k.hopPower);
        play("key", 0.5 + 0.2 * k.hopPower);
      }

      // height: carried keys hover, the rest fall and settle with a short bounce
      if (k.lifted) {
        k.z += (LIFT - k.z) * (1 - Math.exp(-dt / 0.06));
        k.vz = 0;
      } else if (k.z > 0 || k.vz > 0) {
        k.vz -= G * dt;
        k.z += k.vz * dt;
        if (k.z <= 0) {
          const impact = -k.vz;
          k.z = 0;
          k.vz = impact > 1.1 ? impact * 0.26 : 0;
          if (impact > 0.6) play("key", Math.min(1, impact / 6));
        }
      }
      const air = k.z > 0.06;
      if (air !== k.air) {
        k.air = air;
        b.collisionFilter.mask = air ? AIR : GROUND;
        k.el.style.zIndex = air ? "2" : "";
      }

      // the cap's height: up a little under the pointer, almost flush when pressed
      const depthTo = k.press ? D * 0.22 : k.hover || k.lifted ? D * 1.35 : D;
      k.depth += (depthTo - k.depth) * (1 - Math.exp(-dt / (k.press ? 0.018 : 0.05)));

      const lit = k.hover || k.lifted || k.press || now < k.litUntil;
      if (lit !== k.lit) {
        k.lit = lit;
        if (lit) k.el.dataset.lit = "";
        else delete k.el.dataset.lit;
      }

      // escaped keys go back in the middle
      if (b.position.x < -60 || b.position.x > W + 60 || b.position.y < -60 || b.position.y > H + 60) {
        Body.setPosition(b, { x: W / 2, y: H / 2 });
        Body.setVelocity(b, { x: 0, y: 0 });
        k.z = 1.2;
        k.vz = 0;
      }

      const x = b.position.x;
      const y = b.position.y;
      const a = b.angle;
      const s = 1 + k.z * 0.32;
      const sig = `${x.toFixed(2)},${y.toFixed(2)},${a.toFixed(4)},${k.z.toFixed(3)},${k.depth.toFixed(2)}`;
      if (sig === k.last) continue;
      k.last = sig;
      const sin = Math.sin(a);
      const cos = Math.cos(a);
      k.el.style.transform = `translate3d(${x - k.w / 2}px, ${y - k.h / 2}px, 0) rotate(${a}rad) scale(${s})`;
      // screen-space offsets, turned back into the key's own frame
      const d = k.depth / s;
      k.cap.style.transform = `translate(${-d * sin}px, ${-d * cos}px)`;
      const sx = (2 + k.z * 12) / s;
      const sy = (4 + k.z * 26) / s;
      k.shade.style.transform = `translate(${sx * cos + sy * sin}px, ${-sx * sin + sy * cos}px) scale(${1 + k.z * 0.18})`;
      k.shade.style.opacity = String(Math.max(0.2, 1 - k.z * 0.4));
      if (k.el.style.opacity !== "1") k.el.style.opacity = String(Math.min(1, (now - k.dropAt) / 140));
    }
  };

  const resume = () => {
    if (raf) return;
    last = 0;
    raf = requestAnimationFrame(step);
  };
  const pause = () => {
    cancelAnimationFrame(raf);
    raf = 0;
  };
  resume();

  return {
    pause,
    resume,
    hop,
    cheer: (i: number) => {
      const k = keys[i];
      if (!k?.shown) return;
      k.vz = 5.2;
      k.litUntil = performance.now() + 2600;
      Body.setAngularVelocity(k.body, (Math.random() < 0.5 ? -1 : 1) * 0.42);
      play("key", 1);
      // the rest of the desk hops in a ring spreading out from it
      for (let j = 0; j < keys.length; j++) {
        if (j === i) continue;
        const o = keys[j].body.position;
        const dist = Math.hypot(o.x - k.body.position.x, o.y - k.body.position.y);
        hop(j, Math.max(0.35, 0.9 - dist / 900), 60 + dist * 0.9);
      }
    },
    destroy: () => {
      pause();
      ro.disconnect();
      listeners.forEach(([t, type, fn]) => t.removeEventListener(type, fn));
      items.forEach((el, i) => {
        el.removeEventListener("click", flicks[i]);
        el.style.cssText = "";
        delete el.dataset.drag;
        delete el.dataset.lit;
        keys[i].cap.style.cssText = "";
        keys[i].shade.style.cssText = "";
      });
      if (mouseConstraint) {
        Events.off(mouseConstraint, "startdrag");
        Events.off(mouseConstraint, "enddrag");
        const m = mouseConstraint.mouse as unknown as Record<string, EventListener>;
        const el = container;
        el.removeEventListener("mousemove", m.mousemove);
        el.removeEventListener("mousedown", m.mousedown);
        el.removeEventListener("mouseup", m.mouseup);
        el.removeEventListener("touchmove", m.mousemove);
        el.removeEventListener("touchstart", m.mousedown);
        el.removeEventListener("touchend", m.mouseup);
        delete container.dataset.dragging;
      }
      Events.off(engine, "collisionStart");
      Composite.clear(world, false);
      Engine.clear(engine);
    },
  };
}
