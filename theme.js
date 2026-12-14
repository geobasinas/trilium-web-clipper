"use strict";

(() => {
  const key = "theme";
  const root = document.documentElement;
  const scheme = document.querySelector('meta[name="color-scheme"]');
  const storage = (globalThis.browser ?? globalThis.chrome).storage;

  function apply(theme) {
    const value = theme === "light" || theme === "dark" ? theme : "system";
    root.dataset.theme = value;
    scheme.content = value === "system" ? "light dark" : value;
    const control = document.getElementById("theme");
    if (control) control.value = value;
  }

  apply(localStorage.getItem(key));
  window.addEventListener("storage", event => {
    if (event.storageArea === localStorage && (event.key === key || event.key === null)) {
      apply(localStorage.getItem(key));
    }
  });
  document.addEventListener("DOMContentLoaded", () => {
    const control = document.getElementById("theme");
    control.value = root.dataset.theme;
    control.addEventListener("change", () => {
      apply(control.value);
      localStorage.setItem(key, control.value);
      storage.local.set({ [key]: control.value }).catch(console.error);
    });
  });
})();
