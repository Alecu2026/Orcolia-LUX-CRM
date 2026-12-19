/**
 * Proxy-ul paginii unui device (CRM pe https, device pe http): rescrierea adreselor, ca tot ce cere pagina să treacă tot prin CRM, și scriptul pus în pagină.
 * Fără importuri.
 *
 * Adresa „/cale” a device-ului devine „/api/dp/<cheie>/cale” (bara de la sfârșit rămâne: vezi next.config.mjs).
 */

export const PROXY_ROOT = "/api/dp/";

/**
 * O adresă din pagină: cele de pe device (absolute sau „/…”) trec prin proxy; externe rămân.
 * Relativele rămân, în afară de „../…”, care se rezolvă față de `path` (calea paginii pe device): pe device „../” din rădăcină rămâne în rădăcină, în proxy ar ieși din cheie.
 */
export function rewriteUrl(value: string, host: string, prefix: string, path?: string): string {
  const v = value.trim();
  if (v.startsWith("/") && !v.startsWith("//")) return v.startsWith(PROXY_ROOT) ? value : prefix + v;
  if (path && /^(\.\/)*\.\.\//.test(v)) {
    const u = new URL(v, `http://x${path}`);
    return prefix + u.pathname + u.search + u.hash;
  }
  if (!/^(https?:)?\/\//i.test(v)) return value;
  try {
    const u = new URL(v, "http://x");
    return u.host === host ? prefix + u.pathname + u.search + u.hash : value;
  } catch {
    return value;
  }
}

export function rewriteCss(css: string, host: string, prefix: string, path?: string): string {
  return css.replace(/(url\(\s*|@import\s+)(["']?)((?:https?:)?\/[^"')\s;]*|(?:\.\/)*\.\.\/[^"')\s;]*)/gi, (_, head: string, quote: string, url: string) => head + quote + rewriteUrl(url, host, prefix, path));
}

/** Caracterul de după un șir de text care începe la `i` (ghilimele, apostrof sau șablon cu `${…}`). */
function skipString(js: string, i: number): number {
  const q = js[i];
  for (let k = i + 1; k < js.length; k++) {
    const c = js[k];
    if (c === "\\") k++;
    else if (c === q) return k + 1;
    else if (q === "`" && c === "$" && js[k + 1] === "{") {
      let depth = 1;
      for (k += 2; k < js.length && depth; k++) {
        if (js[k] === "{") depth++;
        else if (js[k] === "}") depth--;
        else if (js[k] === '"' || js[k] === "'" || js[k] === "`") k = skipString(js, k) - 1;
      }
      k--;
    }
  }
  return js.length;
}

/** Sfârșitul expresiei care începe la `from` (până la „;”, „,”, o paranteză de închidere a celei din jur sau sfârșitul rândului). -1 dacă nu se poate stabili. */
function expressionEnd(js: string, from: number): number {
  let depth = 0;
  for (let i = from; i < js.length && i - from < 3000; i++) {
    const c = js[i];
    if (c === '"' || c === "'" || c === "`") {
      i = skipString(js, i) - 1;
    } else if (c === "(" || c === "[" || c === "{") {
      depth++;
    } else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && (c === ";" || c === ",")) {
      return i;
    } else if (depth === 0 && c === "\n") {
      const before = js.slice(from, i).trimEnd().slice(-1);
      const after = js.slice(i).trimStart()[0] ?? "";
      if (before && !"+-*/%&|^?:,(=<>!.".includes(before) && !".+?:,|&".includes(after)) return i;
    }
  }
  return from + 3000 >= js.length ? js.length : -1;
}

const NAVIGATE = /(?<![\w$.])(?:(?:window|self|document)\.)?location(?:\.href|\.pathname)?\s*=(?![=>])|(?<![\w$.])(?:(?:window|self|document)\.)?location\.(?:replace|assign)\(/g;

/**
 * Navigările scrise în codul device-ului („location.href = …”, „location.assign(…)”): adresa trece prin `__dpx` din scriptul pus în pagină, care o duce prin proxy.
 * Altfel o adresă calculată („location.href = baza + '/login'”) ar duce din cadru direct la CRM, adică la login-ul lui.
 */
export function rewriteJs(js: string): string {
  let out = "";
  let last = 0;
  NAVIGATE.lastIndex = 0;
  for (let m = NAVIGATE.exec(js); m; m = NAVIGATE.exec(js)) {
    let start = m.index + m[0].length;
    while (/\s/.test(js[start] ?? "")) start++;
    const end = expressionEnd(js, start);
    if (end <= start) continue;
    let stop = end;
    while (/\s/.test(js[stop - 1])) stop--;
    out += `${js.slice(last, start)}(self.${/pathname/.test(m[0]) ? "__dpp" : "__dpx"}||String)(${js.slice(start, stop)})`;
    last = stop;
    NAVIGATE.lastIndex = stop;
  }
  return out + js.slice(last);
}

/* ───────── „top” și „parent” într-o pagină cu cadre ───────── */

/** După acestea, „/” începe o expresie regulată, nu o împărțire. */
const BEFORE_REGEX = /^(?:[(,=:[!&|?{};+\-*%<>~^]|return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/;

function skipRegex(js: string, i: number): number {
  let inClass = false;
  for (let k = i + 1; k < js.length; k++) {
    const c = js[k];
    if (c === "\\") k++;
    else if (c === "\n") return -1;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      k++;
      while (/[a-z]/i.test(js[k] ?? "")) k++;
      return k;
    }
  }
  return -1;
}

/**
 * Codul unei pagini cu cadre (frameset) presupune că pagina principală a device-ului e fereastra de sus: „top.x”, „parent.frames[…]”, „if (top != self)”.
 * În CRM fereastra de sus e CRM-ul, de pe altă adresă, și orice citire de acolo e blocată de browser.
 * Codul care folosește „top” / „parent” (și „window.top”, „self.parent”) se pune în `with (window.__dps)`: acolo `top` e pagina principală a device-ului, iar `parent` al ei e ea însăși
 * (scriptul din pagină le calculează). Variabilele locale cu aceleași nume („var parent = el.parentNode”) rămân neatinse, ca orice nume declarat într-o funcție.
 * Nu se atinge codul strict sau modul (unde `with` nu e permis) și nici cel cu `let` / `const` / `class` la nivelul de sus (ar rămâne închise în bloc, iar alte scripturi nu le-ar mai vedea).
 */
export function scopeJs(js: string): string {
  if (/^\s*(["'])use strict\1/.test(js)) return js;
  let uses = false;
  let depth = 0;
  let prev = "";
  const cuts: [number, number][] = [];
  const n = js.length;
  for (let i = 0; i < n; ) {
    const c = js[i];
    if (/\s/.test(c)) {
      i++;
    } else if ((c === "/" && js[i + 1] === "/") || js.startsWith("<!--", i) || (js.startsWith("-->", i) && /(^|\n)[ \t]*$/.test(js.slice(Math.max(0, i - 200), i)))) {
      const e = js.indexOf("\n", i);
      i = e < 0 ? n : e;
    } else if (c === "/" && js[i + 1] === "*") {
      const e = js.indexOf("*/", i + 2);
      i = e < 0 ? n : e + 2;
    } else if (c === '"' || c === "'" || c === "`") {
      i = skipString(js, i);
      prev = "s";
    } else if (c === "/" && (prev === "" || BEFORE_REGEX.test(prev))) {
      const e = skipRegex(js, i);
      i = e < 0 ? i + 1 : e;
      prev = e < 0 ? "/" : "r";
    } else if (/[A-Za-z_$]/.test(c) || c > "\u007f") {
      let e = i + 1;
      while (e < n && (/[\w$]/.test(js[e]) || js[e] > "\u007f")) e++;
      const word = js.slice(i, e);
      if (prev !== ".") {
        if (word === "top" || word === "parent") uses = true;
        else if (word === "window" || word === "self") {
          const m = /^\s*\.\s*(?=(?:top|parent)(?![\w$]))/.exec(js.slice(e, e + 20));
          if (m) {
            cuts.push([i, e + m[0].length]);
            uses = true;
          }
        } else if (depth === 0 && /^(let|const|class|import|export)$/.test(word) && /^\s*[\w$[{*]/.test(js.slice(e, e + 20))) return js;
      }
      prev = word;
      i = e;
    } else if (/[0-9]/.test(c)) {
      while (i < n && /[\w.]/.test(js[i])) i++;
      prev = "0";
    } else {
      if (c === "{" || c === "(" || c === "[") depth++;
      else if (c === "}" || c === ")" || c === "]") depth = Math.max(0, depth - 1);
      prev = c;
      i++;
    }
  }
  if (!uses) return js;
  let out = "";
  let last = 0;
  for (const [a, b] of cuts) {
    out += js.slice(last, a);
    last = b;
  }
  return `with(window.__dps||{}){${out}${js.slice(last)}\n}`;
}

export type HtmlOptions = {
  /** calea paginii pe device, pentru „../” */
  path?: string;
  /** pagina e pe adresa separată a proxy-ului: „top” / „parent” se refac (vezi `scopeJs`) */
  scope?: boolean;
};

export function rewriteHtml(html: string, host: string, prefix: string, script: string, options: HtmlOptions = {}): string {
  const path = /<base\b/i.test(html) ? undefined : options.path;
  const js = (code: string) => (options.scope ? scopeJs(rewriteJs(code)) : rewriteJs(code));
  let out = html.replace(/<[a-zA-Z][^<>]*>/g, (tag) => {
    if (/^<meta\b/i.test(tag) && /content-security-policy/i.test(tag)) return "";
    let t = tag.replace(/\s(integrity)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
    t = t.replace(/(\s(?:src|href|action|formaction|poster|background|data)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi, (_, head: string, d?: string, s?: string, bare?: string) => {
      const quote = d !== undefined ? '"' : s !== undefined ? "'" : "";
      return head + quote + rewriteUrl(d ?? s ?? bare ?? "", host, prefix, path) + quote;
    });
    t = t.replace(/(\son[a-z]+\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, (_, head: string, d?: string, s?: string) => (d !== undefined ? `${head}"${js(d)}"` : `${head}'${js(s ?? "")}'`));
    if (/^<meta\b/i.test(t) && /refresh/i.test(t)) t = t.replace(/(url\s*=\s*['"]?)(\/[^'">]*)/i, (_, head: string, url: string) => head + rewriteUrl(url, host, prefix));
    return t;
  });
  // `with` doar în scripturile clasice: nu în module (stricte) și nici în cele de date / șablon (text/template, application/json)
  const classic = (open: string) => {
    const type = /\stype\s*=\s*["']?([^"'\s>]*)/i.exec(open)?.[1].toLowerCase();
    return !type || /^(text|application)\/(x-)?(javascript|ecmascript|jscript|livescript)$/.test(type);
  };
  out = rewriteCss(out, host, prefix, path).replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi, (_, open: string, code: string, close: string) => open + (classic(open) ? js(code) : rewriteJs(code)) + close);
  const tag = `<script>${script}</script>`;
  const at = /<head\b[^>]*>/i.exec(out) ?? /<html\b[^>]*>/i.exec(out) ?? /<!doctype[^>]*>/i.exec(out);
  return at ? out.slice(0, at.index + at[0].length) + tag + out.slice(at.index + at[0].length) : tag + out;
}

export type ShimConfig = {
  prefix: string;
  /** host:port al device-ului */
  host: string;
  /** cookie-urile vizibile din JavaScript */
  cookies: Record<string, string>;
  local: Record<string, string>;
  session: Record<string, string>;
  login: { user: string; password: string } | null;
  /** pagina din CRM la care duce butonul „← CRM” (apare doar când pagina device-ului ocupă toată fila); adresă completă când proxy-ul e pe adresa lui */
  back: string;
  /** pagina e pe adresa separată a proxy-ului (DEVICE_PROXY_ORIGIN): cadrele device-ului se văd între ele, iar „top” / „_top” înseamnă pagina principală a device-ului */
  iso: boolean;
};

/**
 * Pagina stă într-un cadru izolat (fără acces la CRM), deci localStorage și cookie-urile din JavaScript nu există acolo: scriptul le înlocuiește cu unele ținute pe server.
 * Tot el trece prin proxy cererile făcute din cod și completează formularul de logare.
 */
const SHIM = String.raw`(function(c){
if(window.__dp)return;window.__dp=1;
var P=c.prefix,XP=XMLHttpRequest.prototype,XO=XP.open,XS=XP.send,XH=XP.setRequestHeader,own=Object.prototype.hasOwnProperty;
function fix(u){
 if(u===undefined||u===null)return u;var s=String(u);
 if(!s||/^(data:|blob:|javascript:|about:|mailto:|tel:|#)/i.test(s))return u;
 var a;try{a=new URL(s,document.baseURI)}catch(e){return u}
 if(!/^https?:$/.test(a.protocol))return u;
 if((a.host===location.host&&a.pathname.indexOf("/api/dp/")!==0)||a.host===c.host)return location.origin+P+a.pathname+a.search+a.hash;
 if(a.host===location.host&&!/^\/api\/dp\/[\w-]{32}(\/|$)/.test(a.pathname))return location.origin+P+a.pathname.slice(7)+a.search+a.hash;
 return u}
var R=window;
if(c.iso){try{while(R.parent!==R&&R.parent.__dp)R=R.parent}catch(e){}if(R===window&&window.name==="__dproot")window.name="";window.__dps={top:R,parent:R===window?window:parent}}
function retarget(el){if(!c.iso||!el||!el.getAttribute)return;var t=String(el.getAttribute("target")||"").toLowerCase();
 if(t==="_top"&&R!==window.top){if(R===window)el.target="_self";else{if(!R.name)R.name="__dproot";el.target=R.name}}
 else if(t==="_parent"&&R===window&&R!==window.top)el.target="_self"}
if(c.iso){document.addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[target],area[target]");if(a)retarget(a)},true);document.addEventListener("submit",function(e){retarget(e.target)},true)}
function api(body){try{var x=new XMLHttpRequest();XO.call(x,"POST",P+"/__dp",false);XH.call(x,"Content-Type","text/plain");XS.call(x,JSON.stringify(body))}catch(e){}}
var LOG=[];
function note(t){t=String(t).slice(0,300);if(LOG.indexOf(t)>=0||LOG.length>=60)return;LOG.push(t);if(window.parent!==window)try{parent.postMessage({dpLog:LOG.slice()},"*")}catch(e){}}
function short(u){try{var a=new URL(u,document.baseURI);return a.pathname.replace(/^\/api\/dp\/[\w-]{32}/,"")+a.search}catch(e){return String(u)}}
var pulls=0,pt=0;
function pull(){if(pt||pulls>=6)return;pt=setTimeout(function(){pt=0;pulls++;try{(F||fetch).call(window,P+"/__dp").then(function(r){return r.json()}).then(function(j){(j.log||[]).forEach(function(l){note("server: "+l)})}).catch(function(){})}catch(e){}},1500)}
var probed=0;
function probe(u){if(probed++)return;var f=F||fetch;f.call(window,u,{credentials:"omit",cache:"no-store"}).then(function(r){note("test "+short(u)+" fara antetele paginii: "+r.status+" (merge)")},function(){f.call(window,u,{mode:"no-cors",credentials:"omit",cache:"no-store"}).then(function(){note("test "+short(u)+": raspunsul vine, dar e respins de CORS")},function(e){note("test "+short(u)+": conexiunea esueaza ("+(e&&e.message)+")")})})}
XP.setRequestHeader=function(n){(this.__h=this.__h||[]).push(String(n).toLowerCase());return XH.apply(this,arguments)};
function basic(a){var au=null;if(a.length>3){if(a[3]||a[4])au="Basic "+btoa(unescape(encodeURIComponent((a[3]||"")+":"+(a[4]||""))));a.length=3}return au}
XP.open=function(m,u){var a=[].slice.call(arguments),x=this,t0=Date.now(),ab=0,to=0,au;a[1]=fix(u);x.__h=[];au=basic(a);x.addEventListener("abort",function(){ab=1});x.addEventListener("timeout",function(){to=1});x.addEventListener("loadend",function(){if(x.status===0||x.status>=400){note("XHR "+m+" "+short(u)+": "+(x.status||(ab?"anulat de pagina":to?"timp depasit":"esuat"))+" ("+(Date.now()-t0)+" ms"+(x.__h.length?", antete: "+x.__h.join(" "):"")+(x.withCredentials?", cu cookie":"")+(a[2]===false?", sincron":"")+(au?", utilizator mutat in antet":"")+")");if(!x.status&&!ab&&!to)probe(a[1]);pull()}});var r=XO.apply(this,a);if(au)XH.call(x,"Authorization",au);return r};
if(window.fetch){var F=window.fetch;window.fetch=function(i,o){if(typeof i==="string"||i instanceof URL)i=fix(i);else if(i&&i.url){var n=fix(i.url);if(n!==i.url)i=new Request(n,i)}var q=typeof i==="string"?i:(i&&i.url)||String(i);return F.call(this,i,o).then(function(x){if(x.status>=400){note("fetch "+short(q)+": "+x.status);pull()}return x},function(e){note("fetch "+short(q)+" esuat: "+(e&&e.message));pull();throw e})}}
if(window.WebSocket)window.WebSocket=new Proxy(window.WebSocket,{construct:function(t,a){note("WebSocket (nu trece prin CRM): "+a[0]);return new t(a[0],a[1])}});
function blobWorker(T,u,o){
 var url=fix(u),x=new XMLHttpRequest();XO.call(x,"GET",url,false);XS.call(x);
 if(x.status!==200)throw new Error("Worker "+short(u)+": "+x.status);
 var dir=url.split("?")[0].replace(/[^\/]*$/,"");
 var pre="(function(){var O="+JSON.stringify(location.origin)+",P="+JSON.stringify(P)+",D="+JSON.stringify(dir)+";"
 +'function fx(u){u=String(u);if(u.indexOf("data:")===0||u.indexOf("blob:")===0)return u;try{var a=new URL(u,D);if(a.origin===O&&a.pathname.indexOf(P+"/")!==0)return O+P+a.pathname+a.search+a.hash;return a.href}catch(e){return u}}'
 +'var xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){var a=[].slice.call(arguments),au=null;a[1]=fx(u);if(a.length>3){if(a[3]||a[4])au="Basic "+btoa(unescape(encodeURIComponent((a[3]||"")+":"+(a[4]||""))));a.length=3}var r=xo.apply(this,a);if(au)this.setRequestHeader("Authorization",au);return r};'
 +'if(self.fetch){var f=self.fetch;self.fetch=function(i,o){return f.call(self,typeof i==="string"?fx(i):i,o)}}'
 +"var is=self.importScripts;if(is)self.importScripts=function(){return is.apply(self,[].map.call(arguments,fx))}})();\n";
 return new T(URL.createObjectURL(new Blob([pre,x.responseText],{type:"text/javascript"})),o)}
if(window.Worker)window.Worker=new Proxy(window.Worker,{construct:function(T,a){note("Worker: "+short(a[0]));if(a[1]&&a[1].type==="module")return new T(fix(a[0]),a[1]);try{return blobWorker(T,a[0],a[1])}catch(e){note("Worker nepornit: "+(e&&e.message));return new T(fix(a[0]),a[1])}}});
addEventListener("error",function(e){var t=e.target;if(t&&t!==window&&(t.src||t.href))note("Resursa nu s-a incarcat: "+short(t.src||t.href));else note("Eroare JavaScript: "+e.message+" ("+short(e.filename||"")+":"+e.lineno+")")},true);
addEventListener("unhandledrejection",function(e){note("Promisiune respinsa: "+(e.reason&&e.reason.message||e.reason))});
addEventListener("securitypolicyviolation",function(e){note("Blocat de CSP: "+e.violatedDirective+" "+short(e.blockedURI))});
var W=window.open;window.open=function(u){var a=[].slice.call(arguments);if(a.length)a[0]=fix(u);return W.apply(this,a)};
[["HTMLImageElement","src"],["HTMLScriptElement","src"],["HTMLIFrameElement","src"],["HTMLSourceElement","src"],["HTMLLinkElement","href"],["HTMLAnchorElement","href"],["HTMLFormElement","action"]].forEach(function(p){
 var K=window[p[0]],d=K&&Object.getOwnPropertyDescriptor(K.prototype,p[1]);
 if(d&&d.set)Object.defineProperty(K.prototype,p[1],{configurable:true,enumerable:d.enumerable,get:d.get,set:function(v){d.set.call(this,fix(v))}})});
var SA=Element.prototype.setAttribute,ABS=/^(\/|https?:|(\.\/)*\.\.\/)/i,NAMES=["src","href","action","formaction"];
Element.prototype.setAttribute=function(n,v){if(NAMES.indexOf(String(n).toLowerCase())>=0&&ABS.test(String(v)))v=fix(v);return SA.call(this,n,v)};
function sweep(el){NAMES.forEach(function(n){var v=el.getAttribute&&el.getAttribute(n);if(v&&ABS.test(v)){var f=fix(v);if(f!==v)SA.call(el,n,f)}})}
new MutationObserver(function(l){l.forEach(function(m){[].forEach.call(m.addedNodes,function(n){if(n.nodeType!==1)return;sweep(n);[].forEach.call(n.querySelectorAll("[src],[href],[action],[formaction]"),sweep)})})}).observe(document.documentElement,{childList:true,subtree:true});
var FS=HTMLFormElement.prototype.submit;HTMLFormElement.prototype.submit=function(){sweep(this);retarget(this);return FS.call(this)};
document.addEventListener("submit",function(e){sweep(e.target)},true);
function storage(kind,data){
 function save(){api({k:kind,v:data})}
 var base={getItem:function(k){return own.call(data,k)?data[k]:null},setItem:function(k,v){data[k]=String(v);save()},removeItem:function(k){delete data[k];save()},clear:function(){Object.keys(data).forEach(function(k){delete data[k]});save()},key:function(i){var k=Object.keys(data)[i];return k===undefined?null:k}};
 var box=new Proxy(base,{get:function(t,k){if(k==="length")return Object.keys(data).length;if(own.call(t,k))return t[k];return own.call(data,k)?data[k]:undefined},set:function(t,k,v){t.setItem(k,v);return true},deleteProperty:function(t,k){t.removeItem(k);return true},has:function(t,k){return own.call(t,k)||own.call(data,k)},ownKeys:function(){return Object.keys(data)},getOwnPropertyDescriptor:function(t,k){if(own.call(data,k))return{value:data[k],writable:true,enumerable:true,configurable:true}}});
 try{Object.defineProperty(window,kind+"Storage",{configurable:true,get:function(){return box}})}catch(e){}}
storage("local",c.local);storage("session",c.session);
var jar=c.cookies;
try{Object.defineProperty(document,"cookie",{configurable:true,get:function(){return Object.keys(jar).map(function(n){return n+"="+jar[n]}).join("; ")},set:function(s){
 var parts=String(s).split(";"),kv=parts.shift(),i=kv.indexOf("=");if(i<1)return;var n=kv.slice(0,i).trim(),v=kv.slice(i+1).trim();
 var dead=parts.some(function(a){var m=/^\s*(max-age|expires)\s*=\s*(.*)$/i.exec(a);if(!m)return false;return m[1].toLowerCase()==="max-age"?Number(m[2])<=0:Date.parse(m[2])<Date.now()});
 if(dead)delete jar[n];else jar[n]=v;api({k:"cookie",n:n,v:dead?null:v})}})}catch(e){}
addEventListener("message",function(e){var d=e.data;if(d&&d.dpLog&&d.dpLog.forEach){d.dpLog.forEach(function(x){note("[cadru] "+x)});return}
if(!d||typeof d.crmEscape!=="string"||d.crmEscape.charAt(0)!=="/"||d.crmEscape.charAt(1)==="/")return;
 var f=[].filter.call(document.querySelectorAll("iframe,frame"),function(x){return x.contentWindow===e.source})[0];if(f)f.src=location.origin+P+d.crmEscape});
window.__dpx=fix;window.__dpp=function(p){var s=String(p);return s.charAt(0)==="/"&&s.indexOf(P+"/")!==0?P+s:s};
if(window.top===window)document.addEventListener("DOMContentLoaded",function(){
 var b=document.createElement("button");b.type="button";b.id="__dp-back";b.textContent="\u2190 CRM";
 b.style.cssText="position:fixed;left:8px;bottom:8px;z-index:2147483647;padding:8px 14px;border:0;border-radius:8px;background:#2563eb;color:#fff;font:600 13px system-ui;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.35)";
 b.onclick=function(){location.href=c.back.charAt(0)==="/"?location.origin+c.back:c.back};document.documentElement.appendChild(b)});
var L=c.login;if(!L)return;
var BUTTON=/^\s*(log ?-?in|sign ?-?in|connect|conect|autentific|intr[aă]|войти|вход|подключ|submit$|ok$)/i;
function visible(el){return !el.disabled&&el.getClientRects().length>0&&getComputedStyle(el).visibility!=="hidden"}
function setValue(el,v){el.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,v);["input","change"].forEach(function(t){el.dispatchEvent(new Event(t,{bubbles:true}))});el.dispatchEvent(new KeyboardEvent("keyup",{bubbles:true}))}
function press(scope,pw){
 var all=[].filter.call(scope.querySelectorAll('button,input[type="submit"],input[type="button"],input[type="image"],a,[role="button"]'),visible);
 var named=all.filter(function(b){return BUTTON.test(b.innerText||b.value||b.getAttribute("aria-label")||b.title||"")})[0];
 if(named)return named.click();
 var f=pw.form;if(f){var first=f.querySelector('button:not([type="button"]):not([type="reset"]),input[type="submit"]');return first?first.click():f.requestSubmit()}
 ["keydown","keypress","keyup"].forEach(function(t){pw.dispatchEvent(new KeyboardEvent(t,{key:"Enter",code:"Enter",keyCode:13,which:13,bubbles:true}))})}
var started=Date.now(),timer=setInterval(function(){
 var pw=[].filter.call(document.querySelectorAll('input[type="password"]'),visible)[0];
 if(!pw){if(Date.now()-started>30000)clearInterval(timer);return}
 clearInterval(timer);var scope=pw.form||document;
 var texts=[].filter.call(scope.querySelectorAll("input"),function(i){return ["text","email","tel"].indexOf(i.type)>=0&&visible(i)});
 var before=texts.filter(function(i){return i.compareDocumentPosition(pw)&Node.DOCUMENT_POSITION_FOLLOWING});
 var user=before[before.length-1]||texts[0];
 if(user&&L.user)setValue(user,L.user);
 else if(L.user){var want=L.user.toLowerCase();[].some.call(scope.querySelectorAll("select"),function(s){var o=[].filter.call(s.options,function(o){return o.value.toLowerCase()===want||o.text.trim().toLowerCase()===want})[0];if(!o)return false;s.value=o.value;s.dispatchEvent(new Event("change",{bubbles:true}));return true})}
 if(L.password)setValue(pw,L.password);
 api({k:"done"});if(L.password)setTimeout(function(){press(scope,pw)},300)},400);
})`;

/** Scriptul cu datele lui. Pagina se trimite octet cu octet (latin1), deci tot scriptul trebuie să fie ASCII; în date lipsește și „<”, ca să nu se închidă singur. */
export function shimScript(config: ShimConfig): string {
  const escape = (ch: string) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;
  const data = JSON.stringify(config).replace(/</g, escape);
  return `${SHIM}(${data});`.replace(/[\u0080-\uffff]/g, escape);
}
