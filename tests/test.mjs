import { runTests, sleep } from "./browser.mjs";

const card = (s) =>
  s.cards.length === 2 && s.cards.every((c) => c.image) && s.cards.some((c) => c.shown);
const custom = (s) => card(s) && s.cards[0].link.includes("repository-images");
const FOOTER = "github_repo_card_footer_visible";

runTests(
  {
    async repositories(page) {
      await page.open("Master3307/HomeSite");
      await page.check("custom image", custom);
      await page.check("old token and cache deleted", (s) => s.settings.join() === FOOTER, 0);
      await page.open("cli/cli");
      await page.check("generated image", card);
      await page.size(700);
      await page.open("cli/cli");
      await page.check("narrow window", card);
      for (const path of ["topics/linux", "sponsors/sindresorhus"]) {
        await page.open(path);
        await page.checkSettled(`${path}: no card`, (s) => !s.cards.length);
      }
    },

    async navigation(page) {
      const repo = "/Master3307/HomeSite";
      await page.open(repo.slice(1));
      await page.check("HomeSite", custom);
      const { length } = page.requests;
      for (const way of ["back", "Code tab"]) {
        await page.clickLink(`nav a[href="${repo}/issues"]`, "Issues");
        await page.checkSettled("Issues: removed", (s) => s.url.endsWith("/issues") && !s.cards.length);
        if (way === "back") await page.back();
        else await page.clickLink(`nav a[href="${repo}"]`, "Code");
        await page.check(`${way}: same image, not fetched again`, (s) => custom(s) && page.requests.length === length);
      }
    },

    async signedIn(page) {
      await page.openSignedInCopy("Master3307/HomeSite");
      await page.check("is the signed-in layout", (s) => s.loaded && !s.signedOutApp);
      await page.check("signed-in custom image", custom);
      await page.openSignedInCopy("cli/cli");
      await page.check("signed-in generated image", card);
    },

    async failures(page) {
      const isPage = (url) => url.startsWith("https://github.com/");
      page.respond = (url) => (isPage(url) ? 404 : 0);
      await page.open("cli/go-gh");
      await page.check("private repository: badge and picture", (s) => card(s) && s.cards.every((c) => c.isPrivate));
      page.respond = (url) => (url.includes("repository-images") ? 500 : 0);
      await page.open("Master3307/HomeSite");
      await page.check("custom image down: generated one", (s) => card(s) && !custom(s));
      page.respond = (url) => (isPage(url) ? 0 : 429);
      await page.open("cli/cli");
      await page.check("image server down: no image", (s) => s.cards.length === 2 && s.cards.every((c) => !c.image));
      await sleep(1000);
      const { length } = page.requests;
      await sleep(2000);
      await page.check("does not flood the server", () => page.requests.length === length, 0);
      page.respond = null;
      await page.check("recovers by itself", card);
    },
  },
  { github_repo_card_token: "test", "github_repo_card_cache:a/b": {}, [FOOTER]: true },
);
