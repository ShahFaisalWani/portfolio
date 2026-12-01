import { useEffect, useSyncExternalStore } from "react";

/*
  UI sound, synthesized with Web Audio: no files to download, every sound is a few oscillators
  and a burst of filtered noise shaped by an envelope. On by default; a visitor who turns it off
  is remembered. Browsers only let audio start after a click or key press, so the page stays
  silent until the visitor's first one (hovering is not enough).

  hover: a short high tick when the pointer reaches a new link or button
  click: a soft low "thock" with a noise transient on press
  on / off: two notes, rising for on and falling for off (switches, accordions, the theme)
  collide: a wooden tap scaled by impact speed (toolbox keycaps knocking together)
  key: a mechanical switch, a bright click over a short low thock (a keycap pressed or landing)
  meow / purr: the pixel cat, when it is caught and when it is petted
  cry: the pixel cat pulled off its edge, a wobbling whine (strength 2 is the wail as it is thrown)
*/

const KEY = "sound-on";
// browsers only let audio start after a click or key press: until then, stay silent instead of warning
let unlocked = false;
let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noise: AudioBuffer | null = null;
const listeners = new Set<() => void>();

/* on unless this visitor turned it off (the server render, without storage, says on) */
function readStored() {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}
let enabled = readStored();

function audio() {
  if (!ctx) {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.ratio.value = 4;
    master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(comp).connect(ctx.destination);
    // one second of white noise, reused by every transient
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  return ctx;
}

function tone(c: AudioContext, at: number, f0: number, f1: number, dur: number, gain: number, type: OscillatorType = "sine") {
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f0, at);
  o.frequency.exponentialRampToValueAtTime(f1, at + dur);
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(gain, at + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  o.connect(g).connect(master!);
  o.start(at);
  o.stop(at + dur + 0.02);
}

function burst(c: AudioContext, at: number, freq: number, q: number, dur: number, gain: number) {
  const s = c.createBufferSource();
  s.buffer = noise;
  const f = c.createBiquadFilter();
  f.type = "bandpass";
  f.frequency.value = freq;
  f.Q.value = q;
  const g = c.createGain();
  g.gain.setValueAtTime(gain, at);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  s.connect(f).connect(g).connect(master!);
  s.start(at, Math.random() * 0.5);
  s.stop(at + dur + 0.02);
}

/* a sawtooth through a sweeping band-pass: the filter opens and closes like a mouth, "m-eow" */
function meow(c: AudioContext, at: number) {
  const o = c.createOscillator();
  const f = c.createBiquadFilter();
  const g = c.createGain();
  o.type = "sawtooth";
  o.frequency.setValueAtTime(540, at);
  o.frequency.linearRampToValueAtTime(820, at + 0.13);
  o.frequency.exponentialRampToValueAtTime(420, at + 0.5);
  f.type = "bandpass";
  f.Q.value = 4;
  f.frequency.setValueAtTime(800, at);
  f.frequency.linearRampToValueAtTime(2300, at + 0.15);
  f.frequency.exponentialRampToValueAtTime(650, at + 0.5);
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(0.22, at + 0.05);
  g.gain.setValueAtTime(0.22, at + 0.3);
  g.gain.exponentialRampToValueAtTime(0.0001, at + 0.55);
  o.connect(f).connect(g).connect(master!);
  o.start(at);
  o.stop(at + 0.6);
}

/* the meow's voice, upset: higher, with a sob in it (a fast wobble) and a long fall */
function cry(c: AudioContext, at: number, wail: boolean) {
  const dur = wail ? 0.95 : 0.6;
  const p = (wail ? 1.15 : 1) * (0.94 + Math.random() * 0.12);
  const o = c.createOscillator();
  const sob = c.createOscillator();
  const depth = c.createGain();
  const f = c.createBiquadFilter();
  const g = c.createGain();
  o.type = "sawtooth";
  o.frequency.setValueAtTime(700 * p, at);
  o.frequency.linearRampToValueAtTime(1080 * p, at + 0.12);
  o.frequency.exponentialRampToValueAtTime(360 * p, at + dur);
  sob.frequency.value = 8.5;
  depth.gain.value = 40 * p;
  sob.connect(depth).connect(o.frequency);
  f.type = "bandpass";
  f.Q.value = 5;
  f.frequency.setValueAtTime(1300, at);
  f.frequency.linearRampToValueAtTime(2900, at + 0.14);
  f.frequency.exponentialRampToValueAtTime(650, at + dur);
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(0.2, at + 0.05);
  g.gain.setValueAtTime(0.2, at + dur * 0.55);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  o.connect(f).connect(g).connect(master!);
  o.start(at);
  sob.start(at);
  o.stop(at + dur + 0.05);
  sob.stop(at + dur + 0.05);
}

/* low noise pulsed about 24 times a second */
function purr(c: AudioContext, at: number) {
  const s = c.createBufferSource();
  s.buffer = noise;
  s.loop = true;
  const f = c.createBiquadFilter();
  f.type = "lowpass";
  f.frequency.value = 280;
  const am = c.createGain();
  am.gain.value = 0.5;
  const lfo = c.createOscillator();
  lfo.frequency.value = 24;
  const depth = c.createGain();
  depth.gain.value = 0.5;
  lfo.connect(depth).connect(am.gain);
  const g = c.createGain();
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(0.5, at + 0.2);
  g.gain.setValueAtTime(0.5, at + 1);
  g.gain.exponentialRampToValueAtTime(0.0001, at + 1.4);
  s.connect(f).connect(am).connect(g).connect(master!);
  s.start(at);
  lfo.start(at);
  s.stop(at + 1.45);
  lfo.stop(at + 1.45);
}

export type Sound = "hover" | "click" | "on" | "off" | "collide" | "key" | "meow" | "purr" | "cry";

let lastHover = 0;
let lastCollide = 0;
let lastKey = 0;
let lastCry = 0;

export function play(kind: Sound, strength = 1) {
  if (!enabled || !unlocked) return;
  const c = audio();
  if (!c || !master) return;
  const t = c.currentTime + 0.002;
  switch (kind) {
    case "hover": {
      if (t - lastHover < 0.045) return;
      lastHover = t;
      tone(c, t, 2300, 1900, 0.035, 0.022);
      burst(c, t, 6000, 2, 0.012, 0.012);
      break;
    }
    case "click": {
      tone(c, t, 420, 140, 0.11, 0.11, "triangle");
      burst(c, t, 2600, 1.4, 0.018, 0.05);
      break;
    }
    case "on": {
      tone(c, t, 660, 660, 0.09, 0.07, "triangle");
      tone(c, t + 0.07, 990, 990, 0.14, 0.07, "triangle");
      break;
    }
    case "off": {
      tone(c, t, 880, 880, 0.09, 0.06, "triangle");
      tone(c, t + 0.07, 520, 520, 0.14, 0.06, "triangle");
      break;
    }
    case "collide": {
      if (t - lastCollide < 0.035) return;
      lastCollide = t;
      const k = Math.min(1, strength);
      burst(c, t, 700 + Math.random() * 500, 3, 0.05 + k * 0.04, 0.03 + k * 0.12);
      tone(c, t, 240 + Math.random() * 80, 180, 0.06, 0.02 + k * 0.05, "sine");
      break;
    }
    case "key": {
      if (t - lastKey < 0.028) return;
      lastKey = t;
      const k = Math.min(1, strength);
      const pitch = 0.9 + Math.random() * 0.2;
      burst(c, t, 4200 * pitch, 2.2, 0.014, 0.02 + k * 0.07);
      tone(c, t + 0.004, 210 * pitch, 95, 0.05, 0.03 + k * 0.08, "triangle");
      burst(c, t + 0.006, 900 * pitch, 1.2, 0.03, 0.015 + k * 0.04);
      break;
    }
    case "meow":
      meow(c, t);
      break;
    case "purr":
      purr(c, t);
      break;
    case "cry":
      // a wail always gets through; a whine waits for the last one to finish
      if (strength < 2 && t - lastCry < 0.55) return;
      lastCry = t;
      cry(c, t, strength >= 2);
      break;
  }
}

export const soundStore = {
  get: () => enabled,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  },
  set(v: boolean) {
    if (v === enabled) return;
    if (!v) play("off");
    enabled = v;
    if (v) play("on");
    try {
      localStorage.setItem(KEY, v ? "1" : "0");
    } catch {
      /* private mode */
    }
    listeners.forEach((fn) => fn());
  },
};

export function useSoundOn() {
  return useSyncExternalStore(soundStore.subscribe, soundStore.get, () => true);
}

const INTERACTIVE = "a[href], button, [role='button'], summary, label[for], [data-sound]";

/*
  One delegated listener pair for the whole page: a hover tick when the pointer reaches a new
  control, and on press a click, or the on/off pair for anything that toggles (aria-expanded,
  aria-pressed, or data-sound="toggle").
*/
export function useUiSounds() {
  useEffect(() => {
    // sound can't start until the visitor interacts: the first gesture unlocks the context. A touch
    // press is not a gesture browsers accept for audio (its release and the click are), so the
    // context is also started or resumed on those.
    const GESTURES = ["pointerdown", "pointerup", "click", "keydown"] as const;
    const unlock = () => {
      unlocked = true;
      if (enabled) audio();
    };
    GESTURES.forEach((t) => document.addEventListener(t, unlock, { capture: true, once: true }));
    let last: Element | null = null;
    const onOver = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const el = (e.target as Element).closest(INTERACTIVE);
      if (el === last) return;
      last = el;
      if (el && !el.hasAttribute("disabled")) play("hover");
    };
    // data-sound="self": the control plays its own sound (the sound switch, the theme switch)
    const press = (el: Element | null) => {
      if (!el || el.hasAttribute("disabled") || el.getAttribute("data-sound") === "self") return;
      const state = el.getAttribute("aria-expanded") ?? el.getAttribute("aria-pressed");
      if (state !== null) play(state === "true" ? "off" : "on");
      else play("click");
    };
    const onDown = (e: PointerEvent) => press((e.target as Element).closest(INTERACTIVE));
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || (e.key !== "Enter" && e.key !== " ")) return;
      press((e.target as Element).closest?.(INTERACTIVE) ?? null);
    };
    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      GESTURES.forEach((t) => document.removeEventListener(t, unlock, { capture: true }));
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
}
