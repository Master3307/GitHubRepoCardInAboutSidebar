// ==UserScript==
// @name         GitHub Social Preview Card in About Sidebar
// @namespace    https://github.com/Master3307/GitHubRepoCardInAboutSidebar
// @version      3.0.0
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
// @homepageURL  https://github.com/Master3307/GitHubRepoCardInAboutSidebar
// @supportURL   https://github.com/Master3307/GitHubRepoCardInAboutSidebar/issues
// @icon         https://github.com/favicon.ico
// @updateURL    https://github.com/Master3307/GitHubRepoCardInAboutSidebar/raw/refs/heads/master/githubrepocardinaboutsidebar.user.js
// @downloadURL  https://github.com/Master3307/GitHubRepoCardInAboutSidebar/raw/refs/heads/master/githubrepocardinaboutsidebar.user.js
// ==/UserScript==

(() => {
  "use strict";

  const VERSION = "3.0.0";
  const LOG = "[GitHub Repo Card]";

  const FOOTER_VISIBLE_KEY = "github_repo_card_footer_visible";

  const CARD_ID = "master3307-github-repo-card";
  const CARD_SELECTOR = `[data-ghrc-card="${CARD_ID}"]`;
  const STYLE_ID = `${CARD_ID}-style`;

  // GitHub's image server fails now and then, so a failed preview is retried.
  const RETRY_DELAYS_MS = [5000, 30000, 120000];

  // Repository key -> social-preview URL taken from GitHub's page metadata.
  const pageImages = new Map();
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

  function safeImageUrl(value) {
    if (typeof value !== "string" || !value.trim()) return null;

    try {
      const url = new URL(value.trim(), location.origin);
      return url.protocol === "https:" ? url.href : null;
    } catch {
      return null;
    }
  }

  // GitHub drops this metadata on some in-site navigation, so remember it.
  function rememberPageImage() {
    const pageUrl = document.querySelector('meta[property="og:url"]')?.content;
    const match = /^https:\/\/github\.com\/([^/]+\/[^/]+?)\/?$/.exec(pageUrl);

    if (!match) return;

    for (const selector of [
      'meta[property="og:image:secure_url"]',
      'meta[property="og:image"]',
      'meta[name="twitter:image"]',
      'meta[name="twitter:image:src"]',
    ]) {
      const imageUrl = safeImageUrl(document.querySelector(selector)?.content);

      if (imageUrl) {
        pageImages.set(match[1].toLowerCase(), imageUrl);
        return;
      }
    }
  }

  function getPreviewUrl(current) {
    return pageImages.get(current.key) || getFallbackUrl(current.fullName);
  }

  function isPrivate(current) {
    const read = (name) =>
      document.querySelector(`meta[name="octolytics-dimension-${name}"]`)
        ?.content;

    return (
      read("repository_nwo")?.toLowerCase() === current.key &&
      read("repository_public") === "false"
    );
  }

  function updatePreferences(card) {
    card.querySelector(".ghrc-footer").hidden = !getValue(
      FOOTER_VISIBLE_KEY,
      true,
    );
  }

  function setPreviewImage(card, imageUrl) {
    if (card.dataset.source === imageUrl) return;

    card.dataset.source = imageUrl;
    card.querySelector(".ghrc-preview-link").href = imageUrl;
    card.querySelector(".ghrc-preview").src = imageUrl;
  }

  function makeCard(current) {
    const card = document.createElement("div");
    card.setAttribute("data-ghrc-card", CARD_ID);
    card.dataset.repoKey = current.key;

    const previewLink = document.createElement("a");
    previewLink.className = "ghrc-preview-link";
    previewLink.target = "_blank";
    previewLink.rel = "noopener noreferrer";
    previewLink.title = "Open social-preview image";

    const image = document.createElement("img");
    image.className = "ghrc-preview";
    image.alt = `${current.fullName} social preview`;
    image.loading = "eager";
    image.decoding = "async";

    const imageError = document.createElement("span");
    imageError.className = "ghrc-image-error";
    imageError.textContent =
      "Social-preview image could not be loaded. Click to open it.";
    imageError.hidden = true;

    let retries = 0;

    image.addEventListener("load", () => {
      image.hidden = false;
      imageError.hidden = true;
    });

    image.addEventListener("error", () => {
      const fallback = getFallbackUrl(current.fullName);

      if (image.getAttribute("src") !== fallback) {
        image.src = fallback;
        return;
      }

      image.hidden = true;
      imageError.hidden = false;

      console.warn(`${LOG} Preview image failed`, {
        repository: current.fullName,
        imageUrl: card.dataset.source,
      });

      if (retries < RETRY_DELAYS_MS.length) {
        window.setTimeout(() => {
          if (card.isConnected && image.hidden) {
            image.src = card.dataset.source;
          }
        }, RETRY_DELAYS_MS[retries++]);
      }
    });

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
    rememberPageImage();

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

        console.info(`${LOG} Card inserted`, {
          repository: current.fullName,
          headingVisible: heading.getClientRects().length > 0,
        });
      }

      updatePreferences(card);
      setPreviewImage(card, getPreviewUrl(current));
      card.querySelector(".ghrc-private").hidden = !isPrivate(current);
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
