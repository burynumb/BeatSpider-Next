import { validCoverData } from "./renderers.js";

const selector = "span[data-local-cover]";
const limit = 4;

export function observeCovers(api) {
  const visible = new Map();
  const active = new Set();
  function current(node, ticket) {
    return visible.get(node) === ticket && node.isConnected &&
      node.dataset.localCover === ticket.id && node.dataset.coverHash === ticket.hash && !document.hidden &&
      !node.closest(".hidden, [hidden], dialog:not([open])");
  }

  async function load(id, batch) {
    active.add(id);
    let image;
    try {
      const { id: songId, hash } = batch[0][1];
      const data = await api("localCover", { id: songId, ...(hash && { hash }) });
      if (validCoverData(data) && batch.some(([node, ticket]) => current(node, ticket))) {
        const img = new Image();
        img.className = "song-cover";
        img.alt = "";
        img.src = data;
        await img.decode();
        image = img;
      }
    } catch {
      // A rescan, unavailable drive or unreadable image leaves the music icon.
    }
    for (const [node, ticket] of batch) {
      if (!current(node, ticket)) continue;
      intersections.unobserve(node);
      visible.delete(node);
      if (image) node.replaceWith(image.isConnected ? image.cloneNode() : image);
    }
  }

  function pump() {
    if (document.hidden || active.size >= limit) return;
    // Only share a request among rows already present at dispatch. A new page
    // may contain the same ID after a rescan but point to a different file.
    const batches = new Map();
    for (const [node, ticket] of visible) {
      const id = JSON.stringify([ticket.id, ticket.hash]);
      if (active.has(id) || !current(node, ticket)) continue;
      if (!batches.has(id)) batches.set(id, []);
      batches.get(id).push([node, ticket]);
    }
    for (const [id, batch] of batches) {
      if (active.size >= limit) break;
      void load(id, batch).finally(() => {
        active.delete(id);
        pump();
      });
    }
  }

  const intersections = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting && target.isConnected)
        visible.set(target, { id: target.dataset.localCover, hash: target.dataset.coverHash });
      else visible.delete(target);
    }
    pump();
  });
  function watch(node) {
    intersections.observe(node);
  }
  function forget(node) {
    visible.delete(node);
    intersections.unobserve(node);
  }
  function visit(root, callback) {
    if (root.nodeType !== 1) return;
    if (root.matches(selector)) callback(root);
    root.querySelectorAll(selector).forEach(callback);
  }
  const changes = new MutationObserver((records) => {
    for (const { target, type, addedNodes, removedNodes } of records) {
      if (type === "attributes") {
        forget(target);
        if (target.matches(selector)) watch(target);
        continue;
      }
      for (const root of removedNodes) visit(root, forget);
      for (const root of addedNodes) visit(root, watch);
    }
  });
  visit(document.body, watch);
  changes.observe(document.body, {
    childList: true, subtree: true, attributeFilter: ["data-local-cover", "data-cover-hash"],
  });
  document.addEventListener("visibilitychange", pump);
  return () => {
    document.removeEventListener("visibilitychange", pump);
    changes.disconnect();
    intersections.disconnect();
    visible.clear();
  };
}
