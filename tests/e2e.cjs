const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createServer } = require("node:http");
const { cp, mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
process.env.PW_CHROMIUM_ATTACH_TO_OTHER = "1";
const { chromium } = require("playwright");

const server = process.env.TRILIUM_URL || "http://127.0.0.1:39871";
const password = process.env.TRILIUM_PASSWORD;
const sourceFolder = resolve(__dirname, "..");
let extension;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==", "base64");
const paragraph = "Trilium saves useful web research in a personal knowledge base. This fixture contains enough article text for Readability to distinguish its useful content from navigation and other unrelated elements. It also includes an image that can be preserved in the note.";
const pauseForPermission = process.env.CLIPPER_APPROVE_PERMISSION === "1";

function surface(page) {
  return page.locator("html").evaluate(element => {
    const { backgroundColor, colorScheme } = getComputedStyle(element);
    return [backgroundColor, colorScheme];
  });
}

async function checkTheme(page, value, bg) {
  if (!await page.locator("#theme").count()) {
    await page.locator(`[data-theme-value=${value}]`).click();
    assert.equal(await page.locator(`[data-theme-value=${value}]`).getAttribute("aria-pressed"), "true");
    assert.deepEqual(await page.locator("html").evaluate(root => [root.dataset.theme, getComputedStyle(root).backgroundColor]), [value, bg]);
    return;
  }
  const result = await page.locator("#theme").evaluate(control => {
    control.click();
    const root = document.documentElement;
    const icons = [...control.querySelectorAll("svg")].filter(icon => getComputedStyle(icon).display !== "none");
    for (const icon of icons) icon.dataset.mode = { monitor: "system", sun: "light", moon: "dark" }[icon.dataset.icon];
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
  await page.waitForTimeout(300);
  assert.deepEqual(await colors(), [foreground, resting]);
  await article.hover();
  await page.waitForTimeout(300);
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
  // The on-page UI uses a closed shadow root; the copy under test opens it so the test can reach it.
  extension = await mkdtemp(join(tmpdir(), "trilium-clipper-ext-"));
  await cp(sourceFolder, extension, { recursive: true, filter: path => !/[\\/](\.git|tests)$/.test(path) });
  const inpage = join(extension, "inpage.js");
  await writeFile(inpage, (await readFile(inpage, "utf8")).replace('mode: "closed"', 'mode: "open"'));
  const fixture = createServer((req, res) => {
    if (["/photo.png", "/responsive.png", "/lazy-large", "/lazy-original", "/placeholder.png"].includes(req.url)) {
      res.setHeader("Content-Type", "image/png");
      res.end(png);
    } else {
      res.setHeader("Content-Type", "text/html");
      res.end(`<!doctype html><title>Garden article</title><nav>Navigation</nav>
        <header style="position:sticky;top:0;background:#ddd">Sticky bar</header><article><h1>Garden article</h1><p id="selected">Selected garden text, <em>with formatting</em>.</p>
        <p>${paragraph}</p><p>${paragraph}</p>
        <p><img src="/photo.png" alt="Garden photo"><img src="/missing.png" alt="Missing photo"></p>
        <p><img srcset="/responsive.png 1x" alt="Responsive photo">
        <img id="responsive-lazy" srcset="/placeholder.png 1x" data-lazy-srcset="/lazy-small 320w, /lazy-large 960w" alt="Lazy photo">
        <img src="data:image/png;base64,${png.toString("base64")}" data-src="/lazy-original" alt="Lazy original"></p>
        <p><a id="link" href="/related">Related guide</a></p></article>
        <textarea id="textarea">Unselected &lt;em&gt;textarea &amp; text&lt;/em&gt;

&lt;strong&gt;next line&lt;/strong&gt; unselected</textarea>
        <input id="input" value="Unselected &lt;em&gt;input &amp; text&lt;/em&gt; unselected">
        <div style="height:2600px;background:linear-gradient(#fff,#8ab)"></div><p id="end">The end</p>`);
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
    const darkBg = "rgb(17, 17, 17)";
    const lightBg = "rgb(252, 252, 252)";
    await settings.emulateMedia({ colorScheme: "dark" });
    assert.deepEqual(await surface(settings), [darkBg, "light dark"]);
    await checkTheme(settings, "light", lightBg);
    await checkTheme(settings, "dark", darkBg);
    await checkTheme(settings, "system", darkBg);
    await settings.emulateMedia({ colorScheme: "light" });
    assert.deepEqual(await surface(settings), [lightBg, "light dark"]);
    assert.ok(await settings.locator(".brand img").evaluate(element => element.naturalWidth > 0 && element.src.endsWith(".svg")));
    const colors = await settings.evaluate(() => [...document.querySelectorAll("nav a, main button:not(.swatches button), h2, label")]
      .flatMap(node => [getComputedStyle(node).color, getComputedStyle(node).backgroundColor]));
    for (const color of colors) {
      const [r, g, b] = color.match(/[\d.]+/g).map(Number);
      assert.ok(r === g && g === b, `Non-gray colour in settings: ${color}`);
    }
    console.log("Settings → Radix gray light/dark and vector icon");
    await settings.locator("#server").fill(server);
    if (server.startsWith("http://")) assert.ok(await settings.locator("#insecure").isVisible());
    await settings.locator('[data-auth="password"]').click();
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
    await settings.locator('[data-setting="imageFormat"] [data-value="jpeg"]').click();
    await settings.locator('[data-setting="highlightLinks"]').check();
    await settings.locator('[data-setting="tags"]').fill("web");
    await settings.locator('[data-setting="tags"]').blur();
    await settings.waitForFunction(async () => {
      const { settings } = await chrome.storage.local.get("settings");
      return settings?.imageFormat === "jpeg" && settings.highlightLinks && settings.tags === "web";
    });
    await settings.locator('[data-setting="imageFormat"] [data-value="png"]').click();
    await settings.locator('[data-setting="tags"]').fill("");
    await settings.locator('[data-setting="tags"]').blur();
    await settings.waitForFunction(async () => (await chrome.storage.local.get("settings")).settings.tags === "");
    assert.ok(await settings.locator("#shortcuts .shortcut").count() >= 4);
    await settings.locator('[data-theme-value="dark"]').click();
    assert.deepEqual(await surface(settings), [darkBg, "dark"]);
    console.log("Settings → defaults persist, shortcuts listed, theme switch");
    await checkTheme(settings, "light", lightBg);
    await settings.mouse.move(0, 0);
    await capture(settings, "options");
    await checkTheme(settings, "dark", darkBg);
    await settings.waitForFunction(async () => (await chrome.storage.local.get("theme")).theme === "dark");
    await settings.reload();
    assert.equal(await settings.locator("[data-theme-value=dark]").getAttribute("aria-pressed"), "true");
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

    async function save(page, kind, pageUrl, { appended = false } = {}) {
      await page.locator(`[data-kind=${kind}]`).click();
      await page.locator("#save").click();
      await page.locator("#saved:visible, #status[data-state=error]:visible").first().waitFor({ timeout: 30000 });
      assert.ok(await page.locator("#saved").isVisible(), await page.locator("#status").textContent());
      const link = await page.locator("#note-link").getAttribute("href");
      await page.locator("#again").click();
      if (appended) return link;
      return verify(link, kind, pageUrl);
    }
    const latest = async kind => (await json(`/notes?search=${encodeURIComponent(`#clipType = ${kind}`)}&orderBy=utcDateCreated&orderDirection=desc&limit=1`)).results[0];
    const toast = state => source.locator(`.toast[data-state=${state}]`);
    const dismissToasts = () => source.evaluate(() => document.querySelector('[data-trilium-clipper="toasts"]')?.remove());
    const pngSize = bytes => [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
    async function imageBytes(noteId) {
      const [attachment] = await json(`/notes/${noteId}/attachments`);
      return Buffer.from(await (await api(`/attachments/${attachment.attachmentId}/content`)).arrayBuffer());
    }

    let page = await popup();
    await page.emulateMedia({ colorScheme: "light" });
    assert.equal(await page.locator("#theme").getAttribute("aria-label"), "Theme: Dark");
    assert.deepEqual(await surface(page), [darkBg, "dark"]);
    assert.ok(await page.locator(".brand img").evaluate(element => element.naturalWidth > 0 && element.src.endsWith(".svg")));
    assert.ok(await page.locator(".brand").evaluate(header => header.scrollWidth === header.clientWidth));
    assert.match(await page.locator("#connection-status").textContent(), /127\.0\.0\.1/);
    assert.ok(await page.locator("#duplicate").isHidden());
    const tiles = await page.locator(".kinds button").evaluateAll(buttons => buttons.map(button => {
      const { y, width } = button.getBoundingClientRect();
      return { y, width, label: button.textContent, pressed: button.getAttribute("aria-pressed") };
    }));
    assert.deepEqual(tiles.map(({ label }) => label), ["Article", "Selection", "Bookmark", "Screenshot", "Highlights"]);
    assert.deepEqual(tiles.map(({ pressed }) => pressed), ["true", "false", "false", "false", "false"]);
    assert.ok(tiles.every(tile => tile.y === tiles[0].y && Math.abs(tile.width - tiles[0].width) < 1));
    const clips = async () => (await json(`/notes?search=${encodeURIComponent("#clipType")}`)).results.length;
    const clipsBefore = await clips();
    await page.locator("[data-kind=bookmark]").click();
    await page.waitForTimeout(300);
    assert.equal(await clips(), clipsBefore);
    console.log("Popup → five clip tiles; choosing a type does not save");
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
    console.log("Article → today's day note; readable HTML, binary images and remote fallback");

    await page.locator("#title").fill("Undo me");
    await page.locator("[data-kind=bookmark]").click();
    await page.locator("#save").click();
    await page.locator("#saved").waitFor();
    const undone = new URL(await page.locator("#note-link").getAttribute("href")).hash.split("/").pop();
    await page.locator("#undo").click();
    await page.locator("#editor").waitFor();
    assert.equal((await fetch(`${server}/etapi/notes/${undone}`, { headers: { Authorization: token } })).status, 404);
    console.log("Saved screen → Undo deletes the note");

    await page.locator("[data-kind=article]").click();
    await checkArticleColors(page, "rgb(17, 17, 17)", "rgb(238, 238, 238)", "rgb(238, 238, 238)");
    await capture(page.locator("main"), "popup", true);
    await checkTheme(page, "system", lightBg);
    await checkTheme(page, "light", lightBg);
    await settings.waitForFunction(() => document.documentElement.dataset.theme === "light");
    assert.deepEqual(await surface(settings), [lightBg, "light"]);
    await checkArticleColors(page, "rgb(252, 252, 252)", "rgb(32, 32, 32)", "rgb(32, 32, 32)");
    await capture(page.locator("main"), "popup");
    await checkTheme(settings, "dark", darkBg);
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    await checkTheme(page, "system", lightBg);
    await settings.waitForFunction(() => document.documentElement.dataset.theme === "system");
    console.log("Theme → gray selected tile in both themes, persistence, and live sync in both directions");
    await source.evaluate(() => {
      history.replaceState({}, "", "/");
      document.title = "Garden article";
    });

    await page.locator("#change").click();
    await page.locator("#query").fill(parent.title);
    await page.locator("#results .item").first().click();
    assert.match(await page.locator("#chosen-title").textContent(), /Clips QA/);
    await page.locator("#tag-input").fill("research, #to-read");
    await page.locator("#tag-input").press("Enter");
    assert.deepEqual(await page.locator("#tags .chip").allTextContents(), ["#research", "#to_read"]);
    await page.locator("#annotation").fill("Keep <this> for later");
    const bookmark = await save(page, "bookmark");
    assert.ok(bookmark.note.parentNoteIds.includes(parent.noteId));
    assert.ok(bookmark.note.attributes.some(a => a.name === "research"));
    assert.ok(bookmark.note.attributes.some(a => a.name === "to_read"));
    assert.match(bookmark.content, /Keep &lt;this&gt; for later/);
    console.log("Bookmark → live-searched parent; title, URL, note and tag chips");
    await page.close();

    const select = () => source.locator("#selected").evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await select();
    page = await popup();
    assert.match(await page.locator("#chosen-title").textContent(), /Clips QA/);
    assert.match(await page.locator("#recents").textContent(), /Clips QA/);
    const selection = await save(page, "selection");
    assert.match(selection.content, /Selected garden text, <em>with formatting<\/em>/);
    assert.ok(selection.note.parentNoteIds.includes(parent.noteId));
    console.log("Selection → remembered parent and recent chip; rich text retained");

    const screenshot = await save(page, "screenshot");
    await verifyImage(screenshot.note, screenshot.content);
    assert.match(screenshot.content, /Captured \d{4}-\d\d-\d\d/);
    const [viewWidth, viewHeight] = pngSize(await imageBytes(screenshot.note.noteId));
    console.log("Visible screenshot → embedded PNG attachment with caption");

    await page.locator("[data-kind=screenshot]").click();
    await page.locator("[data-capture=full]").click();
    await source.evaluate(() => scrollTo(0, 300));
    const fullPage = await save(page, "screenshot");
    const [fullWidth, fullHeight] = pngSize(await imageBytes(fullPage.note.noteId));
    const pageHeight = await source.evaluate(() => document.documentElement.scrollHeight / innerHeight);
    assert.ok(Math.abs(fullHeight / viewHeight - pageHeight) < 0.05, `Full page height ${fullHeight} vs viewport ${viewHeight} × ${pageHeight}`);
    assert.ok(fullWidth <= viewWidth && fullWidth > viewWidth * 0.9);
    assert.equal(await source.evaluate(() => scrollY), 300);
    assert.equal(await source.locator("header").evaluate(node => node.style.visibility), "");
    await source.evaluate(() => scrollTo(0, 0));
    console.log(`Full-page screenshot → ${fullWidth}×${fullHeight} stitched image; scroll position and sticky header restored`);

    await page.locator("[data-kind=screenshot]").click();
    await page.locator("[data-capture=area]").click();
    assert.equal(await page.locator("#save-label").textContent(), "Select area on page");
    const closed = page.waitForEvent("close");
    await page.locator("#save").click();
    await closed;
    await source.bringToFront();
    await source.locator(".modes").waitFor();
    await source.mouse.move(100, 120);
    await source.mouse.down();
    await source.mouse.move(300, 270, { steps: 5 });
    await source.mouse.up();
    assert.equal(await source.locator(".size").textContent(), "200 × 150");
    await source.locator(".handle[data-direction=se]").hover();
    await source.mouse.down();
    await source.mouse.move(340, 300, { steps: 3 });
    await source.mouse.up();
    assert.equal(await source.locator(".size").textContent(), "240 × 180");
    await source.locator("button", { hasText: "Save to Trilium" }).click();
    await toast("success").waitFor({ timeout: 20000 });
    assert.match(await toast("success").textContent(), /Saved to Trilium.*Open note.*Undo/s);
    const areaNote = await latest("screenshot");
    created.unshift(areaNote.noteId);
    assert.ok(areaNote.parentNoteIds.includes(parent.noteId));
    const scale = viewWidth / await source.evaluate(() => innerWidth);
    assert.deepEqual(pngSize(await imageBytes(areaNote.noteId)), [Math.round(240 * scale), Math.round(180 * scale)]);
    console.log("Area screenshot → drag, resize, cropped image under the chosen parent, success toast");
    await source.locator(".toast button", { hasText: "Undo" }).click();
    await source.locator(".toast", { hasText: "Clip removed" }).waitFor();
    assert.equal((await fetch(`${server}/etapi/notes/${areaNote.noteId}`, { headers: { Authorization: token } })).status, 404);
    console.log("Toast → Undo removes the clip");
    await dismissToasts();

    await select();
    page = await popup();
    await page.locator("#duplicate").waitFor();
    await page.locator("[data-mode=append]").click();
    assert.ok(await page.locator("#save").isDisabled());
    assert.ok(await page.locator("#tag-field").isHidden());
    await page.locator("#query").fill(parent.title);
    await page.locator("#results .item").first().click();
    await page.locator("#annotation").fill("Appended remark");
    await save(page, "selection", undefined, { appended: true });
    let parentContent = await (await api(`/notes/${parent.noteId}/content`)).text();
    assert.match(parentContent, /<h3>\d{4}-\d\d-\d\d \d\d:\d\d · <a href="[^"]+">127\.0\.0\.1<\/a><\/h3><p>Appended remark<\/p>.*Selected garden text/s);
    await page.locator("[data-position=top]").click();
    await page.locator("#append-heading").uncheck();
    await page.locator("#annotation").fill("");
    await save(page, "bookmark", undefined, { appended: true });
    parentContent = await (await api(`/notes/${parent.noteId}/content`)).text();
    assert.ok(parentContent.startsWith("<p><a href="), parentContent.slice(0, 80));
    assert.equal((await json(`/notes/${parent.noteId}`)).attributes.filter(a => a.name === "clipType").length, 0);
    console.log("Append → bottom with heading, top without; no labels added; duplicate banner shown");
    await page.close();

    for (const field of ["textarea", "input"]) {
      await source.locator(`#${field}`).evaluate(element => {
        element.focus();
        element.setSelectionRange("Unselected ".length, element.value.lastIndexOf(" unselected"));
      });
      page = await popup();
      await page.locator("[data-mode=new]").click();
      const formSelection = await save(page, "selection");
      assert.ok(formSelection.content.includes(`&lt;em&gt;${field} &amp; text&lt;/em&gt;`));
      assert.doesNotMatch(formSelection.content, /Unselected|unselected|<em>/);
      if (field === "textarea") {
        assert.match(formSelection.content, /&lt;\/em&gt;<br\s*\/?><br\s*\/?>&lt;strong&gt;next line&lt;\/strong&gt;/);
      }
      await page.close();
    }
    console.log("Textarea and input → escaped selected text with line breaks preserved");

    const command = name => worker.evaluate(async name => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await handleCommand(name, tab);
    }, name);
    await source.bringToFront();
    await command("toggle-highlight");
    await source.locator(".toolbar").waitFor();
    const mark = async id => {
      const box = await source.locator(id).boundingBox();
      if (await source.locator(id).evaluate(node => node.matches("a, a *"))) {
        // Dragging from inside a link starts a link drag instead of a selection.
        await source.locator(id).evaluate(node => {
          getSelection().selectAllChildren(node);
          node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        });
      } else {
        await source.mouse.move(box.x + 2, box.y + box.height / 2);
        await source.mouse.down();
        await source.mouse.move(box.x + 150, box.y + box.height / 2, { steps: 4 });
        await source.mouse.up();
      }
      await source.locator(".tip").waitFor();
    };
    await mark("#selected");
    await source.locator(".tip button", { hasText: "Highlight" }).click();
    assert.equal(await source.locator("mark[data-trilium-highlight]").count() > 0, true);
    await source.locator(".dot[title=Blue]").click();
    await mark("#link");
    await source.locator(".tip button", { hasText: "Add note" }).click();
    await source.locator(".tip input").fill("Follow up");
    await source.locator(".tip input").press("Enter");
    assert.equal(await source.locator(".toolbar .count").textContent(), "2 highlights");
    page = await popup();
    await page.locator("[data-kind=highlights]").click();
    await page.locator(".highlight-item").nth(1).waitFor();
    assert.match(await page.locator("#save-label").textContent(), /Save 2 highlights/);
    await page.close();
    await source.locator(".toolbar button", { hasText: "Save 2 to Trilium" }).click();
    await toast("success").waitFor({ timeout: 20000 });
    const highlights = await latest("highlights");
    created.unshift(highlights.noteId);
    const highlightContent = await (await api(`/notes/${highlights.noteId}/content`)).text();
    assert.match(highlightContent, /<blockquote><p><span style="background-color:#ffe58f">Selected garden/);
    assert.match(highlightContent, /background-color:#b3d4ff">Related.*<p>Follow up<\/p>/s);
    assert.match(highlightContent, /#:~:text=.*Show on page/);
    assert.equal(await source.locator(".toolbar button.primary").textContent(), "Saved");
    await source.keyboard.press("Escape");
    await source.locator(".toolbar").waitFor({ state: "detached" });
    await source.reload();
    await command("toggle-highlight");
    await source.locator(".toolbar").waitFor();
    assert.ok(await source.locator("mark[data-trilium-highlight]").count() >= 2);
    await command("toggle-highlight");
    await source.locator(".toolbar").waitFor({ state: "detached" });
    await dismissToasts();
    console.log("Highlight mode → colours, per-highlight note, grouped note with links, restored after reload");

    for (const [menuItemId, extra] of [
      ["article", {}], ["selection", { selectionText: "Selected garden text" }],
      ["bookmark", { linkUrl: `${url}/related` }], ["image", { srcUrl: `${url}/photo.png` }]
    ]) {
      const outcome = await worker.evaluate(async ({ menuItemId, extra }) => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        await chrome.storage.local.set({ settings: { ...(await getSettings()), warnDuplicates: false } });
        return handleContextMenu({ menuItemId, ...extra }, tab);
      }, { menuItemId, extra });
      assert.ok(outcome.result, outcome.error);
      const { note, content } = await verify(outcome.result.noteLink, menuItemId);
      if (menuItemId === "image") await verifyImage(note, content, png);
      if (menuItemId === "bookmark") assert.ok(content.includes(`${url}/related`));
      await toast("success").waitFor();
      await dismissToasts();
    }
    console.log("All four context-menu handlers wrote notes and showed a toast");

    const duplicate = await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await chrome.storage.local.set({ settings: { ...(await getSettings()), warnDuplicates: true } });
      return handleContextMenu({ menuItemId: "article" }, tab);
    });
    assert.ok(duplicate.duplicate, JSON.stringify(duplicate));
    await toast("warn").waitFor();
    const before = (await json(`/notes?search=${encodeURIComponent("#clipType = article")}`)).results.length;
    await source.locator(".toast button", { hasText: "Append to it" }).click();
    await toast("success").waitFor({ timeout: 20000 });
    assert.match(await toast("success").textContent(), /Added to note/);
    assert.equal((await json(`/notes?search=${encodeURIComponent("#clipType = article")}`)).results.length, before);
    assert.match(await (await api(`/notes/${duplicate.duplicate.noteId}/content`)).text(), /<h3>\d{4}-/);
    await dismissToasts();
    console.log("Duplicate warning toast → Append to it adds to the existing note");

    await worker.evaluate(async () => {
      const { connection } = await chrome.storage.local.get("connection");
      await chrome.storage.local.set({ saved: connection, connection: { ...connection, token: "wrong" } });
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await handleContextMenu({ menuItemId: "bookmark", linkUrl: tab.url }, tab);
    });
    await toast("error").waitFor();
    assert.match(await toast("error").textContent(), /Could not save.*Retry.*Settings/s);
    await worker.evaluate(async () => chrome.storage.local.set({ connection: (await chrome.storage.local.get("saved")).saved }));
    await source.locator(".toast button", { hasText: "Retry" }).click();
    await toast("success").waitFor({ timeout: 20000 });
    created.unshift((await latest("bookmark")).noteId);
    await dismissToasts();
    console.log("Error toast → Retry saves once the connection works");

    const panel = await browser.newPage();
    await panel.goto(`${base}/sidepanel.html`);
    await panel.locator("#view h3", { hasText: "Today" }).waitFor();
    assert.ok(await panel.locator("#view .item").count() >= 8);
    await panel.locator("[data-tab=notes]").click();
    await panel.locator(".tree .item", { hasText: parent.title }).click();
    assert.equal(await panel.locator("#selection-bar span").textContent(), parent.title);
    await panel.locator(".tree .row-wrap", { hasText: parent.title }).locator(".toggle").click();
    await panel.locator(".tree ul .item").first().waitFor();
    await panel.locator(".inline-form input").fill("Panel note");
    await panel.locator(".inline-form button").click();
    await panel.locator(".detail h2", { hasText: "Panel note" }).waitFor();
    const [panelNote] = (await json(`/notes?search=${encodeURIComponent("Panel note")}`)).results;
    assert.ok(panelNote.parentNoteIds.includes(parent.noteId));
    await panel.locator(".chip", { hasText: "Tag" }).click();
    await panel.locator(".inline-form input").fill("panel-tag");
    await panel.locator(".inline-form input").press("Enter");
    await panel.locator(".chip", { hasText: "#panel_tag" }).waitFor();
    await panel.locator(".actions button", { hasText: "Rename" }).click();
    await panel.locator(".inline-form input").fill("Panel renamed");
    await panel.locator(".inline-form input").press("Enter");
    await panel.locator(".detail h2", { hasText: "Panel renamed" }).waitFor();
    await panel.locator(".actions button", { hasText: "Pin" }).click();
    await panel.locator(".actions button", { hasText: "Unpin" }).waitFor();
    await panel.locator(".actions button", { hasText: "Move to" }).click();
    await panel.locator(".inline-form input").fill("My clipped article");
    await panel.locator(".detail .list .item").first().click();
    await panel.waitForFunction(text => document.querySelector(".detail p")?.textContent.includes(text), "My clipped article");
    const moved = await json(`/notes/${panelNote.noteId}`);
    assert.deepEqual(moved.parentNoteIds, [article.note.noteId]);
    assert.equal(moved.title, "Panel renamed");
    assert.ok(moved.attributes.some(a => a.name === "panel_tag"));
    await panel.locator("#query").fill("Panel renamed");
    await panel.locator("#view .item", { hasText: "Panel renamed" }).first().waitFor();
    await panel.locator(".filters .chip", { hasText: "Bookmarks" }).click();
    await panel.locator("#view h3", { hasText: /^0 results$/ }).waitFor();
    await panel.locator(".filters .chip", { hasText: "All" }).click();
    await panel.locator("#view .item", { hasText: "Panel renamed" }).first().click();
    await panel.locator(".actions button", { hasText: "Delete" }).click();
    await panel.locator(".notice button", { hasText: "Delete note" }).click();
    await panel.locator("#view .filters, #view h3").first().waitFor();
    assert.equal((await fetch(`${server}/etapi/notes/${panelNote.noteId}`, { headers: { Authorization: token } })).status, 404);
    await capture(panel.locator("body"), "sidepanel");
    console.log("Side panel → recent clips, tree, create, tag, rename, pin, move, search filters, delete");
  } finally {
    for (const note of created) await api(`/notes/${note}`, "DELETE").catch(error => console.warn(error.message));
    if (token) await api("/auth/logout", "POST").catch(error => console.warn(error.message));
    await browser?.close();
    fixture.close();
    await rm(folder, { force: true, recursive: true });
    await rm(extension, { force: true, recursive: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
