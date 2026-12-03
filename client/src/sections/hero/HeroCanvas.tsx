import { useEffect, useRef, useState, type RefObject } from "react";
import { useTheme } from "@/lib/theme";
import { afterLoad, createShader, cssColor, fit, GLSL_COMMON, loadTexture, mix, program, uncovered, visibleLoop, type Rgb } from "@/lib/gl";
import portraitUrl from "@/assets/media/faisal-cut.webp";
import StaticPortrait from "./StaticPortrait";
import { loaderActive, report, revealed } from "@/lib/loader";

/*
  The hero as raw signal, every pixel of it a particle. Two point passes draw:
  - the pixel field: soft light posterized into square cells, drifting like a slow spectrogram,
    switching on cell by cell when it boots, with the portrait's silhouette cut out of it
  - the portrait as 1-bit ordered dither on its own dot grid, scanned in from the top
  At rest every particle sits exactly on its grid, so it reads as one picture.

  The cursor stirs it. A spring simulation on a coarse grid (CPU, uploaded as a texture each
  frame it moves) takes the pointer's strokes: the dots are pushed off the path, carried along
  it and curled into its wake, harder the faster it moves, then spring back with a wobble, and
  the disturbance ripples out to the neighbors. Stirred dots come apart like dust: they scatter,
  spin, shrink and catch the accent; stirred field cells light up. Where the dots have been
  pushed aside, the color photo shows through in dot-sized pixels. A still pointer makes the dots
  around it buzz and holds a small peephole open; a click sends a shockwave ring through
  everything. When nobody is steering, a ghost stroke passes over the face now and then.

  Scrolling tears it all apart: the hero holds still for a moment (Hero.tsx pins it) while a
  glowing front burns out from the face across the portrait and the field, and every dot and
  cell it passes tears off and flies toward you in perspective, tumbling and fading, while what
  is left tips back into depth. Scrolling back up puts every particle home.
  Reduced motion or no GPU: the still portrait.
*/

/* uniforms, the dither and the cursor's displacement field, shared by every pass */
const SHARED = /* glsl */ `
uniform vec2 uRes, uDispSize, uOrigin;
uniform vec4 uRect;
uniform vec3 uHover, uInk, uAccent;
uniform float uDpr, uTime, uLight, uDis, uDot, uScan, uGrid;
uniform sampler2D uPhoto, uDisp;
${GLSL_COMMON}

float bayer2(vec2 a) { a = floor(a); return fract(dot(a, vec2(0.5, a.y * 0.75))); }
float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }
float bayer8(vec2 a) { return bayer4(0.5 * a) * 0.25 + bayer2(a); }

// the 1-bit tone curve: light dots on the dark theme, dark dots for the shadows on the light one
float toneOf(vec3 rgb) {
  float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
  return mix(pow(smoothstep(0.02, 0.58, lum), 0.8), 0.9 * smoothstep(0.1, 0.98, 1.0 - lum), uLight);
}

// the photo under a device px position (bottom-left origin), transparent outside it
vec4 photoAt(vec2 p) {
  vec2 uv = (p - uRect.xy) / uRect.zw;
  uv.y = 1.0 - uv.y;
  float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
  return texture2D(uPhoto, uv) * inside;
}

// the silhouette is solid at this position's dot cell, and the scan has reached it
float plate(vec2 p) {
  vec2 dc = uRect.xy + (floor((p - uRect.xy) / uDot) + 0.5) * uDot;
  float top = 1.0 - (dc.y - uRect.y) / uRect.w;
  return step(0.5, photoAt(dc).a) * step(top, uScan * 1.1 - 0.05);
}

// the cursor's displacement: css px per node, 16 bits a component (high and low byte)
float dec(vec2 hl) { return (floor(hl.x * 255.0 + 0.5) * 256.0 + floor(hl.y * 255.0 + 0.5)) / 128.0 - 256.0; }
vec2 node(vec2 ij) {
  vec4 t = texture2D(uDisp, (ij + 0.5) / uDispSize);
  return vec2(dec(t.rg), dec(t.ba));
}
// at a resting position, device px in and out
vec2 stir(vec2 home) {
  vec2 g = home / (uGrid * uDpr);
  vec2 i = floor(g);
  vec2 f = g - i;
  return mix(mix(node(i), node(i + vec2(1.0, 0.0)), f.x), mix(node(i + vec2(0.0, 1.0)), node(i + 1.0), f.x), f.y) * uDpr;
}
`;

/* where a particle goes, in the vertex passes */
const PLACE = /* glsl */ `
uniform float uMaxPt;
varying vec4 vCol;
varying float vAng, vPad;

void hide() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  gl_PointSize = 0.0;
  vCol = vec4(0.0);
  vAng = 0.0;
  vPad = 1.0;
}

// from its resting place (device px): stirred by the cursor, torn off by the scroll. Returns the
// screen position; k is the perspective scale, fly how far along its flight it is, heat the glow
// of the burning front, energy how stirred it is
vec2 place(vec2 home, vec2 seed, float weight, out float k, out float fly, out float heat, out float energy) {
  float h1 = hash(seed + 11.0);
  float h2 = hash(seed + 23.0);
  float h3 = hash(seed + 37.0);
  vec2 s = stir(home) * weight;
  float m = length(s) / uDpr;
  energy = smoothstep(1.5, 36.0, m);
  // stirred, it comes apart like dust instead of moving as one sheet
  vec2 p = home + s + (vec2(h1, h2) * 2.0 - 1.0) * 0.55 * m * uDpr;
  p += vec2(sin(uTime * 3.1 + h3 * 6.283), cos(uTime * 2.7 + h1 * 6.283)) * 0.12 * m * uDpr;
  // around a still pointer the dots buzz, as if charged
  vec2 dh = (home - uHover.xy) / (64.0 * uDpr);
  p += vec2(sin(uTime * 37.0 + h1 * 50.0), cos(uTime * 31.0 + h2 * 50.0)) * 1.1 * uDpr * exp(-dot(dh, dh)) * uHover.z;
  vAng = (h3 - 0.5) * 2.6 * energy;

  // the scroll: a front burns out from the face, and everything it passes tears off toward you
  // measured over the lit part of the screen, so the front is still burning when the hold ends
  float reach = 0.6 * max(uRes.x, uRes.y);
  float order = clamp(length(home - uOrigin) / reach, 0.0, 1.0) * 0.7 + noise(home / (52.0 * uDpr)) * 0.22 + h1 * 0.08;
  // released over the first two thirds of the scroll, each flight a third long
  float q = (uDis - order * 0.66) / 0.34;
  fly = clamp(q, 0.0, 1.0);
  heat = uDis > 0.0 ? smoothstep(-0.35, 0.0, q) * (1.0 - smoothstep(0.0, 0.45, q)) : 0.0;
  vec2 c = uRes * 0.5;
  float D = 1.25 * max(uRes.x, uRes.y);
  // what is left tips back and turns away
  float th = uDis * 0.6;
  float ph = uDis * 0.24;
  vec3 w = vec3(p - c, 0.0);
  w = vec3(w.x, w.y * cos(th), -w.y * sin(th));
  w = vec3(w.x * cos(ph) + w.z * sin(ph), w.y, -w.x * sin(ph) + w.z * cos(ph));
  if (fly > 0.0) {
    float e = fly * fly;
    w.z += e * D * (0.15 + 0.65 * h3);
    // it comes at you: pulled in toward the line of sight as it nears, so the debris fills the
    // view and swells instead of streaming off the edge
    float near = D / max(D - w.z, D * 0.16);
    w.xy *= mix(1.0, 1.0 / near, 0.8);
    // a burst out from the face, and turbulence
    vec2 away = normalize(home - uOrigin + vec2(0.5));
    w.xy += normalize(mix(away, vec2(0.45, 0.9), 0.25)) * e * (0.1 + 0.3 * h2) * D * 0.22;
    w.xy += vec2(sin(fly * 7.0 + h3 * 6.283 + uTime * 1.3), cos(fly * 6.0 + h2 * 6.283 + uTime)) * fly * 40.0 * uDpr;
    vAng += fly * (h3 - 0.5) * 16.0;
  }
  k = D / max(D - w.z, D * 0.16);
  return c + w.xy * k;
}

// fades as it flies off and as it comes too close
float fade(float fly, float k) {
  return (1.0 - smoothstep(0.5, 1.0, fly)) * (1.0 - smoothstep(2.4, 5.0, k));
}
vec3 hot() { return mix(uAccent, vec3(1.0), 0.5 * (1.0 - uLight)); }
`;

/* turns a padded point sprite into a square at its angle */
const TURN = /* glsl */ `
vec2 turned() {
  vec2 q = gl_PointCoord - 0.5;
  if (vPad > 1.0) {
    q *= vPad;
    float c = cos(vAng);
    float s = sin(vAng);
    q = vec2(c * q.x - s * q.y, s * q.x + c * q.y);
    if (max(abs(q.x), abs(q.y)) > 0.5) discard;
  }
  return q;
}
`;

/* the canvas: the scan line that brings the portrait in, and the photo where the dots were pushed aside */
const BG_FRAG = /* glsl */ `
precision highp float;
${SHARED}
uniform vec3 uCanvas;
uniform float uReveal;
void main() {
  vec2 frag = gl_FragCoord.xy;
  vec3 col = uCanvas;
  vec2 dc = uRect.xy + (floor((frag - uRect.xy) / uDot) + 0.5) * uDot;
  vec4 ph = photoAt(dc);
  float top = 1.0 - (dc.y - uRect.y) / uRect.w;
  float scanY = uScan * 1.1 - 0.05;
  col = mix(col, uAccent, step(0.5, ph.a) * (1.0 - smoothstep(0.0, 0.01, abs(top - scanY))) * step(uScan, 0.999));
  if (uReveal > 0.0 && ph.a > 0.5 && top <= scanY) {
    float m = length(stir(dc));
    col = mix(col, ph.rgb, smoothstep(1.1 * uDot, 3.2 * uDot, m) * uReveal);
  }
  gl_FragColor = vec4(col, 1.0);
}
`;

const FIELD_VERT = /* glsl */ `
precision highp float;
attribute vec2 a;
${SHARED}
uniform vec3 uS0, uS1, uS2, uS3, uS4;
uniform vec2 uFieldOff;
uniform float uCell, uBoot;
${PLACE}
varying vec2 vHome;
varying float vSize;

vec3 ramp(float v) {
  v = clamp(v, 0.0, 1.0) * 4.0;
  vec3 c = mix(uS0, uS1, clamp(v, 0.0, 1.0));
  c = mix(c, uS2, clamp(v - 1.0, 0.0, 1.0));
  c = mix(c, uS3, clamp(v - 2.0, 0.0, 1.0));
  return mix(c, uS4, clamp(v - 3.0, 0.0, 1.0));
}

float blob(vec2 p, vec2 c, float r) { vec2 d = p - c; return exp(-dot(d, d) / (r * r)); }

float field(vec2 frag) {
  vec2 uv = (frag + uFieldOff) / uRes.y;
  float asp = uRes.x / uRes.y;
  float t = uTime;
  float v = 0.0;
  v += 0.9 * blob(uv, vec2(asp * 0.73 + 0.05 * sin(t * 0.21), 0.62 + 0.05 * cos(t * 0.17)), 0.34);
  v += 0.8 * blob(uv, vec2(asp * 0.98 + 0.06 * cos(t * 0.13), 0.04 + 0.04 * sin(t * 0.19)), 0.42);
  v += 0.35 * blob(uv, vec2(asp * (0.62 + 0.08 * sin(t * 0.09)), 0.2 + 0.08 * cos(t * 0.11)), 0.26);
  v *= 0.55 + 0.8 * noise(uv * 3.2 + vec2(t * 0.05, -t * 0.035));
  // keep the copy and the name on clean canvas: the light gathers right of center on wide
  // screens, and below the copy (behind the portrait) on tall ones
  float wide = smoothstep(asp * 0.3, asp * 0.62, uv.x + 0.12 * uv.y);
  float tall = (1.0 - smoothstep(0.46, 0.64, uv.y)) * smoothstep(0.1, 0.26, uv.y + 0.1 * uv.x);
  v *= mix(tall, wide, smoothstep(0.75, 1.05, asp));
  return pow(max(v, 0.0), 1.35);
}

void main() {
  vec2 cc = (a + 0.5) * uCell;
  float age = uBoot - hash(a) * 0.85;
  float f = field(cc);
  float v = f * smoothstep(0.0, 0.1, age);
  float lv = v < 0.05 ? 0.0 : floor(v * 8.0 + bayer4(a) * 0.85) / 8.0;
  // cells flash the accent as they switch on, mostly where the light will settle
  float spark = (smoothstep(0.0, 0.03, age) - smoothstep(0.05, 0.16, age)) * step(hash(a + 7.0), 0.35) * (0.12 + 0.88 * smoothstep(0.01, 0.12, f));
  float k, fly, heat, energy;
  // the field is heavier than the dots: it moves less, and lights up when stirred
  vec2 pos = place(cc, a + 91.0, 0.6, k, fly, heat, energy);
  lv = lv > 0.0 ? min(1.0, lv + energy * 0.3) : 0.0;
  if (lv <= 0.0 && spark <= 0.001) {
    hide();
    vHome = vec2(0.0);
    vSize = 0.0;
    return;
  }
  vec3 col = lv > 0.0 ? mix(ramp(lv), uAccent, spark * 0.8) : uAccent;
  col = mix(col, hot(), heat);
  vPad = abs(vAng) > 0.001 ? 1.42 : 1.0;
  gl_Position = vec4((pos + 0.5 * uDpr) / uRes * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = min((uCell - uDpr) * k * vPad, uMaxPt);
  vHome = cc + 0.5 * uDpr;
  vSize = uCell - uDpr;
  vCol = vec4(col, (lv > 0.0 ? 1.0 : spark * 0.8) * fade(fly, k));
}
`;

const FIELD_FRAG = /* glsl */ `
precision highp float;
${SHARED}
varying vec4 vCol;
varying float vAng, vPad;
varying vec2 vHome;
varying float vSize;
${TURN}
void main() {
  if (vCol.a <= 0.003) discard;
  vec2 q = turned();
  // the portrait's silhouette stays cut out of each cell, wherever the cell goes
  if (plate(vHome + vec2(q.x, -q.y) * vSize) > 0.5) discard;
  gl_FragColor = vCol;
}
`;

const DOT_VERT = /* glsl */ `
precision highp float;
attribute vec2 a;
${SHARED}
${PLACE}
void main() {
  vec2 dc = uRect.xy + (a + 0.5) * uDot;
  vec4 ph = photoAt(dc);
  float top = 1.0 - (dc.y - uRect.y) / uRect.w;
  if (ph.a < 0.5 || top > uScan * 1.1 - 0.05 || bayer8(a) + 0.002 > toneOf(ph.rgb)) {
    hide();
    return;
  }
  float k, fly, heat, energy;
  vec2 pos = place(dc, a, 1.0, k, fly, heat, energy);
  // the lit part of the cell: big dots keep a one-pixel gap on their left and bottom edge
  float g = uDot >= 5.0 ? 1.0 : 0.0;
  vPad = abs(vAng) > 0.001 ? 1.42 : 1.0;
  gl_Position = vec4((pos + 0.5 * g) / uRes * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = min((uDot - g) * k * (1.0 - 0.4 * energy) * vPad, uMaxPt);
  vec3 col = mix(uInk, uAccent, energy * step(hash(a + 5.0), 0.6));
  col = mix(col, hot(), heat);
  vCol = vec4(col, fade(fly, k));
}
`;

const DOT_FRAG = /* glsl */ `
precision highp float;
varying vec4 vCol;
varying float vAng, vPad;
${TURN}
void main() {
  if (vCol.a <= 0.003) discard;
  turned();
  gl_FragColor = vCol;
}
`;

/* the spring grid the cursor stirs, in css px with a bottom-left origin */
const K = 50; // pull home
const DAMP = 6.5; // a little under critical: it overshoots once, softly
const COUPLE = 90; // pull toward the neighbors: disturbances ripple out
const MAX_D = 180;

type Grid = { G: number; nx: number; ny: number; dx: Float32Array; dy: Float32Array; vx: Float32Array; vy: Float32Array; bytes: Uint8Array };

function makeGrid(W: number, H: number): Grid {
  const G = W >= 1024 ? 8 : 9;
  const nx = Math.ceil(W / G) + 2;
  const ny = Math.ceil(H / G) + 2;
  const n = nx * ny;
  return { G, nx, ny, dx: new Float32Array(n), dy: new Float32Array(n), vx: new Float32Array(n), vy: new Float32Array(n), bytes: new Uint8Array(n * 4) };
}

/* a stroke from (x0, y0) to (x1, y1) over dt seconds: off the path, along it, and curled behind it */
function stroke(g: Grid, x0: number, y0: number, x1: number, y1: number, dt: number, gain = 1) {
  const sx = x1 - x0;
  const sy = y1 - y0;
  const len = Math.hypot(sx, sy);
  if (len < 0.5) return;
  const speed = Math.min(len / Math.max(dt, 1 / 240), 6000);
  const ux = sx / len;
  const uy = sy / len;
  const R = 36 + Math.min(speed * 0.02, 50);
  // the same push however the stroke is cut into frames: one stamp per 6px of path
  const stamps = (len / 6) * gain;
  const radial = 8 + speed * 0.024;
  const carry = speed * 0.012;
  const back = speed * 0.008;
  const { G, nx, ny, vx, vy } = g;
  const i0 = Math.max(0, Math.floor((Math.min(x0, x1) - R) / G));
  const i1 = Math.min(nx - 1, Math.ceil((Math.max(x0, x1) + R) / G));
  const j0 = Math.max(0, Math.floor((Math.min(y0, y1) - R) / G));
  const j1 = Math.min(ny - 1, Math.ceil((Math.max(y0, y1) + R) / G));
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const px = i * G;
      const py = j * G;
      const t = Math.min(1, Math.max(0, ((px - x0) * sx + (py - y0) * sy) / (len * len)));
      const ddx = px - (x0 + sx * t);
      const ddy = py - (y0 + sy * t);
      const d2 = ddx * ddx + ddy * ddy;
      if (d2 >= R * R) continue;
      const w = 1 - d2 / (R * R);
      const f = w * w * stamps;
      const d = Math.sqrt(d2) + 3;
      // near the path it is dragged along; further out it flows back, which curls it into eddies
      const along = carry * w * w - back * (1 - w) * w * 2;
      const k = j * nx + i;
      vx[k] += ((ddx / d) * radial + ux * along) * f;
      vy[k] += ((ddy / d) * radial + uy * along) * f;
    }
  }
}

/* a constant outward hold around (x, y): the peephole under a still pointer */
function hold(g: Grid, x: number, y: number, R: number, force: number, dt: number) {
  const { G, nx, ny, vx, vy } = g;
  const i0 = Math.max(0, Math.floor((x - R) / G));
  const i1 = Math.min(nx - 1, Math.ceil((x + R) / G));
  const j0 = Math.max(0, Math.floor((y - R) / G));
  const j1 = Math.min(ny - 1, Math.ceil((y + R) / G));
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const ddx = i * G - x;
      const ddy = j * G - y;
      const d2 = ddx * ddx + ddy * ddy;
      if (d2 >= R * R) continue;
      const w = 1 - d2 / (R * R);
      const d = Math.sqrt(d2) + 3;
      const k = j * nx + i;
      vx[k] += (ddx / d) * force * w * w * dt;
      vy[k] += (ddy / d) * force * w * w * dt;
    }
  }
}

/* the shockwave of a click: a ring that runs out from (x, y), kicking everything it passes */
function ring(g: Grid, x: number, y: number, age: number, dt: number) {
  const r = 950 * age;
  const band = 46;
  const amp = 520 * Math.exp(-age / 0.8);
  const { G, nx, ny, vx, vy } = g;
  const i0 = Math.max(0, Math.floor((x - r - band) / G));
  const i1 = Math.min(nx - 1, Math.ceil((x + r + band) / G));
  const j0 = Math.max(0, Math.floor((y - r - band) / G));
  const j1 = Math.min(ny - 1, Math.ceil((y + r + band) / G));
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const ddx = i * G - x;
      const ddy = j * G - y;
      const d = Math.sqrt(ddx * ddx + ddy * ddy) + 1e-3;
      const off = Math.abs(d - r);
      if (off >= band) continue;
      const w = 1 - off / band;
      const k = j * nx + i;
      vx[k] += (ddx / d) * amp * w * (dt / 0.05);
      vy[k] += (ddy / d) * amp * w * (dt / 0.05);
    }
  }
}

/* one step of the springs; returns whether anything is still moving */
function settle(g: Grid, dt: number) {
  const { nx, ny, dx, dy, vx, vy } = g;
  let live = false;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const l = i > 0 ? k - 1 : -1;
      const r = i < nx - 1 ? k + 1 : -1;
      const d = j > 0 ? k - nx : -1;
      const u = j < ny - 1 ? k + nx : -1;
      const lx = (l >= 0 ? dx[l] : 0) + (r >= 0 ? dx[r] : 0) + (d >= 0 ? dx[d] : 0) + (u >= 0 ? dx[u] : 0) - 4 * dx[k];
      const ly = (l >= 0 ? dy[l] : 0) + (r >= 0 ? dy[r] : 0) + (d >= 0 ? dy[d] : 0) + (u >= 0 ? dy[u] : 0) - 4 * dy[k];
      vx[k] += (-K * dx[k] - DAMP * vx[k] + COUPLE * lx) * dt;
      vy[k] += (-K * dy[k] - DAMP * vy[k] + COUPLE * ly) * dt;
      dx[k] = Math.max(-MAX_D, Math.min(MAX_D, dx[k] + vx[k] * dt));
      dy[k] = Math.max(-MAX_D, Math.min(MAX_D, dy[k] + vy[k] * dt));
      if (!live && (Math.abs(dx[k]) + Math.abs(dy[k]) > 0.03 || Math.abs(vx[k]) + Math.abs(vy[k]) > 0.3)) live = true;
    }
  }
  return live;
}

function pack(g: Grid) {
  const { dx, dy, bytes } = g;
  for (let k = 0; k < dx.length; k++) {
    const x = Math.max(0, Math.min(65535, Math.round((dx[k] + 256) * 128)));
    const y = Math.max(0, Math.min(65535, Math.round((dy[k] + 256) * 128)));
    bytes[k * 4] = x >> 8;
    bytes[k * 4 + 1] = x & 255;
    bytes[k * 4 + 2] = y >> 8;
    bytes[k * 4 + 3] = y & 255;
  }
}

type Palette = { canvas: Rgb; ink: Rgb; accent: Rgb; stops: Rgb[]; light: number };

export default function HeroCanvas({ sectionRef }: { sectionRef: RefObject<HTMLElement | null> }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { theme } = useTheme();
  const [mode, setMode] = useState<"wait" | "live" | "static">("wait");
  const recolor = useRef<() => void>(() => {});

  useEffect(() => {
    recolor.current();
  }, [theme]);

  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};

    // the loader waits on this: every way out reports the portrait done
    const fallback = () => {
      report("portrait", 1);
      setMode("static");
    };
    (async () => {
      // under the first-visit loader there is no one to keep waiting: build at once
      if (!loaderActive()) await afterLoad();
      await uncovered();
      const canvas = canvasRef.current;
      const section = sectionRef.current;
      if (disposed || !canvas || !section) return;
      const shader = createShader(canvas, BG_FRAG);
      if (!shader) return fallback();
      const { gl, u: bgU, draw } = shader;
      // the particles read the photo and the displacement field in their vertex shaders
      const fieldP = gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) >= 2 ? program(gl, FIELD_VERT, FIELD_FRAG, "a") : null;
      const dotP = fieldP ? program(gl, DOT_VERT, DOT_FRAG, "a") : null;
      if (!fieldP || !dotP) {
        shader.dispose();
        return fallback();
      }
      let tex: Awaited<ReturnType<typeof loadTexture>>;
      try {
        tex = await loadTexture(gl, portraitUrl);
      } catch {
        shader.dispose();
        return fallback();
      }
      report("portrait", 0.6);
      if (disposed) return shader.dispose();

      const disp = gl.createTexture();
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, disp);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex.tex);
      const fieldBuf = gl.createBuffer();
      const dotBuf = gl.createBuffer();
      const maxPt = (gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array)[1] || 64;
      // each program keeps its own sampler units: the photo on 0, the displacement field on 1
      shader.use();
      gl.uniform1i(bgU("uPhoto"), 0);
      gl.uniform1i(bgU("uDisp"), 1);
      for (const p of [fieldP, dotP]) {
        gl.useProgram(p.prog);
        gl.uniform1i(p.u("uPhoto"), 0);
        gl.uniform1i(p.u("uDisp"), 1);
      }
      shader.use();

      const pal: Palette = { canvas: [0, 0, 0], ink: [1, 1, 1], accent: [0, 0, 1], stops: [], light: 0 };
      recolor.current = () => {
        const canvasC = cssColor("--canvas");
        const ink = cssColor("--ink");
        const accent = cssColor("--accent");
        const light = document.documentElement.getAttribute("data-theme") === "light";
        pal.stops = light
          ? [canvasC, mix(canvasC, accent, 0.1), mix(canvasC, accent, 0.3), mix(canvasC, accent, 0.62), accent]
          : [canvasC, mix(canvasC, accent, 0.2), mix(canvasC, accent, 0.52), accent, mix(accent, ink, 0.62)];
        Object.assign(pal, { canvas: canvasC, ink, accent, light: light ? 1 : 0 });
      };
      recolor.current();

      // layout, in css px with a bottom-left origin like gl_FragCoord
      // device pixels per css pixel; drops if the GPU can't hold 60 fps at full resolution
      let maxDpr = 2;
      let dpr = 1;
      let W = 0;
      let H = 0;
      const base = { x: 0, w: 0, h: 0 };
      let cell = 24;
      let dot = 6;
      let dotCount = 0;
      let fieldCount = 0;
      let grid = makeGrid(1, 1);
      const upload = () => {
        pack(grid);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, disp);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, grid.nx, grid.ny, 0, gl.RGBA, gl.UNSIGNED_BYTE, grid.bytes);
        gl.activeTexture(gl.TEXTURE0);
      };
      const cells = (cols: number, rows: number) => {
        const out = new Float32Array(cols * rows * 2);
        for (let y = 0, i = 0; y < rows; y++) for (let x = 0; x < cols; x++, i += 2) [out[i], out[i + 1]] = [x, y];
        return out;
      };
      const layout = () => {
        dpr = fit(canvas, maxDpr);
        const sized = canvas.clientWidth !== W || canvas.clientHeight !== H;
        W = canvas.clientWidth;
        H = canvas.clientHeight;
        let h: number;
        let cx: number;
        if (W >= 1024) [h, cx] = [H * 0.94, W * 0.72];
        else if (W >= 640) [h, cx] = [H * 0.82, W * 0.68];
        else [h, cx] = [H * 0.68, W * 0.62];
        base.h = h;
        base.w = (h * tex.w) / tex.h;
        base.x = cx - base.w / 2;
        cell = Math.round((W >= 640 ? 12 : 9) * dpr);
        dot = Math.max(2, Math.round((W >= 1024 ? 3 : 2.5) * dpr));
        // one point per field cell over the canvas, one per dot of the portrait's grid
        const fc = Math.ceil(canvas.width / cell);
        const fr = Math.ceil(canvas.height / cell);
        gl.bindBuffer(gl.ARRAY_BUFFER, fieldBuf);
        gl.bufferData(gl.ARRAY_BUFFER, cells(fc, fr), gl.STATIC_DRAW);
        fieldCount = fc * fr;
        const dc = Math.ceil((base.w * dpr) / dot);
        const dr = Math.ceil((base.h * dpr) / dot);
        gl.bindBuffer(gl.ARRAY_BUFFER, dotBuf);
        gl.bufferData(gl.ARRAY_BUFFER, cells(dc, dr), gl.STATIC_DRAW);
        dotCount = dc * dr;
        shader.use();
        if (sized) {
          grid = makeGrid(W, H);
          upload();
        }
      };
      layout();
      const ro = new ResizeObserver(layout);
      ro.observe(canvas);

      // pointer: strokes stir the grid, a still pointer holds a peephole, a click sends a ring out
      const fine = matchMedia("(hover: hover) and (pointer: fine)").matches;
      const ptr = { x: 0, y: 0, inside: false, at: 0, lx: NaN, ly: 0 };
      const rings: { x: number; y: number; age: number }[] = [];
      const local = (e: { clientX: number; clientY: number }) => {
        const r = canvas.getBoundingClientRect();
        return [e.clientX - r.left, r.bottom - e.clientY] as const;
      };
      const onMove = (e: PointerEvent) => {
        [ptr.x, ptr.y] = local(e);
        if (!ptr.inside) ptr.lx = NaN;
        ptr.inside = true;
        ptr.at = performance.now();
      };
      const onLeave = () => {
        ptr.inside = false;
        ptr.lx = NaN;
      };
      const onClick = (e: MouseEvent) => {
        if ((e.target as Element | null)?.closest("a, button, input, textarea")) return;
        const [x, y] = local(e);
        rings.push({ x, y, age: 0 });
        if (rings.length > 4) rings.shift();
      };
      section.addEventListener("pointermove", onMove);
      section.addEventListener("pointerleave", onLeave);
      section.addEventListener("click", onClick);

      const s = { px: 0, py: 0, hold: 0 };
      // a ghost stroke over the face when nobody is steering: now and then, on touch, or before the pointer arrives
      const ghost = { t: -1, next: 6, x0: 0, y0: 0, x1: 0, y1: 0, lx: 0, ly: 0 };
      let awake = false;
      let t0 = 0;
      let first = true;
      let prev = 0;
      let slow = 0;
      const frame = (now: number) => {
        if (!t0) t0 = now;
        // after the boot, a run of slow frames lowers the resolution a step
        if (prev && now - t0 > 2500) {
          slow = now - prev > 24 ? slow + 1 : Math.max(0, slow - 1);
          if (slow > 45 && maxDpr > 1) {
            maxDpr = Math.max(1, maxDpr - 0.5);
            slow = 0;
            layout();
          }
        }
        const dt = prev ? Math.min(1 / 30, (now - prev) / 1000) : 1 / 60;
        prev = now;
        const t = (now - t0) / 1000;
        const boot = Math.min(1, t / 1.5);
        const k = Math.min(1, Math.max(0, (t - 0.35) / 1.9));
        const scan = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;

        // the scroll: the hero holds still while it tears apart, then leaves
        const rel = -section.getBoundingClientRect().top;
        const dis = Math.min(1, Math.max(0, rel / Math.max(1, section.offsetHeight - H + H * 0.25)));

        // the portrait, snapped to whole device pixels so the dots stay crisp
        const nx = ptr.inside ? (ptr.x / W) * 2 - 1 : 0;
        const ny = ptr.inside ? (ptr.y / H) * 2 - 1 : 0;
        s.px += (nx - s.px) * 0.05;
        s.py += (ny - s.py) * 0.05;
        const rx = Math.round((base.x + s.px * 14) * dpr);
        const ry = Math.round(s.py * 8 * dpr);
        const rw = base.w * dpr;
        const rh = base.h * dpr;

        // input into the springs
        let input = false;
        if (ptr.inside && scan >= 1) {
          if (!Number.isNaN(ptr.lx)) stroke(grid, ptr.lx, ptr.ly, ptr.x, ptr.y, dt);
          [ptr.lx, ptr.ly] = [ptr.x, ptr.y];
          input = true;
        }
        const still = fine && ptr.inside && now - ptr.at > 120;
        s.hold += ((still && scan >= 1 && dis < 0.05 ? 1 : 0) - s.hold) * (1 - Math.exp(-dt / 0.15));
        if (s.hold > 0.01) {
          hold(grid, ptr.x, ptr.y, 30, 900 * s.hold, dt);
          input = true;
        }
        const idle = !fine || !ptr.inside || now - ptr.at > 6000;
        if (ghost.t < 0 && idle && scan >= 1 && dis < 0.02 && t > ghost.next) {
          const fy = base.h * 0.7;
          const dir = Math.random() < 0.5 ? 1 : -1;
          const [a, b] = [base.x + base.w * 0.12, base.x + base.w * 0.92];
          Object.assign(ghost, { t: 0, x0: dir > 0 ? a : b, x1: dir > 0 ? b : a, y0: fy + 40, y1: fy - 70 });
          [ghost.lx, ghost.ly] = [ghost.x0, ghost.y0];
        }
        if (ghost.t >= 0) {
          ghost.t += dt / 1.3;
          const e = ghost.t >= 1 ? 1 : ghost.t < 0.5 ? 2 * ghost.t * ghost.t : 1 - Math.pow(-2 * ghost.t + 2, 2) / 2;
          const gx = ghost.x0 + (ghost.x1 - ghost.x0) * e;
          const gy = ghost.y0 + (ghost.y1 - ghost.y0) * e + Math.sin(e * Math.PI) * 50;
          stroke(grid, ghost.lx, ghost.ly, gx, gy, dt, 0.8);
          [ghost.lx, ghost.ly] = [gx, gy];
          input = true;
          if (ghost.t >= 1) {
            ghost.t = -1;
            ghost.next = t + 7 + Math.random() * 4;
          }
        }
        for (let i = rings.length - 1; i >= 0; i--) {
          const rg = rings[i];
          rg.age += dt;
          if (950 * rg.age > Math.hypot(W, H) + 60) {
            rings.splice(i, 1);
            continue;
          }
          ring(grid, rg.x, rg.y, rg.age, dt);
          input = true;
        }
        if (input || awake) {
          awake = settle(grid, dt) || input;
          if (!awake) {
            grid.dx.fill(0);
            grid.dy.fill(0);
            grid.vx.fill(0);
            grid.vy.fill(0);
          }
          upload();
        }

        // the face, where the scroll's front starts
        const ox = rx + rw * 0.52;
        const oy = ry + rh * 0.7;
        const shared = (uu: (n: string) => WebGLUniformLocation | null) => {
          gl.uniform2f(uu("uRes"), canvas.width, canvas.height);
          gl.uniform2f(uu("uDispSize"), grid.nx, grid.ny);
          gl.uniform2f(uu("uOrigin"), ox, oy);
          gl.uniform4f(uu("uRect"), rx, ry, rw, rh);
          gl.uniform3f(uu("uHover"), ptr.x * dpr, ptr.y * dpr, s.hold);
          gl.uniform3fv(uu("uInk"), pal.ink);
          gl.uniform3fv(uu("uAccent"), pal.accent);
          gl.uniform1f(uu("uDpr"), dpr);
          gl.uniform1f(uu("uTime"), t);
          gl.uniform1f(uu("uLight"), pal.light);
          gl.uniform1f(uu("uDis"), dis);
          gl.uniform1f(uu("uDot"), dot);
          gl.uniform1f(uu("uScan"), scan);
          gl.uniform1f(uu("uGrid"), grid.G);
        };

        // the canvas, the scan line and the photo under pushed-aside dots
        shader.use();
        shared(bgU);
        gl.uniform3fv(bgU("uCanvas"), pal.canvas);
        gl.uniform1f(bgU("uReveal"), awake ? 1 - Math.min(1, dis / 0.04) : 0);
        draw();

        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        // the field, then the portrait over it
        gl.useProgram(fieldP.prog);
        gl.bindBuffer(gl.ARRAY_BUFFER, fieldBuf);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        shared(fieldP.u);
        pal.stops.forEach((c, i) => gl.uniform3fv(fieldP.u(`uS${i}`), c));
        gl.uniform2f(fieldP.u("uFieldOff"), -s.px * 22 * dpr, -s.py * 12 * dpr);
        gl.uniform1f(fieldP.u("uCell"), cell);
        gl.uniform1f(fieldP.u("uBoot"), boot);
        gl.uniform1f(fieldP.u("uMaxPt"), maxPt);
        gl.drawArrays(gl.POINTS, 0, fieldCount);

        gl.useProgram(dotP.prog);
        gl.bindBuffer(gl.ARRAY_BUFFER, dotBuf);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        shared(dotP.u);
        gl.uniform1f(dotP.u("uMaxPt"), maxPt);
        gl.drawArrays(gl.POINTS, 0, dotCount);
        gl.disable(gl.BLEND);
        shader.use();

        if (first) {
          first = false;
          canvas.dataset.ready = "";
          if (fine) section.dataset.cursor = "lens";
          setMode("live");
        }
      };
      // under the loader: one frame now, so the GPU has everything before anyone sees it, then the
      // boot (field switching on, portrait scanning in) plays from the start at the handoff
      let stop = () => {};
      if (loaderActive()) {
        frame(performance.now());
        report("portrait", 1, `${(dotCount + fieldCount).toLocaleString("en-US")} particles`);
        revealed().then(() => {
          if (disposed) return;
          t0 = 0;
          prev = 0;
          stop = visibleLoop(section, frame);
        });
      } else stop = visibleLoop(section, frame);

      // a GPU reset blanks the canvas: hand over to the still portrait
      const onLost = (e: Event) => {
        e.preventDefault();
        stop();
        stop = () => {};
        delete canvas.dataset.ready;
        delete section.dataset.cursor;
        setMode("static");
      };
      canvas.addEventListener("webglcontextlost", onLost);

      cleanup = () => {
        stop();
        canvas.removeEventListener("webglcontextlost", onLost);
        ro.disconnect();
        section.removeEventListener("pointermove", onMove);
        section.removeEventListener("pointerleave", onLeave);
        section.removeEventListener("click", onClick);
        delete section.dataset.cursor;
        recolor.current = () => {};
        gl.deleteTexture(tex.tex);
        gl.deleteTexture(disp);
        gl.deleteBuffer(fieldBuf);
        gl.deleteBuffer(dotBuf);
        gl.deleteProgram(fieldP.prog);
        gl.deleteProgram(dotP.prog);
        shader.dispose();
      };
    })();

    return () => {
      disposed = true;
      cleanup();
    };
  }, [sectionRef]);

  return (
    <>
      <canvas ref={canvasRef} aria-hidden="true" className="fade-ready absolute inset-0 h-full w-full" />
      {mode === "static" && <StaticPortrait />}
    </>
  );
}
