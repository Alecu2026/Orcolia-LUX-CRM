/* global chrome */
// Pe pagina device-ului deschisă din CRM (în cadru, filă sau fereastră): completează utilizatorul și parola și apasă butonul de conectare. Pe orice altă pagină nu face nimic.
(() => {
  const BUTTON = /^\s*(log ?-?in|sign ?-?in|connect|conect|autentific|intr[aă]|войти|вход|подключ|submit$|ok$)/i;
  const visible = (el) => !el.disabled && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";

  function setValue(el, value) {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
  }

  /** Câmpul de utilizator: ultimul câmp text dinaintea parolei. */
  function userField(scope, password) {
    const texts = [...scope.querySelectorAll("input")].filter((i) => ["text", "email", "tel"].includes(i.type) && visible(i));
    const before = texts.filter((i) => i.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING);
    return before.at(-1) ?? texts[0] ?? null;
  }

  function submit(scope, password) {
    const buttons = [...scope.querySelectorAll('button, input[type="submit"], input[type="button"], input[type="image"], a, [role="button"]')].filter(visible);
    const named = buttons.find((b) => BUTTON.test(b.innerText || b.value || b.getAttribute("aria-label") || b.title || ""));
    if (named) return named.click();
    const form = password.form;
    if (form) {
      const first = form.querySelector('button:not([type="button"]):not([type="reset"]), input[type="submit"]');
      return first ? first.click() : form.requestSubmit();
    }
    for (const type of ["keydown", "keypress", "keyup"]) password.dispatchEvent(new KeyboardEvent(type, { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
  }

  chrome.runtime
    .sendMessage({ type: "login" })
    .then((login) => {
      if (!login) return;
      const started = Date.now();
      // paginile construite din JavaScript afișează formularul mai târziu: îl așteptăm până la 30 s
      const timer = setInterval(() => {
        const password = [...document.querySelectorAll('input[type="password"]')].find(visible);
        if (!password) {
          if (Date.now() - started > 30000) clearInterval(timer);
          return;
        }
        clearInterval(timer);
        const scope = password.form ?? document;
        const user = userField(scope, password);
        if (user && login.user) setValue(user, login.user);
        if (login.password) setValue(password, login.password);
        chrome.runtime.sendMessage({ type: "done" }).catch(() => {});
        // doar cu parolă salvată se apasă butonul
        if (login.password) setTimeout(() => submit(scope, password), 300);
      }, 400);
    })
    .catch(() => {});
})();
