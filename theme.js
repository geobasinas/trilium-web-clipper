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
    const control = document.getElementById("theme");
    apply(root.dataset.theme);
    control.addEventListener("click", () => {
      const next = modes[(modes.indexOf(root.dataset.theme) + 1) % modes.length];
      apply(next);
      localStorage.setItem(key, next);
      storage.local.set({ [key]: next }).catch(console.error);
    });
  });
})();
