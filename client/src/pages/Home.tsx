import { useEffect } from "react";
import Nav from "@/components/Nav";
import ContactDialog from "@/components/ContactDialog";
import Hero from "@/sections/hero/Hero";
import About from "@/sections/About";
import Work from "@/sections/Work";
import Projects from "@/sections/projects/Projects";
import ProjectRealm from "@/sections/projects/ProjectRealm";
import Toolbox from "@/sections/toolbox/Toolbox";
import Recognition from "@/sections/recognition/Recognition";
import OffTheClock from "@/sections/OffTheClock";
import Footer from "@/sections/Footer";
import LogoMarquee from "@/sections/LogoMarquee";
import Cursor from "@/components/Cursor";
import PixelCat from "@/components/PixelCat";
import { ContactProvider } from "@/lib/contact";
import { RealmProvider, useRealm } from "@/lib/realm";
import { SmoothScrollProvider, useSmoothScroll } from "@/lib/smooth-scroll";
import { loaderActive, revealed } from "@/lib/loader";
import { pingTraffic } from "@/lib/analytics";
import { useUiSounds } from "@/lib/sound";
import { useSpotlight } from "@/lib/spotlight";

/* The page holds still while the first-visit loader covers it (lib/loader.ts). */
function LoaderLock() {
  const { lock, unlock } = useSmoothScroll();
  useEffect(() => {
    if (!loaderActive()) return;
    let held = true;
    lock();
    const release = () => {
      if (!held) return;
      held = false;
      unlock();
    };
    revealed().then(release);
    return release;
  }, [lock, unlock]);
  return null;
}

/* The page, plus the case study layer that opens over it at /projects/:id. */
function Layers() {
  const { shown } = useRealm();
  return (
    <>
      <div inert={shown !== null}>
        <a
          href="#main"
          className="btn btn-primary fixed left-4 top-3 z-50 -translate-y-24 focus-visible:translate-y-0"
        >
          Skip to content
        </a>
        <Nav />
        <main id="main" tabIndex={-1} className="outline-none">
          <Hero />
          <LogoMarquee />
          <About />
          <Work />
          <Projects />
          <Toolbox />
          <Recognition />
          <OffTheClock />
        </main>
        <Footer />
      </div>
      {shown && <ProjectRealm key={shown} id={shown} />}
    </>
  );
}

export default function Home() {
  useEffect(() => {
    // Pinned and scrubbed sections need a known starting point, so always open at the top.
    if (!location.hash) {
      history.scrollRestoration = "manual";
      window.scrollTo(0, 0);
    }
    pingTraffic();
  }, []);
  useUiSounds();
  useSpotlight();

  return (
    <SmoothScrollProvider>
      <ContactProvider>
        <RealmProvider>
          <LoaderLock />
          <Layers />
          <ContactDialog />
          <div className="grain" aria-hidden="true" />
          <PixelCat />
          <Cursor />
        </RealmProvider>
      </ContactProvider>
    </SmoothScrollProvider>
  );
}
