import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { fixture, meterSnapshot } from "./fixture.mjs";
import { targetDetails, verifyBrowser, verifyFrontPanelLandmark } from "./qualify.mjs";

test("accept the requested iPhone simulator and refuse other browsers or devices", () => {
  const udid = "07351343-84BE-4100-8250-C9F307BC25A5";
  const ios = targetDetails("ios", { RPT_IOS_UDID: udid });
  const safari = { browserName: "Safari", browserVersion: "26", platformName: "iOS" };
  assert.equal(ios.capabilities["safari:useSimulator"], true);
  assert.equal(ios.capabilities["safari:deviceUDID"], udid);
  assert.doesNotThrow(() => verifyBrowser("ios", ios, safari));
  assert.doesNotThrow(() => verifyBrowser("ios", ios, {
    ...safari, "safari:useSimulator": true, "safari:deviceUDID": udid.toLowerCase(),
  }));
  assert.throws(() => verifyBrowser("ios", ios, { ...safari, "safari:useSimulator": false }), /iPhone simulator/u);
  assert.throws(() => verifyBrowser("ios", ios, { ...safari, "safari:deviceUDID": "other" }), /simulator UDID/u);
  assert.throws(() => verifyBrowser("ios", ios, { ...safari, platformName: "macOS" }), /browser platform/u);
});

test("Apple qualification reads the Front panel landmark role and name from the driver", async () => {
  const replies = { computedrole: "region", computedlabel: "Front panel" };
  const call = async (path, payload) => {
    if (path === "/element") {
      assert.deepEqual(payload, { using: "css selector", value: "footer .front-panel" });
      return { "element-6066-11e4-a52e-4f735466cecf": "panel" };
    }
    assert.equal(payload, undefined);
    const match = /^\/element\/panel\/(computedrole|computedlabel)$/u.exec(path);
    assert.ok(match, path);
    return replies[match[1]];
  };
  await verifyFrontPanelLandmark(call);
  replies.computedrole = "group";
  await assert.rejects(verifyFrontPanelLandmark(call), /landmark role/u);
  replies.computedrole = "region";
  replies.computedlabel = "";
  await assert.rejects(verifyFrontPanelLandmark(call), /landmark name/u);
});

test("accept Chrome only on Android for Android qualification", () => {
  const android = targetDetails("android", { RPT_ANDROID_SERIAL: "device" });
  assert.equal(android.capabilities["goog:chromeOptions"].androidPackage, "com.android.chrome");
  assert.throws(() => verifyBrowser("android", android, {
    browserName: "chrome",
    browserVersion: "159",
    platformName: "linux",
  }), /browser platform/u);
});

test("Android native checks require both actionable meter controls inside Chrome web content", () => {
  const path = fileURLToPath(new URL("./check-android-native-ax.py", import.meta.url));
  const chrome = "com.android.chrome";
  const controls = '<node package="' + chrome + '" text="Freeze meters" enabled="true" clickable="true" bounds="[0,0][10,20]"/>' +
    '<node package="' + chrome + '" content-desc="Read current levels" enabled="true" clickable="true" bounds="[20,0][40,20]"/>';
  const snapshot = children => '<hierarchy><node package="' + chrome + '" class="android.webkit.WebView">' +
    children + "</node></hierarchy>";
  const run = input => spawnSync("python3", ["-B", "-c",
    "import runpy, sys; runpy.run_path(sys.argv[1])['check'](sys.stdin.buffer.read())", path,
  ], { input, encoding: "utf8", timeout: 5000 });
  const accepted = run(snapshot(controls));
  assert.equal(accepted.status, 0, accepted.stderr);
  for (const rejected of [
    snapshot(controls.replace('clickable="true"', 'clickable="false"')),
    snapshot(controls.replace('bounds="[0,0][10,20]"', 'bounds="[0,0][0,0]"')),
    snapshot(controls).replace("android.webkit.WebView", "android.widget.FrameLayout"),
    snapshot(controls.replace("Read current levels", "Levels")),
  ]) {
    const result = run(rejected);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /ValueError: (?:Missing actionable|Chrome's native web-content subtree was absent)/u);
  }
});

async function writeFixtureApp(t, html) {
  const app = await mkdtemp(join(tmpdir(), "console-browser-fixture-"));
  t.after(() => rm(app, { force: true, recursive: true }));
  await mkdir(join(app, "test", "browser"), { recursive: true });
  await mkdir(join(app, "dist"));
  await writeFile(join(app, "package.json"), '{"type":"module"}');
  await writeFile(join(app, "dist", "index.html"), html);
  await writeFile(join(app, "test", "browser", "fixture.js"), `
    export async function installFixture(page, { statusSnapshot } = {}) {
      await page.route("**/api/v1/**", (route) => route.fulfill({ json: { fixture: true } }));
      await page.route("**/api/v1/status/snapshot/**", route => {
        const ports = new URL(route.request().url()).searchParams.getAll("port");
        const snapshot = { monotonic_ms: "100", status: {
          ports: Object.fromEntries(ports.map(port => [port, { identity: { id: port } }])),
        } };
        return route.fulfill({ json: statusSnapshot ? statusSnapshot({ ports }, snapshot) : snapshot });
      });
    }
  `);
  return app;
}

test("private fixture serves the checked build and restores a local view after simulated sign-in", async (t) => {
  const app = await writeFixtureApp(t, '<main>Expected build</main>');
  const server = await fixture(app, "qualified-commit", 0);
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  assert.equal(await (await fetch(origin)).text(), "<main>Expected build</main>");
  assert.equal(await (await fetch(origin + "/__qualification_revision")).text(), "qualified-commit");
  assert.deepEqual(await (await fetch(origin + "/api/v1/")).json(), { fixture: true });
  const logout = await fetch(origin + "/oauth2/sign_out?rd=/", { redirect: "manual" });
  assert.equal(logout.status, 302);
  assert.equal(logout.headers.get("location"), "/");
  const cookie = logout.headers.get("set-cookie");
  assert.match(cookie, /^qualification-denied=true; Path=\/; HttpOnly;/u);
  const denied = await fetch(origin + "/api/v1/", { headers: { Cookie: cookie.split(";")[0] } });
  assert.equal(denied.status, 401);

  const start = new URL("/oauth2/start", origin);
  const returnPath = "/?view=diagnostics";
  start.searchParams.set("rd", returnPath);
  const login = await fetch(start, { redirect: "manual", headers: { Cookie: cookie.split(";")[0] } });
  assert.equal(login.status, 302);
  assert.equal(login.headers.get("location"), returnPath);
  assert.equal(login.headers.get("cache-control"), "no-store");
  assert.match(login.headers.get("set-cookie"), /^qualification-denied=; Max-Age=0; Path=\/; HttpOnly; SameSite=Lax$/u);

  for (const foreign of ["https://elsewhere.test/", "//elsewhere.test/"]) {
    start.searchParams.set("rd", foreign);
    const blocked = await fetch(start, { redirect: "manual" });
    assert.equal(blocked.status, 400);
    assert.equal(blocked.headers.has("location"), false);
    assert.equal(blocked.headers.has("set-cookie"), false);
  }
  assert.equal((await fetch(origin + "/%2e%2e%2fpackage.json")).status, 404);
});

test("the shared HAL fixture serves current-generation meter values across snapshot refresh", async (t) => {
  const app = await writeFixtureApp(t, "<head></head><main>Diagnostics</main>");
  let peak = -20;
  const meterPath = "/?view=diagnostics&port=fixture-port";
  const server = await fixture(app, "qualified-commit", 0, {
    meterPath, statusSnapshot: (selection, snapshot) => meterSnapshot(selection, snapshot, peak),
  });
  t.after(() => server.close());

  const origin = "http://127.0.0.1:" + server.address().port;
  for (const path of ["/", "/?view=diagnostics", "/?view=radio&port=fixture-port", "/?view=diagnostics&port=other"]) {
    assert.doesNotMatch(await (await fetch(origin + path)).text(), /performance\.now/u);
  }
  const meterDocument = await (await fetch(origin + meterPath)).text();
  const script = /<head><script>([\s\S]+)<\/script>/u.exec(meterDocument)?.[1];
  assert.ok(script);
  let now = 10;
  const clock = { performance: { now: () => now }, setTimeout };
  runInNewContext(script, clock);
  now += 600;
  assert.equal(clock.performance.now(), 10);
  assert.equal(clock.setTimeout, setTimeout);

  const endpoint = origin + "/api/v1/status/snapshot/?port=fixture-port";
  async function readMeter() {
    const response = await fetch(endpoint);
    assert.equal(response.status, 200);
    const { status, monotonic_ms } = await response.json();
    const port = status.ports["fixture-port"];
    const graph = port.graphs.local_rx;
    const reading = port.meters["local_rx:provider_output:mono"];
    assert.equal(graph.stages[0].state, "active");
    assert.equal(reading.graph_generation, graph.graph_generation);
    assert.equal(reading.monotonic_ms, monotonic_ms);
    assert.equal(reading.quality, "valid");
    assert.equal(reading.freshness_ms, 500);
    return reading.peak_dbfs;
  }
  assert.equal(await readMeter(), -20);
  peak = -10;
  assert.equal(await readMeter(), -10);
});

test("radio fixture injects browser setup and relays JSON before the shared HAL fallback", async (t) => {
  const app = await writeFixtureApp(t, '<head><script type="module" src="app.js"></script></head>');
  const server = await fixture(app, "radio-revision", 0, {
    async setup(page) {
      await page.route("**/api/v1/**", route => route.fulfill({ json: { fallback: true } }));
      await page.addInitScript(options => { globalThis.testRadio = options; }, { denied: true });
      await page.route("**/api/v1/webrtc/**", async (route) => {
        const request = route.request();
        if (request.method() !== "POST") return route.fallback();
        const offer = await page.evaluate(input => input, request.postDataJSON());
        return route.fulfill({ status: 201, json: { offer } });
      });
    },
    evaluate: (script, input) => script(input),
  });
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const html = await (await fetch(origin)).text();
  assert.match(html, /<head><script>.*"denied":true.*<\/script><script type="module"/u);
  const route = origin + "/api/v1/webrtc/session/";
  assert.deepEqual(await (await fetch(route)).json(), { fallback: true });
  const offer = { direction: "transceive", offer: "v=0\r\n" };
  const created = await fetch(route, { method: "POST", body: JSON.stringify(offer) });
  assert.equal(created.status, 201);
  assert.deepEqual(await created.json(), { offer });
  const invalid = await fetch(route, { method: "POST", body: "malformed" });
  assert.equal(invalid.status, 400);
});
