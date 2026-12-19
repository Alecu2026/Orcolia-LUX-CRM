"use client";

import { useEffect, useRef, useState } from "react";
import { deviceConnectAction, deviceProxyAction, logDeviceOpenAction, type DeviceLogin, type DeviceProxyResult } from "@/app/actions/devices";
import { useToast } from "./toast";
import { useT } from "@/lib/i18n/context";

const PAGE = "crm-device-connect";
const EXTENSION = "device-connect-extension";

type Bounds = { left: number; top: number; width: number; height: number };
type ExtensionMessage = { type: "ping" | "frame" | "frameEnd" | "connect" | "window"; url?: string; user?: string; password?: string; bounds?: Bounds };

/** Întreabă extensia „conectare la device-uri” (folderul `extension/`); răspunde doar dacă e instalată și această adresă e marcată ca CRM. */
function askExtension(message: ExtensionMessage): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      window.removeEventListener("message", onReply);
      clearTimeout(timer);
      resolve(ok);
    };
    const onReply = (e: MessageEvent) => {
      if (e.source === window && e.data?.source === EXTENSION && e.data.type === message.type) done(true);
    };
    const timer = setTimeout(() => done(false), message.type === "ping" ? 400 : 3000);
    window.addEventListener("message", onReply);
    window.postMessage({ source: PAGE, ...message }, window.location.origin);
  });
}

/** Adresa vine de pe altă origine decât CRM-ul (proxy-ul pe adresa lui)? Doar atunci cadrul poate rămâne fără sandbox. */
const otherOrigin = (url: string) => {
  try {
    return new URL(url, window.location.href).origin !== window.location.origin;
  } catch {
    return false;
  }
};

/** Adresă din rețeaua locală: pe acestea Chrome / Edge le lasă într-un CRM pe https, după „Permite” la accesul în rețeaua locală. */
const isLocalHost = (h: string) => /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)[\d.]+$/.test(h) || h === "localhost" || h.endsWith(".local");

type Session = {
  attempt: number;
  login: DeviceLogin;
  /** Extensia a pregătit cadrul (poate afișa pagini care interzic cadrul și completează logarea). */
  extension: boolean;
  /** Adresa device-ului e chiar a CRM-ului: nu se pune în cadru. */
  self: boolean;
  /** CRM pe https, pagină pe http. */
  insecure: boolean;
  local: boolean;
  /** Pagina adusă prin serverul CRM (adresa pentru cadru). */
  proxy: string | null;
  /** De ce nu poate serverul CRM să ajungă la device. */
  unreachable: string | null;
  /** Adresa device-ului deschisă prin server (alta decât cea cerută, dacă aceea nu răspunde). */
  address: string;
  /** Adresele pe care serverul nu le-a putut atinge, cu motivul. */
  tried: NonNullable<DeviceProxyResult["tried"]>;
};

/**
 * Pagina device-ului în interiorul CRM-ului. Se aduce prin serverul CRM, ca să meargă de pe orice calculator, fără VPN (ajunge la device doar serverul); dacă serverul nu ajunge la el,
 * rămâne calea directă din browser, care merge doar când calculatorul e în rețeaua device-ului.
 */
export default function DeviceViewer({ deviceId, name, links, address, hasLogin }: { deviceId: string; name: string; links: { label: string; url: string; raw: string }[]; address?: string; hasLogin: boolean }) {
  const t = useT();
  const toast = useToast();
  const link = links.find((l) => l.raw === address) ?? links[0];
  const [attempt, setAttempt] = useState(0);
  const [session, setSession] = useState<Session | null>(null);
  const [cookies, setCookies] = useState(false);
  const [shown, setShown] = useState(false);
  const [network, setNetwork] = useState<PermissionState | null>(null);
  const [top, setTop] = useState(120);
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const started = useRef(-1);
  const frame = useRef<HTMLIFrameElement>(null);
  const escapes = useRef<number[]>([]);
  /** Ce a eșuat în pagina device-ului (raportat de scriptul din pagină): cereri respinse, erori de cod, WebSocket. */
  const [diag, setDiag] = useState<string[]>([]);

  // la fiecare (re)încărcare: datele de conectare, apoi extensia pregătește cadrul, și abia apoi se cere pagina
  useEffect(() => {
    if (started.current === attempt) return;
    started.current = attempt;
    void (async () => {
      const ping = await askExtension({ type: "ping" });
      let login: DeviceLogin = {};
      if (hasLogin) login = await deviceConnectAction(deviceId, link.raw).catch(() => ({ error: "Eroare" }));
      else void logDeviceOpenAction(deviceId, link.raw).catch(() => {});
      if (login.error) toast.error(t(login.error));
      const target = new URL(link.url);
      const self = target.origin === window.location.origin;
      const insecure = window.location.protocol === "https:" && target.protocol === "http:";
      // adresa aleasă de utilizator rămâne; altfel, dacă prima nu răspunde, serverul încearcă și celelalte adrese ale device-ului
      const via: DeviceProxyResult = !self ? await deviceProxyAction(deviceId, link.raw, link.raw !== address).catch(() => ({ unreachable: "Eroare" })) : {};
      // prin serverul CRM extensia nu mai are ce face în cadru; rămâne pentru fereastra / fila separată
      const extension = ping && !self && (via.url ? true : await askExtension({ type: "frame", url: link.url, user: login.user, password: login.password }));
      setSession({ attempt, login, extension, self, insecure, local: isLocalHost(target.hostname), proxy: via.url ?? null, unreachable: via.unreachable ?? null, address: via.address ?? link.raw, tried: via.tried ?? [] });
    })();
  }, [attempt, address, deviceId, hasLogin, link.raw, link.url, t, toast]);

  useEffect(() => () => void askExtension({ type: "frameEnd" }), []);

  // pagina device-ului a ajuns, din cod, la o adresă a CRM-ului (FrameEscape): o încărcăm prin proxy; cel mult 3 ori în 10 s, ca să nu se învârtă la nesfârșit
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const el = frame.current;
      const log = (e.data as { dpLog?: unknown } | null)?.dpLog;
      if (el && e.source === el.contentWindow && Array.isArray(log)) {
        setDiag(log.filter((x): x is string => typeof x === "string").slice(0, 60));
        return;
      }
      const path = (e.data as { crmEscape?: unknown } | null)?.crmEscape;
      const root = /^(?:https?:\/\/[^/]+)?\/api\/dp\/[\w-]{32}/.exec(el?.getAttribute("src") ?? "")?.[0];
      if (!el || e.source !== el.contentWindow || typeof path !== "string" || !root || !path.startsWith("/") || path.startsWith("//")) return;
      const now = Date.now();
      escapes.current = [...escapes.current.filter((x) => now - x < 10_000), now];
      if (escapes.current.length <= 3) el.src = root + path;
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // extensia anunță că pagina din cadru vrea cookie-uri (pe care browserul nu le păstrează într-un cadru de pe alt site)
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source === window && e.data?.source === EXTENSION && e.data.type === "cookies") setCookies(true);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    let status: PermissionStatus | null = null;
    let alive = true;
    navigator.permissions
      ?.query({ name: "local-network" as PermissionName })
      .then((s) => {
        if (!alive) return;
        status = s;
        setNetwork(s.state);
        s.onchange = () => setNetwork(s.state);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (status) status.onchange = null;
    };
  }, []);

  // cadrul umple restul ecranului, oriunde ar începe pagina (bară de sus, banner)
  useEffect(() => {
    const measure = () => root.current && setTop(Math.round(root.current.getBoundingClientRect().top + window.scrollY));
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  function reload() {
    setSession(null);
    setDiag([]);
    setCookies(false);
    setAttempt((a) => a + 1);
  }

  const copy = (v: string, message: string) => void navigator.clipboard.writeText(v).then(() => toast.success(t(message))).catch(() => {});

  /** Dreptunghiul cadrului pe ecran, ca fereastra separată să se așeze exact peste el. */
  function bounds(): Bounds {
    const r = box.current!.getBoundingClientRect();
    const side = Math.max(0, (window.outerWidth - window.innerWidth) / 2);
    return {
      left: Math.round(window.screenX + side + r.left),
      top: Math.round(window.screenY + Math.max(0, window.outerHeight - window.innerHeight - side) + r.top),
      width: Math.round(r.width),
      height: Math.round(r.height),
    };
  }

  async function openOutside(kind: "window" | "connect") {
    if (!session) return;
    const { user, password } = session.login;
    const place = bounds();
    // adusă prin server: aceeași adresă și în afara cadrului (browserul poate să nu ajungă direct la device)
    if (!session.proxy && session.extension && (await askExtension({ type: kind, url: link.url, user, password, bounds: place }))) return;
    if (password) copy(password, "Parola copiată");
    const features = kind === "window" ? `popup,left=${place.left},top=${place.top},width=${place.width},height=${place.height},` : "";
    window.open(session.proxy ?? link.url, "_blank", `${features}noopener,noreferrer`);
  }

  const login = session?.login;
  const small = "tap inline-flex h-8 cursor-pointer items-center whitespace-nowrap rounded-lg border border-[var(--color-line)] bg-[var(--color-surface)] px-2.5 text-xs font-medium hover:bg-[var(--color-surface-2)] disabled:opacity-50";
  const primary = "tap inline-flex h-8 cursor-pointer items-center whitespace-nowrap rounded-lg bg-brand px-3 text-xs font-semibold text-white hover:bg-brand-strong disabled:opacity-50";
  const warn = "rounded-lg bg-st-progress/10 px-3 py-1.5 text-xs text-st-progress";

  return (
    <div ref={root} style={{ "--top": `${top}px` } as React.CSSProperties} className="-mx-2 -mb-[4.5rem] flex h-[calc(100dvh-var(--top)-5rem-env(safe-area-inset-bottom))] min-h-[420px] flex-col gap-2 lg:-mx-4 lg:-mb-6 lg:h-[calc(100dvh-var(--top)-1rem)]">
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" onClick={() => (window.history.length > 1 ? window.history.back() : window.location.assign("/devices"))} className={small}>← {t("Înapoi")}</button>
        <a href={`/devices?id=${deviceId}`} className="min-w-0 max-w-[40vw] truncate text-sm font-bold hover:underline">{name}</a>
        {links.length > 1 ? (
          <select value={session?.address ?? link.raw} onChange={(e) => window.location.replace(`/devices/web/${deviceId}?adr=${encodeURIComponent(e.target.value)}`)} aria-label={t("Alte adrese")} className="h-8 max-w-[60vw] rounded-lg border border-[var(--color-line)] bg-[var(--color-surface)] px-2 font-mono text-xs">
            {links.map((l) => (
              <option key={l.url} value={l.raw}>{t(l.label)} · {l.raw}</option>
            ))}
          </select>
        ) : (
          <span className="hidden min-w-0 max-w-[30vw] truncate font-mono text-xs text-ink-soft sm:inline">{link.url}</span>
        )}
        <span className="ml-auto flex flex-wrap items-center gap-1.5">
          {login?.user && <button type="button" onClick={() => copy(login.user ?? "", "Copiat")} title={t("Copiază")} className={small}>{t("Utilizator")}: <span className="ml-1 max-w-32 truncate font-mono">{login.user}</span></button>}
          {login?.password && (
            <>
              <button type="button" onClick={() => copy(login.password ?? "", "Parola copiată")} title={t("Copiază")} className={small}>{t("Parolă")}: <span className="ml-1 max-w-32 truncate font-mono">{shown ? login.password : "••••••"}</span></button>
              <button type="button" onClick={() => setShown((s) => !s)} title={t("Arată / ascunde")} aria-label={t("Arată / ascunde")} className={small}>👁</button>
            </>
          )}
          <button type="button" disabled={!session} onClick={reload} className={small}>⟳ {t("Reîncarcă")}</button>
          {session?.proxy && <button type="button" onClick={() => window.location.assign(session.proxy!)} title={t("Pentru paginile care nu merg în cadru. Înapoi în CRM: butonul „← CRM” din colțul de jos.")} className={small}>⛶ {t("Pagină întreagă")}</button>}
          <button type="button" disabled={!session} onClick={() => void openOutside("window")} className={primary}>⧉ {t("Fereastră peste CRM")}</button>
          <button type="button" disabled={!session} onClick={() => void openOutside("connect")} className={small}>{t("Filă nouă")} ↗</button>
        </span>
      </div>

      {session?.proxy && session.address !== link.raw && (
        <p className={warn}>⚠ {t("Adresa {adresa} nu răspunde ({motiv}); pagina s-a deschis prin {alta}.", { adresa: link.raw, motiv: session.tried[0]?.reason ?? "—", alta: session.address })}</p>
      )}
      {session?.insecure && !session.proxy && session.local && network === "denied" && <p className={warn}>⚠ {t("Accesul la rețeaua locală e blocat pentru CRM. Apasă pe iconița din stânga adresei → Setări site → „Rețea locală” → Permite, apoi „Reîncarcă”.")}</p>}
      {session?.insecure && !session.proxy && session.local && network !== "denied" && network !== "granted" && <p className={warn}>{t("Dacă browserul întreabă de accesul la rețeaua locală, apasă „Permite”. Dacă pagina nu apare (iPhone, Safari, Firefox), folosește „Filă nouă”.")}</p>}
      {session && !session.proxy && session.unreachable && !(session.insecure && !session.local) && <p className={warn}>⚠ {t("Serverul CRM nu ajunge la device ({motiv}). Pagina se cere direct din browser și apare doar dacă acest calculator e în rețeaua device-ului.", { motiv: session.unreachable })}</p>}
      {cookies && !session?.proxy && (
        <p className={`${warn} flex flex-wrap items-center gap-2`}>
          <span>⚠ {t("Device-ul acesta folosește cookie-uri: în interiorul CRM-ului s-ar putea să nu rămâi logat.")}</span>
          <button type="button" onClick={() => void openOutside("window")} className={primary}>⧉ {t("Fereastră peste CRM")}</button>
        </p>
      )}

      <div ref={box} className="card min-h-0 flex-1 overflow-hidden !p-0">
        {!session ? (
          <p className="p-4 text-sm text-ink-soft">{t("Se încarcă…")}</p>
        ) : session.self ? (
          <p className="p-4 text-sm text-ink-soft">{t("Adresa device-ului este chiar a CRM-ului: verifică URL-ul din fișa device-ului.")}</p>
        ) : session.proxy ? (
          // izolat de CRM: pe adresa CRM-ului, cadru „sandbox” fără „allow-same-origin” (codul de pe device nu ajunge la datele sau sesiunea CRM-ului);
          // pe adresa separată a proxy-ului (DEVICE_PROXY_ORIGIN) izolarea o face originea diferită, iar fără sandbox cadrele unei interfețe cu frameset se văd și se pot naviga între ele
          <iframe ref={frame} key={session.attempt} src={session.proxy} title={name} allow="fullscreen" sandbox={otherOrigin(session.proxy) ? undefined : "allow-scripts allow-forms allow-modals allow-popups allow-downloads"} className="size-full border-0 bg-white" />
        ) : session.insecure && !session.local ? (
          <div className="flex flex-col gap-3 p-4 text-sm">
            <p className="font-semibold">{t("Serverul CRM nu ajunge la pagina device-ului.")}</p>
            <ul className="flex flex-col gap-1 text-xs">
              {(session.tried.length ? session.tried : [{ label: link.label, raw: link.raw, reason: session.unreachable ?? "—" }]).map((x) => (
                <li key={x.raw} className="flex flex-wrap gap-x-2">
                  <span className="font-medium">{t(x.label)}</span>
                  <span className="font-mono">{x.raw}</span>
                  <span className="text-st-cancelled">{x.reason}</span>
                </li>
              ))}
            </ul>
            <ul className="list-disc space-y-1 pl-4 text-xs text-ink-soft">
              <li>{t("Verifică în fișa device-ului adresa paginii de gestionare: dacă pagina e pe alt port, scrie-l (ex. http://1.2.3.4:8080).")}</li>
              <li>{t("Dacă device-ul e accesibil doar prin VPN / Wireguard, completează adresa respectivă în fișă: serverul CRM o încearcă singur.")}</li>
              <li>{t("„Filă nouă” deschide adresa direct din browser: merge doar dacă acest calculator e în rețeaua device-ului.")}</li>
            </ul>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" onClick={reload} className={small}>⟳ {t("Reîncearcă")}</button>
              <a href={`/devices?id=${deviceId}`} className={small}>{t("Deschide fișa device-ului")}</a>
            </div>
          </div>
        ) : (
          // fără „allow-top-navigation”: pagina device-ului nu poate muta CRM-ul în altă parte
          <iframe key={session.attempt} src={link.url} title={name} referrerPolicy="no-referrer" allow="local-network-access; local-network; loopback-network; fullscreen" sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads" className="size-full border-0 bg-white" />
        )}
      </div>

      {diag.length > 0 && (
        <details open className="text-xs text-ink-soft">
          <summary className="cursor-pointer font-semibold text-st-progress">{t("Ce a eșuat în pagina device-ului")} ({diag.length})</summary>
          <ul className="mt-1.5 max-h-32 list-disc space-y-0.5 overflow-auto pl-4 font-mono">
            {diag.map((d) => (
              <li key={d} className="break-all">{d}</li>
            ))}
          </ul>
        </details>
      )}

      <details className="text-xs text-ink-soft">
        <summary className="cursor-pointer font-semibold text-brand">{t("Pagina nu apare sau nu te loghează?")}</summary>
        <ul className="mt-1.5 max-h-40 list-disc space-y-1 overflow-auto pl-4">
          <li>{t("Unele device-uri nu pot fi afișate în alt site sau nu păstrează logarea acolo: „Fereastră peste CRM” merge și pentru ele.")}</li>
          <li>{t("Device pe https cu certificat propriu: deschide-l o dată în „Filă nouă”, acceptă certificatul, apoi „Reîncarcă”.")}</li>
          {session && !session.extension && (
            <>
              <li>{t("Pe calculator, cu extensia, pagina se loghează singură și se afișează și când device-ul interzice cadrul:")} <a href="/conectare-device-uri.zip" download className="font-semibold text-brand underline">{t("Descarcă extensia")}</a> {t("și dezarhiveaz-o într-un folder.")}</li>
              <li>{t("Deschide chrome://extensions (în Edge: edge://extensions), pornește „Mod dezvoltator” și apasă „Încarcă extensia neîmpachetată”.")}</li>
              <li>{t("Cu CRM-ul deschis, apasă pe iconița extensiei → „Acesta e CRM-ul meu”, apoi reîncarcă pagina.")}</li>
            </>
          )}
        </ul>
      </details>
    </div>
  );
}
