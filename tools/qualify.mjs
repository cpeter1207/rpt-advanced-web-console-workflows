import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { fixture, meterSnapshot } from "./fixture.mjs";

const elementKey = "element-6066-11e4-a52e-4f735466cecf";

export function targetDetails(target, environment) {
  const firefox = {
    executable: "geckodriver",
    args: ["--host", "127.0.0.1"],
    capabilities: {
      browserName: "firefox",
      "moz:firefoxOptions": { binary: environment.RPT_CONSOLE_FIREFOX ?? "/usr/bin/firefox-esr", args: ["-headless"] },
    },
    platforms: ["linux"],
  };
  const macos = {
    executable: "/usr/bin/safaridriver",
    args: [],
    capabilities: { browserName: "safari", platformName: "macOS" },
    platforms: ["mac", "macos"],
  };
  switch (target) {
    case "firefox": return firefox;
    case "macos": return macos;
    case "ios":
      assert(environment.RPT_IOS_UDID, "Set RPT_IOS_UDID to the iPhone simulator created for this run");
      return {
        ...macos,
        capabilities: {
          browserName: "safari",
          platformName: "iOS",
          "safari:deviceType": "iPhone",
          "safari:useSimulator": true,
          "safari:deviceUDID": environment.RPT_IOS_UDID,
        },
        platforms: ["ios"],
      };
    case "android":
      assert(environment.RPT_ANDROID_SERIAL, "Set RPT_ANDROID_SERIAL to the dedicated Chrome device");
      return {
        executable: "chromedriver",
        args: [],
        capabilities: {
          browserName: "chrome",
          "goog:chromeOptions": {
            androidPackage: "com.android.chrome",
            androidDeviceSerial: environment.RPT_ANDROID_SERIAL,
          },
        },
        platforms: ["android"],
      };
    default: throw new Error("Unsupported browser qualification target");
  }
}

export function verifyBrowser(target, wanted, actual) {
  assert.equal(actual.browserName.toLowerCase(), wanted.capabilities.browserName);
  assert(wanted.platforms.includes(actual.platformName.toLowerCase()), "Unexpected browser platform");
  assert(actual.browserVersion, "Driver reported no browser version");
  if (target === "ios") {
    // Safari filters the requested session by simulator and UDID. Some
    // SafariDriver versions omit these extension capabilities in the response.
    if (actual["safari:useSimulator"] !== undefined) {
      assert.equal(actual["safari:useSimulator"], true, "Expected an iPhone simulator");
    }
    if (actual["safari:deviceUDID"] !== undefined) {
      assert.equal(actual["safari:deviceUDID"].toLowerCase(),
        wanted.capabilities["safari:deviceUDID"].toLowerCase(), "Unexpected simulator UDID");
    }
  }
}

export async function verifyFrontPanelLandmark(call) {
  const element = await call("/element", { using: "css selector", value: "footer .front-panel" });
  const path = "/element/" + encodeURIComponent(element[elementKey]);
  assert.equal(await call(path + "/computedrole"), "region", "Unexpected Front panel landmark role");
  assert.equal(await call(path + "/computedlabel"), "Front panel", "Unexpected Front panel landmark name");
}

async function until(description, check, timeout = 10000) {
  const deadline = Date.now() + timeout;
  do {
    if (await check()) return;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error("Timed out waiting for " + description);
}

async function firefoxRadioFixture(app) {
  const helper = pathToFileURL(resolve(app, "test/browser/radio-fixture.js"));
  try {
    await access(helper);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
  return import(helper);
}

async function qualify(target, app, revision) {
  assert.match(revision, /^[0-9a-f]{40}$/u, "Use the full checked-out app revision");
  const wanted = targetDetails(target, process.env);
  const port = Number(process.env.RPT_CONSOLE_FIXTURE_PORT ?? 4173);
  assert(Number.isInteger(port) && port >= 1024 && port <= 65535, "Invalid fixture port");
  const origin = new URL("http://127.0.0.1:" + port);

  const radioFixture = target === "firefox" ? await firefoxRadioFixture(app) : undefined;
  const { port: radioPort } = await import(pathToFileURL(resolve(app, "test/browser/fixture.js")));
  const diagnostics = new URL("/?view=diagnostics", origin);
  diagnostics.searchParams.set("port", radioPort);
  let peak = -20;
  const server = await fixture(app, revision, port, {
    meterPath: diagnostics.pathname + diagnostics.search,
    statusSnapshot: (selection, snapshot) => meterSnapshot(selection, snapshot, peak),
    ...(radioFixture && {
      setup: (page, options) => radioFixture.installRadio(page, { ...options, denyMicrophone: true }),
      evaluate: (script, input) => evaluate("return (" + script.toString() + ")(arguments[0]);", input),
    }),
  });
  const driver = spawn(wanted.executable, [...wanted.args, "--port", "4444"], { stdio: "inherit" });
  let driverError;
  driver.once("error", (error) => { driverError = error; });
  const base = "http://127.0.0.1:4444";
  let session;

  async function request(method, path, payload, timeout = 15000) {
    const answer = await fetch(base + path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.timeout(timeout),
    });
    const { value } = await answer.json();
    if (!answer.ok || value?.error) throw new Error("WebDriver " + path + ": " + value?.message);
    return value;
  }

  const call = (path, payload) => request(
    payload === undefined ? "GET" : "POST",
    "/session/" + encodeURIComponent(session) + path,
    payload,
  );
  const click = async (value, using = "css selector") => {
    const element = await call("/element", { using, value });
    await call("/element/" + encodeURIComponent(element[elementKey]) + "/click", {});
  };
  const buttonSelector = name => "//button[normalize-space()=" + JSON.stringify(name) + "]";
  const button = name => click(buttonSelector(name), "xpath");
  const evaluate = (script, ...args) => call("/execute/sync", { script, args });
  const pageHas = (selector, text) => evaluate(
    "return [...document.querySelectorAll(arguments[0])].some(node => node.textContent.includes(arguments[1]))",
    selector, text,
  );
  const site = "River County Radio";
  const checkTitle = (title) => until("browser title " + title, async () => await call("/title") === title);

  try {
    await until("the local WebDriver", async () => {
      if (driverError) throw driverError;
      if (driver.exitCode !== null) throw new Error("WebDriver exited before it was ready");
      try { return (await request("GET", "/status", undefined, 2000)).ready; }
      catch { return false; }
    });
    const started = await request("POST", "/session", {
      capabilities: { alwaysMatch: wanted.capabilities },
    }, 120000);
    session = started.sessionId;
    verifyBrowser(target, wanted, started.capabilities);
    const { browserName, browserVersion, platformName } = started.capabilities;
    console.log(browserName + " " + browserVersion + " on " + platformName);

    const fixtureRevision = new URL("/__qualification_revision", origin).href;
    await call("/url", { url: fixtureRevision });
    assert.equal(await evaluate("return document.body.innerText.trim()"), revision,
      "The actual browser must see the build from this job");
    await call("/url", { url: origin.href });
    await until("the Overview heading", () => pageHas("main h1", "Overview"));
    await until("the HAL site", () => pageHas("body", site));
    await checkTitle("Overview | " + site);

    await click("nav a[href*='view=diagnostics']");
    await until("the Diagnostics heading", () => pageHas("main h1", "Diagnostics"));
    await checkTitle("Diagnostics | " + site);
    assert.match(await call("/url"), /view=diagnostics/u);
    assert.equal(await evaluate("return document.activeElement.textContent.trim()"), "Diagnostics");
    await call("/back", {});
    await until("the Overview history entry", () => pageHas("main h1", "Overview"));
    await checkTitle("Overview | " + site);

    await click(".account-controls a");
    await until("completed sign-out", async () => {
      const cookies = await call("/cookie");
      return cookies.some(cookie => cookie.name === "qualification-denied" && cookie.httpOnly)
        && await pageHas(".account-controls a", "Sign in");
    });
    assert.equal(await call("/url"), origin.href);
    assert.equal(await evaluate("return document.querySelector('select').disabled"), true);
    assert.equal(await evaluate("return document.activeElement.textContent.trim()"), "Sign in");
    assert.equal(await pageHas("body", site), false);
    await checkTitle("Overview");

    const returnTo = new URL("/?view=diagnostics", origin);
    await call("/url", { url: returnTo.href });
    await until("sign-in for the requested Diagnostics view", () => pageHas(".account-controls a", "Sign in"));
    const signIn = new URL(await evaluate("return document.querySelector('.account-controls a').href"));
    assert.equal(signIn.origin, origin.origin);
    assert.equal(signIn.searchParams.get("rd"), returnTo.pathname + returnTo.search);
    await click(".account-controls a");
    await until("the restored Diagnostics view", () => pageHas("main h1", "Diagnostics"));
    await until("restored controller access", () => pageHas(".account-controls a", "Sign out"));
    await checkTitle("Diagnostics | " + site);
    assert.equal(await call("/url"), returnTo.href);
    assert.equal((await call("/cookie")).some(cookie => cookie.name === "qualification-denied"), false);
    console.log("Console build, HAL navigation, browser titles, history, sign-out and simulated sign-in return verified");

    await call("/url", { url: diagnostics.href });
    await checkTitle("Diagnostics | " + site);
    const meter = ".status-meters meter";
    const readout = ".status-meters [role=status]";
    const value = () => evaluate("return document.querySelector(arguments[0])?.getAttribute('aria-valuetext')", meter);
    const announcement = () => evaluate("return document.querySelector(arguments[0]).textContent", readout);
    await until("the selected port's meter", async () => await value() === "-20");
    assert.deepEqual(await evaluate(`
      const panel = [...document.querySelectorAll("footer section[aria-labelledby]")].find(section => {
        const heading = section.querySelector("h2[id]");
        return heading?.id === section.getAttribute("aria-labelledby") && heading.textContent.trim() === "Front panel";
      });
      const tables = [...(panel?.querySelectorAll("table") ?? [])].map(table => [
        table.caption?.textContent.trim(),
        [...table.querySelectorAll("thead th[scope=col]")].map(header => header.textContent.trim()),
        [...table.querySelectorAll("tbody tr")].map(row => row.querySelector("th[scope=row]")?.textContent.trim()),
      ]);
      const radioLink = [...document.querySelectorAll("nav a")].some(link =>
        link.textContent.trim() === "Radio" || new URL(link.href).searchParams.get("view") === "radio");
      return { tables, radioLink, inMain: Boolean(document.querySelector("main .front-panel")) };
    `), {
      tables: [
        ["Receive meters", ["Meter", "RMS", "Peak", "Clipping"], ["Local receive output", "Link output"]],
        ["Receive indicators", ["Indicator", "State"], ["COS", "CTCSS", "DCS", "VAD"]],
        ["Transmit meters", ["Meter", "RMS", "Peak", "Clipping"], ["Voice and telemetry output"]],
        ["Transmit indicators", ["Indicator", "State"], ["PTT", "CTCSS"]],
      ],
      radioLink: false,
      inMain: false,
    }, "Expected the selected port's native Front panel tables and updated navigation");
    if (target === "ios" || target === "macos") {
      await verifyFrontPanelLandmark(call);
      console.log("Safari reported the Front panel as a named region");
    }
    console.log("Selected-port Front panel landmark, scoped table headers and navigation verified");
    if (target === "android" && process.env.RPT_ANDROID_NATIVE_AX === "1") {
      await evaluate(`return document.querySelector(".status-meters button[aria-pressed]")
        .scrollIntoView({ block: "center" });`);
      const probe = fileURLToPath(new URL("./check-android-native-ax.py", import.meta.url));
      const { stdout } = await promisify(execFile)(
        "python3", [probe, "--serial", process.env.RPT_ANDROID_SERIAL], { timeout: 32000 },
      );
      process.stdout.write(stdout);
    }
    await button("Freeze meters");
    assert.equal(await evaluate("return document.querySelector('.status-meters button[aria-pressed]').getAttribute('aria-pressed')"), "true");

    peak = -10;
    await button("Refresh status");
    await until("the new diagnostics snapshot", () => pageHas(".status-feed p", "Status snapshot refreshed."));
    assert.equal(await value(), "-20");
    assert.equal(await announcement(), "");
    await button("Read current levels");
    await until("the deliberate frozen readout", () => pageHas(readout, "-20"));
    const captured = await announcement();
    await button("Freeze meters");
    await until("the refreshed unfrozen meter", async () => await value() === "-10");
    assert.equal(await announcement(), captured);
    console.log("Diagnostics meter freeze, deliberate readout and fresh values after unfreeze verified");

    if (radioFixture) {
      const radioState = () => evaluate("return window.radioFixture.state()");
      const radio = "footer section[aria-labelledby]:has(> audio)";
      const radioStatus = radio + " > dl dd";
      const audioPlaying = () => evaluate("return document.querySelector(arguments[0])?.paused === false", radio + " > audio");
      const selectedPort = new URL("/?port=" + radioFixture.port, origin);
      await call("/url", { url: selectedPort.href });
      await checkTitle("Overview | " + site);
      await until("Connect to transmit", () => pageHas("button", "Connect to transmit"));
      await button("Connect to transmit");
      await until("transceive audio connected", () => pageHas(radio + " > p", "Audio connected"));
      await until("microphone permission denied", () => pageHas(radioStatus, "Permission denied"));
      await until("playback or blocked playback control", async () =>
        await audioPlaying() || await pageHas("button", "Play audio"));
      if (!await audioPlaying()) await button("Play audio");
      await until("audio playback", audioPlaying);
      await until("an incoming RTP source", () => evaluate("return Number.isInteger(window.radioFixture.receiveObservation()?.source)"));
      const denied = await radioState();
      assert.equal(denied.offeredDirection, "transceive");
      assert.equal(denied.microphoneRequests, 1);
      assert.deepEqual(denied.requests, []);

      const retry = await call("/element", { using: "xpath", value: buttonSelector("Enable microphone") });
      await call("/element/" + encodeURIComponent(retry[elementKey]) + "/value", { text: "\uE007" });
      await until("microphone ready with keyboard focus on Push to Talk", async () =>
        await pageHas(radioStatus, "Ready") && await evaluate(
          "return document.activeElement.matches('button') && document.activeElement.textContent.trim() === 'Push to Talk' && document.activeElement.getAttribute('aria-disabled') === 'false'",
        ));
      const ready = await radioState();
      assert.equal(ready.microphoneRequests, 2);
      assert.equal(ready.microphoneEnabled, false);
      assert.deepEqual(ready.requests, []);
      assert.deepEqual(ready.leases, []);
      console.log("Firefox microphone retry focused Push to Talk without starting a talk request");
      const talkKey = type => call("/actions", {
        actions: [{ type: "key", id: "console-ptt", actions: [{ type, value: "\uE007" }] }],
      });
      await talkKey("keyDown");
      await until("an observed talk request", async () => (await radioState()).requests.length === 1);
      await evaluate("window.radioFixture.grants()");
      await until("a microphone RTP source at the far peer", () => evaluate(
        "return Number.isInteger(window.radioFixture.observation()?.source)",
      ));
      const timestamp = await evaluate("return window.radioFixture.observation()?.rtpTimestamp ?? null");
      console.log("Firefox microphone RTP timestamp exposed: " + Number.isInteger(timestamp));
      assert(Number.isInteger(timestamp), "The local peer fixture needs a receiver RTP timestamp to report an actual observation");
      await evaluate("window.radioFixture.observe()");
      await until("a current transmit lease", async () => (await radioState()).leases.length >= 2);
      await talkKey("keyUp");
      await until("release of the current grant", async () => (await radioState()).releases.length === 1);
      const state = await radioState();
      assert.equal(state.releases[0].grant, "1");
      assert.equal(state.microphoneEnabled, false);
      await button("Disconnect");
      await until("transceive disconnected", () => pageHas(radio + " > p", "Disconnected"));
      console.log("Firefox transceive audio, timed talk lease, release and session close verified");
    } else if (target === "firefox") {
      console.log("This app revision does not provide the Firefox radio fixture.");
    }
  } finally {
    try {
      if (session) await request("DELETE", "/session/" + encodeURIComponent(session));
    } finally {
      // Terminate only this invocation's test processes.
      driver.kill();
      server.close();
      server.closeAllConnections();
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await qualify(...process.argv.slice(2));
}
