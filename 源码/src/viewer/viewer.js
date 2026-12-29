import { lightingGate } from "./lighting.js";

// ArcViewer's WebGL build expects these two browser hooks in its host page.
// Electron decodes Ogg through Chromium. No Safari decoder is required.
window.isSafari = false;
const notify = (action) => parent.postMessage(action, "*");
window.ToggleFullscreen = () => notify("expand");

const canvas = document.getElementById("unity-canvas");
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" || event.key === "F11") {
    event.preventDefault();
    notify(event.key === "Escape" ? "close" : "expand");
  }
}, true);
canvas.addEventListener("webglcontextlost", () => notify("failed"));
window.addEventListener("error", () => notify("failed"));
window.alert = () => notify("failed");

// Unity booting is separate from loading the selected song. ArcViewer sets the
// page title when the map becomes available, including on difficulty changes.
const observer = new MutationObserver(() => {
  if (!document.title.startsWith("ArcViewer | ")) return;
  observer.disconnect();
  notify("ready");
});
observer.observe(document.head, { subtree: true, childList: true, characterData: true });

let lastProgress = -1;
createUnityInstance(canvas, {
  dataUrl: "ArcViewer.data",
  frameworkUrl: "ArcViewer.framework.js",
  codeUrl: "ArcViewer.wasm",
  streamingAssetsUrl: "StreamingAssets",
  companyName: "AllPolanDev",
  productName: "ArcViewer",
  productVersion: "0.8.1",
  autoSyncPersistentDataPath: true,
  monitorRunDependencies: lightingGate(notify),
  devicePixelRatio: Math.min(1.5, window.devicePixelRatio),
}, (progress) => {
  const percent = Math.round(progress * 100);
  if (percent !== lastProgress) notify(percent);
  lastProgress = percent;
}).catch(() => notify("failed"));
