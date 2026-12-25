// Runs the userscript on real GitHub pages in headless Firefox (WebDriver BiDi).
// Shared as is by the three GitHub userscript repositories. Needs Node 22+.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SCRIPT = readdirSync(ROOT).find((name) => name.endsWith(".user.js"));
const SOURCE = readFileSync(join(ROOT, SCRIPT), "utf8");

// What GitHub allows images to load from on signed-in pages.
const SIGNED_IN_CSP =
  "img-src 'self' https://*.githubusercontent.com blob: data: https://github.githubassets.com";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Elements the checks look at, as [top, bottom] page positions or null if hidden.
const PAGE_STATE = `(() => {
  const q = (s) => document.querySelector(s);
  const at = (e) => {
    if (!e || !e.getClientRects().length) return null;
    const r = e.getBoundingClientRect();
    return [Math.round(r.top + scrollY), Math.round(r.bottom + scrollY)];
  };
  const nav = q('nav[aria-label="Repository files"]');
  const tabs = nav ? [...nav.querySelectorAll("li a")] : [];
  const card = nav && nav.parentElement.parentElement;
  return {
    url: location.pathname + location.search + location.hash,
    loaded: document.readyState === "complete" && !!window.__store,
    signedOutApp: !!q("react-app"),
    tabs: tabs.map((a) => a.textContent.trim()),
    current: tabs.filter((a) => a.hasAttribute("aria-current")).map((a) => a.textContent.trim()),
    nav: at(nav),
    document: at(card && [...card.children].find((c) => !c.contains(nav))),
    commit: at(q('[data-testid="latest-commit"]')),
    files: at(q('table[aria-labelledby~="folders-and-files"]')),
    readmeMarks: document.querySelectorAll("[data-gh-readme-layout]").length,
    filesMarks: document.querySelectorAll("[data-gh-files-tab]").length,
    settings: Object.keys(window.__store || {}),
    cards: [...document.querySelectorAll("[data-ghrc-card]")].map((c) => {
      const image = c.querySelector(".ghrc-preview");
      return {
        shown: !!c.getClientRects().length,
        image: !image.hidden && image.naturalWidth > 0,
        link: c.querySelector("a").href,
        isPrivate: !c.querySelector(".ghrc-private").hidden,
      };
    }),
    errors: window.__errors,
  };
})()`;

// Runs at document-idle like a script manager, with stand-ins for GM_*.
function preload(settings) {
  return `() => {
    window.__errors = [];
    addEventListener("error", (e) => __errors.push(String(e.message)));
    const run = () => {
      if (location.hostname !== "github.com" || window !== top) return;
      const store = (window.__store = ${JSON.stringify(settings)});
      const menu = (window.__menu = {});
      const GM_getValue = (key, fallback) => (key in store ? store[key] : fallback);
      const GM_setValue = (key, value) => { store[key] = value; };
      const GM_deleteValue = (key) => { delete store[key]; };
      const GM_listValues = () => Object.keys(store);
      const GM_registerMenuCommand = (label, action) => { menu[label] = action; };
      const GM_xmlhttpRequest = (o) => {
        fetch("/__gm?u=" + encodeURIComponent(o.url))
          .then(async (r) => o.onload({
            status: r.status,
            response: o.responseType === "blob" ? await r.blob() : await r.text(),
          }))
          .catch(() => o.onerror());
      };
      ${SOURCE}
    };
    if (document.readyState === "complete") run();
    else addEventListener("load", () => setTimeout(run, 0));
  }`;
}

async function connect(port) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
    const open = await new Promise((resolve) => {
      socket.onopen = () => resolve(true);
      socket.onerror = () => resolve(false);
    });
    if (open) return socket;
    await sleep(500);
  }
  throw new Error("Firefox did not start. Set FIREFOX to its path.");
}

async function openBrowser(name, port, settings) {
  const profile = mkdtempSync(join(tmpdir(), "userscript-test-"));
  const firefox = spawn(
    process.env.FIREFOX || "firefox",
    ["--headless", "--no-remote", "--profile", profile, `--remote-debugging-port=${port}`],
    { stdio: "ignore" },
  );
  const failedToStart = new Promise((_, reject) => firefox.on("error", reject));
  const socket = await Promise.race([connect(port), failedToStart]);
  const pending = new Map();
  let nextId = 0;

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      pending.set(++nextId, { resolve, reject });
      socket.send(JSON.stringify({ id: nextId, method, params }));
    });

  const page = { name, failures: 0, requests: [], respond: null };
  const signedIn = new Map();

  const reply = (request, status, type, body, headers = []) =>
    send("network.provideResponse", {
      request,
      statusCode: status,
      reasonPhrase: "Test",
      headers: [["content-type", type], ...headers].map(([key, value]) => ({
        name: key,
        value: { type: "string", value },
      })),
      body: { type: "base64", value: Buffer.from(body).toString("base64") },
    });

  async function intercept({ request, url }) {
    const { pathname, searchParams } = new URL(url);

    if (pathname === "/__gm") {
      const target = searchParams.get("u");
      page.requests.push(target);
      const status = page.respond?.(target);
      if (status) return reply(request, status, "text/plain", "");
      const response = await fetch(target);
      const body = Buffer.from(await response.arrayBuffer());
      return reply(request, response.status, response.headers.get("content-type"), body);
    }

    if (signedIn.has(pathname)) {
      return reply(request, 200, "text/html; charset=utf-8", signedIn.get(pathname), [
        ["content-security-policy", SIGNED_IN_CSP],
      ]);
    }

    return send("network.continueRequest", { request });
  }

  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.type === "error") reject(new Error(message.message));
      else resolve(message.result);
    } else if (message.method === "network.beforeRequestSent" && message.params.isBlocked) {
      const request = { ...message.params.request };
      intercept(request).catch(() => {
        send("network.failRequest", { request: request.request }).catch(() => {});
      });
    }
  };

  await send("session.new", { capabilities: {} });
  // Firefox's start page is privileged and cannot be automated, so use a new tab.
  const { context } = await send("browsingContext.create", { type: "tab" });
  await send("session.subscribe", { events: ["network.beforeRequestSent"] });
  await send("network.addIntercept", {
    phases: ["beforeRequestSent"],
    urlPatterns: [{ type: "pattern", protocol: "https", hostname: "github.com" }],
  });

  page.eval = async (expression) => {
    const result = await send("script.evaluate", {
      expression: `(async () => JSON.stringify((await (${expression})) ?? null))()`,
      target: { context },
      awaitPromise: true,
    });
    if (result.type === "exception") throw new Error(result.exceptionDetails.text);
    return JSON.parse(result.result.value);
  };
  page.size = (width, height = 1000) =>
    send("browsingContext.setViewport", { context, viewport: { width, height } });
  page.open = (path) =>
    send("browsingContext.navigate", { context, url: `https://github.com/${path}`, wait: "complete" });

  page.check = async (label, isRight, timeout = 20000) => {
    const start = Date.now();
    let state = null;
    let passed = false;
    do {
      await sleep(250);
      state = await page.eval(PAGE_STATE).catch(() => null);
      passed = Boolean(state && isRight(state));
    } while (!passed && Date.now() - start < timeout);
    if (!passed) page.failures++;
    console.log(`${passed ? "PASS" : "FAIL"} [${name}] ${label}${passed ? "" : `\n     ${JSON.stringify(state)}`}`);
    return state;
  };
  // For "nothing changed" checks: wait for the page, then give the script time.
  page.checkSettled = async (label, isRight) => {
    await page.check(`${label} (loaded)`, (s) => s.loaded);
    await sleep(1500);
    return page.check(label, isRight, 0);
  };

  const clickFirst = (expression) =>
    page.eval(`(() => { const e = ${expression}; if (!e) throw new Error("Nothing to click"); e.click(); return true; })()`);
  page.clickTab = (index) =>
    clickFirst(`document.querySelectorAll('nav[aria-label="Repository files"] li a')[${index}]`);
  page.clickLink = (selector, text = "") =>
    clickFirst(`[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getClientRects().length && e.textContent.trim().startsWith(${JSON.stringify(text)}))`);
  page.menu = (label) => page.eval(`(window.__menu[${JSON.stringify(label)}](), true)`);
  page.back = () => page.eval("(history.back(), true)");

  // Signed-in pages cannot be opened in a test, so copy the live page and apply
  // the known differences: no react-app, no old container, no metadata, own CSP.
  page.openSignedInCopy = async (path) => {
    if (!signedIn.has(`/${path}`)) {
      await page.open(`${path}?signed-in-copy`);
      const ready = `document.readyState === "complete" && !!document.querySelector('[data-testid="latest-commit"]') && !!document.querySelector('nav[aria-label="Repository files"]')`;
      for (let i = 0; i < 80 && !(await page.eval(ready).catch(() => false)); i++) await sleep(250);
      const html = await page.eval(`(async () => {
        document.querySelectorAll("#gh-files-tab-item, [data-ghrc-card], script").forEach((e) => e.remove());
        const attributes = ["data-gh-readme-layout", "data-gh-files-tab", "data-gh-files-view"];
        const copy = document.documentElement.cloneNode(true);
        for (const a of attributes) copy.querySelectorAll("[" + a + "]").forEach((e) => e.removeAttribute(a));
        return copy.outerHTML;
      })()`);
      signedIn.set(
        `/${path}`,
        "<!DOCTYPE html>" +
          html
            .replace(/<script\b[\s\S]*?<\/script>/g, "")
            .replace(/<(\/?)react-app/g, "<$1div")
            .replace(/ app-name="[^"]*"/g, "")
            .replace('id="repo-content-pjax-container"', "")
            .replace(/<meta[^>]*(og:|twitter:|octolytics)[^>]*>/g, ""),
      );
    }
    await page.open(path);
  };

  await page.size(1500);
  await send("script.addPreloadScript", { functionDeclaration: preload(settings) });

  page.close = async () => {
    await Promise.race([send("browser.close").catch(() => {}), sleep(3000)]);
    firefox.kill();
    await sleep(500);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  };
  return page;
}

// Each group gets its own browser, so groups run side by side.
export async function runTests(groups, settings = {}) {
  const only = process.argv[2];
  const names = Object.keys(groups).filter((name) => !only || name === only);
  if (!names.length) throw new Error(`Unknown group. Use one of: ${Object.keys(groups).join(", ")}`);
  const base = 20000 + Math.floor(Math.random() * 20000);

  const failures = await Promise.all(
    names.map(async (name, index) => {
      const page = await openBrowser(name, base + index, settings);
      try {
        await groups[name](page);
      } catch (error) {
        page.failures++;
        console.log(`FAIL [${name}] ${error.message}`);
      } finally {
        await page.close();
      }
      return page.failures;
    }),
  );

  const total = failures.reduce((sum, count) => sum + count, 0);
  console.log(total ? `${total} failed` : "All passed");
  process.exit(total ? 1 : 0);
}
