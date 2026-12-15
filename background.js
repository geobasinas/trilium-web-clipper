"use strict";

if (typeof importScripts === "function") importScripts("etapi.js");

const clipKinds = new Set(["article", "selection", "bookmark", "screenshot", "image", "highlights"]);
const menus = [
  ["article", "Clip page article to Trilium", "page"],
  ["selection", "Clip selection to Trilium", "selection"],
  ["bookmark", "Save link to Trilium", "link"],
  ["image", "Save image to Trilium", "image"],
  ["area", "Screenshot an area to Trilium", "page"],
  ["highlight", "Highlight mode", "page"]
];
const highlightColors = { yellow: "#ffe58f", green: "#b7ebc6", pink: "#ffc2d6", blue: "#b3d4ff" };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

ext.runtime.onInstalled.addListener(() => {
  ext.contextMenus.removeAll(() => {
    for (const [id, title, context] of menus) {
      ext.contextMenus.create({ id, title, contexts: [context], documentUrlPatterns: ["http://*/*", "https://*/*"] });
    }
  });
  ext.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: false }).catch(() => {});
});

function inPage(tabId, files, func, args = []) {
  return ext.scripting.executeScript({ target: { tabId }, files }).then(() => func &&
    ext.scripting.executeScript({ target: { tabId }, func, args })).then(results => results?.[0]?.result);
}

async function toast(tabId, data) {
  try {
    await inPage(tabId, ["inpage.js"], data => triliumToast(data), [data]);
    return true;
  } catch {
    return false;
  }
}

async function remember(key, value) {
  const store = ext.storage.session ?? ext.storage.local;
  const { pending = {} } = await store.get("pending");
  for (const old of Object.keys(pending).slice(0, -5)) delete pending[old];
  pending[key] = value;
  await store.set({ pending });
}

async function recall(key) {
  const store = ext.storage.session ?? ext.storage.local;
  const { pending = {} } = await store.get("pending");
  const value = pending[key];
  delete pending[key];
  await store.set({ pending });
  return value;
}

async function clipFromPage(clip, { checked = false } = {}) {
  const id = clip.id ??= crypto.randomUUID();
  const { tabId } = clip;
  const settings = await getSettings();
  let outcome;
  let shown = false;
  await ext.action.setBadgeText({ text: "…" });
  try {
    if (!checked && !clip.destination && settings.warnDuplicates && ["article", "selection"].includes(clip.kind)) {
      const [existing] = await findDuplicates(await getConnection(), clip.pageUrl).catch(() => []);
      if (existing) {
        await remember(id, clip);
        if (await toast(tabId, {
          id, state: "warn", title: "You clipped this page before", text: existing.title,
          actions: [
            { label: "Append to it", message: { operation: "resolve", id, noteId: existing.noteId, title: existing.title } },
            { label: "Save as new", message: { operation: "resolve", id } }
          ]
        })) {
          await ext.action.setBadgeText({ text: "" });
          return { duplicate: existing };
        }
        await recall(id);
      }
    }
    shown = await toast(tabId, { id, state: "pending", title: "Saving to Trilium…" });
    const result = await saveClip(clip);
    outcome = { result };
    const actions = [{ label: "Open note", href: result.noteLink }];
    if (!result.appended) actions.push({ label: "Undo", message: { operation: "undo", noteId: result.noteId } });
    shown = await toast(tabId, {
      id, state: "success", title: result.appended ? "Added to note" : "Saved to Trilium", text: result.title, actions
    });
    if (settings.afterSave === "open") await ext.tabs.create({ url: result.noteLink });
  } catch (error) {
    outcome = { error: error.message };
    await remember(id, clip);
    shown = await toast(tabId, {
      id, state: "error", title: "Could not save", text: error.message,
      actions: [{ label: "Retry", message: { operation: "resolve", id, retry: true } }, { label: "Settings", message: { operation: "settings" } }]
    });
  }
  if (shown) {
    await ext.action.setBadgeText({ text: "" });
  } else {
    await ext.storage.local.set({ contextOutcome: outcome });
    await ext.action.setBadgeBackgroundColor({ color: outcome.error ? "#b91c1c" : "#646464" });
    await ext.action.setBadgeText({ text: outcome.error ? "!" : "✓" });
  }
  return outcome;
}

async function startArea(tabId, options = {}) {
  await inPage(tabId, ["inpage.js", "area.js"], options => triliumArea(options), [options]);
}

async function highlightMode(tabId, action = "toggle", value) {
  const settings = await getSettings();
  return inPage(tabId, ["inpage.js", "highlight.js"], (action, value, settings) => triliumHighlight(action, value, settings),
    [action, value ?? null, { color: settings.highlightColor, restore: settings.restoreHighlights }]);
}

function fromTab(tab, extra = {}) {
  return { tabId: tab.id, windowId: tab.windowId, pageUrl: tab.url, pageTitle: tab.title, ...extra };
}

async function handleContextMenu(info, tab) {
  const kind = info.menuItemId;
  if (!tab) return;
  if (kind === "area") return startArea(tab.id);
  if (kind === "highlight") return highlightMode(tab.id, "start");
  if (!clipKinds.has(kind)) return;
  return clipFromPage(fromTab(tab, {
    kind, pageUrl: info.frameUrl || info.pageUrl || tab.url,
    title: kind === "bookmark" ? info.linkText || info.linkUrl : undefined,
    linkUrl: info.linkUrl, imageUrl: info.srcUrl, frameId: info.frameId,
    selectedText: info.selectionText
  }));
}

ext.contextMenus.onClicked.addListener(handleContextMenu);

async function handleCommand(command, tab) {
  tab ??= (await ext.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab) return;
  if (command === "clip-article") return clipFromPage(fromTab(tab, { kind: "article" }));
  if (command === "area-screenshot") return startArea(tab.id);
  if (command === "toggle-highlight") return highlightMode(tab.id);
}

ext.commands.onCommand.addListener((command, tab) => { handleCommand(command, tab).catch(console.error); });

const pageOperations = {
  save: message => saveClip(message.clip),
  search: message => findParents(message.search),
  area: message => startArea(message.tabId, message.options),
  highlight: message => highlightMode(message.tabId, message.action, message.value),
  clip: message => clipFromPage(message.clip, { checked: true }),
  undo: message => undo(message.noteId),
  duplicates: async message => findDuplicates(await getConnection(), message.url),
  recent: async () => searchNotes(await getConnection(), "#clipType", { limit: 40, orderBy: "utcDateCreated", orderDirection: "desc" }),
  find: async message => {
    const filters = [message.clipType && `#clipType = ${message.clipType}`, message.tag && `#${message.tag}`].filter(Boolean);
    return searchNotes(await getConnection(), [message.search.trim(), ...filters].join(" "), { limit: 30 });
  },
  children: message => children(message.noteId),
  note: message => noteDetails(message.noteId),
  create: message => createNote(message.parentNoteId, message.title),
  rename: async message => {
    const title = String(message.title ?? "").trim();
    if (!title) throw new Error("Enter a title.");
    await request(await getConnection(), `/notes/${encodeURIComponent(message.noteId)}`, { method: "PATCH", json: { title } });
    noteCache.delete(message.noteId);
  },
  remove: async message => {
    if (["root", "none"].includes(message.noteId) || message.noteId.startsWith("_")) throw new Error("This note cannot be deleted.");
    await request(await getConnection(), `/notes/${encodeURIComponent(message.noteId)}`, { method: "DELETE", response: "none" });
    noteCache.clear();
  },
  move: message => moveNote(message.noteId, message.parentNoteId),
  addLabel: async message => {
    const [name] = labelsFrom(message.name);
    if (!name) throw new Error("Enter a tag.");
    await request(await getConnection(), "/attributes", {
      method: "POST", json: { noteId: message.noteId, type: "label", name, value: "", isInheritable: false }
    });
    noteCache.delete(message.noteId);
  },
  removeLabel: async message => {
    await request(await getConnection(), `/attributes/${encodeURIComponent(message.attributeId)}`, { method: "DELETE", response: "none" });
    noteCache.delete(message.noteId);
  }
};

async function children(noteId) {
  const connection = await getConnection();
  const parent = describeNote(await getNote(connection, noteId, true));
  const notes = await Promise.all(parent.childNoteIds.slice(0, 200).map(id => getNote(connection, id, true).then(describeNote, () => null)));
  return notes.filter(Boolean);
}

async function noteDetails(noteId) {
  const connection = await getConnection();
  const raw = await getNote(connection, noteId, true);
  const note = describeNote(raw);
  note.path = await notePath(connection, raw);
  note.link = `${connection.server}/#root/${noteId}`;
  note.preview = "";
  if (note.type === "text") {
    const content = await request(connection, `/notes/${encodeURIComponent(noteId)}/content`, { response: "text" }).catch(() => "");
    note.preview = content.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/\s+/g, " ").trim().slice(0, 400);
  }
  const kids = await Promise.all(note.childNoteIds.slice(0, 50).map(id => getNote(connection, id).then(describeNote, () => null)));
  note.children = kids.filter(Boolean);
  return note;
}

async function createNote(parentNoteId, title) {
  const connection = await getConnection();
  title = String(title ?? "").trim();
  if (!title) throw new Error("Enter a title.");
  parentNoteId ||= (await request(connection, `/calendar/days/${localDay()}`)).noteId;
  const { note } = await request(connection, "/create-note", { method: "POST", json: { parentNoteId, title, type: "text", content: "" } });
  noteCache.delete(parentNoteId);
  return describeNote(note);
}

async function moveNote(noteId, parentNoteId) {
  const connection = await getConnection();
  const note = await getNote(connection, noteId, true);
  if (noteId === parentNoteId) throw new Error("A note cannot be moved into itself.");
  if (note.parentNoteIds.includes(parentNoteId)) return;
  if (note.parentBranchIds?.length > 1) throw new Error("This note is cloned in several places. Move it in Trilium.");
  const seen = new Set();
  for (let queue = [parentNoteId]; queue.length;) {
    const id = queue.pop();
    if (id === noteId) throw new Error("A note cannot be moved into one of its own sub-notes.");
    if (seen.has(id) || id === "root") continue;
    seen.add(id);
    queue.push(...(await getNote(connection, id, true)).parentNoteIds ?? []);
  }
  const old = note.parentBranchIds?.[0];
  await request(connection, "/branches", { method: "POST", json: { noteId, parentNoteId } });
  if (old) await request(connection, `/branches/${encodeURIComponent(old)}`, { method: "DELETE", response: "none" });
  noteCache.clear();
}

const contentOperations = {
  async capture(message, sender) {
    const clip = fromTab(sender.tab, {
      ...message.options, kind: "screenshot", capture: message.mode, rect: message.rect, pageUrl: sender.tab.url || sender.url
    });
    if (message.copy) return encode(await captureImage(clip, { imageFormat: "png" }));
    return clipFromPage(clip);
  },
  highlights: (message, sender) => clipFromPage(fromTab(sender.tab, {
    kind: "highlights", highlights: message.highlights, pageUrl: sender.tab.url || sender.url
  })).then(async outcome => {
    if (outcome.result) await highlightMode(sender.tab.id, "saved").catch(() => {});
    return outcome;
  }),
  async resolve(message, sender) {
    const clip = await recall(message.id);
    if (!clip) throw new Error("This clip expired. Try again.");
    clip.tabId = sender.tab.id;
    if (message.noteId) clip.destination = { mode: "append", noteId: message.noteId, title: message.title };
    return clipFromPage(clip, { checked: true });
  },
  undo: message => undo(message.noteId),
  settings: () => ext.runtime.openOptionsPage()
};

ext.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== ext.runtime.id || !message?.operation) return false;
  const internal = sender.url?.startsWith(ext.runtime.getURL(""));
  const operation = internal ? pageOperations[message.operation] : sender.tab && contentOperations[message.operation];
  if (!operation) return false;
  Promise.resolve().then(() => operation(message, sender))
    .then(result => respond({ result }), error => respond({ error: error.message }));
  return true;
});

async function findParents(search) {
  return searchNotes(await getConnection(), search.trim(), { limit: 20 });
}

async function undo(noteId) {
  const store = ext.storage.session ?? ext.storage.local;
  const { undoable = [] } = await store.get("undoable");
  if (!undoable.includes(noteId)) throw new Error("This clip can no longer be undone here. Delete it in Trilium.");
  await request(await getConnection(), `/notes/${encodeURIComponent(noteId)}`, { method: "DELETE", response: "none" });
  await store.set({ undoable: undoable.filter(id => id !== noteId) });
}

async function extract(clip) {
  const target = { tabId: clip.tabId };
  if (Number.isInteger(clip.frameId)) target.frameIds = [clip.frameId];
  else if (clip.kind === "selection") target.allFrames = true;
  try {
    const files = clip.kind === "article" ? ["vendor/Readability.js", "extract.js"] : ["extract.js"];
    await ext.scripting.executeScript({ target, files });
    const results = await ext.scripting.executeScript({
      target, func: (kind, url) => triliumExtract(kind, url), args: [clip.kind, clip.imageUrl ?? null]
    });
    const data = results.find(item => item.result)?.result;
    if (data) return data;
    if (clip.selectedText) return { html: `<p>${html(clip.selectedText)}</p>` };
    if (clip.kind === "selection") throw new Error("Select some content on the page before clipping.");
    if (clip.kind === "article") throw new Error("No readable article was found. Try Clip selection or Save bookmark.");
    throw new Error("This image could not be clipped.");
  } catch (error) {
    if (clip.selectedText) return { html: `<p>${html(clip.selectedText)}</p>` };
    if (clip.kind === "image" && webUrl(clip.imageUrl)) {
      return { html: `<p><img src="${html(webUrl(clip.imageUrl).href)}" alt="Clipped image"></p>`, remoteOnly: true };
    }
    throw new Error(error.message || "The browser would not let the clipper read this page.");
  }
}

function labelsFrom(tags = "") {
  const names = [...new Set(tags.split(",").map(tag => tag.trim().replace(/^#/, "").replace(/-/g, "_")).filter(Boolean))];
  if (names.length > 20 || names.some(name => !/^[\p{L}\p{N}_:]{1,60}$/u.test(name))) {
    throw new Error("Use up to 20 comma-separated tags with letters, numbers, underscores, colons, or hyphens.");
  }
  return names.filter(name => !["clipType", "pageUrl"].includes(name));
}

function decode(data) {
  const match = /^data:(image\/(?:png|jpeg|gif|webp|avif|bmp));base64,([a-z0-9+/=]+)$/i.exec(data);
  if (!match) throw new Error("The image format could not be uploaded.");
  return { mime: match[1].toLowerCase(), bytes: Uint8Array.from(atob(match[2]), byte => byte.charCodeAt(0)) };
}

function encode({ mime, bytes }) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(text)}`;
}

let lastShot = 0;

async function shot(clip, format = "png") {
  const matches = async () => {
    const [tab] = await ext.tabs.query({ active: true, windowId: clip.windowId });
    return tab?.id === clip.tabId && (!tab.url || !clip.pageUrl || tab.url === clip.pageUrl);
  };
  if (!await matches()) throw new Error("The page changed. Open the clipper from the tab you want to capture.");
  // Browsers limit how often the visible tab can be captured.
  await sleep(lastShot + 600 - Date.now());
  lastShot = Date.now();
  const image = await ext.tabs.captureVisibleTab(clip.windowId, { format, quality: 90 });
  if (!await matches()) throw new Error("The active tab changed while capturing. Try again.");
  return image;
}

const bitmap = async data => createImageBitmap(await (await fetch(data)).blob());

async function fromCanvas(canvas, format) {
  const mime = format === "jpeg" ? "image/jpeg" : "image/png";
  const blob = await canvas.convertToBlob({ type: mime, quality: 0.9 });
  return { mime, bytes: new Uint8Array(await blob.arrayBuffer()) };
}

async function captureArea(clip, format) {
  const { x, y, width, height, viewport } = clip.rect ?? {};
  if (![x, y, width, height, viewport].every(Number.isFinite) || width < 4 || height < 4) {
    throw new Error("Select an area on the page first.");
  }
  const source = await bitmap(await shot(clip));
  const scale = source.width / viewport;
  const canvas = new OffscreenCanvas(Math.round(width * scale), Math.round(height * scale));
  canvas.getContext("2d").drawImage(source, -Math.round(x * scale), -Math.round(y * scale));
  return fromCanvas(canvas, format);
}

async function captureFull(clip, format, progress) {
  const run = (func, args = []) => ext.scripting.executeScript({ target: { tabId: clip.tabId }, func, args })
    .then(results => results[0].result);
  const page = await run(() => {
    const root = document.scrollingElement || document.documentElement;
    const snap = [document.documentElement, document.body].filter(Boolean).map(node =>
      [node, node.style.getPropertyValue("scroll-snap-type"), node.style.getPropertyPriority("scroll-snap-type")]);
    globalThis.triliumFullPage = { x: scrollX, y: scrollY, behavior: root.style.scrollBehavior, hidden: [], snap };
    root.style.scrollBehavior = "auto";
    // Scroll snapping would skip rows between captures.
    for (const [node] of snap) node.style.setProperty("scroll-snap-type", "none", "important");
    return { height: root.scrollHeight, view: innerHeight, viewport: innerWidth, width: document.documentElement.clientWidth };
  });
  const maxPixels = 16000;
  let canvas, context, scale, limit = page.height, truncated = false;
  try {
    for (let top = 0, index = 0; top < limit; top += page.view, index++) {
      const y = await run(async (top, hide) => {
        if (hide) {
          for (const node of document.querySelectorAll("body *")) {
            if (["fixed", "sticky"].includes(getComputedStyle(node).position)) {
              triliumFullPage.hidden.push([node, node.style.getPropertyValue("visibility"), node.style.getPropertyPriority("visibility")]);
              node.style.setProperty("visibility", "hidden", "important");
            }
          }
        }
        scrollTo(0, top);
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 120))));
        return scrollY;
      }, [Math.min(top, Math.max(0, limit - page.view)), index === 1]);
      const frame = await bitmap(await shot(clip));
      if (!canvas) {
        scale = frame.width / page.viewport;
        if (page.height * scale > maxPixels) {
          limit = Math.floor(maxPixels / scale);
          truncated = true;
        }
        canvas = new OffscreenCanvas(Math.round(page.width * scale), Math.round(limit * scale));
        context = canvas.getContext("2d");
      }
      context.drawImage(frame, 0, Math.round(y * scale));
      progress("capture", `${Math.min(index + 1, Math.ceil(limit / page.view))} of ${Math.ceil(limit / page.view)}`);
    }
  } finally {
    await run(() => {
      const { x, y, behavior, hidden, snap } = triliumFullPage;
      for (const [node, value, priority] of snap) {
        if (value) node.style.setProperty("scroll-snap-type", value, priority);
        else node.style.removeProperty("scroll-snap-type");
      }
      for (const [node, value, priority] of hidden) {
        if (value) node.style.setProperty("visibility", value, priority);
        else node.style.removeProperty("visibility");
      }
      scrollTo(x, y);
      (document.scrollingElement || document.documentElement).style.scrollBehavior = behavior;
      delete globalThis.triliumFullPage;
    }).catch(() => {});
  }
  return { ...await fromCanvas(canvas, format), truncated };
}

async function captureImage(clip, settings, progress = () => {}) {
  const mode = clip.capture ?? settings.screenshotMode;
  const format = settings.imageFormat === "jpeg" ? "jpeg" : "png";
  // Keep the clipper's own toasts and toolbars out of the picture.
  const overlays = hidden => ext.scripting.executeScript({ target: { tabId: clip.tabId }, args: [hidden], func: async hidden => {
    for (const host of document.querySelectorAll("[data-trilium-clipper]")) host.style.visibility = hidden ? "hidden" : "";
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 50))));
  } }).catch(() => {});
  await overlays(true);
  try {
    if (mode === "area") return await captureArea(clip, format);
    if (mode === "full") return await captureFull(clip, format, progress);
    return decode(await shot(clip, format));
  } finally {
    await overlays(false);
  }
}

function imageTitle(url, mime) {
  const name = webUrl(url)?.pathname.split("/").pop();
  try {
    if (name) return decodeURIComponent(name).slice(0, 100).replace(/[\x00-\x1f/\\]/g, "-");
  } catch {}
  return `Image.${mime.split("/")[1]}`;
}

async function uploadImage(connection, ownerId, image, filename, created = []) {
  const { mime, bytes } = typeof image === "string" ? decode(image) : image;
  const title = filename || `Image.${mime.split("/")[1]}`;
  const { attachmentId } = await request(connection, "/attachments", {
    method: "POST", json: { ownerId, role: "image", mime, title }
  });
  const path = `/attachments/${attachmentId}`;
  try {
    await request(connection, `${path}/content`, { method: "PUT", type: "application/octet-stream", body: bytes, response: "none" });
  } catch (error) {
    await request(connection, path, { method: "DELETE", response: "none" }).catch(() => {});
    throw error;
  }
  created.push(attachmentId);
  return `api/attachments/${attachmentId}/image/${encodeURIComponent(title)}`;
}

function fragmentLink(source, text) {
  const words = text.split(/\s+/).filter(Boolean);
  const part = value => encodeURIComponent(value).replace(/-/g, "%2D");
  const target = words.length > 10 ? `${part(words.slice(0, 5).join(" "))},${part(words.slice(-5).join(" "))}` : part(words.join(" "));
  return `${source.href.split("#")[0]}#:~:text=${target}`;
}

function highlightsHtml(items, source, links) {
  if (!Array.isArray(items) || !items.length) throw new Error("Highlight something on the page first.");
  if (items.length > 500) throw new Error("Save at most 500 highlights at a time.");
  return items.map(item => {
    const text = String(item.text ?? "").trim().slice(0, 5000);
    if (!text) return "";
    let block = `<blockquote><p><span style="background-color:${highlightColors[item.color] ?? highlightColors.yellow}">${html(text)}</span></p></blockquote>`;
    if (item.note?.trim()) block += `<p>${html(String(item.note).trim().slice(0, 2000))}</p>`;
    if (links) block += `<p><a href="${html(fragmentLink(source, text))}">Show on page</a></p>`;
    return block;
  }).join("");
}

async function saveClip(clip) {
  const { kind, title, pageUrl } = clip;
  if (!clipKinds.has(kind)) throw new Error("Unknown clip type.");
  const settings = await getSettings();
  const connection = await getConnection();
  const { destination: previous, recents = [] } = await ext.storage.local.get(["destination", "recents"]);
  const destination = clip.destination ?? (settings.destination === "last" ? previous : null) ?? { mode: "today" };
  const append = destination.mode === "append";
  const labels = append ? [] : labelsFrom(clip.tags ?? settings.tags);
  const progress = (step, detail) => { ext.runtime.sendMessage({ progress: { id: clip.id, step, detail } }).catch(() => {}); };
  progress("extract");
  let extracted;
  let page;
  if (kind !== "bookmark" && kind !== "screenshot" && kind !== "highlights") {
    extracted = await extract(clip);
  } else if (!clip.linkUrl) {
    page = await ext.tabs.get(clip.tabId);
  }
  const source = webUrl(extracted?.pageUrl ?? page?.url ?? pageUrl);
  if (!source) throw new Error("Open an HTTP or HTTPS page before clipping.");
  const pageTitle = extracted?.pageTitle ?? page?.title ?? clip.pageTitle;
  const heading = title?.trim() || pageTitle?.trim() || source.hostname;
  let content;
  let image;
  if (kind === "bookmark") {
    const link = webUrl(clip.linkUrl || source.href);
    if (!link) throw new Error("Only HTTP and HTTPS bookmarks are supported.");
    content = `<p><a href="${html(link.href)}">${html(heading)}</a></p><p>${html(link.href)}</p>`;
  } else if (kind === "highlights") {
    content = highlightsHtml(clip.highlights, source, settings.highlightLinks);
  } else if (kind === "screenshot") {
    progress("capture");
    image = await captureImage({ ...clip, pageUrl: page?.url ? source.href : undefined }, settings, progress);
  } else {
    content = extracted.html;
  }

  const now = new Date();
  const stamp = `${localDay(now)} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const link = `<a href="${html(source.href)}">${html(source.href)}</a>`;
  const comment = clip.note?.trim() ? `<p>${html(clip.note.trim()).replace(/\r?\n/g, "<br>")}</p>` : "";
  let footer = `<p>Source: ${link}</p>`;
  if (kind === "screenshot") footer = settings.screenshotCaption ? `<p>Source: ${link} · Captured ${stamp}</p>` : "";
  const uploads = Boolean(image || extracted?.images?.length);
  progress("note");
  let noteId;
  let target;
  if (append) {
    target = await request(connection, `/notes/${encodeURIComponent(destination.noteId)}`);
    if (target.type !== "text") throw new Error("Clips can only be added to text notes.");
    noteId = target.noteId;
  } else {
    const parentId = destination.mode === "parent" ? destination.noteId :
      (await request(connection, `/calendar/days/${localDay()}`)).noteId;
    if (!parentId) throw new Error("Choose a parent note to save under.");
    ({ note: { noteId } } = await request(connection, "/create-note", {
      method: "POST", json: { parentNoteId: parentId, title: heading, type: "text", content: uploads ? "" : comment + content + footer }
    }));
  }
  const noteLink = `${connection.server}/#root/${noteId}`;
  let remoteImages = Number(extracted?.remoteOnly ?? false);
  const attachments = [];
  try {
    if (image) {
      progress("images", "1 of 1");
      const extension = image.mime === "image/jpeg" ? "jpg" : "png";
      const src = await uploadImage(connection, noteId, image, `Screenshot.${extension}`, attachments);
      content = `<p><img src="${html(src)}" alt="Screenshot"></p>`;
      if (image.truncated) content += "<p>This page was too long to capture in full; the screenshot stops early.</p>";
    } else if (extracted?.images?.length) {
      const resolved = new Map();
      const total = new Set(extracted.images.filter(url => extracted.assets[url])).size;
      let done = 0;
      if (total) progress("images", `0 of ${total}`);
      const replacements = await Promise.all(extracted.images.map(async url => {
        if (!resolved.has(url)) {
          const asset = extracted.assets[url];
          const mime = asset?.slice(5).split(";")[0];
          resolved.set(url, asset ? uploadImage(connection, noteId, asset, imageTitle(url, mime), attachments).catch(() => null)
            .finally(() => progress("images", `${++done} of ${total}`)) : Promise.resolve(null));
        }
        const local = await resolved.get(url);
        if (!local) remoteImages++;
        return local || (webUrl(url) ? url : "about:blank");
      }));
      const pattern = new RegExp(`src="${extracted.marker}(\\d+)"`, "g");
      content = content.replace(pattern, (_, index) => `src="${html(replacements[index])}"`);
    }
    if (append) {
      const path = `/notes/${noteId}/content`;
      const existing = await request(connection, path, { response: "text" });
      const block = destination.heading === false ? comment + content + footer :
        `<h3>${html(stamp)} · <a href="${html(source.href)}">${html(source.hostname)}</a></h3>${comment}${content}`;
      await request(connection, path, {
        method: "PUT", type: "text/plain", body: destination.position === "top" ? block + existing : existing + block, response: "none"
      });
    } else {
      if (uploads) {
        await request(connection, `/notes/${noteId}/content`, { method: "PUT", type: "text/plain", body: comment + content + footer, response: "none" });
      }
      progress("tags");
      for (const [name, value] of [["clipType", kind], ["pageUrl", source.href], ...labels.map(name => [name, ""])]) {
        await request(connection, "/attributes", { method: "POST", json: { noteId, type: "label", name, value, isInheritable: false } });
      }
    }
  } catch (error) {
    if (append) {
      for (const id of attachments) await request(connection, `/attachments/${id}`, { method: "DELETE", response: "none" }).catch(() => {});
      throw error;
    }
    try {
      await request(connection, `/notes/${noteId}`, { method: "DELETE", response: "none" });
    } catch {
      throw new Error(`Clip did not finish and could not be removed. Check note ${noteId} in Trilium. ${error.message}`);
    }
    throw error;
  }
  if (clip.destination && !append) await ext.storage.local.set({ destination });
  if (destination.noteId) {
    const entry = { noteId: destination.noteId, title: append ? target.title : destination.title };
    await ext.storage.local.set({ recents: [entry, ...recents.filter(item => item.noteId !== entry.noteId)].slice(0, 4) });
  }
  if (!append) {
    const store = ext.storage.session ?? ext.storage.local;
    const { undoable = [] } = await store.get("undoable");
    await store.set({ undoable: [...undoable, noteId].slice(-20) });
  }
  return { noteId, noteLink, remoteImages, title: append ? target.title : heading, appended: append };
}
