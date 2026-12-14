const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createServer } = require("node:http");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
process.env.PW_CHROMIUM_ATTACH_TO_OTHER = "1";
const { chromium } = require("playwright");

const server = process.env.TRILIUM_URL || "http://127.0.0.1:39871";
const password = process.env.TRILIUM_PASSWORD;
const extension = resolve(__dirname, "..");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==", "base64");
const paragraph = "Trilium saves useful web research in a personal knowledge base. This fixture contains enough article text for Readability to distinguish its useful content from navigation and other unrelated elements. It also includes an image that can be preserved in the note.";
const pauseForPermission = process.env.CLIPPER_APPROVE_PERMISSION === "1";

function surface(page) {
  return page.locator("html").evaluate(element => {
    const { backgroundColor, colorScheme } = getComputedStyle(element);
    return [backgroundColor, colorScheme];
  });
}

function checkButtons(page) {
  return page.locator("button:visible").evaluateAll(buttons => buttons.map(button => {
    const { height, whiteSpace, paddingInline, alignItems, justifyContent } = getComputedStyle(button);
    const range = document.createRange();
    range.selectNodeContents(button);
    const content = button.id === "theme"
      ? button.querySelector(`[data-mode="${document.documentElement.dataset.theme}"]`).getBoundingClientRect()
      : range.getBoundingClientRect();
    const bounds = button.getBoundingClientRect();
    const centered = Math.abs((content.top + content.bottom) - (bounds.top + bounds.bottom)) <= 4;
    return [height, whiteSpace, paddingInline, content.left >= bounds.left && content.right <= bounds.right,
      alignItems, justifyContent, centered, button.id === "theme" ? bounds.width : null];
  })).then(values => {
    assert.ok(values.length);
    for (const value of values) {
      const icon = value[7] !== null;
      assert.deepEqual(value, ["36px", "nowrap", icon ? "0px" : "12px", true, "center", "center", true, icon ? 36 : null]);
    }
  });
}

async function checkTheme(page, value, bg) {
  const result = await page.locator("#theme").evaluate(control => {
    control.click();
    const root = document.documentElement;
    const icons = [...control.querySelectorAll("svg")].filter(icon => getComputedStyle(icon).display !== "none");
    return [root.dataset.theme, getComputedStyle(root).backgroundColor, control.title,
      control.getAttribute("aria-label"), icons.map(icon => icon.dataset.mode)];
  });
  const label = `Theme: ${value[0].toUpperCase()}${value.slice(1)}`;
  assert.deepEqual(result, [value, bg, label, label, [value]]);
}

async function checkArticleColors(page, foreground, resting, hovered) {
  const article = page.locator('[data-kind="article"]');
  const colors = () => article.evaluate(button => {
    const { color, backgroundColor } = getComputedStyle(button);
    return [color, backgroundColor];
  });
  await page.mouse.move(0, 0);
  assert.deepEqual(await colors(), [foreground, resting]);
  await article.hover();
  assert.deepEqual(await colors(), [foreground, hovered]);
  await page.mouse.move(0, 0);
}

async function capture(locator, surface, dark = false) {
  if (process.env.CLIPPER_SCREENSHOTS) {
    await locator.screenshot({ path: join(process.env.CLIPPER_SCREENSHOTS,
      `trilium-clipper-${surface}${dark ? "-dark" : ""}.png`) });
  }
}

async function run() {
  assert.ok(password, "Set TRILIUM_PASSWORD for a disposable Trilium instance.");
  const folder = await mkdtemp(join(tmpdir(), "trilium-clipper-"));
  const fixture = createServer((req, res) => {
    if (["/photo.png", "/responsive.png", "/lazy-large", "/lazy-original", "/placeholder.png"].includes(req.url)) {
      res.setHeader("Content-Type", "image/png");
      res.end(png);
    } else {
      res.setHeader("Content-Type", "text/html");
      res.end(`<!doctype html><title>Garden article</title><nav>Navigation</nav>
        <article><h1>Garden article</h1><p id="selected">Selected garden text, <em>with formatting</em>.</p>
        <p>${paragraph}</p><p>${paragraph}</p>
        <p><img src="/photo.png" alt="Garden photo"><img src="/missing.png" alt="Missing photo"></p>
        <p><img srcset="/responsive.png 1x" alt="Responsive photo">
        <img id="responsive-lazy" srcset="/placeholder.png 1x" data-lazy-srcset="/lazy-small 320w, /lazy-large 960w" alt="Lazy photo">
        <img src="data:image/png;base64,${png.toString("base64")}" data-src="/lazy-original" alt="Lazy original"></p>
        <p><a id="link" href="/related">Related guide</a></p></article>
        <textarea id="textarea">Unselected &lt;em&gt;textarea &amp; text&lt;/em&gt;

&lt;strong&gt;next line&lt;/strong&gt; unselected</textarea>
        <input id="input" value="Unselected &lt;em&gt;input &amp; text&lt;/em&gt; unselected">`);
    }
  });
  await new Promise(resolve => fixture.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${fixture.address().port}`;
  let browser;
  const created = [];
  let token;
  async function api(path, method = "GET", data) {
    const headers = token ? { Authorization: token } : {};
    if (data) headers["Content-Type"] = "application/json";
    const response = await fetch(`${server}/etapi${path}`, { method, headers, body: data && JSON.stringify(data) });
    assert.ok(response.ok, `${method} ${path}: ${response.status} ${await response.clone().text()}`);
    return response;
  }
  const json = async (...args) => (await api(...args)).json();
  try {
    browser = await chromium.launchPersistentContext(folder, {
      ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chromium" }),
      headless: !pauseForPermission,
      deviceScaleFactor: process.env.CLIPPER_SCREENSHOTS ? 2 : 1,
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
    });
    const worker = browser.serviceWorkers()[0] || await browser.waitForEvent("serviceworker");
    const base = new URL("/", worker.url()).href.replace(/\/$/, "");
    const settings = browser.pages()[0];
    await settings.goto(`${base}/options.html`);
    const darkBg = "rgb(25, 25, 25)";
    const lightBg = "rgb(249, 249, 249)";
    await settings.emulateMedia({ colorScheme: "dark" });
    assert.deepEqual(await surface(settings), [darkBg, "light dark"]);
    await checkTheme(settings, "light", lightBg);
    await checkTheme(settings, "dark", darkBg);
    await checkTheme(settings, "system", darkBg);
    await settings.emulateMedia({ colorScheme: "light" });
    assert.deepEqual(await surface(settings), [lightBg, "light dark"]);
    assert.equal(await settings.locator("#server").evaluate(element => getComputedStyle(element).borderRadius), "3px");
    assert.ok(await settings.locator(".brand img").evaluate(element => element.naturalWidth > 0 && element.src.endsWith(".svg")));
    assert.equal((await settings.locator("#theme").boundingBox()).x + 36,
      await settings.locator("#server").evaluate(input => input.getBoundingClientRect().right));
    await checkButtons(settings);
    console.log("Settings → Radix gray light/dark, sharp corners, and vector icon");
    await settings.locator("#server").fill(server);
    if (server.startsWith("http://")) assert.ok(await settings.locator("#insecure").isVisible());
    await settings.locator("#auth").selectOption("password");
    await settings.locator("#password").fill(password);
    await settings.locator("#save").click();
    await settings.locator("#status[data-state=success]").waitFor({ timeout: pauseForPermission ? 60000 : 8000 }).catch(async error => {
      throw new Error(`Options: ${await settings.locator("#status").textContent() || error.message}`);
    });
    token = await worker.evaluate(async () => (await chrome.storage.local.get("connection")).connection.token);
    assert.ok(token);
    const info = await json("/app-info");
    console.log(`Password login and server permission: Trilium ${info.appVersion}`);
    await settings.locator("#test").click();
    await settings.locator("#status[data-state=success]").waitFor();
    assert.match(await settings.locator("#status").textContent(), /Connection works/);
    await settings.locator("#token").fill(token);
    await settings.locator("#save").click();
    await settings.locator("#status[data-state=success]").waitFor();
    console.log("Token save and Test connection");
    await checkTheme(settings, "light", lightBg);
    await settings.mouse.move(0, 0);
    await capture(settings, "options");
    await checkTheme(settings, "dark", darkBg);
    await settings.waitForFunction(async () => (await chrome.storage.local.get("theme")).theme === "dark");
    await settings.reload();
    assert.equal(await settings.locator("#theme").getAttribute("aria-label"), "Theme: Dark");
    assert.deepEqual(await surface(settings), [darkBg, "dark"]);
    await settings.waitForFunction(() => !!document.getElementById("server").value);
    await capture(settings, "options", true);

    const { note: parent } = await json("/create-note", "POST", {
      parentNoteId: "root", title: `Clips QA ${Date.now()}`, type: "text", content: ""
    });
    created.push(parent.noteId);
    const source = await browser.newPage();
    await source.goto(url);
    await source.waitForFunction(() => document.querySelector("#responsive-lazy").currentSrc.endsWith("/placeholder.png"));
    async function popup() {
      await source.bringToFront();
      const event = browser.waitForEvent("page", { timeout: 8000 });
      if (pauseForPermission) execFileSync("xdotool", ["key", "alt+shift+y"]);
      else await worker.evaluate(() => chrome.action.openPopup());
      const page = await event;
      await page.locator("#editor").waitFor();
      return page;
    }

    async function verify(noteLink, kind, pageUrl = `${url}/`) {
      const noteId = new URL(noteLink).hash.split("/").pop();
      created.unshift(noteId);
      const note = await json(`/notes/${noteId}`);
      assert.equal(note.attributes.find(a => a.name === "clipType").value, kind);
      assert.equal(note.attributes.find(a => a.name === "pageUrl").value, pageUrl);
      return { note, content: await (await api(`/notes/${noteId}/content`)).text() };
    }

    async function verifyImage(note, content, expected, title) {
      const attachments = await json(`/notes/${note.noteId}/attachments`);
      const attachment = title ? attachments.find(item => item.title === title) : attachments[0];
      assert.ok(attachment, `Missing image attachment ${title ?? ""}`);
      assert.equal(attachment.mime, "image/png");
      assert.match(content, new RegExp(`api/attachments/${attachment.attachmentId}/image/`));
      const bytes = Buffer.from(await (await api(`/attachments/${attachment.attachmentId}/content`)).arrayBuffer());
      if (expected) assert.deepEqual(bytes, expected);
      else assert.ok(bytes.length > 1000 && bytes.subarray(0, 8).equals(png.subarray(0, 8)));
    }

    async function save(page, kind, pageUrl) {
      await page.locator(`[data-kind=${kind}]`).click();
      const status = page.locator("#status");
      await page.locator("#status:is([data-state=success], [data-state=error])").waitFor();
      assert.equal(await status.getAttribute("data-state"), "success", await status.textContent());
      return verify(await page.locator("#note-link").getAttribute("href"), kind, pageUrl);
    }

    let page = await popup();
    await page.emulateMedia({ colorScheme: "light" });
    assert.equal(await page.locator("#theme").getAttribute("aria-label"), "Theme: Dark");
    assert.deepEqual(await surface(page), [darkBg, "dark"]);
    assert.equal(await page.locator("#title").evaluate(element => getComputedStyle(element).borderRadius), "3px");
    assert.ok(await page.locator(".brand img").evaluate(element => element.naturalWidth > 0 && element.src.endsWith(".svg")));
    assert.ok(await page.locator(".brand").evaluate(header => header.scrollWidth === header.clientWidth));
    assert.equal(await page.locator("#settings").evaluate(button => button.getBoundingClientRect().right),
      await page.locator("#title").evaluate(input => input.getBoundingClientRect().right));
    await checkButtons(page);
    const actions = await page.locator(".actions button").evaluateAll(buttons => buttons.map(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return { x, y, width, height, label: button.textContent };
    }));
    assert.deepEqual(actions.map(({ label }) => label), ["Article", "Selection", "Bookmark", "Screenshot"]);
    for (const [index, action] of actions.entries()) {
      assert.equal(action.x, actions[index % 2].x);
      assert.equal(action.y, actions[index < 2 ? 0 : 2].y);
      assert.equal(action.width, actions[0].width);
    }
    assert.ok(actions[1].x > actions[0].x && actions[2].y > actions[0].y);
    console.log("Popup and settings → uniform non-wrapping buttons and equal clip grid cells");
    await source.evaluate(() => {
      history.pushState({}, "", "/garden");
      document.title = "Live garden route";
    });
    const liveArticle = await save(page, "article", `${url}/garden`);
    assert.equal(liveArticle.note.title, "Live garden route");
    assert.ok(liveArticle.content.includes(`Source: <a href="${url}/garden"`));

    await page.locator("#title").fill("My clipped article");
    const article = await save(page, "article", `${url}/garden`);
    assert.equal(article.note.title, "My clipped article");
    const now = new Date();
    const localDay = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, "0")).join("-");
    assert.ok(article.note.parentNoteIds.includes((await json(`/calendar/days/${localDay}`)).noteId));
    assert.match(article.content, /personal knowledge base/);
    assert.doesNotMatch(article.content, /Navigation/);
    assert.ok(article.content.includes(`${url}/missing.png`));
    await verifyImage(article.note, article.content, png, "photo.png");
    await verifyImage(article.note, article.content, png, "responsive.png");
    await verifyImage(article.note, article.content, png, "lazy-large");
    await verifyImage(article.note, article.content, png, "lazy-original");
    assert.doesNotMatch(article.content, /placeholder\.png|\/image\/Image\.png/);
    console.log("Lazy images → real attachments instead of data and responsive placeholders");
    console.log("Article → today's day note; readable HTML, binary image and remote fallback");
    await checkArticleColors(page, "rgb(17, 17, 17)", "rgb(238, 238, 238)", "rgb(180, 180, 180)");
    await capture(page.locator("main"), "popup", true);
    await checkTheme(page, "system", lightBg);
    await checkTheme(page, "light", lightBg);
    await settings.waitForFunction(() => document.documentElement.dataset.theme === "light");
    assert.deepEqual(await surface(settings), [lightBg, "light"]);
    await checkArticleColors(page, "rgb(252, 252, 252)", "rgb(32, 32, 32)", "rgb(100, 100, 100)");
    console.log("Article → Radix gray 12 at rest and gray 11 only on hover in both themes");
    await capture(page.locator("main"), "popup");
    await checkTheme(settings, "dark", darkBg);
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    assert.deepEqual(await surface(page), [darkBg, "dark"]);
    await checkTheme(page, "system", lightBg);
    await settings.waitForFunction(() => document.documentElement.dataset.theme === "system");
    console.log("Theme → immediate changes, persistence on reopening, and live sync in both directions");
    await source.evaluate(() => {
      history.replaceState({}, "", "/");
      document.title = "Garden article";
    });

    await page.locator("#destination").selectOption("parent");
    await checkButtons(page);
    await page.locator("#query").fill(parent.title);
    await page.locator("#search").click();
    await page.locator("#results").selectOption(parent.noteId);
    await page.locator("summary").click();
    await page.locator("#tags").fill("research, #to-read");
    await page.locator("#annotation").fill("Keep <this> for later");
    const bookmark = await save(page, "bookmark");
    assert.ok(bookmark.note.parentNoteIds.includes(parent.noteId));
    assert.ok(bookmark.note.attributes.some(a => a.name === "research"));
    assert.ok(bookmark.note.attributes.some(a => a.name === "to_read"));
    assert.match(bookmark.content, /Keep &lt;this&gt; for later/);
    console.log("Bookmark → searched parent; title, URL, annotation and tags");
    await page.close();

    await source.locator("#selected").evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    page = await popup();
    assert.match(await page.locator("#parent-option").textContent(), /Clips QA/);
    const selection = await save(page, "selection");
    assert.match(selection.content, /Selected garden text, <em>with formatting<\/em>/);
    assert.ok(selection.note.parentNoteIds.includes(parent.noteId));
    console.log("Selection → remembered parent; rich text retained");

    const screenshot = await save(page, "screenshot");
    await verifyImage(screenshot.note, screenshot.content);
    console.log("Visible screenshot → embedded PNG attachment");
    await page.close();

    for (const field of ["textarea", "input"]) {
      await source.locator(`#${field}`).evaluate(element => {
        element.focus();
        element.setSelectionRange("Unselected ".length, element.value.lastIndexOf(" unselected"));
      });
      page = await popup();
      const formSelection = await save(page, "selection");
      assert.ok(formSelection.content.includes(`&lt;em&gt;${field} &amp; text&lt;/em&gt;`));
      assert.doesNotMatch(formSelection.content, /Unselected|unselected|<em>/);
      if (field === "textarea") {
        assert.match(formSelection.content, /&lt;\/em&gt;<br\s*\/?><br\s*\/?>&lt;strong&gt;next line&lt;\/strong&gt;/);
      }
      await page.close();
    }
    console.log("Textarea and input → escaped selected text with line breaks preserved");

    for (const [menuItemId, extra] of [
      ["article", {}], ["selection", { selectionText: "Selected garden text" }],
      ["bookmark", { linkUrl: `${url}/related` }], ["image", { srcUrl: `${url}/photo.png` }]
    ]) {
      const result = await worker.evaluate(async ({ menuItemId, extra }) => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        await handleContextMenu({ menuItemId, ...extra }, tab);
        return (await chrome.storage.local.get("contextOutcome")).contextOutcome;
      }, { menuItemId, extra });
      assert.ok(!result.error, result.error);
      const { note, content } = await verify(result.result.noteLink, menuItemId);
      if (menuItemId === "image") await verifyImage(note, content, png);
      if (menuItemId === "bookmark") assert.ok(content.includes(`${url}/related`));
    }
    console.log("All four context-menu handlers wrote notes (including image and link)");
  } finally {
    for (const note of created) await api(`/notes/${note}`, "DELETE").catch(error => console.warn(error.message));
    if (token) await api("/auth/logout", "POST").catch(error => console.warn(error.message));
    await browser?.close();
    fixture.close();
    await rm(folder, { force: true, recursive: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
