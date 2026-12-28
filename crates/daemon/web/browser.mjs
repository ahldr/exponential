import { createApp } from "./app.mjs";
import { createPwaController } from "./pwa.js";

const app = createApp({
  document,
  window,
  fetch: window.fetch.bind(window),
  pwa: createPwaController({ window }),
});

window.addEventListener("pagehide", (event) => {
  if (!event.persisted) app.dispose();
});
