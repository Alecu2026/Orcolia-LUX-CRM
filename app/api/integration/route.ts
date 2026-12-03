import { receive } from "@/lib/integration-receive";

export const dynamic = "force-dynamic";

/**
 * INTEGRARE — `POST /api/integration`: primește date direct de la rețeaua LoRaWAN / antene. Orice a trimis expeditorul se SALVEAZĂ durabil și se răspunde 200:
 * mesajele cu numărul contorului și volumul ({ name: "S09840657", volume_m3, ts } ca în /tocrm, forma documentului de contor { tb: { name }, tel: { Volume_m3_Total: { t, v } } }
 * sau uplink-ul ChirpStack) devin citirea lunii în câteva secunde; orice altceva (alt format, contor necunoscut, uplink doar cu impulsuri, text care nu e JSON) se PĂSTREAZĂ
 * pentru procesare ulterioară (colecția `integration_raw`, cu motivul) și NU dă eroare.
 * Autentificare: `Authorization: Bearer <INTEGRATION_TOKEN>` (sau antetul `X-Integration-Token`). Corpul poate fi comprimat (`Content-Encoding: gzip`), maximum 8 MB.
 *
 * GARANȚIE: 200 = datele sunt salvate DURABIL. Dacă nu s-au putut salva (503 / eroare / fără răspuns), expeditorul REÎNCEARCĂ: aplicarea e idempotentă.
 * Răspunsuri: 200 {received, accepted, applied, kept} (accepted = toate mesajele primite și salvate: expeditorul trece la următorul; applied = se aplică acum pe contoare; kept = păstrate pentru mai târziu) · 401 token lipsă / greșit (cu motivul) · 413 mai mare de 8 MB · 503 ocupat / dezactivat (cu Retry-After).
 * Nu există blocare pe adresă: un token corect trece oricând.
 *
 * DOUĂ CANALE (rute separate: /api/integration/mqtt și /api/integration/http, vezi lib/integration-receive.ts); aici, pe ruta generală: uplink-urile pot veni și prin MQTT (JSON-ul ChirpStack trimis de Node-RED), și prin HTTP (integrarea HTTP a ChirpStack, direct aici, cu antetul
 * `Authorization: Bearer <INTEGRATION_TOKEN>`; formatul cu devEUI / gatewayID în base64 și `objectJSON` se recunoaște singur). Canalul se deduce din format; se poate impune cu antetul
 * `X-Integration-Channel: mqtt|http` sau cu `?channel=mqtt|http`. Același uplink primit pe ambele canale se prelucrează o singură dată (`duplicates` în răspuns), iar pagina Integrare API
 * compară canalele: ce a venit doar pe unul dintre ele (pierderi).
 */
export const POST = (req: Request) => receive(req);
