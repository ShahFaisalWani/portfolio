import { useRef } from "react";
import { gsap, useGSAP } from "@/lib/gsap";
import { useReducedMotionPref } from "@/lib/use-media";
import { isHydrating } from "@/lib/prerender";
import { inView } from "@/lib/view-transition";

/*
  About, in four facts: where Faisal works now, what he is building, where he was before and
  what he studied. The facts rise in as the row comes into view. Reduced motion: they are just there.
*/

const FACTS = [
  { label: "Now", value: "Research Engineer at SCB DataX" },
  { label: "Building", value: "Iqra AI, a voice tutor for Quran recitation" },
  { label: "Before", value: "SCB 10X and an internship at SCG" },
  { label: "Studied", value: "B.Eng Digital Engineering, Prince of Songkla University" },
];

export default function About() {
  const ref = useRef<HTMLElement>(null);
  const reduce = useReducedMotionPref();

  useGSAP(
    () => {
      // a direct visit to #section_about paints the facts in full: don't take them back
      if (reduce || (isHydrating() && inView(ref.current!.querySelector("[data-facts]"), 0.01))) return;
      gsap.from("[data-fact]", {
        y: 30,
        opacity: 0,
        stagger: 0.08,
        duration: 1,
        ease: "expo.out",
        scrollTrigger: { trigger: "[data-facts]", start: "top 85%" },
      });
    },
    { scope: ref, dependencies: [reduce], revertOnUpdate: true },
  );

  return (
    <section ref={ref} id="section_about" aria-label="About" tabIndex={-1} className="relative outline-none px-5 pb-4 pt-16 md:px-10 md:pb-8 md:pt-24">
      <div className="mx-auto max-w-[1680px]">
        <dl data-facts className="grid grid-cols-1 border-t border-hairline sm:grid-cols-2 lg:grid-cols-4">
          {FACTS.map((f, i) => (
            <div
              key={f.label}
              data-fact
              className={`flex flex-col gap-3 border-b border-hairline py-6 sm:pr-8 lg:border-b-0 lg:py-8 ${
                i > 0 ? "lg:border-l lg:pl-8" : ""
              } ${i % 2 === 1 ? "sm:border-l sm:pl-8 lg:pl-8" : ""}`}
            >
              <dt className="type-meta text-muted">{f.label}</dt>
              <dd className="text-[1.15rem] font-[560] leading-snug tracking-[-0.015em] text-pretty">{f.value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
