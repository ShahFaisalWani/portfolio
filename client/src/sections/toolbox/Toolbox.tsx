import { useEffect, useRef, useState, type CSSProperties } from "react";
import BlurTitle from "@/components/BlurTitle";
import { toolbox } from "@/content/site";
import type { Logo } from "@/content/logos";
import { useFinePointer, useReducedMotionPref } from "@/lib/use-media";
import { realmStore } from "@/lib/realm";
import type { DeskHandle } from "./physics";

/*
  The stack as loose keycaps on a desk. When the tray comes into view they rain down onto it,
  each key landing with a click; every visit deals them again: a key shows its logo, its name
  or both, and the core tools are the accent keys. Mouse: pick one up and throw it, press one
  down, swipe fast to scatter them, or type a name and the keys that match jump (type one in
  full and it leaps and spins while the desk ripples). Touch: tap one to flick it.
  Lit keys glow underneath in their brand color. Reduced motion: the keys sit still in rows,
  each with its logo and name.
*/

type Face = "logo" | "name" | "both";
type Tone = "plain" | "ink" | "accent";
type Deal = { logos: Record<string, Logo>; faces: Face[]; tones: Tone[] };

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/* logos that already say the name never sit beside it; the widest wordmark gets a wider key */
const WORDMARK = new Set(["Go", "AWS", "MySQL", "C"]);
const WIDE = new Set(["MySQL"]);
const NAMES = toolbox.map((t) => norm(t.name));

function deal(logos: Record<string, Logo>, still: boolean): Deal {
  const faces = toolbox.map((t): Face => {
    if (!logos[t.name]) return "name";
    if (still) return WORDMARK.has(t.name) ? "logo" : "both";
    const r = Math.random();
    const face: Face = t.core ? (r < 0.55 ? "both" : r < 0.85 ? "logo" : "name") : r < 0.42 ? "logo" : r < 0.74 ? "both" : "name";
    return face === "both" && WORDMARK.has(t.name) ? "logo" : face;
  });
  const tones = toolbox.map((t): Tone => (t.core ? "accent" : Math.random() < 0.26 ? "ink" : "plain"));
  return { logos, faces, tones };
}

function Mark({ logo, className }: { logo: Logo; className: string }) {
  return (
    <svg viewBox={logo.vb} aria-hidden="true" className={className} fill="currentColor">
      {logo.p.map(([d, o], i) => (
        <path key={i} d={d} fillOpacity={o} />
      ))}
    </svg>
  );
}

function Legend({ name, face, logo }: { name: string; face: Face; logo?: Logo }) {
  if (face === "logo" && logo) return <Mark logo={logo} className="keycap-logo-solo" />;
  if (face === "both" && logo)
    return (
      <span className="keycap-pair">
        <Mark logo={logo} className="keycap-logo" />
        <span className="keycap-name keycap-name-sub">{name}</span>
      </span>
    );
  return <span className="keycap-name">{name}</span>;
}

export default function Toolbox() {
  const sectionRef = useRef<HTMLElement>(null);
  const trayRef = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotionPref();
  const fine = useFinePointer();
  const [cards, setCards] = useState<Deal | null>(null);
  const [phase, setPhase] = useState<"waiting" | "live" | "failed">("waiting");
  const [typed, setTyped] = useState({ text: "", hit: false });
  const [hovered, setHovered] = useState("");
  const desk = useRef<DeskHandle | null>(null);
  const mode = reduce || phase === "failed" ? "static" : phase;

  // the logos come with the section: fetched as it nears, then the keys are dealt
  useEffect(() => {
    const section = sectionRef.current!;
    let cancelled = false;
    const io = new IntersectionObserver(
      (entries) => {
        const e = entries[entries.length - 1];
        if (!e.isIntersecting) return;
        io.disconnect();
        import("@/content/logos")
          .then(({ logos }) => !cancelled && setCards(deal(logos, reduce)))
          .catch(() => {});
      },
      { rootMargin: "800px 0px" },
    );
    io.observe(section);
    return () => {
      cancelled = true;
      io.disconnect();
    };
  }, [reduce]);

  useEffect(() => {
    if (reduce || !cards) return;
    const tray = trayRef.current!;
    let handle: DeskHandle | null = null;
    let cancelled = false;

    const io = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        // the newest entry: a busy main thread can batch several crossings, and reading the first
        // (barely in view) left the desk unstarted until the tray left the screen and came back
        if (entry.isIntersecting) {
          if (handle) handle.resume();
          else if (entry.intersectionRatio > 0.28) {
            import("./physics")
              .then(({ startDesk }) => {
                if (cancelled || handle) return;
                const items = Array.from(tray.querySelectorAll<HTMLElement>("[data-key]"));
                handle = startDesk(tray, items, { draggable: fine, onHover: (i) => setHovered(i === null ? "" : toolbox[i].name) });
                desk.current = handle;
                setPhase("live");
              })
              .catch(() => setPhase("failed"));
          }
        } else handle?.pause();
      },
      { threshold: [0, 0.3, 0.6] },
    );
    io.observe(tray);
    return () => {
      cancelled = true;
      io.disconnect();
      handle?.destroy();
      desk.current = null;
      setPhase((p) => (p === "live" ? "waiting" : p));
    };
  }, [reduce, fine, cards]);

  // typing: the keys whose names start with what was typed jump; a whole name gets a cheer
  useEffect(() => {
    if (phase !== "live" || !fine) return;
    const tray = trayRef.current!;
    let visible = false;
    let buffer = "";
    let clear = 0;
    const io = new IntersectionObserver((es) => (visible = es[es.length - 1].isIntersecting), { threshold: 0.4 });
    io.observe(tray);
    const onKey = (e: KeyboardEvent) => {
      if (!visible || e.metaKey || e.ctrlKey || e.altKey || e.repeat || realmStore.get()) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [contenteditable='true']") || document.querySelector("dialog[open]")) return;
      const ch = e.key.length === 1 ? e.key.toLowerCase() : "";
      if (!/[a-z0-9]/.test(ch)) return;
      const handle = desk.current;
      if (!handle) return;
      let next = buffer + ch;
      if (!NAMES.some((n) => n.startsWith(next))) next = ch;
      const matches = NAMES.map((n, i) => (n.startsWith(next) ? i : -1)).filter((i) => i >= 0);
      if (!matches.length) {
        buffer = "";
        setTyped({ text: ch, hit: false });
      } else {
        const whole = NAMES.indexOf(next);
        if (whole >= 0) {
          handle.cheer(whole);
          // "java" cheers Java but keeps going, in case it becomes "javascript"
          buffer = matches.length > 1 ? next : "";
          setTyped({ text: toolbox[whole].name, hit: true });
        } else {
          buffer = next;
          matches.forEach((i, n) => handle.hop(i, 0.9, n * 45));
          setTyped({ text: next, hit: false });
        }
      }
      window.clearTimeout(clear);
      clear = window.setTimeout(() => {
        buffer = "";
        setTyped({ text: "", hit: false });
      }, 1600);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      io.disconnect();
      window.removeEventListener("keydown", onKey);
      window.clearTimeout(clear);
    };
  }, [phase, fine]);

  const hint =
    mode === "static"
      ? "The languages, frameworks and infrastructure I use most."
      : fine
        ? "The languages, frameworks and infrastructure I use most. Pick a key up and throw it, or type a name."
        : "The languages, frameworks and infrastructure I use most. Tap a key to flick it.";

  return (
    <section ref={sectionRef} id="section_stack" aria-label="Tech stack" className="relative px-5 py-24 md:px-10 md:py-36">
      <div className="mx-auto max-w-[1680px]">
        <BlurTitle className="type-title">What I build with.</BlurTitle>
        <p id="toolbox-hint" className="type-lead mt-6 max-w-[40ch] text-muted">
          {hint}
          {mode === "live" && <span className="sr-only"> With a keyboard, press Enter on a key to flick it.</span>}
        </p>

        <div
          ref={trayRef}
          className={`keytray relative mt-12 rounded-[16px] bg-surface-1 md:mt-16 ${
            mode === "static" ? "p-5 md:p-10" : `h-[600px] overflow-hidden md:h-[480px] xl:h-[520px] ${fine ? "cursor-grab data-[dragging=true]:cursor-grabbing" : ""}`
          }`}
        >
          <ul aria-describedby="toolbox-hint" className={mode === "static" ? "flex flex-wrap gap-3 md:gap-4" : "contents"}>
            {toolbox.map((t, i) => {
              const face: Face = cards?.faces[i] ?? "name";
              const tone: Tone = cards?.tones[i] ?? (t.core ? "accent" : "plain");
              const logo = cards?.logos[t.name];
              const style = { "--glow": logo?.c ?? "var(--accent)" } as CSSProperties;
              const inner = (
                <>
                  <span data-shade className="keycap-shade" />
                  <span className="keycap-glow" />
                  <span className="keycap-wall" />
                  <span data-cap className="keycap-cap">
                    <Legend name={t.name} face={face} logo={logo} />
                  </span>
                </>
              );
              return (
                <li key={t.name} className={mode === "static" ? "" : "contents"}>
                  {mode === "static" ? (
                    <span className="keycap keycap-still" data-tone={tone} data-face={face} data-wide={WIDE.has(t.name) ? "" : undefined} style={style}>
                      {inner}
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-key
                      data-tone={tone}
                      data-face={face}
                      data-wide={WIDE.has(t.name) ? "" : undefined}
                      data-cursor={fine ? "dot" : undefined}
                      aria-label={t.name}
                      tabIndex={mode === "live" ? 0 : -1}
                      style={style}
                      className={`keycap ${mode === "waiting" ? "opacity-0" : ""}`}
                    >
                      {inner}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {mode === "live" && fine && (
            <p aria-hidden="true" className="keytray-typed type-meta">
              <span className={typed.hit ? "text-accent" : typed.text ? "text-ink" : "text-muted"}>{typed.text || hovered}</span>
              <span className="keytray-caret" />
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
