/* global chrome */
// Ține minte, pentru fila unde se deschide device-ul, datele de conectare — doar în memorie, doar pentru adresa device-ului și cel mult 90 de secunde.

const TTL = 90000;
const key = (tabId) => `t${tabId}`; // date de conectare în așteptare
const frameKey = (tabId) => `f${tabId}`; // device afișat în cadru, în fila CRM

const trustedOrigins = async () => (await chrome.storage.local.get("origins")).origins ?? [];

/** Datele în așteptare pentru fila respectivă, numai dacă pagina e tot pe adresa device-ului. */
async function pending(tabId, url, frameId) {
  const k = key(tabId);
  const p = (await chrome.storage.session.get(k))[k];
  if (!p) return null;
  if (Date.now() > p.until) {
    await chrome.storage.session.remove(k);
    return null;
  }
  // în fila CRM-ului datele sunt doar pentru cadrul cu device-ul, nu pentru pagina de sus
  if (p.frame && frameId === 0) return null;
  try {
    return new URL(url).hostname === p.host ? p : null;
  } catch {
    return null;
  }
}

async function remember(tabId, url, msg, frame) {
  const user = String(msg.user ?? "");
  const password = String(msg.password ?? "");
  if (!user && !password) return chrome.storage.session.remove(key(tabId));
  return chrome.storage.session.set({ [key(tabId)]: { host: url.hostname, user, password, frame, until: Date.now() + TTL, auth: [] } });
}

async function frameEnd(tabId) {
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [tabId] });
  await chrome.storage.session.remove(frameKey(tabId));
}

/** Pregătește cadrul din fila CRM: doar în această filă și doar pentru adresa device-ului, pagina se lasă afișată în cadru. */
async function frameStart(tabId, url, msg) {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [tabId],
    addRules: [
      {
        id: tabId,
        priority: 1,
        condition: { tabIds: [tabId], requestDomains: [url.hostname], resourceTypes: ["sub_frame"] },
        action: { type: "modifyHeaders", responseHeaders: ["x-frame-options", "content-security-policy"].map((header) => ({ header, operation: "remove" })) },
      },
    ],
  });
  await chrome.storage.session.set({ [frameKey(tabId)]: { host: url.hostname } });
  await remember(tabId, url, msg, true);
}

/** Deschide adresa într-o filă sau fereastră nouă: întâi goală, apoi datele, apoi adresa — pagina nu poate cere datele înainte să existe. */
async function openOutside(url, msg, sender) {
  let tab;
  if (msg.type === "window") {
    const b = msg.bounds ?? {};
    const place = Object.fromEntries(["left", "top", "width", "height"].filter((k) => Number.isFinite(b[k])).map((k) => [k, Math.round(b[k])]));
    const options = { url: "about:blank", type: "popup" };
    // Chrome refuză o fereastră așezată în afara ecranului: atunci o deschide unde crede el
    const win = await chrome.windows.create({ ...options, ...place }).catch(() => chrome.windows.create(options));
    tab = win.tabs[0];
  } else {
    tab = await chrome.tabs.create({ url: "about:blank", openerTabId: sender.tab?.id });
  }
  await remember(tab.id, url, msg, false);
  await chrome.tabs.update(tab.id, { url: url.href });
}

const FROM_CRM = ["ping", "frame", "frameEnd", "connect", "window"];

async function handle(msg, sender) {
  if (FROM_CRM.includes(msg.type)) {
    // doar paginile marcate de utilizator ca „CRM-ul meu” pot cere o conectare
    const trusted = sender.frameId === 0 && !!sender.tab && !!sender.origin && (await trustedOrigins()).includes(sender.origin);
    if (!trusted) return { ok: false };
    if (msg.type === "ping") return { ok: true };
    if (msg.type === "frameEnd") {
      await frameEnd(sender.tab.id);
      return { ok: true };
    }
    const url = new URL(String(msg.url));
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.origin === sender.origin) return { ok: false };
    if (msg.type === "frame") await frameStart(sender.tab.id, url, msg);
    else await openOutside(url, msg, sender);
    return { ok: true };
  }
  if (!sender.tab) return null;
  if (msg.type === "login") {
    const p = await pending(sender.tab.id, sender.url, sender.frameId);
    return p ? { user: p.user, password: p.password } : null;
  }
  // formularul a fost completat: o singură încercare (o parolă greșită nu se reia la nesfârșit)
  if (msg.type === "done") await chrome.storage.session.remove(key(sender.tab.id));
  return null;
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  handle(msg, sender).then(reply, () => reply(null));
  return true;
});

// Paginile care cer parola prin fereastra browserului (HTTP Basic / Digest).
chrome.webRequest.onAuthRequired.addListener(
  (details, callback) => {
    (async () => {
      const p = details.isProxy ? null : await pending(details.tabId, details.url, details.frameId);
      if (!p || p.auth.includes(details.requestId)) return callback({});
      await chrome.storage.session.set({ [key(details.tabId)]: { ...p, auth: [...p.auth, details.requestId] } });
      callback({ authCredentials: { username: p.user, password: p.password } });
    })().catch(() => callback({}));
  },
  { urls: ["<all_urls>"] },
  ["asyncBlocking"],
);

// Un device din cadru trimite un cookie pe care browserul nu îl păstrează într-un cadru de pe alt site: CRM-ul propune fereastra separată.
chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0 || details.frameId === 0) return;
    const lost = details.responseHeaders?.some((h) => h.name.toLowerCase() === "set-cookie" && !/samesite=none/i.test(h.value ?? ""));
    if (!lost) return;
    void chrome.storage.session.get(frameKey(details.tabId)).then((s) => {
      if (s[frameKey(details.tabId)]?.host === new URL(details.url).hostname) return chrome.tabs.sendMessage(details.tabId, { type: "cookies" }, { frameId: 0 }).catch(() => {});
    });
  },
  { urls: ["<all_urls>"], types: ["sub_frame", "xmlhttprequest"] },
  ["responseHeaders", "extraHeaders"],
);

chrome.tabs.onRemoved.addListener((tabId) => {
  void chrome.storage.session.remove(key(tabId));
  void frameEnd(tabId);
});
