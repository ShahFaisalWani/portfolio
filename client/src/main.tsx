import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { initAnalytics } from "./lib/analytics";
import { startLoader } from "./lib/loader";
import "./styles/index.css";

// first visit of the session: the loader paints over the page while it is built (lib/loader.ts)
startLoader();

const root = document.getElementById("root")!;
const app = (
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>
);

// Indexable routes ship prerendered HTML (scripts/prerender.mjs): hydrate it. Others start empty.
if (root.firstElementChild) hydrateRoot(root, app);
else createRoot(root).render(app);

initAnalytics();
