import { renderApp } from "./app";

import "./styles/globals.css";

const container = document.querySelector("#root");

if (!container) {
  throw new Error("root container missing");
}

renderApp(container);
