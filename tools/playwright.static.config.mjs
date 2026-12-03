import { defineConfig } from "@playwright/test";
import base from "./playwright.config.js";

const url = new URL(base.webServer.url);

export default defineConfig({
  ...base,
  webServer: {
    ...base.webServer,
    command: "python3 -m http.server " + url.port + " --bind 127.0.0.1 --directory /tmp/console-test-site",
  },
});
