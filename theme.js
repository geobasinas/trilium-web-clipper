"use strict";

(() => {
  const key = "theme";
  const root = document.documentElement;
  const scheme = document.querySelector('meta[name="color-scheme"]');
  const storage = (globalThis.browser ?? globalThis.chrome).storage;
  const modes = ["system", "light", "dark"];

  function apply(theme) {
    const value = modes.includes(theme) ? theme : "system";
    root.dataset.theme = value;
    scheme.content = value === "system" ? "light dark" : value;
    const control = document.getElementById("theme");
    for (const button of document.querySelectorAll("[data-theme-value]")) {
      button.setAttribute("aria-pressed", String(button.dataset.themeValue === value));
    }
    if (control) {
      control.title = `Theme: ${value[0].toUpperCase()}${value.slice(1)}`;
      control.setAttribute("aria-label", control.title);
    }
  }

  apply(localStorage.getItem(key));
  window.addEventListener("storage", event => {
    if (event.storageArea === localStorage && (event.key === key || event.key === null)) {
      apply(localStorage.getItem(key));
    }
  });
  document.addEventListener("DOMContentLoaded", () => {
    const choose = next => {
      apply(next);
      localStorage.setItem(key, next);
      storage.local.set({ [key]: next }).catch(console.error);
    };
    apply(root.dataset.theme);
    document.getElementById("theme")?.addEventListener("click", () => choose(modes[(modes.indexOf(root.dataset.theme) + 1) % modes.length]));
    for (const button of document.querySelectorAll("[data-theme-value]")) {
      button.addEventListener("click", () => choose(button.dataset.themeValue));
    }
  });
})();
