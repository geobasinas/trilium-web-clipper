"use strict";

const $ = id => document.getElementById(id);
let saved;

function setStatus(message, state) {
  const status = $("status");
  status.hidden = false;
  status.dataset.state = state;
  status.textContent = message;
}

function updateMode() {
  const passwordMode = $("auth").value === "password";
  $("token-fields").hidden = passwordMode;
  $("password-fields").hidden = !passwordMode;
  $("test").hidden = passwordMode;
  $("save").textContent = passwordMode ? "Log in and connect" : "Save connection";
}

$("auth").addEventListener("change", updateMode);
$("server").addEventListener("input", () => {
  $("insecure").hidden = !/^http:\/\//i.test($("server").value.trim());
});

async function connect(save) {
  if (!$("connection").reportValidity()) return;
  const passwordMode = $("auth").value === "password";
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
      $("token").placeholder = "Token already saved for this server";
      $("auth").value = "token";
      updateMode();
    }
    setStatus(save ? `Connected to Trilium ${info.appVersion}. Ready to clip.` :
      `Connection works · Trilium ${info.appVersion}. Save to use this connection.`, "success");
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
  $("token").placeholder = "Token already saved for this server";
  $("server").dispatchEvent(new Event("input"));
});
