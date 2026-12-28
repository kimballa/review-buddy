// Renderer entry: loads fonts and global styles, then mounts the React app.

import "@fontsource-variable/plus-jakarta-sans/wght.css";
import "./styles/fonts.css";
import "./styles/app.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
