import type { Rgb } from "./gl";

/*
  The football tunnel (WebGL 2). Photos hang around the inside of a tunnel, each one turned a
  little toward its axis, and scrolling flies the camera down it to a last photo waiting at the
  exit. The tunnel curves (its axis bends with distance, so far photos swing away) and rolls a
  little as you go. Hairline rings mark the walls and dust streams past.
  Every photo is made of pixels, like the hero. Far down the tunnel a photo gathers out of
  drifting pixels; through the stretch where it can be read it is the sharp photo; and as the
  camera reaches it, it comes apart along a glowing front, edge nearest the camera first, and its
  pixels stream in toward the middle of the view and past the camera, tumbling. All of it follows
  the scroll, so scrolling back puts the photos together again. The pointer's trail lifts the
  pixels it passes off a photo and swirls them; they settle back as the trail fades. (The photo
  is one quad that leaves a hole for every loose pixel; each loose pixel is an instanced square
  with the photo's color at that spot.)
  A fast flick of the scroll warps the view: the field of view kicks wider, the dust stretches
  into streaks and a zoom blur with a slight color split pulls everything toward the vanishing
  point; an ordinary scroll stays clear. The scene draws into a texture, and a last pass
  applies the blur.
  Photos are uploaded one per frame after they decode (a 2048 upload with mipmaps costs a frame
  or two), each showing as a plain card until its picture is in.
*/

export type TunnelPhoto = { src: string; w: number; h: number };
export type TunnelColors = { canvas: Rgb; surface: Rgb; ink: Rgb; hairline: Rgb; accent: Rgb };
export type Tunnel = {
  layout: () => void;
  render: (state: { progress: number; time: number; px: number; py: number }) => void;
  /* the pointer moved here (-1 to 1 across the canvas, y up): its trail stirs the pixels */
  poke: (x: number, y: number) => void;
  /* uploads one decoded photo, if one is waiting; false once every photo is in */
  pump: () => boolean;
  /* photos on the GPU so far, and how many there are */
  loaded: () => [number, number];
  recolor: (c: TunnelColors) => void;
  dispose: () => void;
};

const SPACING = 1.05;
const RADIUS = 1.8;
const WALL = 2.45;
const TILT = 0.62;
const PANEL_H = 0.98;
const FAR = 16;
const START = 2.2;
const FINALE_GAP = 4.2;
const FINALE_H = 2.2;
const GOLDEN = 2.39996;
// one pixel of a photo, in world units (56 rows on a landscape photo); the finale's are coarser
const CELL = 0.0175;
const FINALE_CELL = CELL * 1.6;
// a photo gathers out of pixels between these distances...
const FORM_FAR = 15.6;
const FORM_NEAR = 10.2;
// ...and comes apart between these (narrow screens start sooner: their side photos leave early)
const BREAK_FAR = 3.2;
const BREAK_NEAR = 0.6;
// the pointer's trail: how many points, how far each one reaches (in half screen heights)
const TRAIL = 12;
const STIR_R = 0.2;

const PANEL_VS = /* glsl */ `#version 300 es
in vec2 a;
uniform mat4 uProj;
uniform mat3 uView;
uniform vec3 uCam, uC, uR, uU;
out vec2 vUv;
void main() {
  vec3 p = uC + uR * a.x + uU * a.y;
  vUv = vec2(a.x + 0.5, 0.5 - a.y);
  gl_Position = uProj * vec4(uView * (p - uCam), 1.0);
}`;

/* shared by the photo and its pixels, so both agree on which pixels are loose */
const PIXELS = /* glsl */ `
#define TRAIL ${TRAIL}
#define STIR_R ${STIR_R.toFixed(3)}
#define STIR_MIN 0.04
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// the order the pixels come loose in (0 first): the edge nearest the camera, along a ragged front
float breakOrder(vec2 local, vec2 cell) {
  vec2 toward = vec2(uR.z, uU.z);
  float ext = abs(toward.x) + abs(toward.y);
  float near = ext > 1e-4 ? dot(local, toward) / (0.5 * ext) : 0.0;
  return (0.5 - 0.5 * near) * 0.62 + noise(cell / 6.0 + uSeed * 13.0) * 0.28 + hash(cell + uSeed * 7.0) * 0.1;
}
// far down the tunnel, how far a pixel has got on its way in (1: it is in place)
float formAt(vec2 local, vec2 cell) {
  float h = hash(cell.yx + uSeed * 5.7 + 11.0);
  return clamp((uForm - (h * 0.75 + length(local) * 0.35) * 0.55) / 0.45, 0.0, 1.0);
}
// below -0.15 the pixel is still the photo, from -0.15 to 0 it is a loose pixel in place, then it flies
float breakQ(float order) { return (uBreak - order * 0.6) / 0.4; }
vec2 screenOf(vec2 local) {
  vec4 c = uProj * vec4(uView * (uC + uR * local.x + uU * local.y - uCam), 1.0);
  return c.w > 0.01 ? c.xy / c.w : vec2(9.0);
}
// how hard the pointer's trail stirs a point on screen (x), and which way it pushes (yz)
vec3 stirAt(vec2 ndc) {
  float s = 0.0;
  vec2 dir = vec2(0.0);
  for (int i = 0; i < TRAIL; i++) {
    vec4 t = uTrail[i];
    if (t.z <= 0.0) continue;
    vec2 d = (ndc - t.xy) * vec2(uAspect, 1.0);
    float l = length(d);
    float w = t.z * pow(max(0.0, 1.0 - l / STIR_R), 2.0);
    s += w;
    dir += d / max(l, 1e-4) * w;
  }
  return vec3(min(s, 1.4), dir);
}
`;

const PANEL_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform mat4 uProj;
uniform mat3 uView;
uniform vec3 uCam, uC, uR, uU, uSurface, uAccent;
uniform vec2 uSize, uGrid;
uniform float uReady, uFade, uRound, uBreak, uSeed, uAspect, uStir, uForm;
uniform vec4 uTrail[${TRAIL}];
out vec4 o;
${PIXELS}
void main() {
  // rounded corners, antialiased in screen space
  vec2 p = (vUv - 0.5) * uSize;
  vec2 q = abs(p) - (uSize * 0.5 - uRound);
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uRound;
  float aa = fwidth(d);
  float mask = 1.0 - smoothstep(-aa, aa, d);
  // a pixel that has come loose is drawn by the particles: leave its hole
  vec2 cell = min(floor(vUv * uGrid), uGrid - 1.0);
  vec2 local = (cell + 0.5) / uGrid - 0.5;
  local.y = -local.y;
  if (uForm < 1.0 && formAt(local, cell) < 1.0) discard;
  float glow = 0.0;
  if (uBreak > 0.0) {
    float k = breakQ(breakOrder(local, cell));
    if (k > -0.15) discard;
    // the front glows as it comes
    glow = smoothstep(-0.5, -0.15, k);
  }
  if (uStir > 0.0 && stirAt(screenOf(local)).x > STIR_MIN) discard;
  vec3 c = mix(uSurface, texture(uTex, vUv).rgb, uReady);
  c = mix(c, uAccent, glow * 0.3) + uAccent * glow * 0.12;
  float al = mask * uFade;
  o = vec4(c * al, al);
}`;

/* one loose pixel of a photo (instanced: the instance is the pixel, the vertex its corner) */
const PART_VS = /* glsl */ `#version 300 es
precision highp float;
in vec2 a;
uniform sampler2D uTex;
uniform mat4 uProj;
uniform mat3 uView;
uniform vec3 uCam, uC, uR, uU, uSurface, uAccent;
uniform vec2 uSize, uGrid;
uniform float uReady, uFade, uRound, uBreak, uSeed, uAspect, uStir, uForm, uLod, uTime;
uniform vec4 uTrail[${TRAIL}];
out vec3 vCol;
out float vAl;
${PIXELS}
mat2 turn(float t) { float c = cos(t), s = sin(t); return mat2(c, s, -s, c); }
void main() {
  // nothing to draw: off screen
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vCol = vec3(0.0);
  vAl = 0.0;
  int gx = int(uGrid.x);
  vec2 cell = vec2(float(gl_InstanceID % gx), float(gl_InstanceID / gx));
  vec2 uv = (cell + 0.5) / uGrid;
  vec2 local = vec2(uv.x - 0.5, 0.5 - uv.y);
  vec2 rp = local * uSize;
  vec2 rq = abs(rp) - (uSize * 0.5 - uRound);
  if (length(max(rq, 0.0)) + min(max(rq.x, rq.y), 0.0) - uRound > 0.0) return;

  float q = uBreak > 0.0 ? breakQ(breakOrder(local, cell)) : -1.0;
  vec3 st = uStir > 0.0 ? stirAt(screenOf(local)) : vec3(0.0);
  float f = uForm < 1.0 ? formAt(local, cell) : 1.0;
  // still part of the photo
  if (f >= 1.0 && q <= -0.15 && st.x <= STIR_MIN) return;

  float h1 = hash(cell + uSeed * 3.1);
  float h2 = hash(cell.yx + uSeed * 5.7 + 11.0);
  float h3 = hash(cell + uSeed * 1.3 + 23.0);
  vec3 home = uC + uR * local.x + uU * local.y;
  vec3 rn = normalize(uR), un = normalize(uU), nn = cross(rn, un);
  vec3 pos = home;
  float al = uFade;
  float size = 0.9;
  float spin = 0.0, flip = 0.0;
  vec3 col = mix(uSurface, textureLod(uTex, uv, uLod).rgb, uReady);

  // far down the tunnel: the photo gathers out of pixels drifting in from further down, lit
  // with the accent until they land
  float heat = 0.0;
  if (f < 1.0) {
    float u = (1.0 - f) * (1.0 - f);
    pos.z -= u * (1.5 + 4.0 * h1);
    pos.xy = turn(u * (h3 - 0.5) * 3.0) * pos.xy * (1.0 + u * (h2 - 0.45) * 0.7);
    al *= sqrt(f);
    size *= 1.0 + u * 0.8;
    spin += u * (h1 - 0.5) * 8.0;
    heat = u * 0.6;
  }

  // up close: it comes apart, and the pixels stream in toward the middle of the view and past the camera
  float fly = clamp(q, 0.0, 1.0);
  if (uBreak > 0.0) heat = smoothstep(-0.15, 0.0, q) * (1.0 - smoothstep(0.0, 0.5, q));
  if (fly > 0.0) {
    float e = fly * fly * (3.0 - 2.0 * fly);
    float dz0 = uCam.z - home.z;
    // half of them end up behind the camera
    float dz = mix(dz0, 0.12 - 0.5 * h3, e);
    float zc = max(dz, 0.0);
    // placed by where they are on screen (their offset over their depth), which moves inward as
    // they come, so they cross the view instead of leaving it; the stream swirls with the tunnel
    float sr = length(home.xy) / dz0 * mix(1.0, 0.08 + 1.05 * h1, e);
    float ang = atan(home.y, home.x) + e * (0.9 + 1.4 * h2) + fly * sin(uTime * (0.5 + h1) + h3 * 6.28) * 0.25;
    pos = vec3(vec2(cos(ang), sin(ang)) * sr * zc, uCam.z - dz);
    pos.xy += vec2(sin(uTime * 1.3 + h1 * 40.0), cos(uTime * 1.1 + h2 * 40.0)) * fly * 0.04 * zc;
    spin += fly * (h3 - 0.5) * 14.0 + fly * sin(uTime * (0.6 + h2) + h1 * 6.28) * 1.5;
    flip += fly * (h2 - 0.5) * 9.0;
    // they shrink as they come, so they swell on screen only a little, and are gone before they
    // are big enough to cover the photos still being read
    size *= mix(1.0, 0.55 + 0.6 * h2, e) * pow(clamp(dz / dz0, 0.25, 1.0), 0.6);
    al *= (1.0 - smoothstep(0.7, 1.0, fly)) * smoothstep(0.1, 0.5, dz);
    // they turn to face the camera as they come
    rn = normalize(mix(rn, vec3(1.0, 0.0, 0.0), e));
    un = normalize(mix(un, vec3(0.0, 1.0, 0.0), e));
  } else if (q > -0.15) {
    // loose but still in place: it lifts a hair off the photo
    pos += nn * smoothstep(-0.15, 0.0, q) * 0.03 * h1;
  }

  // the pointer's trail lifts the pixels off toward the camera and swirls them
  float k = smoothstep(STIR_MIN, 1.0, st.x);
  if (k > 0.0) {
    pos += nn * k * (0.08 + 0.22 * h1);
    spin += k * (h3 - 0.5) * 7.0;
    flip += k * (h2 - 0.5) * 5.0;
    size *= 1.0 - 0.35 * k;
    heat = max(heat, k * 0.8);
  }

  vec2 c = turn(spin) * (a * vec2(1.0, cos(flip)));
  vec2 cs = uSize / uGrid * size;
  vec4 clip = uProj * vec4(uView * (pos + rn * c.x * cs.x + un * c.y * cs.y - uCam), 1.0);
  if (k > 0.0) {
    vec2 dir = st.yz / max(length(st.yz), 1e-4);
    vec2 push = dir * (0.05 + 0.08 * h2) + vec2(-dir.y, dir.x) * (h1 - 0.5) * 0.12;
    clip.xy += push * vec2(1.0 / uAspect, 1.0) * k * clip.w;
  }
  gl_Position = clip;
  vCol = mix(col, uAccent, heat * 0.55) + uAccent * heat * 0.3;
  vAl = al;
}`;

const PART_FS = /* glsl */ `#version 300 es
precision highp float;
in vec3 vCol;
in float vAl;
out vec4 o;
void main() { o = vec4(vCol * vAl, vAl); }`;

const LINE_VS = /* glsl */ `#version 300 es
in vec4 a; // x, y, z, streak end (0 or 1)
uniform mat4 uProj;
uniform mat3 uView;
uniform vec3 uCam;
uniform float uStreak, uRoll, uBend, uDrift, uLen, uSignal;
out float vDist;
out float vSignal;
vec2 bend(float z) { return vec2(sin(z * 0.21) * 0.55, sin(z * 0.13 + 1.0) * 0.35); }
void main() {
  float z = a.z;
  // dust drifts toward the camera on its own, and wraps along the tunnel
  if (uDrift > 0.0) z = uCam.z + 1.0 - mod(uCam.z + 1.0 - (z + uDrift), uLen);
  z += a.w * uStreak;
  float c = cos(uRoll), s = sin(uRoll);
  vec2 xy = mat2(c, s, -s, c) * a.xy + (bend(z) - bend(uCam.z)) * uBend;
  vec3 v = uView * (vec3(xy, z) - uCam);
  vDist = -v.z;
  vSignal = exp(-abs(z - uSignal) * 1.6);
  gl_Position = uProj * vec4(v, 1.0);
}`;

const LINE_FS = /* glsl */ `#version 300 es
precision highp float;
in float vDist;
in float vSignal;
uniform vec3 uColor, uAccent;
uniform float uAlpha, uFar;
out vec4 o;
void main() {
  float fog = smoothstep(uFar, uFar * 0.45, vDist) * smoothstep(0.1, 0.8, vDist);
  vec3 col = mix(uColor, uAccent, vSignal);
  float al = uAlpha * fog * (1.0 + vSignal * 1.5);
  o = vec4(col * al, al);
}`;

const POST_VS = /* glsl */ `#version 300 es
in vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }`;

const POST_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uScene;
uniform vec2 uRes;
uniform float uBlur;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 dir = uv - 0.5;
  vec3 c;
  if (uBlur < 0.0006) {
    c = texture(uScene, uv).rgb;
  } else {
    c = vec3(0.0);
    for (int i = 0; i < 14; i++) {
      float t = float(i) / 13.0;
      vec2 off = dir * uBlur * t;
      c.r += texture(uScene, uv - off).r;
      c.g += texture(uScene, uv - off * 0.9).g;
      c.b += texture(uScene, uv - off * 0.8).b;
    }
    c /= 14.0;
  }
  o = vec4(c, 1.0);
}`;

/* ---------------------------------------------------------------- small math */

type V3 = [number, number, number];
const norm = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const bend = (z: number) => [Math.sin(z * 0.21) * 0.55, Math.sin(z * 0.13 + 1.0) * 0.35];

function perspective(fovY: number, aspect: number, near: number, far: number) {
  const f = 1 / Math.tan(fovY / 2);
  const nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}

/* camera turn: yaw about y, then pitch about x (column-major mat3) */
function view(yaw: number, pitch: number) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  // R = Rx(pitch) * Ry(yaw)
  return new Float32Array([cy, sp * sy, -cp * sy, 0, cp, sp, sy, -sp * cy, cp * cy]);
}

const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/* ---------------------------------------------------------------- setup */

function program(gl: WebGL2RenderingContext, vs: string, fs: string) {
  const make = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
    return s;
  };
  const p = gl.createProgram()!;
  const v = make(gl.VERTEX_SHADER, vs);
  const f = make(gl.FRAGMENT_SHADER, fs);
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  gl.bindAttribLocation(p, 0, "a");
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "link");
  gl.deleteShader(v);
  gl.deleteShader(f);
  const cache = new Map<string, WebGLUniformLocation | null>();
  const u = (n: string) => {
    if (!cache.has(n)) cache.set(n, gl.getUniformLocation(p, n));
    return cache.get(n)!;
  };
  return { p, u };
}

export function createTunnel(canvas: HTMLCanvasElement, photos: TunnelPhoto[], finale: TunnelPhoto, colors: TunnelColors): Tunnel | null {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: "high-performance" });
  if (!gl) return null;

  let panelP, partP, lineP, postP;
  try {
    panelP = program(gl, PANEL_VS, PANEL_FS);
    partP = program(gl, PART_VS, PART_FS);
    lineP = program(gl, LINE_VS, LINE_FS);
    postP = program(gl, POST_VS, POST_FS);
  } catch (e) {
    console.error(e);
    return null;
  }

  // geometry: a unit quad for panels and the post pass, rings and dust as line pairs
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]), gl.STATIC_DRAW);
  const tri = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, tri);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

  const zLast = -START - (photos.length - 1) * SPACING;
  // the finale's depth depends on the screen (render sets it): a narrow screen stands further
  // back to fit it, and the last photos must already be behind the camera by then
  let zFinale = zLast - FINALE_GAP;
  const length = START + 2 - (zLast - 16);

  const ringData: number[] = [];
  const SEG = 120;
  for (let z = 1; z > zLast - 14; z -= SPACING * 1.5) {
    for (let k = 0; k < SEG; k++) {
      const a0 = (k / SEG) * Math.PI * 2;
      const a1 = ((k + 1) / SEG) * Math.PI * 2;
      ringData.push(Math.cos(a0) * WALL, Math.sin(a0) * WALL, z, 0, Math.cos(a1) * WALL, Math.sin(a1) * WALL, z, 0);
    }
  }
  const rings = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, rings);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(ringData), gl.STATIC_DRAW);
  const ringCount = ringData.length / 4;

  const DUST = 1400;
  const dustData = new Float32Array(DUST * 8);
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  for (let i = 0; i < DUST; i++) {
    const ang = rand() * Math.PI * 2;
    const r = WALL * (0.7 + 0.32 * Math.sqrt(rand()));
    const z = 2 - rand() * length;
    dustData.set([Math.cos(ang) * r, Math.sin(ang) * r, z, 0, Math.cos(ang) * r, Math.sin(ang) * r, z, 1], i * 8);
  }
  const dust = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, dust);
  gl.bufferData(gl.ARRAY_BUFFER, dustData, gl.STATIC_DRAW);

  // textures: a 1x1 stand-in until each photo is in
  type Slot = { tex: WebGLTexture; ready: number };
  const blank = () => {
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    return t;
  };
  const all = [...photos, finale];
  const slots: Slot[] = all.map(() => ({ tex: blank(), ready: 0 }));
  // each photo's pixel grid, and the mip level whose texels are about one pixel of it
  const panelSize = (p: TunnelPhoto) => {
    const asp = p.w / p.h;
    const h = asp < 1 ? PANEL_H * 1.12 : PANEL_H;
    return [h * asp, h];
  };
  const finaleW = FINALE_H * (finale.w / finale.h);
  const grids = all.map((p, i) => {
    const isFinale = i === all.length - 1;
    const [w, h] = isFinale ? [finaleW, FINALE_H] : panelSize(p);
    const cell = isFinale ? FINALE_CELL : CELL;
    const cols = Math.max(1, Math.round(w / cell));
    const rows = Math.max(1, Math.round(h / cell));
    return { cols, rows, lod: Math.log2(Math.max(1, p.w / cols)) };
  });
  const queue: { i: number; img: HTMLImageElement }[] = [];
  let remaining = all.length;
  let disposed = false;
  // decode the nearest photos first, a few at a time
  (async () => {
    const order = all.map((_, i) => i);
    // the finale is the first thing seen (at the end of the tunnel): bring it in early
    order.splice(order.length - 1, 1);
    order.splice(3, 0, all.length - 1);
    let next = 0;
    const worker = async () => {
      while (next < order.length && !disposed) {
        const i = order[next++];
        const img = new Image();
        img.decoding = "async";
        img.src = all[i].src;
        try {
          await img.decode();
          queue.push({ i, img });
        } catch {
          // a photo that fails stays a plain card
          remaining--;
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  })();
  const maxAniso = gl.getExtension("EXT_texture_filter_anisotropic");
  const upload = () => {
    const job = queue.shift();
    if (!job) return;
    const s = slots[job.i];
    gl.bindTexture(gl.TEXTURE_2D, s.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, job.img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (maxAniso) gl.texParameterf(gl.TEXTURE_2D, maxAniso.TEXTURE_MAX_ANISOTROPY_EXT, 4);
    s.ready = 0.0001;
    remaining--;
  };

  // the scene renders into a texture the size of the canvas
  const sceneTex = gl.createTexture()!;
  const fbo = gl.createFramebuffer()!;
  let dpr = 1;
  let maxDpr = 2;
  let W = 1;
  let H = 1;
  const layout = () => {
    dpr = Math.min(devicePixelRatio || 1, maxDpr);
    W = Math.max(1, canvas.clientWidth);
    H = Math.max(1, canvas.clientHeight);
    const w = Math.round(W * dpr);
    const h = Math.round(H * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    gl.bindTexture(gl.TEXTURE_2D, sceneTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sceneTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };
  layout();

  let col = colors;
  const BASE_FOV = (58 * Math.PI) / 180;
  // where the camera stops: the finale fits the stage with room for the caption
  const endDistance = () => {
    const tf = Math.tan(BASE_FOV / 2);
    const asp = W / H;
    return Math.max(finaleW / 2 / (0.86 * tf * asp), FINALE_H / 2 / (0.66 * tf));
  };

  // flight state
  let camPrev = NaN;
  let speed = 0;
  let last = 0;
  let slow = 0;

  // the pointer's trail: points along its path (filled in between fast moves), each fading out
  type Mark = { x: number; y: number; t: number; s: number };
  const marks: Mark[] = [];
  const trail = new Float32Array(TRAIL * 4);
  const poke: Tunnel["poke"] = (x, y) => {
    const now = performance.now();
    const prev = marks[marks.length - 1];
    if (!prev) {
      marks.push({ x, y, t: now, s: 0.45 });
      return;
    }
    const dist = Math.hypot((x - prev.x) * (W / H), y - prev.y);
    if (dist < 0.03) return;
    // the faster it moves, the harder it stirs
    const v = dist / Math.max(0.008, (now - prev.t) / 1000);
    const s = Math.min(1, 0.45 + v * 0.08);
    const steps = Math.min(TRAIL, Math.ceil(dist / (STIR_R * 0.5)));
    for (let k = 1; k <= steps; k++) {
      const f = k / steps;
      marks.push({ x: prev.x + (x - prev.x) * f, y: prev.y + (y - prev.y) * f, t: prev.t + (now - prev.t) * f, s });
    }
    while (marks.length > TRAIL) marks.shift();
  };

  const drawLines = (buf: WebGLBuffer, count: number, mode: number) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    const loc = gl.getAttribLocation(lineP.p, "a");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 0, 0);
    gl.drawArrays(mode, 0, count);
  };

  const render: Tunnel["render"] = ({ progress, time, px, py }) => {
    if (disposed) return;
    const now = performance.now();
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 60;
    // a run of slow frames lowers the resolution a step
    if (last) {
      slow = now - last > 24 ? slow + 1 : Math.max(0, slow - 1);
      if (slow > 40 && maxDpr > 1) {
        maxDpr = Math.max(1, maxDpr - 0.25);
        slow = 0;
        layout();
      }
    }
    last = now;
    upload();

    // fly: slow out of the start, cruise, settle in front of the finale
    const stand = endDistance();
    zFinale = zLast - Math.max(FINALE_GAP, stand + 1.4);
    const camEnd = zFinale + stand;
    const camZ = START + 0.6 + (camEnd - START - 0.6) * smooth(clamp01(progress));
    const v = Number.isNaN(camPrev) ? 0 : (camZ - camPrev) / dt;
    camPrev = camZ;
    speed += (Math.abs(v) - speed) * (1 - Math.exp(-dt / 0.12));
    // an ordinary scroll stays clear; only a fast flick warps
    const warp = smooth(clamp01((speed - 10) / 26));
    // the exit straightens out: no bend, roll or look-around in front of the finale
    const arrive = smooth(clamp01((progress - 0.8) / 0.2));
    const bendAmt = (1 - arrive) * (1 + 0.25 * Math.sin(time * 0.15));
    const roll = (camZ * 0.05 + time * 0.02) * (1 - arrive);
    const fov = BASE_FOV + warp * 0.3 * (1 - arrive);
    const aspect = W / H;
    // narrow screens pull the photos in toward the middle
    const radius = RADIUS * Math.min(1, 0.55 + 0.45 * aspect);
    const proj = perspective(fov, aspect, 0.05, 80);
    const rot = view(px * 0.09 * (1 - arrive), py * 0.07 * (1 - arrive));
    const cam: V3 = [0, 0, camZ];
    const camBend = bend(camZ);

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(col.canvas[0], col.canvas[1], col.canvas[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    // walls: rings (with a signal pulse running away down the tunnel) and dust
    gl.useProgram(lineP.p);
    gl.uniformMatrix4fv(lineP.u("uProj"), false, proj);
    gl.uniformMatrix3fv(lineP.u("uView"), false, rot);
    gl.uniform3fv(lineP.u("uCam"), cam);
    gl.uniform1f(lineP.u("uRoll"), roll);
    gl.uniform1f(lineP.u("uBend"), bendAmt);
    gl.uniform1f(lineP.u("uLen"), length);
    gl.uniform1f(lineP.u("uFar"), FAR);
    gl.uniform3fv(lineP.u("uAccent"), col.accent);
    gl.uniform1f(lineP.u("uSignal"), camZ - 2 - ((time * 3.2) % 16));
    gl.uniform1f(lineP.u("uStreak"), 0);
    gl.uniform1f(lineP.u("uDrift"), 0);
    gl.uniform3fv(lineP.u("uColor"), col.hairline);
    gl.uniform1f(lineP.u("uAlpha"), 1);
    drawLines(rings, ringCount, gl.LINES);
    gl.uniform1f(lineP.u("uSignal"), 1e6);
    gl.uniform1f(lineP.u("uStreak"), 0.025 + Math.min(1.6, speed * 0.05));
    gl.uniform1f(lineP.u("uDrift"), time * 0.35);
    gl.uniform3fv(lineP.u("uColor"), col.ink);
    gl.uniform1f(lineP.u("uAlpha"), 0.38 + 0.4 * warp);
    drawLines(dust, DUST * 2, gl.LINES);

    // photos, far to near
    type Draw = { i: number; dist: number; c: V3; r: V3; u: V3; w: number; h: number };
    const draws: Draw[] = [];
    const Y: V3 = [0, 1, 0];
    photos.forEach((p, i) => {
      const z = -START - i * SPACING;
      const dist = camZ - z;
      if (dist < 0.12 || dist > FAR) return;
      const th = i * GOLDEN + 0.6 + roll;
      const b = bend(z);
      const c: V3 = [
        Math.cos(th) * radius + (b[0] - camBend[0]) * bendAmt,
        Math.sin(th) * radius + (b[1] - camBend[1]) * bendAmt,
        z,
      ];
      const n = norm([-Math.cos(th) * Math.sin(TILT), -Math.sin(th) * Math.sin(TILT), Math.cos(TILT)]);
      const dot = Y[0] * n[0] + Y[1] * n[1] + Y[2] * n[2];
      const up = norm([Y[0] - dot * n[0], Y[1] - dot * n[1], Y[2] - dot * n[2]]);
      const right = cross(up, n);
      const [w, h] = panelSize(p);
      draws.push({ i, dist, c, r: right, u: up, w, h });
    });
    {
      const dist = camZ - zFinale;
      const b = bend(zFinale);
      draws.push({
        i: all.length - 1,
        dist,
        c: [(b[0] - camBend[0]) * bendAmt, (b[1] - camBend[1]) * bendAmt, zFinale],
        r: [1, 0, 0],
        u: [0, 1, 0],
        w: finaleW,
        h: FINALE_H,
      });
    }
    draws.sort((a, b) => b.dist - a.dist);

    // the trail as it fades
    let stirring = false;
    for (let k = 0; k < TRAIL; k++) {
      const m = marks[k];
      const st = m ? m.s * Math.exp(-(now - m.t) / 450) : 0;
      trail[k * 4] = m ? m.x : 0;
      trail[k * 4 + 1] = m ? m.y : 0;
      trail[k * 4 + 2] = st > 0.02 ? st : 0;
      if (st > 0.02) stirring = true;
    }
    if (!stirring) marks.length = 0;
    // whether the trail reaches a photo on screen (its corners' box, grown by the trail's reach)
    const toNdc = (p: V3) => {
      const x = p[0] - cam[0];
      const y = p[1] - cam[1];
      const z = p[2] - cam[2];
      const vx = rot[0] * x + rot[3] * y + rot[6] * z;
      const vy = rot[1] * x + rot[4] * y + rot[7] * z;
      const w = -(rot[2] * x + rot[5] * y + rot[8] * z);
      return [(proj[0] * vx) / w, (proj[5] * vy) / w, w];
    };
    const touched = (d: Draw) => {
      if (!stirring) return false;
      let x0 = Infinity;
      let x1 = -Infinity;
      let y0 = Infinity;
      let y1 = -Infinity;
      for (const sx of [-0.5, 0.5]) {
        for (const sy of [-0.5, 0.5]) {
          const [x, y, w] = toNdc([
            d.c[0] + d.r[0] * d.w * sx + d.u[0] * d.h * sy,
            d.c[1] + d.r[1] * d.w * sx + d.u[1] * d.h * sy,
            d.c[2] + d.r[2] * d.w * sx + d.u[2] * d.h * sy,
          ]);
          // it reaches past the camera: let the shader decide
          if (w < 0.05) return true;
          x0 = Math.min(x0, x);
          x1 = Math.max(x1, x);
          y0 = Math.min(y0, y);
          y1 = Math.max(y1, y);
        }
      }
      const rx = STIR_R / aspect;
      for (let k = 0; k < TRAIL; k++) {
        if (trail[k * 4 + 2] <= 0) continue;
        const tx = trail[k * 4];
        const ty = trail[k * 4 + 1];
        if (tx > x0 - rx && tx < x1 + rx && ty > y0 - STIR_R && ty < y1 + STIR_R) return true;
      }
      return false;
    };

    // the same frame values for the photos and their pixels
    for (const P of [panelP, partP]) {
      gl.useProgram(P.p);
      gl.uniformMatrix4fv(P.u("uProj"), false, proj);
      gl.uniformMatrix3fv(P.u("uView"), false, rot);
      gl.uniform3fv(P.u("uCam"), cam);
      gl.uniform3fv(P.u("uSurface"), col.surface);
      gl.uniform3fv(P.u("uAccent"), col.accent);
      gl.uniform1f(P.u("uAspect"), aspect);
      gl.uniform4fv(P.u("uTrail"), trail);
      gl.uniform1i(P.u("uTex"), 0);
    }
    gl.uniform1f(partP.u("uTime"), time);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const finaleIndex = all.length - 1;
    // narrow screens: the photos at the sides leave the view sooner, so they come apart sooner
    const breakFar = BREAK_FAR + 0.8 * clamp01((1.2 - aspect) / 0.75);
    type P = typeof panelP;
    const photoValues = (P: P, d: Draw, s: Slot, fade: number, brk: number, stir: boolean, round: number) => {
      const g = grids[d.i];
      gl.uniform3fv(P.u("uC"), d.c);
      gl.uniform3f(P.u("uR"), d.r[0] * d.w, d.r[1] * d.w, d.r[2] * d.w);
      gl.uniform3f(P.u("uU"), d.u[0] * d.h, d.u[1] * d.h, d.u[2] * d.h);
      gl.uniform2f(P.u("uSize"), d.w, d.h);
      gl.uniform2f(P.u("uGrid"), g.cols, g.rows);
      gl.uniform1f(P.u("uReady"), s.ready > 0 ? smooth(s.ready) : 0);
      gl.uniform1f(P.u("uFade"), fade);
      gl.uniform1f(P.u("uRound"), round);
      gl.uniform1f(P.u("uBreak"), brk);
      gl.uniform1f(P.u("uSeed"), d.i * 0.731 + 0.1);
      gl.uniform1f(P.u("uStir"), stir ? 1 : 0);
    };
    for (const d of draws) {
      const s = slots[d.i];
      if (s.ready > 0 && s.ready < 1) s.ready = Math.min(1, s.ready + dt / 0.5);
      const isFinale = d.i === finaleIndex;
      // photos come up out of the dark; the finale is always there at the end of the tunnel
      const fade = isFinale ? 1 : clamp01((FAR - d.dist) / 3.5) * clamp01((d.dist - 0.12) / 0.6);
      const form = isFinale ? 1 : clamp01((FORM_FAR - d.dist) / (FORM_FAR - FORM_NEAR));
      const brk = isFinale ? 0 : clamp01((breakFar - d.dist) / (breakFar - BREAK_NEAR));
      if (brk >= 1) continue;
      const stir = touched(d);
      const round = Math.min(d.w, d.h) * (isFinale ? 0.02 : 0.035);
      gl.bindTexture(gl.TEXTURE_2D, s.tex);
      // the photo itself, wherever its pixels are in place (a hole for every loose one)
      if (form > 0) {
        gl.useProgram(panelP.p);
        photoValues(panelP, d, s, fade, brk, stir, round);
        gl.uniform1f(panelP.u("uForm"), form);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      // its loose pixels
      if (form < 1 || brk > 0 || stir) {
        const g = grids[d.i];
        gl.useProgram(partP.p);
        photoValues(partP, d, s, fade, brk, stir, round);
        gl.uniform1f(partP.u("uForm"), form);
        gl.uniform1f(partP.u("uLod"), g.lod);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, g.cols * g.rows);
      }
    }
    gl.disable(gl.BLEND);

    // to the screen, with the zoom blur when moving fast
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(postP.p);
    gl.bindTexture(gl.TEXTURE_2D, sceneTex);
    gl.uniform1i(postP.u("uScene"), 0);
    gl.uniform2f(postP.u("uRes"), canvas.width, canvas.height);
    gl.uniform1f(postP.u("uBlur"), warp * 0.085 * (1 - arrive));
    gl.bindBuffer(gl.ARRAY_BUFFER, tri);
    const pa = gl.getAttribLocation(postP.p, "a");
    gl.enableVertexAttribArray(pa);
    gl.vertexAttribPointer(pa, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  return {
    layout,
    render,
    poke,
    pump: () => {
      if (!disposed) upload();
      return remaining > 0 && !disposed;
    },
    loaded: () => [all.length - remaining, all.length],
    recolor: (c) => {
      col = c;
    },
    dispose: () => {
      disposed = true;
      slots.forEach((s) => gl.deleteTexture(s.tex));
      gl.deleteTexture(sceneTex);
      gl.deleteFramebuffer(fbo);
      [quad, tri, rings, dust].forEach((b) => gl.deleteBuffer(b));
      [panelP, partP, lineP, postP].forEach((p) => gl.deleteProgram(p.p));
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
