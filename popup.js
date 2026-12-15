"use strict";

const stepNames = { extract: "Reading the page", capture: "Capturing", note: "Creating the note", images: "Uploading images", tags: "Adding tags" };
const captureHints = {
  visible: "Captures what is visible in the tab right now.",
  area: "The popup closes so you can drag over the part of the page to capture.",
  full: "Scrolls the page and stitches it into one image. Keep the tab in view."
};
const state = { kind: "article", capture: "visible", mode: "new", position: "bottom", target: null, tags: [], highlights: [] };
let tab;
let settings;
let clipId;
let lastResult;
let titleEdited = false;

function show(view) {
  for (const id of ["disconnected", "editor", "saving", "saved"]) $(id).hidden = id !== view;
}

function report(message, type = "error", url) {
  $("status").hidden = !message;
  $("status").dataset.state = type;
  $("status-text").textContent = message ?? "";
  $("outcome-link").hidden = !webUrl(url);
  if (webUrl(url)) $("outcome-link").href = url;
}

function press(selector, attribute, value) {
  for (const button of document.querySelectorAll(selector)) button.setAttribute("aria-pressed", String(button.dataset[attribute] === value));
}

function renderTags() {
  for (const chip of $("tags").querySelectorAll(".chip")) chip.remove();
  for (const name of state.tags) {
    const remove = el("button", { type: "button", attrs: { "aria-label": `Remove tag ${name}` } }, icon("x"));
    remove.onclick = () => {
      state.tags = state.tags.filter(tag => tag !== name);
      renderTags();
    };
    $("tag-input").before(el("span", { className: "chip" }, [`#${name}`, remove]));
  }
}

function addTags(text) {
  for (const name of text.split(",").map(tagName).filter(Boolean)) {
    if (!validTag(name)) return report("Tags can use letters, numbers, underscores, colons, or hyphens.");
    if (state.tags.length >= 20) return report("Use up to 20 tags.");
    if (!state.tags.includes(name)) state.tags.push(name);
  }
  report();
  $("tag-input").value = "";
  renderTags();
  return true;
}

function choose(note) {
  state.target = note;
  $("chosen-title").replaceChildren(el("strong", { textContent: note?.title ?? (state.mode === "append" ? "Choose a note" : "Today's day note") }));
  $("chosen-path").hidden = !note?.path;
  $("chosen-path").textContent = note?.path ?? "";
  $("chosen").firstElementChild.replaceWith(icon(note ? (state.mode === "append" ? "append" : "folder") : "calendar"));
  $("change").textContent = note && state.mode === "new" ? "Use today" : "Change";
  togglePicker(state.mode === "append" && !note);
  render();
}

function togglePicker(open) {
  $("picker").hidden = !open;
  if (open) $("query").focus();
  else {
    $("query").value = "";
    $("results").hidden = true;
    $("search-status").textContent = "";
  }
}

function render() {
  press("[data-kind]", "kind", state.kind);
  press("[data-capture]", "capture", state.capture);
  press("[data-mode]", "mode", state.mode);
  press("[data-position]", "position", state.position);
  const append = state.mode === "append";
  $("screenshot-options").hidden = state.kind !== "screenshot";
  $("capture-hint").textContent = captureHints[state.capture];
  $("highlight-options").hidden = state.kind !== "highlights";
  $("append-options").hidden = !append;
  $("tag-field").hidden = append;
  $("query").placeholder = append ? "Search for the note to add to…" : "Search for a parent note…";
  const area = state.kind === "screenshot" && state.capture === "area";
  const count = state.highlights.length;
  $("save-label").textContent = area ? "Select area on page" :
    state.kind === "highlights" && count ? `Save ${count} highlight${count === 1 ? "" : "s"}` :
    append ? "Append to note" : "Save to Trilium";
  $("save").disabled = (state.kind === "highlights" && !count) || (append && !state.target);
  if (append) {
    const heading = $("append-heading").checked;
    const host = webUrl(tab?.url)?.hostname ?? "";
    $("append-preview").replaceChildren(
      el("p", {}, ["Adds to the ", state.position, " of ", el("strong", { textContent: state.target?.title ?? "the note you choose" }), ":"]),
      el("p", { textContent: heading ? `${localDay()} · ${host}, then the ${state.kind === "highlights" ? "highlights" : state.kind}` :
        `The ${state.kind === "highlights" ? "highlights" : state.kind}, then a source link` })
    );
  }
  $("highlight-list").hidden = !count;
  $("highlight-empty").hidden = Boolean(count);
  $("highlight-clear").hidden = !count;
  $("highlight-list").replaceChildren(...state.highlights.map(item => {
    const swatch = el("span", { className: "swatch" });
    swatch.style.background = `var(--hl-${item.color})`;
    const remove = el("button", { type: "button", className: "quiet", attrs: { "aria-label": "Remove highlight" } }, icon("x"));
    remove.onclick = () => highlight("remove", item.id);
    return el("div", { className: "highlight-item" }, [swatch, el("div", { className: "grow" }, [
      el("p", { textContent: item.text }), item.note && el("p", { className: "small muted", textContent: item.note })
    ]), remove]);
  }));
}

async function highlight(action, value) {
  try {
    state.highlights = await send("highlight", { tabId: tab.id, action, value }) ?? [];
  } catch (error) {
    report(error.message);
  }
  render();
}

const search = debounce(async () => {
  const query = $("query").value.trim();
  $("results").hidden = true;
  if (!query) return void ($("search-status").textContent = "");
  $("search-status").textContent = "Searching…";
  try {
    const notes = await send("search", { search: query });
    if (query !== $("query").value.trim()) return;
    $("results").replaceChildren(...notes.map(note => {
      const item = el("button", { type: "button", className: "item" }, [icon("article"), el("span", { className: "grow" }, [
        el("span", { className: "title truncate", textContent: note.title }),
        note.path && el("span", { className: "sub truncate", textContent: note.path })
      ])]);
      item.onclick = () => choose({ noteId: note.noteId, title: note.title, path: note.path });
      return item;
    }));
    $("results").hidden = !notes.length;
    $("search-status").textContent = notes.length ? "" : "No matching notes.";
  } catch (error) {
    $("search-status").textContent = error.message;
  }
});

function renderSteps(active, detail) {
  const steps = ["extract", state.kind === "screenshot" && "capture", "note", ["article", "selection", "screenshot"].includes(state.kind) && "images",
    state.mode === "new" && "tags"].filter(Boolean);
  const index = steps.indexOf(active);
  $("steps").replaceChildren(...steps.map((step, position) => {
    const status = position < index ? "done" : position === index ? "active" : "todo";
    const mark = status === "done" ? icon("check") : status === "active" ? icon("loader") : el("span", { className: "dot" });
    if (status === "active") mark.classList.add("spin");
    return el("li", { dataset: { state: status } }, [mark, el("span", { textContent: stepNames[step] }),
      el("span", { textContent: status === "active" ? detail ?? "" : "" })]);
  }));
}

ext.runtime.onMessage.addListener(message => {
  if (message?.progress?.id === clipId) renderSteps(message.progress.step, message.progress.detail);
});

function destination() {
  if (state.mode === "append") {
    return { mode: "append", noteId: state.target.noteId, title: state.target.title, position: state.position, heading: $("append-heading").checked };
  }
  return state.target ? { mode: "parent", noteId: state.target.noteId, title: state.target.title } : { mode: "today" };
}

async function save() {
  if ($("tag-input").value.trim() && !addTags($("tag-input").value)) return;
  report();
  const clip = {
    id: clipId = crypto.randomUUID(), kind: state.kind, tabId: tab.id, windowId: tab.windowId, pageUrl: tab.url,
    title: titleEdited ? $("title").value : undefined, pageTitle: tab.title,
    tags: state.tags.join(","), note: $("annotation").value, destination: destination()
  };
  if (state.kind === "screenshot") clip.capture = state.capture;
  if (state.kind === "highlights") clip.highlights = state.highlights;
  try {
    if (state.kind === "screenshot" && state.capture === "area") {
      const { title, tags, note, destination } = clip;
      await send("area", { tabId: tab.id, options: { title, tags, note, destination } });
      return window.close();
    }
    show("saving");
    renderSteps("extract");
    const result = lastResult = await send("save", { clip });
    if (state.kind === "highlights") await send("highlight", { tabId: tab.id, action: "saved" }).catch(() => {});
    $("saved-heading").textContent = result.appended ? "Added to note" : "Saved to Trilium";
    $("saved-title").textContent = result.title;
    $("saved-warning").hidden = !result.remoteImages;
    $("note-link").href = result.noteLink;
    $("undo").hidden = result.appended;
    show("saved");
    if (settings.afterSave === "open") ext.tabs.create({ url: result.noteLink });
    else if (settings.afterSave === "close") setTimeout(() => window.close(), 1200);
  } catch (error) {
    show("editor");
    report(error.message);
  }
}

$("settings").onclick = $("connect").onclick = () => ext.runtime.openOptionsPage();
$("open-panel").onclick = () => openSidePanel().then(() => window.close(), error => report(error.message));
$("title").oninput = () => { titleEdited = true; };
$("editor").onsubmit = event => {
  event.preventDefault();
  if (!$("save").disabled) save();
};
document.onkeydown = event => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !$("editor").hidden && !$("save").disabled) save();
};
for (const button of document.querySelectorAll("[data-kind]")) {
  button.onclick = () => {
    state.kind = button.dataset.kind;
    render();
    if (state.kind === "highlights") highlight("list");
  };
}
for (const button of document.querySelectorAll("[data-capture]")) button.onclick = () => { state.capture = button.dataset.capture; render(); };
for (const button of document.querySelectorAll("[data-position]")) button.onclick = () => { state.position = button.dataset.position; render(); };
for (const button of document.querySelectorAll("[data-mode]")) {
  button.onclick = () => {
    if (state.mode === button.dataset.mode) return;
    state.mode = button.dataset.mode;
    choose(null);
  };
}
$("append-heading").onchange = render;
$("change").onclick = () => {
  if (state.target && state.mode === "new") return choose(null);
  togglePicker($("picker").hidden);
};
$("query").oninput = search;
$("query").onkeydown = event => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  $("results").querySelector("button")?.click();
};
$("tags").onclick = event => { if (event.target === $("tags")) $("tag-input").focus(); };
$("tag-input").onkeydown = event => {
  if ((event.key === "Enter" && !event.ctrlKey && !event.metaKey) || event.key === ",") {
    event.preventDefault();
    addTags($("tag-input").value);
  } else if (event.key === "Backspace" && !$("tag-input").value && state.tags.length) {
    state.tags.pop();
    renderTags();
  }
};
$("tag-input").onblur = () => { if ($("tag-input").value.trim()) addTags($("tag-input").value); };
$("highlight-start").onclick = () => send("highlight", { tabId: tab.id, action: "start" }).then(() => window.close(), error => report(error.message));
$("highlight-clear").onclick = () => highlight("clear");
$("copy-link").onclick = () => navigator.clipboard.writeText(lastResult.noteLink).then(() => {
  $("copy-link").lastChild.textContent = "Copied";
}, () => report("Could not copy the link."));
$("undo").onclick = async () => {
  try {
    await send("undo", { noteId: lastResult.noteId });
    show("editor");
    report("The clip was removed from Trilium.", "pending");
  } catch (error) {
    report(error.message);
  }
};
$("again").onclick = () => show("editor");
$("duplicate-append").onclick = () => {
  state.mode = "append";
  choose(state.duplicate);
  $("duplicate").hidden = true;
};

async function initialize() {
  const stored = await ext.storage.local.get(["connection", "destination", "contextOutcome", "recents"]);
  settings = await getSettings();
  showConnection(stored.connection);
  if (stored.contextOutcome) {
    const { error, result } = stored.contextOutcome;
    if (error) report(error);
    else report(`Your last clip was saved.${result.remoteImages ? " Some images could not be attached." : ""}`, "success", result.noteLink);
    await ext.storage.local.remove("contextOutcome");
    await ext.action.setBadgeText({ text: "" });
  }
  if (!stored.connection?.server) return show("disconnected");
  [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  const url = webUrl(tab?.url);
  if (!url) {
    if (!stored.contextOutcome) report("Open a web page to start clipping.", "pending");
    return;
  }
  $("title").value = tab.title || url.hostname;
  $("host").textContent = url.hostname;
  if (webUrl(tab.favIconUrl)) {
    $("favicon").onload = () => {
      $("favicon").hidden = false;
      $("favicon-fallback").hidden = true;
    };
    $("favicon").src = tab.favIconUrl;
  }
  state.kind = settings.clipType;
  state.capture = settings.screenshotMode;
  state.tags = [];
  addTags(settings.tags);
  const last = settings.destination === "last" && stored.destination?.mode === "parent" ? stored.destination : null;
  choose(last && { noteId: last.noteId, title: last.title });
  $("recents").replaceChildren(...(stored.recents ?? []).filter(note => note.title).map(note => {
    const chip = el("button", { type: "button", className: "chip" }, [icon("clock"), el("span", { className: "truncate", textContent: note.title })]);
    chip.onclick = () => choose({ noteId: note.noteId, title: note.title });
    return chip;
  }));
  show("editor");
  if (state.kind === "highlights") highlight("list");
  if (settings.warnDuplicates) {
    send("duplicates", { url: url.href }).then(([note]) => {
      if (!note || state.mode === "append") return;
      state.duplicate = { noteId: note.noteId, title: note.title, path: note.path };
      $("duplicate-title").textContent = note.title;
      $("duplicate").hidden = false;
    }).catch(() => {});
  }
}

initialize().catch(error => report(error.message));
