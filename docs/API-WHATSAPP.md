# API: trimite mesaje WhatsApp din altă aplicație

Mesajele intră în aceeași coadă ca cele trimise din CRM și pleacă **în ritmul setat pe server** (pauză între mesaje, plafon pe zi), ca numărul să nu fie blocat. De aceea răspunsul vine imediat (`202`), iar livrarea poate dura: 500 de mesaje se întind pe ore. Cererile apar în CRM, la **WhatsApp → Campanii**, ca „Altă aplicație (API)”, cu statistica ajuns / citit / răspuns.

## Autorizare

Codul e valoarea `WHATSAPP_API_TOKEN` din `.env`-ul serverului. Se trimite într-un antet (nu în adresă):

```
Authorization: Bearer <WHATSAPP_API_TOKEN>
```
sau `X-Api-Token: <WHATSAPP_API_TOKEN>`. Fără cod sau cu cod greșit: `401`. Dacă variabila lipsește de pe server: `503`.

## Trimitere

`POST https://crm.scada.md/api/whatsapp/send` · `Content-Type: application/json` · cel mult 500 de mesaje și 1 MB într-o cerere · cel mult 1000 de caractere pe mesaj.

Patru forme, la alegere:

**1. Un număr, un mesaj**
```json
{ "phone": "069123456", "message": "Bună ziua! Comanda dvs. este gata." }
```

**2. Mai multe numere, același mesaj**
```json
{ "phones": ["069123456", "079654321", "+37369111222"], "message": "Programul de mâine se schimbă." }
```

**3. Fiecare număr cu mesajul lui** (obiectul `messages`)
```json
{
  "messages": [
    { "phone": "069123456", "message": "Factura de 120 lei scade pe 25.", "name": "Ion" },
    { "phone": "079654321", "message": "Bună, {nume}! Citirea contorului lipsește.", "name": "Maria" }
  ]
}
```

**4. Direct o listă** (aceleași obiecte, fără `messages`)
```json
[
  { "phone": "069123456", "message": "Mesaj 1" },
  { "phone": "079654321", "message": "Mesaj 2" }
]
```

Reguli:
- Numerele se normalizează singure: `069123456`, `+37369123456` și `37369123456` sunt același număr. Într-un câmp pot fi mai multe numere separate prin virgulă sau punct și virgulă.
- `{nume}` din mesaj se înlocuiește cu `name`; fără `name`, cuvântul dispare.
- Câmpuri alternative acceptate: număr = `phone` / `phones` / `to` / `number` / `numbers` / `telefon`; text = `message` / `text` / `body` / `mesaj`; nume = `name` / `nume`.
- Numerele greșite, mesajele goale sau prea lungi și dublurile (același număr cu același text) se sar, iar răspunsul spune care și de ce. Restul pleacă.

**Cheie de idempotență (opțional, recomandat):** antetul `Idempotency-Key: comanda-1234`. Dacă aplicația retrimite aceeași cerere (timeout, retry), mesajele nu se pun a doua oară în coadă; răspunsul are `"duplicate": true`.

### Răspuns (`202`)
```json
{
  "ok": true,
  "queued": 2,
  "skipped": [{ "who": "12", "reason": "Număr invalid" }],
  "campaignId": "api-mq1x2y3z-ab12cd",
  "queueSize": 14,
  "estimatedMinutes": 6
}
```
`queueSize` = câte mesaje (de toate felurile) așteaptă acum; `estimatedMinutes` = cât durează până se golește coada.

Erori: `400` cerere greșită (`{"ok":false,"error":"…"}`), `401` cod greșit, `413` prea mare, `503` API oprit pe server.

## Starea unei cereri

`GET https://crm.scada.md/api/whatsapp/send?campaign=<campaignId>` (același antet de autorizare):

```json
{
  "ok": true,
  "campaignId": "api-mq1x2y3z-ab12cd",
  "total": 2,
  "counts": { "queued": 0, "sent": 0, "delivered": 1, "read": 1, "failed": 0, "cancelled": 0 },
  "messages": [
    { "phone": "+37369123456", "status": "read", "sentAt": "2026-12-22T10:01:12.000Z" },
    { "phone": "+37379654321", "status": "delivered", "sentAt": "2026-12-22T10:01:31.000Z", "replied": true }
  ]
}
```
Stările unui mesaj: `queued` (așteaptă), `sent` (a plecat), `delivered` (a ajuns pe telefon), `read` (citit), `failed` (cu `error`), `cancelled`. „Citit” apare doar dacă destinatarul are confirmările de citire pornite. Se văd doar cererile făcute pe această cale.

## Exemple

**curl**
```bash
curl -X POST https://crm.scada.md/api/whatsapp/send \
  -H "Authorization: Bearer $WHATSAPP_API_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: comanda-1234" \
  -d '{"phones":["069123456","079654321"],"message":"Bună ziua!"}'
```

**JavaScript (Node 18+)**
```js
const res = await fetch("https://crm.scada.md/api/whatsapp/send", {
  method: "POST",
  headers: { Authorization: `Bearer ${process.env.WHATSAPP_API_TOKEN}`, "Content-Type": "application/json" },
  body: JSON.stringify({ messages: [{ phone: "069123456", message: "Bună, {nume}!", name: "Ion" }] }),
});
console.log(res.status, await res.json());
```

**Python**
```python
import os, requests
r = requests.post(
    "https://crm.scada.md/api/whatsapp/send",
    headers={"Authorization": "Bearer " + os.environ["WHATSAPP_API_TOKEN"]},
    json={"phone": "069123456", "message": "Bună ziua!"},
    timeout=30,
)
print(r.status_code, r.json())
```

**PHP**
```php
$ch = curl_init("https://crm.scada.md/api/whatsapp/send");
curl_setopt_array($ch, [
  CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => ["Authorization: Bearer " . getenv("WHATSAPP_API_TOKEN"), "Content-Type: application/json"],
  CURLOPT_POSTFIELDS => json_encode(["phone" => "069123456", "message" => "Bună ziua!"]),
]);
echo curl_exec($ch);
```

## Pe server

Variabila `WHATSAPP_API_TOKEN` se pune în `.env` (un șir lung, aleator, de exemplu `openssl rand -hex 24`), apoi aplicația se repornește (`pm2 reload`). Pentru a schimba codul (dacă a ajuns la cine nu trebuie): se pune alt șir în `.env` și se repornește; cel vechi nu mai merge.
