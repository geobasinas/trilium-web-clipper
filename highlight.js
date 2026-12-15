"use strict";

function triliumHighlight(action = "toggle", value = null, settings = {}) {
  const ext = globalThis.browser ?? globalThis.chrome;
  const colors = { yellow: "#ffe58f", green: "#b7ebc6", pink: "#ffc2d6", blue: "#b3d4ff" };
  const state = globalThis.triliumHighlights ??= { items: [], active: false, color: settings.color || "yellow", restored: false };
  const key = `highlights:${location.href.split("#")[0]}`;
  const el = triliumElement;
  const summary = () => state.items.filter(item => !item.saved).map(({ id, text, color, note }) => ({ id, text, color, note }));

  function persist() {
    if (!settings.restore) return;
    const stored = state.items.map(({ raw, color, note, saved }) => ({ raw, color, note, saved })).slice(-500);
    (stored.length ? ext.storage.local.set({ [key]: stored }) : ext.storage.local.remove(key)).catch(() => triliumToast({
      id: "highlight-storage", state: "error", title: "Highlights could not be remembered",
      text: "Browser storage is full. Save them to Trilium before leaving this page."
    }));
  }

  function wrap(range, id, color) {
    const { startContainer, startOffset, endContainer, endOffset, commonAncestorContainer } = range;
    const root = commonAncestorContainer.nodeType === Node.TEXT_NODE ? commonAncestorContainer.parentNode : commonAncestorContainer;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const parent = node.parentElement;
      if (!range.intersectsNode(node) || !node.nodeValue.trim() || !parent) continue;
      if (parent.closest("script, style, textarea, select, option, noscript, title, [data-trilium-clipper]")) continue;
      nodes.push(node);
    }
    let count = 0;
    for (const node of nodes) {
      const start = node === startContainer ? startOffset : 0;
      const end = node === endContainer ? endOffset : node.length;
      if (start >= end) continue;
      const part = start ? node.splitText(start) : node;
      if (end - start < part.length) part.splitText(end - start);
      const mark = document.createElement("mark");
      mark.dataset.triliumHighlight = id;
      mark.style.cssText = `background:${colors[color] ?? colors.yellow};color:#202020;border-radius:2px;padding:0;`;
      part.replaceWith(mark);
      mark.append(part);
      count++;
    }
    return count;
  }

  function unwrap(id) {
    for (const mark of document.querySelectorAll(`mark[data-trilium-highlight="${id}"]`)) {
      const parent = mark.parentNode;
      mark.replaceWith(...mark.childNodes);
      parent.normalize();
    }
  }

  function add(range, note = "", extra = {}) {
    const raw = range.toString();
    const text = raw.replace(/\s+/g, " ").trim().slice(0, 5000);
    if (!text) return false;
    // randomUUID is missing on insecure (http) pages.
    const id = crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const color = extra.color ?? state.color;
    if (!wrap(range, id, color)) return false;
    state.items.push({ id, raw, text, color, note, saved: Boolean(extra.saved) });
    return true;
  }

  function find(raw) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let text = "";
    while (walker.nextNode()) {
      nodes.push([walker.currentNode, text.length]);
      text += walker.currentNode.nodeValue;
    }
    const start = text.indexOf(raw);
    if (start < 0) return null;
    const locate = offset => {
      const entry = nodes.findLast(([, position]) => position <= offset);
      return [entry[0], offset - entry[1]];
    };
    const range = document.createRange();
    range.setStart(...locate(start));
    const [node, offset] = locate(start + raw.length - 1);
    range.setEnd(node, offset + 1);
    return range;
  }

  async function restore() {
    if (state.restored || !settings.restore) return;
    state.restored = true;
    const { [key]: stored = [] } = await ext.storage.local.get(key).catch(() => ({}));
    for (const item of stored) {
      const range = typeof item.raw === "string" && item.raw && find(item.raw);
      if (range) add(range, item.note, { color: item.color, saved: item.saved });
    }
  }

  const css = `
    .highlight { position: fixed; inset: auto 0 16px 0; z-index: 2147483645; display: flex; justify-content: center; pointer-events: none; }
    .toolbar { display: flex; align-items: center; gap: 8px; padding: 6px 8px 6px 12px; pointer-events: auto; max-width: calc(100vw - 16px); }
    .toolbar strong { font-size: 12px; white-space: nowrap; }
    .toolbar .count { color: var(--muted); font-size: 12px; white-space: nowrap; }
    .sep { width: 1px; height: 18px; background: var(--border); }
    .dots { display: flex; gap: 6px; }
    .dot { width: 16px; height: 16px; padding: 0; border-radius: 50%; border: 2px solid var(--bg); }
    .dot[aria-pressed="true"] { outline: 2px solid var(--accent); }
    .tip { position: fixed; z-index: 2147483646; display: flex; align-items: center; gap: 2px; padding: 4px; pointer-events: auto; }
    .tip input { all: unset; width: 190px; height: 30px; padding: 0 8px; font: 13px system-ui, sans-serif; color: var(--text); }
    @media (max-width: 560px) { .toolbar strong { display: none; } }
  `;
  let ui;
  let tip;
  let count;
  let saveButton;
  function update() {
    persist();
    if (!state.active) return;
    const pending = summary().length;
    count.textContent = `${state.items.length} highlight${state.items.length === 1 ? "" : "s"}`;
    saveButton.disabled = !pending;
    saveButton.lastChild.textContent = pending ? `Save ${pending} to Trilium` : "Saved";
  }

  function hideTip() {
    tip?.remove();
    tip = null;
  }

  function showTip(x, y, children) {
    hideTip();
    tip = el("div", { className: "panel tip" }, children);
    ui.root.append(tip);
    const { width, height } = tip.getBoundingClientRect();
    tip.style.left = `${Math.max(8, Math.min(x - width / 2, innerWidth - width - 8))}px`;
    tip.style.top = `${y - height - 8 < 8 ? y + 28 : y - height - 8}px`;
  }

  const button = (label, icon, className = "") => el("button", {
    type: "button", className, innerHTML: (icon ? triliumIcon(icon) : "") + (label ? `<span>${label}</span>` : "")
  });

  function onMouseUp(event) {
    if (event.target.closest?.("[data-trilium-clipper]")) return;
    setTimeout(() => {
      const selection = getSelection();
      const mark = event.target.closest?.("mark[data-trilium-highlight]");
      if (!selection || selection.isCollapsed || !selection.toString().trim()) {
        if (!mark) return hideTip();
        const remove = button("Remove highlight", "trash");
        remove.onclick = () => {
          unwrap(mark.dataset.triliumHighlight);
          state.items = state.items.filter(item => item.id !== mark.dataset.triliumHighlight);
          hideTip();
          update();
        };
        return showTip(event.clientX, event.clientY - 10, [remove]);
      }
      const range = selection.getRangeAt(0).cloneRange();
      const box = range.getBoundingClientRect();
      const finish = note => {
        add(range, note);
        selection.removeAllRanges();
        hideTip();
        update();
      };
      const highlight = button("Highlight", "highlighter");
      highlight.onclick = () => finish("");
      const annotate = button("Add note", "pencil");
      annotate.onclick = () => {
        const input = el("input", { type: "text", placeholder: "Note for this highlight", maxLength: 2000 });
        input.setAttribute("aria-label", "Note for this highlight");
        const done = button("Save", "check", "primary");
        done.onclick = () => finish(input.value);
        input.onkeydown = key => {
          key.stopPropagation();
          if (key.key === "Enter") finish(input.value);
          if (key.key === "Escape") hideTip();
        };
        showTip(box.left + box.width / 2, box.top, [input, done]);
        input.focus();
      };
      const copy = button("Copy", "copy");
      copy.onclick = () => {
        navigator.clipboard.writeText(range.toString()).then(
          () => triliumToast({ id: "copy", title: "Copied", timeout: 2000 }),
          () => triliumToast({ id: "copy", state: "error", title: "Could not copy the text" }));
        hideTip();
      };
      showTip(box.left + box.width / 2, box.top, [highlight, annotate, copy]);
    });
  }

  function onKey(event) {
    if (event.key === "Escape") tip ? hideTip() : stop();
  }

  function stop() {
    if (!state.active) return;
    state.active = false;
    document.removeEventListener("mouseup", state.onMouseUp, true);
    removeEventListener("keydown", state.onKey, true);
    triliumUI("highlight").remove();
  }

  async function start() {
    await restore();
    if (state.active) triliumUI("highlight").remove();
    state.active = true;
    ui = triliumUI("highlight", css);
    ui.root.className = "ui highlight";
    const dots = el("div", { className: "dots" }, Object.entries(colors).map(([name, color]) => {
      const dot = el("button", { type: "button", className: "dot", title: `${name[0].toUpperCase()}${name.slice(1)}` });
      dot.setAttribute("aria-label", `${name} highlighter`);
      dot.setAttribute("aria-pressed", String(name === state.color));
      dot.style.background = color;
      dot.onclick = () => {
        state.color = name;
        for (const other of dots.children) other.setAttribute("aria-pressed", String(other === dot));
      };
      return dot;
    }));
    count = el("span", { className: "count" });
    const undo = button("Undo", "undo");
    undo.onclick = () => {
      const last = state.items.pop();
      if (last) unwrap(last.id);
      update();
    };
    saveButton = button("Save to Trilium", "", "primary");
    saveButton.onclick = async () => {
      saveButton.disabled = true;
      try {
        await triliumSend({ operation: "highlights", highlights: summary() });
      } catch (error) {
        triliumToast({ id: "highlights", state: "error", title: "Could not save", text: error.message });
      }
      update();
    };
    const done = button("Done", "", "outline");
    done.onclick = stop;
    ui.root.replaceChildren(el("div", { className: "panel toolbar" }, [
      el("strong", { textContent: "Highlight mode" }), el("div", { className: "sep" }), dots, count, undo, saveButton, done
    ]));
    document.removeEventListener("mouseup", state.onMouseUp, true);
    removeEventListener("keydown", state.onKey, true);
    state.onMouseUp = onMouseUp;
    state.onKey = onKey;
    document.addEventListener("mouseup", onMouseUp, true);
    addEventListener("keydown", onKey, true);
    update();
  }

  if (action === "list") return summary();
  if (action === "remove") {
    unwrap(value);
    state.items = state.items.filter(item => item.id !== value);
  } else if (action === "clear") {
    for (const item of state.items.filter(item => !item.saved)) unwrap(item.id);
    state.items = state.items.filter(item => item.saved);
  } else if (action === "saved") {
    for (const item of state.items) item.saved = true;
  } else if (action === "stop" || (action === "toggle" && state.active)) {
    stop();
    return summary();
  } else {
    return start().then(summary);
  }
  if (state.active) {
    // Rebind the toolbar to this call's closures.
    return start().then(summary);
  }
  persist();
  return summary();
}
