/* global chrome */
// Legătura dintre pagina CRM și extensie. Fundalul răspunde „ok” doar pentru adresele marcate ca „CRM-ul meu”.
let framed = false;

window.addEventListener("message", (e) => {
  if (e.source !== window || e.origin !== location.origin) return;
  const d = e.data;
  if (!d || d.source !== "crm-device-connect") return;
  chrome.runtime
    .sendMessage({ type: d.type, url: d.url, user: d.user, password: d.password, bounds: d.bounds })
    .then((r) => {
      if (!r?.ok) return;
      if (d.type === "frame") framed = true;
      if (d.type === "frameEnd") framed = false;
      window.postMessage({ source: "device-connect-extension", type: d.type }, location.origin);
    })
    .catch(() => {});
});

// plecare din pagina cu device-ul în cadru: regulile pentru cadru se șterg
window.addEventListener("pagehide", () => {
  if (framed) chrome.runtime.sendMessage({ type: "frameEnd" }).catch(() => {});
  framed = false;
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "cookies" && framed && window === window.top) window.postMessage({ source: "device-connect-extension", type: "cookies" }, location.origin);
});
