"use strict";

(() => {
  if (globalThis.triliumUI) return;
  const ext = globalThis.browser ?? globalThis.chrome;
  const paths = {
    check: '<path d="M20 6 9 17l-5-5"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    loader: '<path d="M21 12a9 9 0 1 1-6.219-8.56"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    undo: '<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>',
    highlighter: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
    pencil: '<path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
    monitor: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M12 17v4m-4 0h8"/>',
    crop: '<path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/>',
    fullpage: '<path d="M12 2v20"/><path d="m8 18 4 4 4-4"/><path d="m8 6 4-4 4 4"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>'
  };
  const css = `
    :host { all: initial; color-scheme: light dark; }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    .ui {
      --bg: light-dark(#fcfcfc, #191919); --surface: light-dark(#f0f0f0, #222222); --surface-2: light-dark(#e0e0e0, #313131);
      --border: light-dark(#d9d9d9, #3a3a3a); --text: light-dark(#202020, #eeeeee); --muted: light-dark(#646464, #b4b4b4);
      --accent: light-dark(#202020, #eeeeee); --on-accent: light-dark(#fcfcfc, #111111);
      --danger: light-dark(#ce2c31, #ff9592); --warn: light-dark(#ab6400, #ffca16);
      font: 13px/1.4 system-ui, sans-serif; color: var(--text);
    }
    .panel { background: var(--bg); border: 1px solid var(--border); border-radius: 12px; box-shadow: 0 12px 32px rgba(0, 0, 0, .22); }
    button {
      all: unset; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 30px;
      padding: 0 10px; border-radius: 8px; font: 600 12px/1 system-ui, sans-serif; color: var(--text); cursor: pointer; white-space: nowrap;
    }
    button:hover { background: var(--surface); }
    button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    button:disabled { opacity: .5; cursor: default; }
    button.primary { background: var(--accent); color: var(--on-accent); }
    button.primary:hover { opacity: .85; }
    button.outline { border: 1px solid var(--border); }
    button.icon { width: 30px; padding: 0; color: var(--muted); }
    svg { width: 15px; height: 15px; flex: none; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .spin { animation: spin 1s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .spin, .toast { animation: none !important; } }
    .toasts { position: fixed; top: 16px; right: 16px; z-index: 2147483647; display: grid; gap: 8px; width: min(340px, calc(100vw - 32px)); }
    .toast { display: flex; gap: 10px; padding: 12px; animation: in .18s ease-out; }
    @keyframes in { from { opacity: 0; transform: translateY(-6px); } }
    .toast > svg { width: 18px; height: 18px; margin-top: 1px; color: var(--muted); }
    .toast[data-state="error"] > svg { color: var(--danger); }
    .toast[data-state="warn"] > svg { color: var(--warn); }
    .toast .body { flex: 1; min-width: 0; display: grid; gap: 2px; }
    .toast .title { font-weight: 600; }
    .toast .text { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
    .toast .actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    .toast .close { margin: -4px -4px 0 0; width: 24px; height: 24px; }
  `;

  function icon(name, className = "") {
    return `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true">${paths[name]}</svg>`;
  }

  function element(tag, properties = {}, children = []) {
    const node = Object.assign(document.createElement(tag), properties);
    node.append(...children);
    return node;
  }

  const roots = new Map();
  function triliumUI(name, extraCss = "") {
    if (roots.has(name) && roots.get(name).host.isConnected) return roots.get(name);
    const host = document.createElement("div");
    host.dataset.triliumClipper = name;
    const shadow = host.attachShadow({ mode: "closed" });
    const root = element("div", { className: "ui" });
    shadow.append(element("style", { textContent: css + extraCss }), root);
    document.documentElement.append(host);
    ext.storage.local.get("theme").then(({ theme }) => {
      host.style.colorScheme = ["light", "dark"].includes(theme) ? theme : "light dark";
    }).catch(() => {});
    const ui = { host, root, remove() { host.remove(); roots.delete(name); } };
    roots.set(name, ui);
    return ui;
  }

  async function send(message) {
    const response = await ext.runtime.sendMessage(message);
    if (!response) throw new Error("The clipper is not available. Reload the page and try again.");
    if (response.error) throw new Error(response.error);
    return response.result;
  }

  const timers = new Map();
  function triliumToast({ id = "toast", state = "success", title, text, actions = [], timeout }) {
    const ui = triliumUI("toasts");
    ui.root.className = "ui toasts";
    ui.root.setAttribute("role", "status");
    const close = () => {
      clearTimeout(timers.get(id));
      toast.remove();
      if (!ui.root.children.length) ui.remove();
    };
    const buttons = actions.map(action => {
      const button = element("button", { type: "button", className: "outline", textContent: action.label });
      button.onclick = async event => {
        if (!event.isTrusted) return;
        if (action.href) {
          if (/^https?:\/\//i.test(action.href)) window.open(action.href, "_blank", "noopener");
          return;
        }
        for (const other of buttons) other.disabled = true;
        try {
          await send(action.message);
          if (action.message.operation === "undo") triliumToast({ id, title: "Clip removed", timeout: 3000 });
        } catch (error) {
          triliumToast({ id, state: "error", title: "Something went wrong", text: error.message });
        }
      };
      return button;
    });
    const body = element("div", { className: "body" }, [element("div", { className: "title", textContent: title })]);
    if (text) body.append(element("div", { className: "text", textContent: text }));
    if (buttons.length) body.append(element("div", { className: "actions" }, buttons));
    const dismiss = element("button", { type: "button", className: "icon close", innerHTML: icon("x"), ariaLabel: "Dismiss" });
    dismiss.onclick = close;
    const toast = element("div", { className: "panel toast" });
    toast.dataset.state = state;
    toast.dataset.id = id;
    toast.innerHTML = icon({ success: "check", pending: "loader", warn: "info", error: "alert" }[state] ?? "info", state === "pending" ? "spin" : "");
    toast.append(body, dismiss);
    const previous = [...ui.root.children].find(node => node.dataset.id === id);
    if (previous) previous.replaceWith(toast);
    else ui.root.prepend(toast);
    clearTimeout(timers.get(id));
    const delay = timeout ?? (state === "success" ? 8000 : 0);
    if (delay) timers.set(id, setTimeout(close, delay));
    return true;
  }

  Object.assign(globalThis, { triliumUI, triliumToast, triliumSend: send, triliumIcon: icon, triliumElement: element });
})();
