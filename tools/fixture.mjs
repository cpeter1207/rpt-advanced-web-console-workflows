import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const types = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
};

/** Give the shared HAL fixture one current local receiver meter per selected port. */
export function meterSnapshot(selection, snapshot, peak) {
  const chain = "local_rx";
  const stage = "provider_output";
  for (const port of selection.ports) {
    const owner = snapshot.status.ports[port];
    owner.graphs = { [chain]: {
      chain_id: chain, graph_generation: "1",
      stages: [{ id: stage, state: "active", signals: ["mono"] }],
    } };
    owner.meters = { [chain + ":" + stage + ":mono"]: {
      port_id: port, chain_id: chain, stage_id: stage, signal: "mono",
      graph_generation: "1", measurement_epoch: "1", monotonic_ms: snapshot.monotonic_ms,
      freshness_ms: 500, quality: "valid", signal_state: "present",
      peak_dbfs: peak, peak_hold_dbfs: peak, rms_dbfs: peak - 3, lufs: peak - 5,
    } };
  }
  return snapshot;
}

function holdMeterClock() {
  const now = performance.now();
  Object.defineProperty(performance, "now", { value: () => now });
}

export async function fixture(app, revision, port, { setup, evaluate, statusSnapshot, meterPath } = {}) {
  const root = resolve(app, "dist");
  const { installFixture } = await import(pathToFileURL(resolve(app, "test/browser/fixture.js")));
  const routes = [];
  const initializers = [];
  await (setup ?? installFixture)({
    route(pattern, handler) {
      if (!/^\*\*[^*]+\*\*$/u.test(pattern)) throw new Error("Unexpected fixture route");
      routes.unshift({ match: pattern.slice(2, -2), handler });
    },
    addInitScript(script, options) {
      initializers.push("(" + script.toString() + ")(" + JSON.stringify(options) + ");");
    },
    evaluate,
  }, { statusSnapshot });

  const server = createServer(async (request, response) => {
    const send = (status, type, body) => {
      response.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
      response.end(body);
    };
    try {
      const url = new URL(request.url, "http://127.0.0.1");
      if (url.pathname === "/__qualification_revision") {
        send(200, "text/plain", revision);
        return;
      }
      if (url.pathname === "/oauth2/sign_out" && url.searchParams.get("rd") === "/") {
        response.writeHead(302, {
          Location: "/",
          "Set-Cookie": "qualification-denied=true; Path=/; HttpOnly; SameSite=Lax",
          "Cache-Control": "no-store",
        });
        response.end();
        return;
      }
      if (url.pathname === "/oauth2/start") {
        const returnPath = url.searchParams.get("rd");
        if (returnPath !== "/" && !returnPath?.startsWith("/?")) {
          send(400, "text/plain", "Invalid return path");
          return;
        }
        const destination = new URL(returnPath, url.origin);
        response.writeHead(302, {
          Location: destination.pathname + destination.search,
          "Set-Cookie": "qualification-denied=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax",
          "Cache-Control": "no-store",
        });
        response.end();
        return;
      }
      if (url.pathname.startsWith("/api/v1/")) {
        if (request.headers.cookie?.split("; ").includes("qualification-denied=true")) {
          send(401, "application/hal+json", "{}");
          return;
        }
        const handlers = routes.filter(({ match }) => url.href.includes(match));
        const parts = [];
        let bytes = 0;
        for await (const part of request) {
          bytes += part.length;
          if (bytes > 131072) {
            send(413, "application/hal+json", "{}");
            return;
          }
          parts.push(part);
        }
        let body = null;
        if (parts.length) {
          try {
            body = JSON.parse(Buffer.concat(parts).toString("utf8"));
          } catch {
            send(400, "application/hal+json", "{}");
            return;
          }
        }
        const dispatch = index => {
          const route = handlers[index];
          if (!route) return send(404, "application/hal+json", "{}");
          return route.handler({
            request: () => ({ url: () => url.href, method: () => request.method, postDataJSON: () => body }),
            fulfill: ({ status = 200, json }) => send(status, "application/hal+json", JSON.stringify(json)),
            fallback: () => dispatch(index + 1),
          });
        };
        await dispatch(0);
        return;
      }
      const relative = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
      const filename = resolve(root, "." + relative);
      if (!filename.startsWith(root + sep)) {
        send(404, "text/plain", "Not found");
        return;
      }
      const content = await readFile(filename);
      const type = types[extname(filename)] ?? "application/octet-stream";
      // Keep the 500 ms meter interval independent of WebDriver round-trip time.
      const scripts = url.pathname + url.search === meterPath
        ? [...initializers, "(" + holdMeterClock.toString() + ")();"] : initializers;
      if (relative === "/index.html" && scripts.length) {
        const html = content.toString("utf8");
        if (!html.includes("<head>")) throw new Error("Expected the built app head");
        send(200, type, html.replace("<head>", "<head><script>" + scripts.join("\n") + "</script>"));
      } else send(200, type, content);
    } catch (error) {
      if (error.code === "ENOENT") send(404, "text/plain", "Not found");
      else {
        console.error("Fixture error:", error);
        send(500, "text/plain", "Fixture error");
      }
    }
  });
  await new Promise((ready, failed) => {
    server.once("error", failed);
    server.listen(port, "127.0.0.1", ready);
  });
  return server;
}
