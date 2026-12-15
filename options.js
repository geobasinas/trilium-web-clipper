"use strict";

let saved;
let auth = "token";

function setStatus(message, state) {
  const status = $("status");
  status.hidden = false;
  status.dataset.state = state;
  status.textContent = message;
}

function updateMode() {
  const passwordMode = auth === "password";
  $("token-fields").hidden = passwordMode;
  $("password-fields").hidden = !passwordMode;
  $("test").hidden = passwordMode;
  $("save").textContent = passwordMode ? "Log in" : "Save";
  for (const button of document.querySelectorAll("[data-auth]")) button.setAttribute("aria-pressed", String(button.dataset.auth === auth));
}

function updateServer() {
  const value = $("server").value.trim();
  $("insecure").hidden = !/^http:\/\//i.test(value);
  $("token").placeholder = value.replace(/\/+$/, "") === saved?.server ? "Saved token" : "";
}

for (const button of document.querySelectorAll("[data-auth]")) {
  button.onclick = () => {
    auth = button.dataset.auth;
    updateMode();
  };
}
$("server").addEventListener("input", updateServer);

async function connect(save) {
  if (!$("connection").reportValidity()) return;
  const passwordMode = auth === "password";
  $("test").disabled = $("save").disabled = true;
  try {
    const server = serverUrl($("server").value);
    let token = $("token").value.trim() || (server === saved?.server ? saved.token : "");
    if (passwordMode && !$("password").value) throw new Error("Enter your Trilium password.");
    if (!passwordMode && !token) throw new Error("Enter an ETAPI token for this server.");
    setStatus("Connecting to Trilium…", "pending");
    if (!await ext.permissions.request({ origins: [hostPattern(server)] })) {
      throw new Error("Server access was not granted. Allow it to connect.");
    }
    if (passwordMode) {
      const json = { password: $("password").value, tokenName: "Trilium Web Clipper" };
      if ($("totp").value.trim()) json.totpToken = $("totp").value.trim();
      ({ authToken: token } = await request({ server }, "/auth/login", { method: "POST", json }));
      if (!token) throw new Error("Trilium did not return an ETAPI token.");
    }
    const connection = { server, token };
    const info = await request(connection, "/app-info");
    if (typeof info.appVersion !== "string") throw new Error("The server did not return Trilium application information.");
    if (save) {
      if (saved?.server !== server) await ext.storage.local.remove(["destination", "contextOutcome"]);
      await ext.storage.local.set({ connection });
      saved = connection;
      $("server").value = server;
      $("token").value = $("password").value = $("totp").value = "";
      updateServer();
      auth = "token";
      updateMode();
      showConnection(connection);
    }
    setStatus(save ? `Connected to Trilium ${info.appVersion}.` :
      `Connection works · Trilium ${info.appVersion}.`, "success");
  } catch (error) {
    setStatus(error.message, "error");
  } finally {
    $("test").disabled = $("save").disabled = false;
  }
}

$("connection").addEventListener("submit", event => {
  event.preventDefault();
  connect(true);
});
$("test").addEventListener("click", () => connect(false));

ext.storage.local.get("connection").then(({ connection }) => {
  if (!connection) return;
  saved = connection;
  $("server").value = connection.server;
  updateServer();
  showConnection(connection);
});

async function loadSettings() {
  const settings = await getSettings();
  let timer;
  const store = async (name, value) => {
    settings[name] = value;
    await ext.storage.local.set({ settings });
    $("saved-note").style.opacity = 1;
    clearTimeout(timer);
    timer = setTimeout(() => { $("saved-note").style.opacity = 0; }, 1500);
  };
  for (const control of document.querySelectorAll("[data-setting]")) {
    const name = control.dataset.setting;
    if (control.type === "checkbox") {
      control.checked = Boolean(settings[name]);
      control.onchange = () => store(name, control.checked);
    } else if (control.matches("input, select")) {
      control.value = settings[name];
      control.onchange = () => store(name, control.value.trim());
    } else {
      const buttons = [...control.querySelectorAll("[data-value]")];
      const mark = () => buttons.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.value === settings[name])));
      for (const button of buttons) button.onclick = () => store(name, button.dataset.value).then(mark);
      mark();
    }
  }
}

async function loadShortcuts() {
  const commands = await ext.commands.getAll();
  $("shortcuts").replaceChildren(...commands.map(command => el("div", { className: "shortcut" }, [
    el("span", { textContent: command.description || "Open the clipper" }),
    command.shortcut ? el("kbd", { textContent: command.shortcut }) : el("span", { className: "small muted", textContent: "Not set" })
  ])));
}

$("edit-shortcuts").onclick = async () => {
  if (ext.commands.openShortcutSettings) return ext.commands.openShortcutSettings();
  try {
    await ext.tabs.create({ url: "chrome://extensions/shortcuts" });
  } catch {
    $("shortcut-help").hidden = false;
    $("shortcut-help").textContent = "Open your browser's extension shortcut settings to change these.";
  }
};

const links = [...document.querySelectorAll("nav a")];
const observer = new IntersectionObserver(entries => {
  const visible = entries.find(entry => entry.isIntersecting);
  if (!visible) return;
  for (const link of links) link.setAttribute("aria-current", String(link.hash === `#${visible.target.id}`));
}, { rootMargin: "-10% 0px -70% 0px" });
for (const section of document.querySelectorAll("main section")) observer.observe(section);

loadSettings().catch(console.error);
loadShortcuts().catch(console.error);
