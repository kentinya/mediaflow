import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import "./shared/ui/modal-card-motion.css";
import "./shared/ui/page-surface-motion.css";
import "./shared/ui/reference-block-card.css";
import "./shared/ui/styles.css";
import "./shared/ui/select.css";

const rootElement = document.getElementById("root");
if (rootElement === null) {
  throw new Error("MediaFlow V2 root element is missing");
}

document.addEventListener(
  "pointerdown",
  () => {
    document.documentElement.dataset.focusInput = "pointer";
  },
  true,
);
document.addEventListener(
  "keydown",
  (event) => {
    if (event.key === "Tab") {
      delete document.documentElement.dataset.focusInput;
    }
  },
  true,
);

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
