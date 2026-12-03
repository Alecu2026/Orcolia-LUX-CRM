/* global chrome */
// Utilizatorul spune extensiei care e CRM-ul lui; numai acele adrese pot porni o conectare.
(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = new URL(tab?.url || "about:blank");
  const button = document.getElementById("toggle");
  const note = document.getElementById("note");
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    note.textContent = "Deschide întâi CRM-ul, apoi apasă din nou pe iconiță.";
    return;
  }
  document.getElementById("origin").textContent = url.origin;
  const draw = async () => {
    const list = (await chrome.storage.local.get("origins")).origins ?? [];
    const on = list.includes(url.origin);
    button.hidden = false;
    button.className = on ? "off" : "";
    button.textContent = on ? "Scoate această pagină" : "Acesta e CRM-ul meu";
    note.textContent = on ? "Gata. Reîncarcă pagina CRM și apasă „Conectează-te” pe un device." : "Apasă doar dacă pagina de acum este CRM-ul vostru.";
    button.onclick = async () => {
      await chrome.storage.local.set({ origins: on ? list.filter((o) => o !== url.origin) : [...list, url.origin] });
      await draw();
    };
  };
  await draw();
})();
