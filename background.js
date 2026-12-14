"use strict";

if (typeof importScripts === "function") importScripts("etapi.js");

const clipKinds = new Set(["article", "selection", "bookmark", "screenshot", "image"]);
const menus = [
  ["article", "Clip page article to Trilium", "page"],
  ["selection", "Clip selection to Trilium", "selection"],
  ["bookmark", "Save link to Trilium", "link"],
  ["image", "Save image to Trilium", "image"]
];

ext.runtime.onInstalled.addListener(() => {
  ext.contextMenus.removeAll(() => {
    for (const [id, title, context] of menus) {
      ext.contextMenus.create({ id, title, contexts: [context], documentUrlPatterns: ["http://*/*", "https://*/*"] });
    }
  });
});

async function handleContextMenu(info, tab) {
  const kind = info.menuItemId;
  if (!clipKinds.has(kind) || !tab) return;
  await ext.action.setBadgeText({ text: "…" });
  let outcome;
  try {
    outcome = { result: await saveClip({
      kind, tabId: tab.id, windowId: tab.windowId,
      pageUrl: info.frameUrl || info.pageUrl || tab.url,
      title: kind === "bookmark" ? info.linkText || info.linkUrl : undefined,
      pageTitle: tab.title,
      linkUrl: info.linkUrl, imageUrl: info.srcUrl, frameId: info.frameId,
      selectedText: info.selectionText
    }) };
  } catch (error) {
    outcome = { error: error.message };
  }
  await ext.storage.local.set({ contextOutcome: outcome });
  await ext.action.setBadgeBackgroundColor({ color: outcome.error ? "#b91c1c" : "#147658" });
  await ext.action.setBadgeText({ text: outcome.error ? "!" : "✓" });
}

ext.contextMenus.onClicked.addListener(handleContextMenu);

ext.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== ext.runtime.id || sender.url !== ext.runtime.getURL("popup.html")) return false;
  let operation;
  if (message.operation === "save") operation = saveClip(message.clip);
  else if (message.operation === "search") operation = findParents(message.search);
  else return false;
  operation.then(result => respond({ result }), error => respond({ error: error.message }));
  return true;
});

async function findParents(search) {
  const connection = await getConnection();
  const query = new URLSearchParams({ search: search.trim(), fastSearch: "true", limit: "20" });
  const { results } = await request(connection, `/notes?${query}`);
  return results.map(({ noteId, title }) => ({ noteId, title }));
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

async function capture(clip) {
  const matches = async () => {
    const [tab] = await ext.tabs.query({ active: true, windowId: clip.windowId });
    return tab?.id === clip.tabId && tab.url === clip.pageUrl;
  };
  if (!await matches()) throw new Error("The page changed. Open the clipper from the tab you want to capture.");
  const image = await ext.tabs.captureVisibleTab(clip.windowId, { format: "png" });
  if (!await matches()) throw new Error("The active tab changed while capturing. Try again.");
  return image;
}

function imageTitle(url, mime) {
  const name = webUrl(url)?.pathname.split("/").pop();
  try {
    if (name) return decodeURIComponent(name).slice(0, 100).replace(/[\x00-\x1f/\\]/g, "-");
  } catch {}
  return `Image.${mime.split("/")[1]}`;
}

async function uploadImage(connection, ownerId, data, filename) {
  const match = /^data:(image\/(?:png|jpeg|gif|webp|avif|bmp));base64,([a-z0-9+/=]+)$/i.exec(data);
  if (!match) throw new Error("The image format could not be uploaded.");
  const [, mime, encoded] = match;
  const title = filename || `Image.${mime.split("/")[1]}`;
  const { attachmentId } = await request(connection, "/attachments", {
    method: "POST", json: { ownerId, role: "image", mime, title }
  });
  const path = `/attachments/${attachmentId}`;
  try {
    await request(connection, `${path}/content`, {
      method: "PUT", type: "application/octet-stream", body: Uint8Array.from(atob(encoded), byte => byte.charCodeAt(0)),
      response: "none"
    });
  } catch (error) {
    await request(connection, path, { method: "DELETE", response: "none" }).catch(() => {});
    throw error;
  }
  return `api/attachments/${attachmentId}/image/${encodeURIComponent(title)}`;
}

async function saveClip(clip) {
  const { kind, title, pageUrl } = clip;
  if (!clipKinds.has(kind)) throw new Error("Unknown clip type.");
  const labels = labelsFrom(clip.tags);
  const connection = await getConnection();
  const { destination: previous } = await ext.storage.local.get("destination");
  const destination = clip.destination ?? previous ?? { mode: "today" };
  let extracted;
  let page;
  if (kind !== "bookmark" && kind !== "screenshot") {
    extracted = await extract(clip);
  } else if (!clip.linkUrl) {
    page = await ext.tabs.get(clip.tabId);
  }
  const source = webUrl(extracted?.pageUrl ?? page?.url ?? pageUrl);
  if (!source) throw new Error("Open an HTTP or HTTPS page before clipping.");
  const pageTitle = extracted?.pageTitle ?? page?.title ?? clip.pageTitle;
  const heading = title?.trim() || pageTitle?.trim() || source.hostname;
  let content;
  let screenshot;
  if (kind === "bookmark") {
    const link = webUrl(clip.linkUrl || source.href);
    if (!link) throw new Error("Only HTTP and HTTPS bookmarks are supported.");
    content = `<p><a href="${html(link.href)}">${html(heading)}</a></p><p>${html(link.href)}</p>`;
    if (clip.note?.trim()) content += `<p>${html(clip.note.trim()).replace(/\r?\n/g, "<br>")}</p>`;
  } else if (kind === "screenshot") {
    screenshot = await capture({ ...clip, pageUrl: source.href });
  } else {
    content = extracted.html;
  }

  const parentId = destination.mode === "parent" ? destination.noteId :
    (await request(connection, `/calendar/days/${localDay()}`)).noteId;
  if (!parentId) throw new Error("Choose a parent note to save under.");
  const sourceLink = `<p>Source: <a href="${html(source.href)}">${html(source.href)}</a></p>`;
  const { note: { noteId } } = await request(connection, "/create-note", {
    method: "POST", json: { parentNoteId: parentId, title: heading, type: "text", content: content && !extracted?.images?.length ? content + sourceLink : "" }
  });
  const noteLink = `${connection.server}/#root/${noteId}`;
  let remoteImages = Number(extracted?.remoteOnly ?? false);
  try {
    if (screenshot) {
      const src = await uploadImage(connection, noteId, screenshot, "Screenshot.png");
      content = `<p><img src="${html(src)}" alt="Visible tab screenshot"></p>`;
    } else if (extracted?.images?.length) {
      const resolved = new Map();
      const replacements = await Promise.all(extracted.images.map(async url => {
        if (!resolved.has(url)) {
          const asset = extracted.assets[url];
          const mime = asset?.slice(5).split(";")[0];
          resolved.set(url, asset ?
            uploadImage(connection, noteId, asset, imageTitle(url, mime)).catch(() => null) : Promise.resolve(null));
        }
        const local = await resolved.get(url);
        if (!local) remoteImages++;
        return local || (webUrl(url) ? url : "about:blank");
      }));
      const pattern = new RegExp(`src="${extracted.marker}(\\d+)"`, "g");
      content = content.replace(pattern, (_, index) => `src="${html(replacements[index])}"`);
    }
    if (screenshot || extracted?.images?.length) {
      await request(connection, `/notes/${noteId}/content`, { method: "PUT", type: "text/plain", body: content + sourceLink, response: "none" });
    }
    for (const [name, value] of [["clipType", kind], ["pageUrl", source.href], ...labels.map(name => [name, ""])]) {
      await request(connection, "/attributes", { method: "POST", json: { noteId, type: "label", name, value, isInheritable: false } });
    }
  } catch (error) {
    try {
      await request(connection, `/notes/${noteId}`, { method: "DELETE", response: "none" });
    } catch {
      throw new Error(`Clip did not finish and could not be removed. Check note ${noteId} in Trilium. ${error.message}`);
    }
    throw error;
  }
  if (clip.destination) await ext.storage.local.set({ destination });
  return { noteLink, remoteImages };
}
