import { useEffect, useRef, useState } from "react";
import BlurTitle from "@/components/BlurTitle";
import { useReducedMotionPref } from "@/lib/use-media";
import { useTheme } from "@/lib/theme";
import { afterLoad, cssColor, visibleLoop } from "@/lib/gl";
import { loaderActive, report } from "@/lib/loader";
import { createTunnel, type Tunnel, type TunnelPhoto } from "@/lib/tunnel";
import finaleSrc from "@/assets/media/tunnel/finale.webp";

/*
  Off the clock as a tunnel of football seasons. The sticky stage holds a WebGL 2 tunnel
  (lib/tunnel.ts) lined with 35 photos; scrolling flies down it, past one season after another.
  The photos are made of pixels, like the hero: each gathers out of drifting pixels far down the
  tunnel, is sharp while it can be read, and comes apart as the camera reaches it, its pixels
  streaming past. Flick the scroll fast and the view warps (wider field of view, streaking
  dust, a zoom blur toward the vanishing point). The exit is the team lifting a trophy: it waits
  at the far end from the start, and the flight settles in front of it. The pointer turns the
  camera a little, and its trail lifts pixels off the photos it passes.
  Reduced motion or no WebGL 2: every photo as a plain masonry spread.
*/

const COPY = "When I’m not at a keyboard, I’m on a football pitch. A few trophies came home too.";

const urls = import.meta.glob("../assets/media/tunnel/[0-9]*.webp", { eager: true, query: "?url", import: "default" }) as Record<string, string>;
const src = (n: number) => urls[`../assets/media/tunnel/${String(n).padStart(2, "0")}.webp`];

/* in flight order, nearest first */
const PHOTOS: (TunnelPhoto & { alt: string })[] = (
  [
    [960, 640, "Dribbling past a defender"],
    [960, 640, "Striking the ball under the lights in a white and pink kit"],
    [960, 640, "Holding the Chill Chill Cup trophy in Phuket"],
    [960, 640, "The team lined up before kick-off"],
    [960, 640, "Holding off a sliding tackle"],
    [960, 640, "Rising for a header"],
    [960, 640, "Dribbling at the K&N Sport Phuket Cup"],
    [960, 640, "Lining up before a match in blue and pink"],
    [960, 720, "With a trophy on the pitch at night"],
    [960, 640, "Pressing in blue at the Bangtao Open Cup"],
    [960, 640, "Turning past a defender in pink"],
    [721, 960, "With a teammate and the Silan Football Lista trophy"],
    [960, 640, "Controlling a high ball"],
    [960, 640, "Striding onto the ball in red and yellow"],
    [960, 638, "Team photo at the Phuket SBOTOP Champion Cup"],
    [960, 640, "Shielding the ball from a defender"],
    [640, 960, "Waiting for the restart on a floodlit pitch"],
    [960, 640, "Running onto the ball in an orange kit"],
    [960, 640, "Taking the ball past a defender at night"],
    [960, 640, "Team photo at the Chill Chill Marathon Cup 2022"],
    [960, 640, "At full stretch for the ball in grey"],
    [960, 720, "Holding the K&N Sport Phuket Cup trophy"],
    [960, 640, "Running onto the ball under the lights"],
    [640, 960, "Walking back in a red and black kit"],
    [960, 640, "A scramble for the ball in green"],
    [960, 640, "On the ball in a five-a-side match"],
    [960, 640, "Lining up a shot on a big pitch"],
    [720, 960, "A tangle in the box under the lights"],
    [960, 640, "By the goal in blue and red"],
    [960, 640, "Shaking hands before a match"],
    [960, 640, "Pointing the way on a five-a-side pitch"],
    [960, 640, "On the ball in a pink kit"],
    [960, 640, "Before a Tuesday League game"],
    [640, 960, "Team portrait in a red kit"],
    [960, 640, "Shooting on a floodlit pitch"],
  ] as const
).map(([w, h, alt], i) => ({ src: src(i + 1), w, h, alt }));

const FINALE = { src: finaleSrc, w: 2048, h: 1152, alt: "Lifting the Silan Football Lista trophy with the team", caption: "Silan Football Lista, champions" };

/* the sticky track: long enough to fly past every photo at a readable pace */
const TRACK_VH = 520;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function Flight({ onFail }: { onFail: () => void }) {
  const ref = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const copyRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLParagraphElement>(null);
  const fail = useRef(onFail);
  useEffect(() => {
    fail.current = onFail;
  });
  const { theme } = useTheme();
  const recolor = useRef<() => void>(() => {});
  useEffect(() => {
    recolor.current();
  }, [theme]);

  useEffect(() => {
    const section = ref.current!;
    const stage = stageRef.current!;
    const canvas = canvasRef.current!;
    let tunnel: Tunnel | null = null;
    let cancelled = false;
    let stop = () => {};
    let idle: number = 0;
    let pumpRaf = 0;
    let ro: ResizeObserver | null = null;
    let x = -1;
    let last = 0;
    const ptr = { x: 0, y: 0, ex: 0, ey: 0 };
    const fine = matchMedia("(hover: hover) and (pointer: fine)").matches;
    const onMove = (e: PointerEvent) => {
      const r = stage.getBoundingClientRect();
      ptr.x = ((e.clientX - r.left) / r.width) * 2 - 1;
      ptr.y = -(((e.clientY - r.top) / r.height) * 2 - 1);
      tunnel?.poke(ptr.x, ptr.y);
    };
    const onLeave = () => {
      ptr.x = 0;
      ptr.y = 0;
    };

    const frame = (now: number) => {
      if (!tunnel) return;
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 60;
      last = now;
      const track = Math.max(1, section.offsetHeight - stage.offsetHeight);
      const target = clamp01(-section.getBoundingClientRect().top / track);
      // a little give on top of the smooth scroll, so a dragged scrollbar still flies smoothly
      x = x < 0 ? target : x + (target - x) * (1 - Math.exp(-dt / 0.08));
      if (Math.abs(target - x) < 0.00005) x = target;
      ptr.ex += (ptr.x - ptr.ex) * (1 - Math.exp(-dt / 0.25));
      ptr.ey += (ptr.y - ptr.ey) * (1 - Math.exp(-dt / 0.25));
      tunnel.render({ progress: x, time: now / 1000, px: ptr.ex, py: ptr.ey });
      canvas.dataset.ready = "";
      // the copy leaves as the flight starts; the caption comes up in front of the finale
      const leave = clamp01(x / 0.07);
      copyRef.current!.style.opacity = String(1 - leave);
      copyRef.current!.style.transform = `translateY(${-leave * 40}px)`;
      endRef.current!.style.opacity = String(clamp01((x - 0.93) / 0.06));
    };

    const start = async () => {
      // shaders, buffers and the photo decodes wait for an idle moment after load, or, under the
      // first-visit loader, start at once: the loader waits for the photos (up to a point)
      const loading = loaderActive();
      // (a task's delay either way, so a mount that is torn down at once never builds: disposing
      // loses the canvas's context for good)
      await (loading ? new Promise((r) => setTimeout(r, 0)) : afterLoad());
      if (cancelled) return;
      const colors = () => ({
        canvas: cssColor("--canvas"),
        surface: cssColor("--surface-1"),
        ink: cssColor("--ink"),
        hairline: cssColor("--hairline"),
        accent: cssColor("--accent"),
      });
      tunnel = createTunnel(canvas, PHOTOS, FINALE, colors());
      if (!tunnel) {
        report("tunnel", 1);
        return fail.current();
      }
      recolor.current = () => tunnel?.recolor(colors());
      ro = new ResizeObserver(() => tunnel?.layout());
      ro.observe(canvas);
      if (fine) {
        stage.addEventListener("pointermove", onMove);
        stage.addEventListener("pointerleave", onLeave);
      }
      // photos go up to the GPU in idle time, one at a time, before anyone gets here
      // (while the loader is up, one a frame: nobody is scrolling yet)
      const pump = () => {
        if (cancelled || !tunnel) return;
        const more = tunnel.pump();
        const [n, of] = tunnel.loaded();
        // the loader is satisfied at 85%: the nearest photos and the finale come first, and the
        // last few (deep in the tunnel) keep going up in idle time after the reveal
        report("tunnel", more ? n / (of * 0.85) : 1, `${n}/${of} photos`);
        if (!more) return;
        if (loaderActive()) pumpRaf = requestAnimationFrame(pump);
        else idle = typeof window.requestIdleCallback === "function" ? requestIdleCallback(pump, { timeout: 500 }) : window.setTimeout(pump, 50);
      };
      pump();
      // and one frame of the tunnel itself, so its programs are warm
      if (loading) frame(performance.now());
      stop = visibleLoop(section, frame, "10% 0px");
    };
    start();

    return () => {
      cancelled = true;
      if (typeof cancelIdleCallback === "function") cancelIdleCallback(idle);
      clearTimeout(idle);
      cancelAnimationFrame(pumpRaf);
      ro?.disconnect();
      stop();
      stage.removeEventListener("pointermove", onMove);
      stage.removeEventListener("pointerleave", onLeave);
      recolor.current = () => {};
      tunnel?.dispose();
    };
  }, []);

  return (
    <section ref={ref} id="section_offwork" aria-label="Off the clock" className="relative" style={{ height: `calc(100dvh + ${TRACK_VH}vh)` }}>
      <div ref={stageRef} className="sticky top-0 h-[100dvh] overflow-hidden">
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={`A tunnel of ${PHOTOS.length} photos from my football seasons, ending on the team lifting the Silan Football Lista trophy`}
          className="fade-ready absolute inset-0 h-full w-full"
        />
        {/* the copy sits on clean canvas while the tunnel opens up behind it */}
        <div ref={copyRef} className="pointer-events-none relative bg-gradient-to-b from-canvas via-canvas/80 to-transparent pb-24 will-change-transform">
          <div className="mx-auto grid max-w-[1680px] grid-cols-1 items-end gap-3 px-5 pt-[5.5rem] md:grid-cols-12 md:gap-10 md:px-10 md:pt-28">
            <BlurTitle className="type-title md:col-span-7">Off the clock.</BlurTitle>
            <p className="type-lead max-w-[36ch] text-muted md:col-span-5 md:justify-self-end">{COPY}</p>
          </div>
        </div>
        <p ref={endRef} aria-hidden="true" className="type-meta absolute inset-x-0 bottom-[max(1.25rem,3.5dvh)] text-center text-muted opacity-0">
          {FINALE.caption}
        </p>
      </div>
    </section>
  );
}

/* reduced motion, or no WebGL 2: every photo at once, uncropped */
function Spread() {
  const all = [{ ...FINALE, w: FINALE.w, h: FINALE.h }, ...PHOTOS];
  return (
    <section id="section_offwork" aria-label="Off the clock" className="relative px-5 py-24 md:px-10 md:py-36">
      <div className="mx-auto max-w-[1680px]">
        <div className="grid grid-cols-1 items-end gap-6 md:grid-cols-12 md:gap-10">
          <BlurTitle className="type-title md:col-span-7">Off the clock.</BlurTitle>
          <p className="type-lead max-w-[36ch] text-muted md:col-span-5 md:justify-self-end">{COPY}</p>
        </div>
        <div className="mt-14 columns-2 gap-3 md:mt-20 md:columns-3 md:gap-4 xl:columns-4">
          {all.map((s) => (
            <figure key={s.src} className="mb-3 break-inside-avoid overflow-hidden rounded-[16px] bg-surface-1 md:mb-4">
              <img src={s.src} alt={s.alt} width={s.w} height={s.h} loading="lazy" decoding="async" className="h-auto w-full" />
            </figure>
          ))}
        </div>
      </div>
    </section>
  );
}

export default function OffTheClock() {
  const reduce = useReducedMotionPref();
  const [noGl, setNoGl] = useState(false);
  if (reduce || noGl) return <Spread />;
  return <Flight onFail={() => setNoGl(true)} />;
}
