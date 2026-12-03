"use client";

import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n/context";
import type { ChannelReport } from "@/lib/services/uplinks";
import Widget from "./Widget";

const nf = new Intl.NumberFormat("ro-RO");
const p2 = (n: number) => String(n).padStart(2, "0");
const when = (ms: number | null) => {
  if (!ms) return "—";
  const d = new Date(ms);
  return `${p2(d.getDate())}.${p2(d.getMonth() + 1)} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
};

/**
 * „Comparație canale”: același uplink poate veni și prin MQTT (Node-RED), și prin HTTP (integrarea HTTP a ChirpStack). Se potrivesc după devEUI + fCnt + payload; ce a venit doar pe un canal
 * lipsește de pe celălalt. Se actualizează la 10 secunde; ultimele 10 minute nu se numără (mesajul poate fi încă în drum pe celălalt canal).
 */
export default function ChannelsWidget() {
  const t = useT();
  const [hours, setHours] = useState(24);
  const [r, setR] = useState<ChannelReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [origin, setOrigin] = useState("https://<server>");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t0 = setTimeout(() => setOrigin(window.location.origin), 0);
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(`/api/integration/channels?hours=${hours}`, { cache: "no-store" });
        if (!res.ok) throw new Error("Nu am putut calcula comparația canalelor.");
        const j = (await res.json()) as ChannelReport;
        if (alive) {
          setR(j);
          setErr(null);
        }
      } catch (e) {
        if (alive) setErr((e as Error).message);
      }
    };
    void load();
    const id = setInterval(() => document.visibilityState === "visible" && void load(), 10_000);
    return () => {
      alive = false;
      clearTimeout(t0);
      clearInterval(id);
    };
  }, [hours]);

  /** comparația pornește de la zero (ex. un canal pornit abia acum): se numără doar ce vine de acum încolo */
  const reset = async () => {
    if (!window.confirm(t("Resetezi comparația? Se vor număra doar uplink-urile primite de acum încolo. Nu se șterge nimic."))) return;
    setBusy(true);
    try {
      const res = await fetch("/api/integration/channels", { method: "POST" });
      if (!res.ok) throw new Error("Nu am putut reseta comparația canalelor.");
      const rep = await fetch(`/api/integration/channels?hours=${hours}`, { cache: "no-store" });
      if (rep.ok) setR((await rep.json()) as ChannelReport);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const pct = (v: number | null) => (v === null ? "—" : `${v.toLocaleString("ro-RO")} %`);
  const verdict = !r || r.total === 0
    ? t("Încă nu s-au primit uplink-uri pe ambele canale în această perioadă.")
    : r.onlyMqtt === 0 && r.onlyHttp === 0
      ? t("Canalele sunt la fel: nicio diferență în această perioadă.")
      : t("MQTT n-a primit {a} uplink-uri (le-a primit doar HTTP); HTTP n-a primit {b} (le-a primit doar MQTT).", { a: nf.format(r.onlyHttp), b: nf.format(r.onlyMqtt) });

  return (
    <Widget id="channels" defaultH={0} minH={220} ariaLabel={t("Comparație canale")}>
      <header className="card-h">
        <div>
          <h3>{t("Comparație canale: MQTT / HTTP")}</h3>
          <p>{t("Același uplink (devEUI + fCnt + payload) primit pe ambele canale se prelucrează o singură dată. Ultimele 10 minute nu se numără: mesajul poate fi încă în drum.")}</p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", justifyContent: "flex-end" }}>
        <button type="button" className="btn" onClick={() => void reset()} disabled={busy} title={t("Pornește comparația de la zero (nu șterge nimic)")}>{t("Resetează comparația")}</button>
        <select className="select" aria-label={t("Perioada")} value={hours} onChange={(e) => setHours(Number(e.target.value))} style={{ height: 34, width: 150 }}>
          <option value={1}>{t("Ultima oră")}</option>
          <option value={6}>{t("Ultimele 6 ore")}</option>
          <option value={24}>{t("Ultimele 24 de ore")}</option>
          <option value={168}>{t("Ultimele 7 zile")}</option>
        </select>
        </div>
      </header>
      {err && <p className="form-error" role="alert">{t(err)}</p>}
      {r?.resetAt ? <p className="cell-sub" style={{ whiteSpace: "normal", margin: "0 0 4px" }}>{t("Se numără de la resetare: {date}", { date: when(r.resetAt) })}</p> : null}
      <div className="gw-stats" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))" }}>
        <div><b>{r ? nf.format(r.total) : "—"}</b><span>{t("uplink-uri distincte")}</span></div>
        <div><b>{r ? nf.format(r.both) : "—"}</b><span>{t("pe ambele canale")}</span></div>
        <div><b style={{ color: r && r.onlyMqtt ? "#d03b3b" : undefined }}>{r ? nf.format(r.onlyMqtt) : "—"}</b><span>{t("doar MQTT (lipsesc de pe HTTP)")}</span></div>
        <div><b style={{ color: r && r.onlyHttp ? "#d03b3b" : undefined }}>{r ? nf.format(r.onlyHttp) : "—"}</b><span>{t("doar HTTP (lipsesc de pe MQTT)")}</span></div>
        <div><b>{r ? pct(r.mqttPct) : "—"}</b><span>{t("a primit MQTT")}</span></div>
        <div><b>{r ? pct(r.httpPct) : "—"}</b><span>{t("a primit HTTP")}</span></div>
      </div>
      <p className="cell-sub" style={{ whiteSpace: "normal", margin: "4px 0" }}>
        <b>{verdict}</b> {r && `${t("Ultimul mesaj")}: MQTT ${when(r.lastMqtt)} · HTTP ${when(r.lastHttp)}`}
      </p>
      {r && r.total > 0 && (r.lastHttp === null || r.lastMqtt === null) && (
        <p className="form-error" style={{ whiteSpace: "normal" }}>
          {r.lastHttp === null
            ? t("Canalul HTTP nu a trimis încă nimic. În ChirpStack, la integrarea HTTP a aplicației, pune adresa {url} și antetul Authorization: Bearer <INTEGRATION_TOKEN>.", { url: `${origin}/api/integration/http` })
            : t("Canalul MQTT nu a trimis încă nimic în această perioadă.")}
        </p>
      )}
      {r && r.byDevice.length > 0 && (
        <div className="card-table" style={{ maxHeight: 180 }}>
          <table className="mini">
            <thead><tr><th>{t("Contor cu diferențe")}</th><th className="num">{t("doar MQTT")}</th><th className="num">{t("doar HTTP")}</th></tr></thead>
            <tbody>{r.byDevice.map((d) => <tr key={d.name}><td className="mono">{d.name}</td><td className="num mono">{nf.format(d.onlyMqtt)}</td><td className="num mono">{nf.format(d.onlyHttp)}</td></tr>)}</tbody>
          </table>
        </div>
      )}
      {r && r.recent.length > 0 && (
        <div className="card-table" style={{ maxHeight: 220, marginTop: 8 }}>
          <table className="mini">
            <thead><tr><th>{t("Ora")}</th><th>{t("Contor")}</th><th className="num">fCnt</th><th>{t("Lipsește de pe")}</th></tr></thead>
            <tbody>{r.recent.map((x, i) => <tr key={`${x.name}-${x.fcnt}-${i}`}><td className="mono">{when(x.t)}</td><td className="mono">{x.name}</td><td className="num mono">{nf.format(x.fcnt)}</td><td><span className="badge warn">{x.missing === "mqtt" ? "MQTT" : "HTTP"}</span></td></tr>)}</tbody>
          </table>
        </div>
      )}
    </Widget>
  );
}
