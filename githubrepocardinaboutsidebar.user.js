// ==UserScript==
// @name         GitHub Social Preview Card in About Sidebar
// @namespace    https://github.com/Master3307/GitHubRepoCardInAboutSidebar
// @version      3.1.0
// @author       MrKoby07
// @description  Adds a repository social-preview image card below the desktop and mobile About headings on GitHub repository home pages
// @license      MIT
// @match        https://github.com/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @connect      github.com
// @connect      opengraph.githubassets.com
// @connect      repository-images.githubusercontent.com
// @homepageURL  https://github.com/Master3307/GitHubRepoCardInAboutSidebar
// @supportURL   https://github.com/Master3307/GitHubRepoCardInAboutSidebar/issues
// @icon         https://github.com/favicon.ico
// @updateURL    https://github.com/Master3307/GitHubRepoCardInAboutSidebar/raw/refs/heads/master/githubrepocardinaboutsidebar.user.js
// @downloadURL  https://github.com/Master3307/GitHubRepoCardInAboutSidebar/raw/refs/heads/master/githubrepocardinaboutsidebar.user.js
// ==/UserScript==

(() => {
  "use strict";

  const VERSION = "3.1.0";
  const LOG = "[GitHub Repo Card]";

  const FOOTER_VISIBLE_KEY = "github_repo_card_footer_visible";

  const CARD_ID = "master3307-github-repo-card";
  const CARD_SELECTOR = `[data-ghrc-card="${CARD_ID}"]`;
  const STYLE_ID = `${CARD_ID}-style`;

  // GitHub's image server fails now and then, so a failed preview is retried.
  const RETRY_DELAYS_MS = [5000, 30000, 120000];

  // Repository key -> promise of its preview, shared by both About headings.
  const previews = new Map();
  const memorySettings = new Map();

  let scheduledTimer = null;

  document.documentElement.setAttribute("data-ghrc-started", VERSION);
  console.info(`${LOG} Started v${VERSION}`);

  function getValue(key, fallback) {
    try {
      if (typeof GM_getValue === "function") {
        return GM_getValue(key, fallback);
      }
    } catch (error) {
      console.warn(`${LOG} Failed to read setting`, key, error);
    }

    return memorySettings.has(key) ? memorySettings.get(key) : fallback;
  }

  function setValue(key, value) {
    memorySettings.set(key, value);

    try {
      if (typeof GM_setValue === "function") {
        GM_setValue(key, value);
      }
    } catch (error) {
      console.warn(`${LOG} Failed to save setting`, key, error);
    }
  }

  function registerMenu(label, callback) {
    try {
      if (typeof GM_registerMenuCommand === "function") {
        GM_registerMenuCommand(label, callback);
      }
    } catch (error) {
      console.warn(`${LOG} Failed to register menu`, label, error);
    }
  }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;

    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      ${CARD_SELECTOR} {
        display: block;
        box-sizing: border-box;
        width: 100%;
        min-width: 0;
        margin: 8px 0 16px;
        overflow: hidden;
        border: 1px solid var(--borderColor-default, #30363d);
        border-radius: 13px;
        background: var(--bgColor-muted, #161b22);
        color: var(--fgColor-default, #f0f6fc);
        transition: border-color 120ms ease, background-color 120ms ease;
      }

      ${CARD_SELECTOR}:hover {
        border-color: var(--borderColor-accent-emphasis, #1f6feb);
        background: var(--bgColor-neutral-muted, #21262d);
      }

      ${CARD_SELECTOR} .ghrc-preview-link {
        display: block;
        color: inherit;
        text-decoration: none;
      }

      ${CARD_SELECTOR} .ghrc-preview-link:hover .ghrc-preview {
        filter: brightness(0.92);
      }

      ${CARD_SELECTOR} .ghrc-preview {
        display: block;
        width: 100%;
        aspect-ratio: 2 / 1;
        background: var(--bgColor-inset, #010409);
        object-fit: cover;
        transition: filter 120ms ease;
      }

      ${CARD_SELECTOR} .ghrc-footer {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
        padding: 9px 10px;
        border-top: 1px solid var(--borderColor-default, #30363d);
      }

      ${CARD_SELECTOR} [hidden] {
        display: none !important;
      }

      ${CARD_SELECTOR} .ghrc-name {
        min-width: 0;
        overflow: hidden;
        color: var(--fgColor-default, #f0f6fc);
        font-size: 12px;
        font-weight: 600;
        line-height: 18px;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      ${CARD_SELECTOR} .ghrc-name:hover {
        color: var(--fgColor-accent, #58a6ff);
        text-decoration: none;
      }

      ${CARD_SELECTOR} .ghrc-private {
        flex: 0 0 auto;
        padding: 1px 5px;
        border: 1px solid var(--borderColor-default, #30363d);
        border-radius: 999px;
        color: var(--fgColor-muted, #8b949e);
        font-size: 10px;
        line-height: 14px;
      }

      ${CARD_SELECTOR} .ghrc-image-error {
        display: block;
        padding: 12px;
        color: var(--fgColor-muted, #8b949e);
        font-size: 12px;
        line-height: 1.5;
      }
    `;

    (document.head || document.documentElement).append(style);
  }

  function getCurrentRepository() {
    if (location.hostname !== "github.com") return null;

    const parts = location.pathname.split("/").filter(Boolean);
    if (parts.length !== 2) return null;

    const fullName = parts.join("/");

    return {
      fullName,
      key: fullName.toLowerCase(),
      url: `https://github.com/${fullName}`,
    };
  }

  function findAboutHeadings() {
    const root =
      // The only container that signed-in and signed-out pages share.
      document.querySelector("#repos-split-pane-content") ||
      document.querySelector('react-app[app-name="code-view"]') ||
      document.querySelector("#repo-content-pjax-container");

    if (!root) return [];

    return [...root.querySelectorAll("h2")].filter((heading) => {
      return (
        heading.textContent.trim().replace(/\s+/g, " ") === "About" &&
        !heading.closest("article, .markdown-body") &&
        !heading.closest(CARD_SELECTOR)
      );
    });
  }

  function getFallbackUrl(fullName) {
    const path = fullName
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/");

    return `https://opengraph.githubassets.com/1/${path}`;
  }

  function request(url, responseType) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: "GET",
        url,
        responseType,
        anonymous: true,
        timeout: 15000,
        onload(response) {
          if (response.status === 200) {
            resolve(response.response);
            return;
          }

          const error = new Error(`HTTP ${response.status} from ${url}`);
          error.status = response.status;
          reject(error);
        },
        onerror: () => reject(new Error(`Could not reach ${url}`)),
        ontimeout: () => reject(new Error(`Timed out: ${url}`)),
      });
    });
  }

  function toDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  // Signed-in pages have no preview metadata and their CSP blocks GitHub's
  // preview server, so read the public page and embed the image as data.
  async function loadPreview(current) {
    const fallback = getFallbackUrl(current.fullName);
    let imageUrl = fallback;
    let isPrivate = false;

    try {
      const html = await request(current.url, "text");
      const match = /<meta property="og:image" content="(https:[^"]+)"/.exec(
        html,
      );

      if (match) imageUrl = match[1].replaceAll("&amp;", "&");
    } catch (error) {
      // A repository you can open but the public cannot is private.
      isPrivate = error.status === 404;
      console.warn(`${LOG} Public page unavailable`, error.message);
    }

    let blob;

    try {
      blob = await request(imageUrl, "blob");
    } catch (error) {
      if (imageUrl === fallback) throw error;

      imageUrl = fallback;
      blob = await request(fallback, "blob");
    }

    return { imageUrl, isPrivate, dataUrl: await toDataUrl(blob) };
  }

  function getPreview(current) {
    if (!previews.has(current.key)) {
      const preview = loadPreview(current);

      previews.set(current.key, preview);
      preview.catch(() => previews.delete(current.key));
    }

    return previews.get(current.key);
  }

  function updatePreferences(card) {
    card.querySelector(".ghrc-footer").hidden = !getValue(
      FOOTER_VISIBLE_KEY,
      true,
    );
  }

  async function showPreview(card, current, attempt = 0) {
    const image = card.querySelector(".ghrc-preview");
    const imageError = card.querySelector(".ghrc-image-error");

    try {
      const preview = await getPreview(current);

      card.querySelector(".ghrc-preview-link").href = preview.imageUrl;
      card.querySelector(".ghrc-private").hidden = !preview.isPrivate;
      image.src = preview.dataUrl;
      image.hidden = false;
      imageError.hidden = true;
    } catch (error) {
      image.hidden = true;
      imageError.hidden = false;
      console.warn(`${LOG} Preview image failed`, error.message);

      if (attempt < RETRY_DELAYS_MS.length) {
        window.setTimeout(() => {
          if (card.isConnected) showPreview(card, current, attempt + 1);
        }, RETRY_DELAYS_MS[attempt]);
      }
    }
  }

  function makeCard(current) {
    const card = document.createElement("div");
    card.setAttribute("data-ghrc-card", CARD_ID);
    card.dataset.repoKey = current.key;

    const previewLink = document.createElement("a");
    previewLink.className = "ghrc-preview-link";
    previewLink.href = getFallbackUrl(current.fullName);
    previewLink.target = "_blank";
    previewLink.rel = "noopener noreferrer";
    previewLink.title = "Open social-preview image";

    const image = document.createElement("img");
    image.className = "ghrc-preview";
    image.alt = `${current.fullName} social preview`;
    image.decoding = "async";

    const imageError = document.createElement("span");
    imageError.className = "ghrc-image-error";
    imageError.textContent =
      "Social-preview image could not be loaded. Click to open it.";
    imageError.hidden = true;

    previewLink.append(image, imageError);

    const footer = document.createElement("div");
    footer.className = "ghrc-footer";

    const repoLink = document.createElement("a");
    repoLink.className = "ghrc-name";
    repoLink.href = current.url;
    repoLink.target = "_blank";
    repoLink.rel = "noopener noreferrer";
    repoLink.textContent = current.fullName;
    repoLink.title = `Open ${current.fullName}`;

    const privateBadge = document.createElement("span");
    privateBadge.className = "ghrc-private";
    privateBadge.textContent = "Private";
    privateBadge.hidden = true;

    footer.append(repoLink, privateBadge);
    card.append(previewLink, footer);

    return card;
  }

  function removeCards() {
    document.querySelectorAll(CARD_SELECTOR).forEach((card) => {
      card.remove();
    });

    document.getElementById(CARD_ID)?.remove();
  }

  function reconcile() {
    const current = getCurrentRepository();

    if (!current) {
      removeCards();
      return;
    }

    ensureStyle();

    const headings = findAboutHeadings();

    document.querySelectorAll(CARD_SELECTOR).forEach((card) => {
      const correctlyPlaced = headings.some(
        (heading) => heading.nextElementSibling === card,
      );

      if (card.dataset.repoKey !== current.key || !correctlyPlaced) {
        card.remove();
      }
    });

    // Remove any single-ID card left behind by an older version.
    document.getElementById(CARD_ID)?.remove();

    for (const heading of headings) {
      let card = heading.nextElementSibling;

      if (
        !card?.matches(CARD_SELECTOR) ||
        card.dataset.repoKey !== current.key
      ) {
        card = makeCard(current);
        heading.insertAdjacentElement("afterend", card);
        showPreview(card, current);

        console.info(`${LOG} Card inserted`, {
          repository: current.fullName,
          headingVisible: heading.getClientRects().length > 0,
        });
      }

      updatePreferences(card);
    }

    const count = String(document.querySelectorAll(CARD_SELECTOR).length);

    if (
      document.documentElement.getAttribute("data-ghrc-card-count") !== count
    ) {
      document.documentElement.setAttribute("data-ghrc-card-count", count);
    }
  }

  function runSafely() {
    try {
      reconcile();
    } catch (error) {
      console.error(`${LOG} Insertion failed`, error);
    }
  }

  function schedule() {
    if (scheduledTimer !== null) return;

    scheduledTimer = window.setTimeout(() => {
      scheduledTimer = null;
      runSafely();
    }, 100);
  }

  function refreshCards() {
    previews.clear();
    removeCards();
    runSafely();
  }

  function toggleFooter() {
    setValue(FOOTER_VISIBLE_KEY, !getValue(FOOTER_VISIBLE_KEY, true));

    document.querySelectorAll(CARD_SELECTOR).forEach(updatePreferences);
  }

  function showDiagnostics() {
    const report = {
      version: VERSION,
      path: location.pathname,
      aboutHeadings: findAboutHeadings().length,
      cards: document.querySelectorAll(CARD_SELECTOR).length,
      stylesheetPresent: Boolean(document.getElementById(STYLE_ID)),
      footerVisible: getValue(FOOTER_VISIBLE_KEY, true),
    };

    console.info(`${LOG} Diagnostics`, report);
    window.alert(JSON.stringify(report, null, 2));
  }

  // Version 2 saved a GitHub token and API responses that are no longer used.
  for (const key of GM_listValues()) {
    if (key !== FOOTER_VISIBLE_KEY) GM_deleteValue(key);
  }

  registerMenu("Toggle footer visibility", toggleFooter);
  registerMenu("Refresh GitHub repo cards", refreshCards);
  registerMenu("Show GitHub repo-card diagnostics", showDiagnostics);

  for (const event of [
    "turbo:load",
    "turbo:render",
    "pjax:end",
    "soft-nav:end",
  ]) {
    document.addEventListener(event, schedule);
  }

  window.addEventListener("pageshow", schedule);
  window.addEventListener("popstate", schedule);

  document.addEventListener("turbo:before-cache", () => {
    if (scheduledTimer !== null) {
      window.clearTimeout(scheduledTimer);
      scheduledTimer = null;
    }

    removeCards();
  });

  const observer = new MutationObserver(schedule);

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", runSafely, {
      once: true,
    });
  } else {
    runSafely();
  }
})();
