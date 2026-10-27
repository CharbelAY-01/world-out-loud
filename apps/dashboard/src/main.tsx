import React from "react";
import ReactDOM from "react-dom/client";
import { applyTheme } from "@wol/ui";
import "@wol/ui/src/tokens.css";
import "./index.css";
import { App } from "./App";
import { createQueryClient } from "./lib/api";
import { getTheme } from "./lib/prefs";

applyTheme(getTheme());
const queryClient = createQueryClient();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App queryClient={queryClient} />
  </React.StrictMode>,
);
