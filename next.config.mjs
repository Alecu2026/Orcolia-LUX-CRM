/**
 * Adresa separată a paginilor device-urilor (DEVICE_PROXY_ORIGIN, vezi lib/services/device-proxy.ts), sau null. Pe ea se servesc doar paginile device-urilor (/api/dp/<cheie>/…), nimic din CRM.
 * Se citește la build: după ce o schimbi în .env, e nevoie de un build nou (deploy).
 */
const DP = (() => {
  try {
    const u = new URL(process.env.DEVICE_PROXY_ORIGIN?.trim() ?? "");
    return /^https?:$/.test(u.protocol) ? u : null;
  } catch {
    return null;
  }
})();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const dpHost = DP && { type: "host", value: escapeRe(DP.hostname.toLowerCase()) };

/** @type {import('next').NextConfig} */
const nextConfig = {
  /* config options here */
  // Telefonul intră pe serverul de dezvoltare prin adresa din rețea (192.168.x.x, nu localhost). Fără asta Next 16 blochează resursele de dezvoltare cerute de pe alte adrese
  // și pagina se vede, dar nu devine interactivă (meniul, butonul „+” și restul nu răspund, fără nicio eroare). Se aplică doar în dezvoltare (`next dev`); în producție nu are efect.
  allowedDevOrigins: ["192.168.*.*", "10.*.*.*", "172.*.*.*"],
  reactCompiler: true,
  // fără antetul „X-Powered-By: Next.js” (nu ajută pe nimeni în afară de cine caută versiuni vulnerabile)
  poweredByHeader: false,
  // Navigare instant: paginile (dinamice) vizitate sau prefetch-uite la intenție se păstrează în browser 30 s / 60 s; acțiunile de server
  // care schimbă date (revalidatePath) golesc singure acest cache, deci nu apar date vechi după o modificare.
  experimental: {
    staleTimes: { dynamic: 30, static: 60 },
    // pozele de contor trimise prin acțiuni de server pot depăși limita implicită de 1 MB (serverul le face WebP)
    serverActions: { bodySizeLimit: "25mb" },
    proxyClientMaxBodySize: "25mb",
  },
  // `npm run dev` folosește Turbopack: pachetul de voce (vits-web) cere „fs” / „path” în codul pentru browser (ramură doar pentru Node) și compilarea cădea cu „Module not found: Can't resolve 'fs'”.
  // În browser le înlocuim cu un modul gol. Build-ul de producție (`next build --webpack`) nu e afectat.
  turbopack: {
    resolveAlias: {
      fs: { browser: "./lib/empty-module.cjs" },
      path: { browser: "./lib/empty-module.cjs" },
    },
  },
  // Paginile device-urilor (/api/dp/…) au nevoie de bara de la sfârșit („/admin/”), altfel linkurile lor relative se strică; pentru restul, redirectul fără bară e refăcut mai jos.
  skipTrailingSlashRedirect: true,
  // Antete de securitate pe toate răspunsurile. Content-Security-Policy (cu nonce per cerere) se pune în proxy.ts, nu aici.
  async headers() {
    return [
      {
        // nu și pe paginile device-urilor aduse prin CRM (/api/dp/…): acolo cadrele din cadru și fișierele cu tip greșit ale device-ului trebuie să meargă (izolarea o face CSP „sandbox”)
        source: "/((?!api/dp/).*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
        ],
      },
      {
        source: "/:path*",
        headers: [
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=(self), payment=(), usb=(), interest-cohort=()" },
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        ],
      },
    ];
  },
  // Portalul client: „tickets” → „cereri”. Linkurile vechi (din emailuri deja trimise) merg în continuare.
  async redirects() {
    return [
      // fără bara de la sfârșit, ca înainte; nu și pentru cererile venite din cadrele izolate ale device-urilor (cross-site): adresa lor se păstrează întreagă, ca să ajungă corect la device
      { source: "/:path((?!api/dp/).+)/", missing: [{ type: "header", key: "sec-fetch-site", value: "cross-site" }, ...(dpHost ? [dpHost] : [])], destination: "/:path", permanent: true },
      { source: "/portal/tickets", destination: "/portal/cereri", permanent: true },
      { source: "/portal/tickets/:id", destination: "/portal/cereri/:id", permanent: true },
    ];
  },
  async rewrites() {
    if (!dpHost) return [];
    return {
      beforeFiles: [
        // pe adresa paginilor device-urilor, o cale din afara cheii („/x.asp” calculat în codul paginii device-ului, „/login” al CRM-ului): la proxy, care o pune sub cheie (din Referer) sau dă 404
        { source: "/:path((?!api/dp/).*)", has: [dpHost], destination: "/api/dp/__out/:path" },
        // cererile trimise spre CRM din pagina unui device: respinse (adresele sunt din aceeași familie, deci cookie-ul de sesiune al CRM-ului ar pleca și el)
        { source: "/:path*", has: [{ type: "header", key: "origin", value: escapeRe(DP.origin) }], missing: [dpHost], destination: "/api/dp/__deny" },
      ],
    };
  },
  // Parser MIME pentru emailurile primite (IMAP): se încarcă din node_modules, nu se împachetează în bundle.
  serverExternalPackages: ["mailparser", "pdfkit"],
  outputFileTracingIncludes: {
    // Decontarea PDF (pdfkit): fonturile din assets/fonts și datele pdfkit se citesc din disc la rulare
    "/api/portal/decontare/pdf": ["node_modules/pdfkit/**", "assets/fonts/**"],
    // Notificările tipărite (PDF cu foaie / document oficial pe plătitor): pdfkit și fonturile (DejaVu, Tinos) citite din disc la rulare
    "/api/platitori/notificari/pdf": ["node_modules/pdfkit/**", "assets/fonts/**"],
    // Manualul de utilizare în PDF: pdfkit, fonturile și sharp (pozele se pregătesc ca JPEG), citite din disc la rulare
    "/api/manual/pdf": ["node_modules/pdfkit/**", "node_modules/sharp/**", "assets/fonts/**"],
    // Factura publică PDF (pdfkit, fără Chromium): aceleași fonturi și date pdfkit citite la rulare.
    // Cheia e un glob (picomatch) potrivit cu ruta — parantezele pătrate din "[token]" trebuie escapate, altfel picomatch le tratează ca o clasă de caractere, nu ca literalul rutei.
    "/api/invoice/public/\\[token\\]/pdf": ["node_modules/pdfkit/**", "node_modules/sharp/**", "assets/fonts/**"],
  },
};

export default nextConfig;
