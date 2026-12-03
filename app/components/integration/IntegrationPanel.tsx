"use client";

import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n/context";
import type { CounterRow } from "@/lib/services/counters";
import type { IntegrationDevices, IntegrationStats } from "@/lib/services/integration";
import { ColumnChart, type Bar } from "./ColumnChart";
import KeptBrowser from "./KeptBrowser";
import SeenBrowser from "./SeenBrowser";
import ExpandButton, { useExpand } from "./Expand";
import Board from "./Board";
import Widget from "./Widget";
import ChannelsWidget from "./ChannelsWidget";
import "./integration.css";

const nf = new Intl.NumberFormat("ro-RO");
const p2 = (n: number) => String(n).padStart(2, "0");
const clock = (ms: number) => `${p2(new Date(ms).getHours())}:${p2(new Date(ms).getMinutes())}:${p2(new Date(ms).getSeconds())}`;

const sample = () => `[
  { "name": "S09840657", "volume_m3": 31.259, "ts": ${Date.now() - 60_000} }
]`;
const SAMPLE_DOC = () => `{
  "tb": { "name": "S09840657" },
  "attrs": { "devEUI": "0000000000000000" },
  "tel": {
    "Volume_m3_Total": { "t": ${Date.now() - 60_000}, "v": "31.259" },
    "rssi": { "t": ${Date.now() - 60_000}, "v": "-111" }
  }
}`;

export type IntegrationCan = { view: boolean; edit: boolean; delete: boolean };

/**
 * Integrare API: starea lui `POST /api/integration` (mesaje primite direct de la LoRaWAN / antene). Se actualizează la 2 secunde. „Verifică un mesaj” îl validează
 * și arată ce s-ar întâmpla cu citirea, FĂRĂ să-l salveze. Nu afișează tokenul și nici conținutul mesajelor primite.
 * `can`: Editare = reia datele păstrate; Ștergere (administratori) = curăță datele păstrate și resetează verificarea continuității (butoanele care n-ar merge nu apar).
 */
export default function IntegrationPanel({ can }: { can: IntegrationCan }) {
  const t = useT();
  const [s, setS] = useState<IntegrationStats | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [origin, setOrigin] = useState("https://<server>");
  const [text, setText] = useState("");
  const [check, setCheck] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [reMsg, setReMsg] = useState<string | null>(null);
  const [dev, setDev] = useState<IntegrationDevices | null>(null);
  const [cnt, setCnt] = useState<CounterRow[] | null>(null);
  const [devFull, setDevFull] = useExpand();
  const age = (ms: number | null) => (ms === null ? "—" : ms < 1000 ? "< 1 s" : ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);

  useEffect(() => {
    const t0 = setTimeout(() => {
      setOrigin(window.location.origin);
      setText((v) => v || sample());
    }, 0);
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch("/api/integration/stats", { cache: "no-store" });
        if (r.status === 401) {
          window.location.replace("/login");
          return;
        }
        if (!r.ok) throw new Error("Nu am putut citi starea.");
        const j = (await r.json()) as IntegrationStats;
        if (alive) {
          setS(j);
          setErr(null);
        }
      } catch (e) {
        if (alive) setErr((e as Error).message);
      }
    };
    const loadDev = async () => {
      try {
        const r = await fetch("/api/integration/devices", { cache: "no-store" });
        if (r.ok && alive) setDev((await r.json()) as IntegrationDevices);
      } catch {
        /* lista se reîncearcă la următoarea citire */
      }
    };
    const loadCnt = async () => {
      try {
        const r = await fetch("/api/integration/counters", { cache: "no-store" });
        if (r.ok && alive) setCnt(((await r.json()) as { streams: CounterRow[] }).streams);
      } catch {
        /* se reîncearcă la următoarea citire */
      }
    };
    void load();
    void loadDev();
    void loadCnt();
    const tc = setInterval(() => document.visibilityState === "visible" && void loadCnt(), 3000);
    const td = setInterval(() => document.visibilityState === "visible" && void loadDev(), 10_000);
    const ts = setInterval(() => document.visibilityState === "visible" && void load(), 2000);
    return () => {
      alive = false;
      clearTimeout(t0);
      clearInterval(ts);
      clearInterval(td);
      clearInterval(tc);
    };
  }, []);

  const STATUS_TEXT: Record<string, string> = {
    saved: t("ar salva citirea lunii"),
    unchanged: t("fără schimbări (aceeași citire)"),
    field: t("nu se scrie: există o citire de teren"),
    stale: t("nu se scrie: transmisie din altă lună"),
    future: t("nu se scrie: ora e în viitor"),
    pending: t("contor încă necunoscut în CRM: volumul așteaptă un plătitor"),
    "fără volum": t("se primește, dar fără volum nu se face citire"),
  };
  const verify = async () => {
    setBusy(true);
    try {
      const r = await fetch("/api/integration/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: text });
      const j = (await r.json()) as { ok: boolean; error?: string; id?: string; status?: string; summary?: unknown };
      setCheck(j.ok ? { ok: true, text: `${t("Valid. Contor: {id}", { id: j.id ?? "" })} · ${STATUS_TEXT[j.status ?? ""] ?? j.status}\n\n${t("Rezultat:")}\n${JSON.stringify(j.summary, null, 2)}` } : { ok: false, text: t(j.error ?? "Mesaj invalid.") });
    } catch {
      setCheck({ ok: false, text: t("Nu am putut verifica mesajul.") });
    } finally {
      setBusy(false);
    }
  };

  const reprocess = async () => {
    setReMsg(t("se reia…"));
    try {
      const r = await fetch("/api/integration/reprocess", { method: "POST" });
      const j = (await r.json()) as { moved?: number; remaining?: number; error?: string };
      setReMsg(r.ok ? t("{a} aplicate acum, {b} rămase păstrate", { a: nf.format(j.moved ?? 0), b: nf.format(j.remaining ?? 0) }) : t(j.error ?? "Nu am putut relua."));
      const d = await fetch("/api/integration/devices", { cache: "no-store" });
      if (d.ok) setDev((await d.json()) as IntegrationDevices);
    } catch {
      setReMsg(t("Nu am putut relua."));
    }
  };

  const barsOf = (series: number[] | undefined): Bar[] => (series ?? Array(60).fill(0)).map((v, i) => ({ label: t("acum {n} s", { n: 59 - i }), axis: i % 10 === 0 ? `−${59 - i} s` : "", value: v, ghost: 0 }));
  const barsMqtt = barsOf(s?.perSecond.mqtt);
  const barsHttp = barsOf(s?.perSecond.http);
  const lagBad = !!s && s.oldestAgeMs !== null && s.oldestAgeMs > 30_000;
  const evStatus = (st: string) => (st === "primit" ? "" : st === "citire salvată" || st.startsWith("plătitor atribuit") ? "ok" : st === "neschimbat" ? "" : "warn");

  return (
    <div className="integ">
      <div className="page">
        <section className="stats" aria-label={t("Stare")} aria-live="polite">
          <div className="stat"><div className="k">{t("Primite / secundă")}</div><div className="v">{s ? nf.format(s.rateRx10) : "—"}</div><div className="s">{t("media ultimelor 10 s")}</div></div>
          <div className="stat"><div className="k">MQTT / {t("secundă")}</div><div className="v">{s ? nf.format(s.rateMqtt10) : "—"}</div><div className="s">{t("media ultimelor 10 s")}</div></div>
          <div className="stat"><div className="k">HTTP / {t("secundă")}</div><div className="v">{s ? nf.format(s.rateHttp10) : "—"}</div><div className="s">{t("media ultimelor 10 s")}</div></div>
          <div className="stat"><div className="k">{t("Salvate / secundă")}</div><div className="v">{s ? nf.format(s.rateOk10) : "—"}</div><div className="s">{t("media ultimelor 10 s")}</div></div>
          <div className={`stat ${s && s.depth > 1000 ? "alert" : ""}`}><div className="k">{t("În cutia de intrare")}</div><div className="v">{s ? nf.format(s.depth) : "—"}</div><div className="s">{s ? t("cel mai vechi: {a} · limita {b}", { a: age(s.oldestAgeMs), b: nf.format(s.maxInbox) }) : " "}</div></div>
          <div className="stat"><div className="k">{t("Ultimul pachet aplicat")}</div><div className="v">{s?.lastBatch ? `${nf.format(s.lastBatch.n)}` : "—"}</div><div className="s">{s?.lastBatch ? `${s.lastBatch.ms} ms · ${clock(s.lastBatch.at)}` : t("încă niciunul")}</div></div>
          <div className="stat"><div className="k">{t("Durată pachet (p50 / p95)")}</div><div className="v" style={{ fontSize: 18 }}>{s?.batchP50 != null ? `${s.batchP50} / ${s.batchP95} ms` : "—"}</div><div className="s">{t("ultimele 100 de pachete")}</div></div>
          <div className={`stat ${s && s.keptCount > 0 ? "alert" : ""}`}><div className="k">{t("Păstrate pentru procesare ulterioară")}</div><div className="v">{s ? nf.format(s.keptCount) : "—"}</div><div className="s">{can.edit && <button type="button" className="btn btn-sm" onClick={reprocess}>{t("Reia acum")}</button>} {reMsg ?? t("alt format / mesaj fără numele contorului")}</div></div>
          <div className={`stat ${s && s.deadCount > 0 ? "alert" : ""}`}><div className="k">{t("Respinse la aplicare")}</div><div className="v">{s ? nf.format(s.deadCount) : "—"}</div><div className="s">{t("în „integration_dead” (30 de zile)")}</div></div>
          <div className={`stat ${s && s.pendingMeters > 0 ? "alert" : ""}`}><div className="k">{t("Contoare necunoscute în CRM")}</div><div className="v">{s ? nf.format(s.pendingMeters) : "—"}</div><div className="s">{t("volumul așteaptă un plătitor")}</div></div>
        </section>

        {lagBad && <p className="form-error" role="alert">{t("Mesajele așteaptă de {a}: aplicarea nu ține pasul sau baza de date e lentă. Nu se pierde nimic, dar citirile se actualizează cu întârziere.", { a: age(s?.oldestAgeMs ?? null) })}</p>}
        {s?.lastError && <p className="form-error" role="alert">{t("Eroare la aplicare (se reîncearcă singură, mesajele rămân în cutie):")} {s.lastError}</p>}
        {err && <p className="form-error" role="alert">{t(err)}</p>}

        <Board
          id="integration"
          items={[
            { id: "help", title: t("Instrucțiuni de trimitere"), node: (
              <Widget key="help" id="help" defaultH={0} minH={140} ariaLabel={t("Cum se trimite")}>
                <header className="card-h">
                  <div>
                    <h3>{t("Integrare: mesaje direct de la LoRaWAN / antene")}</h3>
                    <p>
                      <span className={`badge ${s?.enabled ? "ok" : "danger"}`}>{s ? (s.enabled ? t("activă") : t("dezactivată: lipsește INTEGRATION_TOKEN")) : t("se verifică…")}</span>{" "}
                      {t("Un răspuns 200 înseamnă că datele sunt salvate durabil. Mesajele cu numărul contorului și volumul devin citirea lunii în câteva secunde (aceleași reguli ca extragerea LoRaWAN: nu suprascriu citirea de teren, indexul se rotunjește la întreg); un contor încă necunoscut în CRM (fără plătitor) se primește la fel: volumul lui așteaptă și se aplică singur când contorul apare în CRM; orice altceva se păstrează pentru procesare ulterioară (nu dă eroare). Dacă primești altceva decât 200 (503, timeout), reîncearcă: reîncercarea nu strică nimic.")}
                    </p>
                  </div>
                </header>
                <pre className="json" style={{ maxHeight: 260 }}>{`curl -X POST ${origin}/api/integration \\
  -H "Authorization: Bearer <INTEGRATION_TOKEN>" \\
  -H "Content-Type: application/json" \\
  -d '[ { "name": "S09840657", "volume_m3": 31.259, "ts": 1795464061182 } ]'

# ${t("rute separate pe canale (același token și același răspuns): /api/integration/mqtt (JSON-ul ChirpStack trimis de Node-RED) și /api/integration/http (integrarea HTTP a ChirpStack); /api/integration deduce canalul din format")}

# ${t("se poate trimite orice (obiect, listă, text), cel mult 8 MB; corpul poate fi comprimat: Content-Encoding: gzip")}
# ${t("formate: rândul listei LoRaWAN { name, volume_m3, ts } · documentul de contor { tb: { name }, tel: { Volume_m3_Total: { t, v } } } · uplink brut ChirpStack (Axioma W1: volumul se decodează din cadrul fPort 100; alte cadre doar intră în evidența contorului)")}
# ${t("contorul se identifică prin numărul din nume (fără „S”) sau prin devEUI (învățat din mesajele care au și nume)")}
# ${t("răspuns: { \"received\": 1, \"accepted\": 1, \"applied\": 0, \"kept\": 1 }  (accepted = primit și salvat: treci la următorul · applied = se aplică acum pe contoare · kept = păstrat pentru procesare ulterioară)")}
# ${t("401 token greșit (cu motivul)   ·   503 ocupat (Retry-After): reîncearcă")}`}</pre>
              </Widget>
            ) },
            { id: "rate", title: t("Ritm: mesaje pe secundă"), node: (
              <Widget key="rate" id="rate" defaultH={0} minH={160} ariaLabel={t("Ritm")}>
                <header className="card-h"><div><h3>{t("Mesaje primite pe secundă")}</h3><p>{t("ultimele 60 de secunde (de la acest proces), separat pe canale")}</p></div></header>
                <h4 style={{ margin: "4px 0 2px", fontSize: 13 }}>MQTT <span className="cell-sub">· /api/integration/mqtt · {s ? t("{n} mesaje de la pornire", { n: nf.format(s.totals.rxMqtt) }) : ""}</span></h4>
                <ColumnChart unit={t("mesaje")} bars={barsMqtt} ariaLabel={t("Mesaje primite prin MQTT pe secundă în ultimul minut")} height={120} labelWidth={44} />
                <h4 style={{ margin: "10px 0 2px", fontSize: 13 }}>HTTP <span className="cell-sub">· /api/integration/http · {s ? t("{n} mesaje de la pornire", { n: nf.format(s.totals.rxHttp) }) : ""}</span></h4>
                <ColumnChart unit={t("mesaje")} bars={barsHttp} ariaLabel={t("Mesaje primite prin HTTP pe secundă în ultimul minut")} height={120} labelWidth={44} />
                <p className="cell-sub" style={{ margin: "6px 0 0", whiteSpace: "normal" }}>
                  {s
                    ? t("De la pornirea procesului: {rx} primite · {kept} păstrate pentru procesare ulterioară · {proc} aplicate ({saved} citiri salvate, {same} fără schimbări, {novol} fără volum, {skip} nescrise: citire de teren / altă lună / mesaj mai vechi) · {busy} refuzate din cauza cutiei pline", {
                        rx: nf.format(s.totals.received), kept: nf.format(s.totals.kept), proc: nf.format(s.totals.processed), saved: nf.format(s.totals.saved), same: nf.format(s.totals.unchanged),
                        novol: nf.format(s.totals.noVolume), skip: nf.format(s.totals.skipped), busy: nf.format(s.totals.busy),
                      })
                    : t("se încarcă…")}
                </p>
              </Widget>
            ) },
            { id: "channels", title: t("Comparație canale"), node: <ChannelsWidget key="channels" /> },
            { id: "check", title: t("Verifică un mesaj"), node: (
              <Widget key="check" id="check" defaultH={0} minH={200} ariaLabel={t("Verifică un mesaj")}>
                <header className="card-h"><div><h3>{t("Verifică un mesaj")}</h3><p>{t("îl validează și arată ce s-ar întâmpla cu citirea; nu îl salvează")}</p></div></header>
                <textarea className="input mono" style={{ width: "100%", height: 200, padding: 10, fontSize: 12 }} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} aria-label={t("Mesaj JSON")} />
                <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
                  <button type="button" className="btn btn-primary" onClick={verify} disabled={busy}>{t("Verifică")}</button>
                  <button type="button" className="btn" onClick={() => { setText(sample()); setCheck(null); }}>{t("Exemplu")}</button>
                  <button type="button" className="btn" onClick={() => { setText(SAMPLE_DOC()); setCheck(null); }}>{t("Exemplu (document de contor)")}</button>
                </div>
                {check && <pre className={check.ok ? "json" : "form-error"} style={{ marginTop: 8, maxHeight: 260, whiteSpace: "pre-wrap" }}>{check.text}</pre>}
              </Widget>
            ) },
            { id: "counter", title: t("Verificare continuitate (counter)"), node: (
              <Widget key="counter" id="counter" defaultH={0} minH={160} ariaLabel={t("Verificare continuitate")}>
                <header className="card-h">
                  <div>
                    <h3>{t("Verificare continuitate: se pierde vreun mesaj?")}</h3>
                    <p>{t("Expeditorul pune un număr crescător pe fiecare mesaj, în câmpul msg_counter (sau counter, cnt, seq) de la rădăcina mesajului; dacă sunt mai mulți expeditori, în plus stream cu numele lui. Numărăm la primire: un salt înseamnă numere care nu au ajuns la noi.")}</p>
                  </div>
                  {can.delete && <button type="button" className="btn" disabled={!cnt || cnt.length === 0} onClick={async () => { if (window.confirm(t("Ștergi numerele urmărite și începi un test nou?"))) { await fetch("/api/integration/counters", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reset: "all" }) }); setCnt([]); } }}>{t("Test nou")}</button>}
                </header>
                {cnt === null ? (
                  <p className="cell-sub" style={{ padding: 12 }}>{t("se încarcă…")}</p>
                ) : cnt.length === 0 ? (
                  <p className="cell-sub" style={{ padding: 12, whiteSpace: "normal" }}>{t("Încă nu a venit niciun mesaj cu număr (msg_counter). Când vine, apare aici.")}</p>
                ) : (
                  cnt.map((c) => (
                    <div key={c.id} style={{ padding: "8px 0", borderTop: "1px solid var(--border)" }}>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 18px", alignItems: "baseline" }}>
                        <strong>{c.id === "implicit" ? t("Expeditor") : c.id}</strong>
                        <span className="cell-sub">{t("câmp {f} · de la {a} la {b} · ultimul mesaj {c}", { f: c.field, a: nf.format(c.first), b: nf.format(c.last), c: clock(c.lastAt) })}</span>
                        <span className={c.lost === 0 ? "badge ok" : "badge warn"}>{c.lost === 0 ? t("nu lipsește nimic") : t("lipsesc {n}", { n: nf.format(c.lost) })}</span>
                      </div>
                      <div className="gw-stats" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))" }}>
                        <div><b>{nf.format(c.expected)}</b><span>{t("numere trebuiau să vină")}</span></div>
                        <div><b>{nf.format(c.received)}</b><span>{t("au venit")}</span></div>
                        <div><b style={{ color: c.lost ? "#d03b3b" : undefined }}>{nf.format(c.lost)}</b><span>{t("lipsesc acum")}</span></div>
                        <div><b>{nf.format(c.late)}</b><span>{t("au venit târziu (altă ordine)")}</span></div>
                        <div><b>{nf.format(c.dup)}</b><span>{t("duplicate (reîncercări)")}</span></div>
                      </div>
                      {c.gaps.length > 0 && (
                        <div className="card-table" style={{ maxHeight: 200 }}>
                          <table className="mini">
                            <thead><tr><th>{t("Lipsesc numerele")}</th><th className="num">{t("A sărit peste")}</th><th>{t("Observat la")}</th></tr></thead>
                            <tbody>
                              {c.gaps.map((g, k) => (
                                <tr key={k}><td className="mono">{g.from === g.to ? nf.format(g.from) : `${nf.format(g.from)} – ${nf.format(g.to)}`}</td><td className="num mono">{nf.format(g.size)}</td><td className="mono">{clock(g.at)}</td></tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      {c.prev.length > 0 && (
                        <p className="cell-sub" style={{ whiteSpace: "normal" }}>
                          {t("Seria s-a repornit automat (numărul a scăzut: expeditorul și-a șters contorul). Serii anterioare:")}{" "}
                          {c.prev.map((p, k) => <span key={k} className="mono">{k > 0 ? " · " : ""}{nf.format(p.first)}–{nf.format(p.max)} ({p.lost === 0 ? t("fără lipsuri") : t("lipseau {n}", { n: nf.format(p.lost) })}, {t("până la {c}", { c: clock(p.endedAt) })})</span>)}
                        </p>
                      )}
                      {c.hiddenGaps > 0 && <p className="cell-sub" style={{ whiteSpace: "normal" }}>{t("Mai sunt goluri mai vechi, necuprinse în listă (totalul „lipsesc acum” le include).")}</p>}
                    </div>
                  ))
                )}
              </Widget>
            ) },
            { id: "seen", title: t("De la care contoare vin datele"), node: <SeenBrowser key="seen" /> },
            { id: "kept", title: t("Toate datele păstrate"), node: <KeptBrowser key="kept" canClear={can.delete} /> },
            { id: "keptdev", title: t("Păstrate, pe dispozitiv"), node: (
              <Widget key="keptdev" id="keptdev" defaultH={520} expanded={devFull} ariaLabel={t("Date păstrate")}>
                <header className="card-h">
                  <div>
                    <h3>{t("Păstrate pentru procesare ulterioară, pe dispozitiv")}</h3>
                    <p>{dev ? t("{a} mesaje de la {b} dispozitive; {c} se potrivesc cu un contor din CRM (cele cu volum se aplică singure în cel mult un minut; uplink-urile doar cu impulsuri rămân păstrate)", { a: nf.format(dev.keptMessages), b: nf.format(dev.keptDevices), c: nf.format(dev.keptMatched) }) : t("se încarcă…")}</p>
                  </div>
                  <ExpandButton open={devFull} onToggle={() => setDevFull(!devFull)} />
                </header>
                <div className="card-table" style={{ flex: "1 1 0", minHeight: 0, maxHeight: "none" }}>
                  <table className="mini">
                    <thead><tr><th>{t("Dispozitiv")}</th><th>{t("Aplicație")}</th><th className="num">{t("Mesaje")}</th><th>{t("Se potrivește cu")}</th></tr></thead>
                    <tbody>
                      {dev?.kept.map((k) => (
                        <tr key={k.key}>
                          <td className="mono" title={k.key}>{k.deviceName || k.key}</td>
                          <td>{k.app || "—"}</td>
                          <td className="num mono">{nf.format(k.n)}</td>
                          <td>{k.meter ? <><span className="mono">{k.meter}</span> <span className="cell-sub">{k.branch ?? ""}</span></> : <span className="badge warn">{t("contor necunoscut")}</span>}</td>
                        </tr>
                      ))}
                      {dev && dev.kept.length === 0 && <tr><td colSpan={4} className="cell-sub" style={{ padding: 16 }}>{t("Nimic păstrat de acest fel.")}</td></tr>}
                    </tbody>
                  </table>
                </div>
              </Widget>
            ) },
            { id: "last", title: t("Ultimele mesaje"), node: (
              <Widget key="last" id="last" defaultH={0} minH={160} ariaLabel={t("Ultimele mesaje")}>
                <div className="vp" style={{ maxHeight: 320 }}>
                  <table className="mini">
                    <thead><tr><th>{t("Ora")}</th><th>{t("Contor")}</th><th>{t("Stare")}</th></tr></thead>
                    <tbody>
                      {s?.events.map((e, i) => (
                        <tr key={`${e.at}-${e.id}-${i}`}><td className="mono">{clock(e.at)}</td><td>{t(e.name || e.id)}</td><td><span className={`badge ${evStatus(e.status)}`}>{t(e.status)}</span></td></tr>
                      ))}
                      {s && s.events.length === 0 && <tr><td colSpan={3} className="cell-sub" style={{ padding: 16 }}>{t("Niciun mesaj primit de la pornirea procesului.")}</td></tr>}
                    </tbody>
                  </table>
                </div>
              </Widget>
            ) },
          ]}
        />
      </div>
    </div>
  );
}
