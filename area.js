"use strict";

function triliumArea(options = {}) {
  const css = `
    .area { position: fixed; inset: 0; z-index: 2147483646; cursor: crosshair; user-select: none; touch-action: none; }
    .selection { position: absolute; outline: 2px solid #fff; box-shadow: 0 0 0 99999px rgba(0, 0, 0, .5); cursor: move; }
    .selection.empty { outline: none; }
    .handle { position: absolute; width: 10px; height: 10px; background: #fff; border: 1px solid #202020; border-radius: 2px; }
    .size { position: absolute; left: 0; bottom: calc(100% + 6px); padding: 2px 6px; border-radius: 4px; background: #202020; color: #fff; font: 600 11px/1.4 system-ui, sans-serif; white-space: nowrap; }
    .bar { position: absolute; display: flex; align-items: center; gap: 4px; padding: 5px; cursor: default; }
    .modes { top: 12px; left: 50%; transform: translateX(-50%); }
    .modes span { padding: 0 8px; color: var(--muted); font-size: 12px; }
    .modes [aria-pressed="true"] { background: var(--surface-2); }
  `;
  const ui = triliumUI("area", css);
  ui.root.className = "ui area";
  const el = triliumElement;
  const selection = el("div", { className: "selection empty" });
  const size = el("div", { className: "size", hidden: true });
  selection.append(size);
  const handles = ["nw", "n", "ne", "e", "se", "s", "sw", "w"].map(direction => {
    const handle = el("div", { className: "handle", hidden: true });
    handle.dataset.direction = direction;
    handle.style.cursor = `${direction}-resize`;
    handle.style.top = direction.includes("n") ? "-6px" : direction.includes("s") ? "calc(100% - 4px)" : "calc(50% - 5px)";
    handle.style.left = direction.includes("w") ? "-6px" : direction.includes("e") ? "calc(100% - 4px)" : "calc(50% - 5px)";
    selection.append(handle);
    return handle;
  });
  const button = (label, icon, className = "") => el("button", {
    type: "button", className, innerHTML: (icon ? triliumIcon(icon) : "") + (label ? `<span>${label}</span>` : "")
  });
  const modes = el("div", { className: "panel bar modes" });
  const visible = button("Visible", "monitor");
  const area = button("Area", "crop");
  area.setAttribute("aria-pressed", "true");
  const full = button("Full page", "fullpage");
  modes.append(visible, area, full, el("span", { textContent: "Esc to cancel" }));
  const actions = el("div", { className: "panel bar", hidden: true });
  const save = button("Save to Trilium", "check", "primary");
  const copy = button("Copy", "copy", "outline");
  const cancel = button("", "x", "icon");
  cancel.setAttribute("aria-label", "Cancel");
  actions.append(save, copy, cancel);
  ui.root.replaceChildren(selection, modes, actions);

  let rect = null;
  let drag = null;
  function draw() {
    const empty = !rect || rect.width < 4 || rect.height < 4;
    selection.classList.toggle("empty", empty);
    size.hidden = actions.hidden = empty;
    for (const handle of handles) handle.hidden = empty;
    if (!rect) return;
    Object.assign(selection.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    size.textContent = `${Math.round(rect.width)} × ${Math.round(rect.height)}`;
    const below = rect.y + rect.height + 54 < innerHeight;
    actions.style.top = `${below ? rect.y + rect.height + 10 : Math.max(8, rect.y + rect.height - 52)}px`;
    actions.style.left = `${Math.max(8, Math.min(rect.x + rect.width / 2 - 120, innerWidth - 250))}px`;
  }
  const clamp = (value, max) => Math.max(0, Math.min(value, max));
  ui.root.onpointerdown = event => {
    if (event.button || event.target.closest?.(".bar")) return;
    const direction = event.target.dataset?.direction;
    const inside = event.target === selection && rect;
    drag = { x: event.clientX, y: event.clientY, start: rect && { ...rect }, mode: direction || (inside ? "move" : "new") };
    if (drag.mode === "new") rect = { x: event.clientX, y: event.clientY, width: 0, height: 0 };
    ui.root.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  ui.root.onpointermove = event => {
    if (!drag) return;
    const x = clamp(event.clientX, innerWidth);
    const y = clamp(event.clientY, innerHeight);
    if (drag.mode === "new") {
      rect = { x: Math.min(drag.x, x), y: Math.min(drag.y, y), width: Math.abs(x - drag.x), height: Math.abs(y - drag.y) };
    } else if (drag.mode === "move") {
      rect.x = clamp(drag.start.x + x - drag.x, innerWidth - rect.width);
      rect.y = clamp(drag.start.y + y - drag.y, innerHeight - rect.height);
    } else {
      let { x: left, y: top } = drag.start;
      let right = left + drag.start.width;
      let bottom = top + drag.start.height;
      if (drag.mode.includes("w")) left = x;
      if (drag.mode.includes("e")) right = x;
      if (drag.mode.includes("n")) top = y;
      if (drag.mode.includes("s")) bottom = y;
      rect = { x: Math.min(left, right), y: Math.min(top, bottom), width: Math.abs(right - left), height: Math.abs(bottom - top) };
    }
    draw();
  };
  ui.root.onpointerup = () => { drag = null; };

  function close() {
    removeEventListener("keydown", onKey, true);
    ui.remove();
  }
  function onKey(event) {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
    } else if (event.key === "Enter" && !actions.hidden) {
      event.stopPropagation();
      event.preventDefault();
      capture("area");
    }
  }
  addEventListener("keydown", onKey, true);

  async function capture(mode, toClipboard = false) {
    const message = { operation: "capture", mode, options, copy: toClipboard };
    if (mode === "area") message.rect = { ...rect, viewport: innerWidth };
    close();
    // Let the overlay disappear from the screen before the browser captures the tab.
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 60))));
    try {
      const result = await triliumSend(message);
      if (!toClipboard) return;
      const blob = await (await fetch(result)).blob();
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      triliumToast({ id: "copy", title: "Screenshot copied", timeout: 3000 });
    } catch (error) {
      triliumToast({ id: "copy", state: "error", title: toClipboard ? "Could not copy the screenshot" : "Could not save", text: error.message });
    }
  }
  visible.onclick = () => capture("visible");
  full.onclick = () => capture("full");
  save.onclick = () => capture("area");
  copy.onclick = () => capture("area", true);
  cancel.onclick = close;
  draw();
  return true;
}
