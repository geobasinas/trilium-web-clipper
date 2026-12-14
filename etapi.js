"use strict";

const ext = globalThis.browser ?? globalThis.chrome;

function webUrl(value, base) {
  try {
    const url = new URL(value, base);
    if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url;
  } catch {}
  return null;
}

function serverUrl(value) {
  const url = webUrl(value.trim());
  if (!url || url.search || url.hash) {
    throw new Error("Enter a server URL starting with https:// or http://, without a query or fragment.");
  }
  return url.href.replace(/\/+$/, "");
}

function hostPattern(server) {
  const url = new URL(server);
  return `${url.protocol}//${url.hostname}/*`;
}

async function request(connection, path, { method = "GET", json, body, type, response = "json" } = {}) {
  const headers = new Headers();
  if (connection.token) headers.set("Authorization", connection.token);
  if (json !== undefined) {
    body = JSON.stringify(json);
    type = "application/json";
  }
  if (type) headers.set("Content-Type", type);
  let result;
  try {
    result = await fetch(`${connection.server}/etapi${path}`, {
      method, headers, body, credentials: "omit", redirect: "error", signal: AbortSignal.timeout(15000)
    });
  } catch {
    throw new Error("Could not reach Trilium. Check the server URL, site permission, and network.");
  }
  if (!result.ok) {
    const detail = await result.json().catch(() => ({}));
    if (detail?.code === "TOTP_REQUIRED") throw new Error("Enter your two-factor code and try again.");
    const message = typeof detail?.message === "string" ? `: ${detail.message}` : "";
    throw new Error(`Trilium returned HTTP ${result.status}${message}`);
  }
  if (response === "none" || result.status === 204) return;
  if (response === "text") return result.text();
  try {
    return await result.json();
  } catch {
    throw new Error("The server did not return ETAPI JSON. Check the Trilium base URL.");
  }
}

async function getConnection() {
  const { connection } = await ext.storage.local.get("connection");
  if (!connection?.server || !connection?.token) throw new Error("Connect to a Trilium server in Settings first.");
  if (!await ext.permissions.contains({ origins: [hostPattern(connection.server)] })) {
    throw new Error("Server permission was removed. Reconnect in Settings.");
  }
  return connection;
}

function localDay(date = new Date()) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(value => String(value).padStart(2, "0")).join("-");
}

function html(value) {
  return String(value).replace(/[&<>"']/g, character => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]
  ));
}
