"use strict";

async function triliumExtract(kind, imageUrl) {
  const pageUrl = location.href;
  const pageTitle = document.title;
  const images = [];
  const marker = `TRILIUM_CLIP_${crypto.getRandomValues(new Uint32Array(4)).join("_")}_`;
  const allowed = new Set("a abbr b blockquote br caption cite code dd del div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img kbd li mark ol p pre q s samp small span strong sub sup table tbody td th thead tr tfoot u ul var".split(" "));
  const discard = new Set("button canvas embed form iframe input math noscript object script select style svg template textarea video audio".split(" "));
  const safeUrl = (value, image = false) => {
    if (!value) return null;
    if (image && /^data:image\/(?:png|jpeg|gif|webp|avif|bmp);base64,/i.test(value)) return value;
    try {
      const url = new URL(value, document.baseURI);
      if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.href;
    } catch {}
    return null;
  };

  const output = document.implementation.createHTMLDocument("");
  function bestSrcset(value) {
    let best;
    let largest = 0;
    for (const [, candidate, size] of (value ?? "").matchAll(/(?:^|,)\s*([^,\s]\S*)(?:\s+(\d*\.?\d+)[wx])?\s*(?=,|$)/g)) {
      const url = safeUrl(candidate, true);
      if (url && Number(size ?? 1) > largest) {
        best = url;
        largest = Number(size ?? 1);
      }
    }
    return best;
  }

  function imageSource(node) {
    for (const attr of ["data-srcset", "data-lazy-srcset"]) {
      const candidate = bestSrcset(node.getAttribute(attr));
      if (candidate) return candidate;
    }
    for (const attr of ["data-src", "data-lazy-src", "data-original"]) {
      const candidate = safeUrl(node.getAttribute(attr), true);
      if (candidate) return candidate;
    }
    const src = safeUrl(node.getAttribute("src"), true);
    const current = safeUrl(node.currentSrc, true);
    if (current && current !== src) return current;
    return bestSrcset(node.getAttribute("srcset")) ?? current ?? src;
  }

  function addImage(parent, src, alt) {
    const url = safeUrl(src, true);
    if (!url) return false;
    const img = output.createElement("img");
    img.alt = alt ?? "";
    img.setAttribute("src", `${marker}${images.length}`);
    images.push(url);
    parent.append(img);
    return true;
  }

  function clean(node, parent) {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(output.createTextNode(node.nodeValue));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || node.namespaceURI !== "http://www.w3.org/1999/xhtml") return;
    const tag = node.localName;
    if (discard.has(tag)) return;
    if (tag === "img") {
      addImage(parent, imageSource(node), node.getAttribute("alt"));
      return;
    }
    if (allowed.has(tag)) {
      const cleanNode = output.createElement(tag);
      if (tag === "a") {
        const link = safeUrl(node.getAttribute("href"));
        if (link) cleanNode.setAttribute("href", link);
      }
      for (const attr of ["colspan", "rowspan", "start"]) {
        const value = node.getAttribute(attr);
        if (/^\d{1,4}$/.test(value ?? "")) cleanNode.setAttribute(attr, value);
      }
      parent.append(cleanNode);
      parent = cleanNode;
    }
    for (const child of node.childNodes) clean(child, parent);
  }

  if (kind === "article") {
    const clone = document.cloneNode(true);
    const originals = document.querySelectorAll("img");
    clone.querySelectorAll("img").forEach((node, index) => {
      const src = imageSource(originals[index]);
      if (!src) return;
      node.setAttribute("src", src);
      node.removeAttribute("srcset");
    });
    const article = new Readability(clone, { serializer: element => element }).parse();
    if (!article?.content) throw new Error("No readable article was found. Try Clip selection or Save bookmark.");
    for (const child of article.content.childNodes) clean(child, output.body);
  } else if (kind === "selection") {
    const active = document.activeElement;
    const textControl = active instanceof HTMLTextAreaElement ||
      (active instanceof HTMLInputElement && active.type !== "password");
    if (textControl && active.selectionStart < active.selectionEnd) {
      const paragraph = output.createElement("p");
      const lines = active.value.slice(active.selectionStart, active.selectionEnd).split("\n");
      for (const [index, line] of lines.entries()) {
        if (index) paragraph.append(output.createElement("br"));
        paragraph.append(output.createTextNode(line));
      }
      output.body.append(paragraph);
    } else {
      const selection = getSelection();
      for (let i = 0; selection && !selection.isCollapsed && i < selection.rangeCount; i++) {
        for (const child of selection.getRangeAt(i).cloneContents().childNodes) clean(child, output.body);
      }
    }
    if (!output.body.textContent.trim() && !images.length) return null;
  } else if (!addImage(output.body, imageUrl)) {
    throw new Error("This image URL is not supported.");
  }

  const byteLimit = 5 * 1024 * 1024;
  const supported = /^image\/(png|jpeg|gif|webp|avif|bmp)$/i;
  const downloads = new Map();
  async function download(url) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(4500) });
      const type = response.headers.get("Content-Type")?.split(";")[0];
      if (!response.ok || !supported.test(type) || Number(response.headers.get("Content-Length")) > byteLimit) return null;
      const reader = response.body.getReader();
      const chunks = [];
      let length = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > byteLimit) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
      if (!length) return null;
      return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(new Blob(chunks, { type }));
      });
    } catch {
      return null;
    }
  }
  for (const url of images) {
    if (downloads.size >= 8) break;
    if (!downloads.has(url)) downloads.set(url, download(url));
  }
  const assets = Object.fromEntries(await Promise.all(
    Array.from(downloads, async ([url, result]) => [url, await result])
  ));
  return { pageUrl, pageTitle, html: output.body.innerHTML, images, marker, assets };
}
