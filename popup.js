"use strict";

const $ = id => document.getElementById(id);
let tab;
let parent;
let titleEdited = false;

function report(message, state, url) {
  $("status").hidden = false;
  $("status").dataset.state = state;
  $("status-text").textContent = message;
  $("note-link").hidden = !webUrl(url);
  if (webUrl(url)) $("note-link").href = url;
}

function success(result, prefix = "Saved to Trilium.") {
  const message = result.remoteImages ? `${prefix} Some images could not be attached.` : prefix;
  report(message, "success", result.noteLink);
}

async function send(operation, fields) {
  const response = await ext.runtime.sendMessage({ operation, ...fields });
  if (!response) throw new Error("The clipper did not respond. Open it again and retry.");
  if (response.error) throw new Error(response.error);
  return response.result;
}

function selectParent(note) {
  parent = note;
  $("chosen").textContent = parent ? `Selected: ${parent.title}` : "No parent note selected.";
}

function updateDestination() {
  $("parent").hidden = $("destination").value !== "parent";
}

async function search() {
  const query = $("query").value.trim();
  if (!query) return;
  $("search-status").textContent = "Searching…";
  $("results").hidden = true;
  $("search").disabled = true;
  try {
    const notes = await send("search", { search: query });
    $("results").replaceChildren(new Option("Choose a result…", ""));
    for (const note of notes) $("results").append(new Option(note.title, note.noteId));
    $("results").hidden = !notes.length;
    $("search-status").textContent = notes.length ? `${notes.length} found` : "No matching notes.";
  } catch (error) {
    $("search-status").textContent = error.message;
  } finally {
    $("search").disabled = false;
  }
}

async function save(kind) {
  const mode = $("destination").value;
  if (mode === "parent" && !parent) {
    report("Choose a parent note first.", "error");
    $("query").focus();
    return;
  }
  $("fields").disabled = true;
  report("Saving to Trilium…", "pending");
  try {
    const destination = mode === "parent" ? { mode, ...parent } : { mode };
    const result = await send("save", { clip: {
      kind, tabId: tab.id, windowId: tab.windowId, pageUrl: tab.url,
      title: titleEdited ? $("title").value : undefined,
      pageTitle: tab.title, tags: $("tags").value, note: $("annotation").value, destination
    } });
    success(result);
  } catch (error) {
    report(error.message, "error");
  } finally {
    $("fields").disabled = false;
  }
}

$("settings").onclick = $("connect").onclick = () => ext.runtime.openOptionsPage();
$("title").oninput = () => { titleEdited = true; };
$("destination").onchange = updateDestination;
$("search").onclick = search;
$("query").onkeydown = event => { if (event.key === "Enter" && !$("search").disabled) search(); };
$("results").onchange = () => {
  const { value, selectedOptions } = $("results");
  if (value) selectParent({ noteId: value, title: selectedOptions[0].textContent });
};
for (const button of document.querySelectorAll("[data-kind]")) {
  button.onclick = () => save(button.dataset.kind);
}

async function initialize() {
  const { connection, destination, contextOutcome } =
    await ext.storage.local.get(["connection", "destination", "contextOutcome"]);
  if (contextOutcome) {
    if (contextOutcome.error) report(contextOutcome.error, "error");
    else success(contextOutcome.result, "Your context-menu clip was saved.");
    await ext.storage.local.remove("contextOutcome");
    await ext.action.setBadgeText({ text: "" });
  }
  if (!connection?.server) {
    $("setup").hidden = false;
    return;
  }
  [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  const url = webUrl(tab?.url);
  if (!url) {
    if (!contextOutcome) report("Open a web page to start clipping.", "pending");
    return;
  }
  $("source").textContent = url.host;
  $("title").value = tab.title || url.hostname;
  $("destination").value = destination?.mode ?? "today";
  selectParent(destination?.mode === "parent" ? destination : null);
  updateDestination();
  $("editor").hidden = false;
}

initialize().catch(error => report(error.message, "error"));
