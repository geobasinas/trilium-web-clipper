"use strict";

const view = $("view");
const kindIcons = { article: "article", selection: "selection", bookmark: "bookmark", screenshot: "screenshot", image: "image", highlights: "highlights" };
const state = { tab: "recent", noteId: null, selected: null, expanded: new Set(["root"]), clipType: "", pins: [] };
let token = 0;

function message(text, type) {
  return el("div", { className: "notice", dataset: { state: type ?? "" } }, [icon(type === "error" ? "alert" : "info"), el("span", { className: "grow", textContent: text })]);
}

async function activeTab() {
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  if (!tab || !webUrl(tab.url)) throw new Error("Open a web page to clip.");
  return tab;
}

async function clip(kind, extra = {}) {
  const tab = await activeTab();
  if (kind === "screenshot") return send("area", { tabId: tab.id, options: extra });
  if (kind === "highlight") return send("highlight", { tabId: tab.id, action: "start" });
  const outcome = await send("clip", { clip: { kind, tabId: tab.id, windowId: tab.windowId, pageUrl: tab.url, pageTitle: tab.title, ...extra } });
  if (outcome?.error) throw new Error(outcome.error);
  render();
}

function fail(error) {
  view.querySelector(":scope > .notice[data-state=error]")?.remove();
  view.prepend(message(/Cannot access|activeTab/i.test(error.message) ?
    "The browser needs you to open the clipper popup once on this tab before the side panel can clip it." : error.message, "error"));
}

function when(value) {
  const date = new Date(value.replace(" ", "T"));
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 864e5);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : date.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" });
}

function noteItem(note, sub) {
  const item = el("button", { type: "button", className: "item" }, [icon(kindIcons[note.clipType] ?? "article"), el("span", { className: "grow" }, [
    el("span", { className: "title truncate", textContent: note.title }),
    el("span", { className: "sub truncate", textContent: sub ?? (webUrl(note.pageUrl)?.hostname || note.path || "") })
  ])]);
  item.onclick = () => open(note.noteId);
  return item;
}

function open(noteId) {
  state.noteId = noteId;
  render();
}

async function renderRecent() {
  const nodes = [];
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  const [notes, existing] = await Promise.all([
    send("recent"), webUrl(tab?.url) ? send("duplicates", { url: tab.url }).catch(() => []) : []
  ]);
  if (existing[0]) {
    const show = el("button", { type: "button", textContent: "View" });
    show.onclick = () => open(existing[0].noteId);
    const notice = message(`This page is already in Trilium: ${existing[0].title}`);
    notice.append(show);
    nodes.push(notice);
  }
  if (!notes.length) nodes.push(el("div", { className: "empty", textContent: "Nothing clipped yet. Use the buttons below to save this page." }));
  let day;
  for (const note of notes) {
    const label = when(note.created);
    if (label !== day) nodes.push(el("h3", { textContent: day = label }));
    nodes.push(noteItem(note));
  }
  return nodes;
}

function treeNode(note) {
  const hasChildren = note.childNoteIds.length > 0;
  const toggle = el("button", { type: "button", className: "toggle", disabled: !hasChildren, attrs: {
    "aria-expanded": String(state.expanded.has(note.noteId)), "aria-label": `Expand ${note.title}`
  } }, icon("right"));
  const item = el("button", { type: "button", className: "item" }, [icon(hasChildren ? "folder" : kindIcons[note.clipType] ?? "article"),
    el("span", { className: "grow truncate", textContent: note.title })]);
  const row = el("div", { className: "row-wrap", attrs: { "aria-selected": String(state.selected?.noteId === note.noteId) } }, [toggle, item]);
  const branch = el("ul", { hidden: true });
  const li = el("li", {}, [row, branch]);
  const expand = async () => {
    branch.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    try {
      branch.replaceChildren(...(await send("children", { noteId: note.noteId })).map(treeNode));
    } catch (error) {
      branch.replaceChildren(el("li", { className: "small muted", textContent: error.message }));
    }
  };
  toggle.onclick = () => {
    if (state.expanded.delete(note.noteId)) {
      branch.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
    } else {
      state.expanded.add(note.noteId);
      expand();
    }
  };
  item.onclick = () => {
    state.selected = { noteId: note.noteId, title: note.title };
    for (const other of view.querySelectorAll(".row-wrap")) other.setAttribute("aria-selected", String(other === row));
    updateSelection();
  };
  item.ondblclick = () => open(note.noteId);
  if (state.expanded.has(note.noteId) && hasChildren) expand();
  return li;
}

function updateSelection() {
  const bar = $("selection-bar");
  if (!bar) return;
  const note = state.selected;
  bar.querySelector("span").textContent = note ? note.title : "Select a note";
  for (const button of bar.querySelectorAll("button")) button.disabled = !note;
}

async function renderNotes() {
  const nodes = [];
  const roots = await send("children", { noteId: "root" });
  const { pins = [] } = await ext.storage.local.get("pins");
  state.pins = pins;
  const create = el("form", { className: "inline-form" }, [
    el("input", { placeholder: "New note title…", attrs: { "aria-label": "New note title" }, maxLength: 200 }),
    el("button", { type: "submit" }, [icon("plus"), "New note"])
  ]);
  create.onsubmit = async event => {
    event.preventDefault();
    const title = create.firstChild.value.trim();
    if (!title) return create.firstChild.focus();
    try {
      const parent = state.selected?.noteId;
      const note = await send("create", { title, parentNoteId: parent });
      if (parent) state.expanded.add(parent);
      open(note.noteId);
    } catch (error) {
      fail(error);
    }
  };
  nodes.push(create);
  if (pins.length) {
    nodes.push(el("h3", { textContent: "Pinned" }));
    for (const pin of pins) {
      const item = el("button", { type: "button", className: "item" }, [icon("pin"), el("span", { className: "grow truncate title", textContent: pin.title })]);
      item.onclick = () => open(pin.noteId);
      nodes.push(item);
    }
  }
  nodes.push(el("h3", { textContent: "All notes" }), el("ul", { className: "tree" }, roots.map(treeNode)));
  const clipHere = el("button", { type: "button", className: "primary" }, "Clip here");
  clipHere.onclick = () => clip("article", { destination: { mode: "parent", ...state.selected } }).catch(fail);
  const details = el("button", { type: "button" }, "Details");
  details.onclick = () => open(state.selected.noteId);
  nodes.push(el("div", { id: "selection-bar", className: "row card", style: "padding:6px 8px;margin:8px 4px 0;position:sticky;bottom:0" }, [
    el("span", { className: "grow truncate small" }), details, clipHere
  ]));
  return nodes;
}

async function renderSearch(query) {
  const filters = el("div", { className: "filters" }, [["", "All"], ["article", "Articles"], ["selection", "Selections"], ["bookmark", "Bookmarks"],
    ["screenshot", "Screenshots"], ["highlights", "Highlights"]].map(([value, label]) => {
    const chip = el("button", { type: "button", className: "chip", textContent: label, attrs: { "aria-pressed": String(state.clipType === value) } });
    chip.onclick = () => {
      state.clipType = value;
      render();
    };
    return chip;
  }));
  const notes = await send("find", { search: query, clipType: state.clipType });
  const create = el("button", { type: "button", className: "item" }, [icon("plus"), el("span", { className: "grow" }, [
    el("span", { className: "title truncate", textContent: `Create note "${query}"` }), el("span", { className: "sub", textContent: "In today's day note" })
  ])]);
  create.onclick = () => send("create", { title: query }).then(note => {
    $("query").value = "";
    open(note.noteId);
  }, fail);
  return [filters, el("h3", { textContent: `${notes.length} result${notes.length === 1 ? "" : "s"}` }),
    ...notes.map(note => noteItem(note, note.path || webUrl(note.pageUrl)?.hostname || "")), create];
}

function prompt(label, value, submit) {
  const input = el("input", { value, attrs: { "aria-label": label }, placeholder: label, maxLength: 200 });
  const form = el("form", { className: "inline-form" }, [input, el("button", { type: "submit", className: "primary", textContent: "OK" }),
    el("button", { type: "button", textContent: "Cancel" })]);
  form.lastChild.onclick = () => form.remove();
  form.onsubmit = event => {
    event.preventDefault();
    Promise.resolve(submit(input.value.trim())).then(render, fail);
  };
  return form;
}

async function renderDetail(noteId) {
  const note = await send("note", { noteId });
  state.pins = (await ext.storage.local.get("pins")).pins ?? [];
  const back = el("button", { type: "button", className: "quiet" }, [icon("left"), "Back"]);
  back.onclick = () => open(null);
  const slot = el("div");
  const ask = form => {
    slot.replaceChildren(form);
    form.querySelector("input")?.focus();
  };
  const tags = el("div", { className: "chips" }, note.labels.map(label => {
    const remove = el("button", { type: "button", attrs: { "aria-label": `Remove tag ${label.name}` } }, icon("x"));
    remove.onclick = () => send("removeLabel", { noteId, attributeId: label.attributeId }).then(render, fail);
    return el("span", { className: "chip" }, [`#${label.name}`, remove]);
  }));
  const addTag = el("button", { type: "button", className: "chip" }, [icon("plus"), "Tag"]);
  addTag.onclick = () => ask(prompt("Tag name", "", name => name && send("addLabel", { noteId, name })));
  tags.append(addTag);
  const action = (label, name, run, className = "") => {
    const button = el("button", { type: "button", className }, [icon(name), label]);
    button.onclick = () => Promise.resolve().then(run).catch(fail);
    return button;
  };
  const destination = extra => ({ mode: "append", noteId, title: note.title, ...extra });
  const pinned = state.pins.some(pin => pin.noteId === noteId);
  const actions = el("div", { className: "actions" }, [
    note.type === "text" && action("Append selection from this page", "append", () => clip("selection", { destination: destination() })),
    action("Clip this page here", "article", () => clip("article", { destination: { mode: "parent", noteId, title: note.title } })),
    action(pinned ? "Unpin" : "Pin", "pin", async () => {
      const pins = pinned ? state.pins.filter(pin => pin.noteId !== noteId) : [...state.pins, { noteId, title: note.title }].slice(-10);
      await ext.storage.local.set({ pins });
      state.pins = pins;
      render();
    }),
    action("Rename", "pencil", () => ask(prompt("Title", note.title, title => title && send("rename", { noteId, title })))),
    action("Move to…", "move", () => {
      const results = el("div", { className: "list" });
      const input = el("input", { placeholder: "Search for the new parent…", attrs: { "aria-label": "New parent note" } });
      input.oninput = debounce(async () => {
        if (!input.value.trim()) return results.replaceChildren();
        const notes = await send("search", { search: input.value }).catch(() => []);
        results.replaceChildren(...notes.filter(item => item.noteId !== noteId).slice(0, 8).map(item => {
          const row = el("button", { type: "button", className: "item" }, [icon("folder"), el("span", { className: "grow" }, [
            el("span", { className: "title truncate", textContent: item.title }), el("span", { className: "sub truncate", textContent: item.path })
          ])]);
          row.onclick = () => send("move", { noteId, parentNoteId: item.noteId }).then(render, fail);
          return row;
        }));
      });
      ask(el("div", { className: "stack" }, [el("div", { className: "inline-form" }, input), results]));
    }),
    action("Copy link", "copy", () => navigator.clipboard.writeText(note.link)),
    action("Delete", "trash", () => {
      const confirm = el("button", { type: "button", className: "danger", textContent: "Delete note" });
      confirm.onclick = () => send("remove", { noteId }).then(async () => {
        await ext.storage.local.set({ pins: state.pins.filter(pin => pin.noteId !== noteId) });
        open(null);
      }, fail);
      const cancel = el("button", { type: "button", textContent: "Cancel" });
      cancel.onclick = () => slot.replaceChildren();
      ask(el("div", { className: "notice", dataset: { state: "error" } }, [icon("alert"),
        el("span", { className: "grow", textContent: `Delete "${note.title}"${note.children.length ? " and the notes inside it" : ""}?` }), confirm, cancel]));
    }, "danger")
  ]);
  const link = el("a", { className: "button", href: note.link, target: "_blank", rel: "noopener noreferrer" }, [icon("external"), "Open in Trilium"]);
  return [el("div", { className: "detail" }, [
    el("div", {}, back),
    el("div", {}, [
      el("p", { className: "small muted truncate", textContent: note.path }),
      el("h2", { textContent: note.title }),
      el("p", { className: "small muted", textContent: [note.clipType, `Updated ${when(note.modified)}`].filter(Boolean).join(" · ") }),
      webUrl(note.pageUrl) && el("a", { className: "small truncate", href: note.pageUrl, target: "_blank", rel: "noopener noreferrer",
        textContent: note.pageUrl, style: "display:block" })
    ]),
    tags,
    note.preview && el("div", { className: "preview", textContent: note.preview }),
    link, slot, actions,
    note.children.length ? el("div", {}, [el("h3", { textContent: `Inside this note (${note.children.length})` }), ...note.children.map(child => noteItem(child))]) : null
  ])];
}

async function render() {
  const current = ++token;
  const query = $("query").value.trim();
  for (const tab of document.querySelectorAll("[data-tab]")) tab.setAttribute("aria-selected", String(!query && !state.noteId && tab.dataset.tab === state.tab));
  if (!view.children.length) view.replaceChildren(el("div", { className: "empty", textContent: "Loading…" }));
  try {
    const { connection } = await ext.storage.local.get("connection");
    showConnection(connection);
    let nodes;
    if (!connection?.server) {
      const connect = el("button", { type: "button", className: "primary", textContent: "Connect to Trilium" });
      connect.onclick = () => ext.runtime.openOptionsPage();
      nodes = [el("div", { className: "empty stack" }, [el("p", { textContent: "Connect to your Trilium server to manage notes here." }), connect])];
    } else {
      nodes = state.noteId ? await renderDetail(state.noteId) : query ? await renderSearch(query) :
        state.tab === "notes" ? await renderNotes() : await renderRecent();
    }
    if (current !== token) return;
    view.replaceChildren(...nodes.filter(Boolean));
    updateSelection();
  } catch (error) {
    if (current !== token) return;
    const retry = el("button", { type: "button", textContent: "Retry" });
    retry.onclick = render;
    const notice = message(error.message, "error");
    notice.append(retry);
    view.replaceChildren(notice);
  }
}

for (const tab of document.querySelectorAll("[data-tab]")) {
  tab.onclick = () => {
    state.tab = tab.dataset.tab;
    state.noteId = null;
    $("query").value = "";
    render();
  };
}
for (const button of document.querySelectorAll("[data-clip]")) button.onclick = () => clip(button.dataset.clip).catch(fail);
$("query").oninput = debounce(() => {
  state.noteId = null;
  render();
});
$("refresh").onclick = render;
$("settings").onclick = () => ext.runtime.openOptionsPage();
ext.storage.onChanged.addListener(changes => { if (changes.connection) render(); });
ext.tabs.onActivated.addListener(() => { if (state.tab === "recent" && !state.noteId && !$("query").value) render(); });
render();
