// Prova end-to-end della pagina sull'emulatore (Firestore + Auth), con Chrome headless.
// Avvio: npx firebase emulators:exec --config ../firebase.json --only firestore,auth --project demo-registro "node prova_pagina.mjs"
import http from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import puppeteer from "puppeteer-core";

const DOCS = path.resolve("../docs");
const SDK = process.env.SDK_DIR || "/tmp/fbpkg/package"; // build CDN del pacchetto npm "firebase"
const OUT = process.env.OUT_DIR || "/tmp/screens";
mkdirSync(OUT, { recursive: true });
const PROGETTO = "demo-registro";
const REST = `http://127.0.0.1:8080/v1/projects/${PROGETTO}/databases/(default)/documents`;

const tipi = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const server = http.createServer((req, res) => {
  const p = new URL(req.url, "http://x").pathname;
  if (p === "/config.js") {
    res.writeHead(200, { "content-type": "text/javascript" });
    return res.end(`export const firebaseConfig = { apiKey: "demo", authDomain: "localhost", projectId: "${PROGETTO}", appId: "demo" };`);
  }
  const f = path.join(DOCS, p === "/" ? "index.html" : p);
  if (!existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": tipi[path.extname(f)] || "application/octet-stream" });
  res.end(readFileSync(f));
}).listen(5055);

async function scriviAdmin(percorso, campi) {
  const r = await fetch(`${REST}/${percorso}`, {
    method: "PATCH", headers: { Authorization: "Bearer owner", "content-type": "application/json" },
    body: JSON.stringify({ fields: campi }),
  });
  if (!r.ok) throw new Error(await r.text());
}
const s = (v) => ({ stringValue: v });

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || process.env.CHROME_BIN,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const page = await browser.newPage();
await page.emulateTimezone("Europe/Rome");
await page.setViewport({ width: 1100, height: 900 });
await page.setRequestInterception(true);
page.on("request", (r) => {
  const u = new URL(r.url());
  if (u.hostname === "www.gstatic.com") {
    const f = path.join(SDK, path.basename(u.pathname));
    return r.respond({ status: 200, contentType: "text/javascript", headers: { "Access-Control-Allow-Origin": "*" }, body: readFileSync(f) });
  }
  r.continue();
});
page.on("dialog", (d) => d.accept());
const errori = [];
page.on("pageerror", (e) => errori.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errori.push(m.text()); });

const attendi = (ms) => new Promise((r) => setTimeout(r, ms));
const testo = (sel) => page.$eval(sel, (e) => e.textContent.trim());
const visibile = (id) => page.$eval(`#${id}`, (e) => !e.hidden);
function verifica(cond, msg) { if (!cond) throw new Error("FALLITO: " + msg); console.log("ok -", msg); }

try {
  // 1. Accesso con utente non ancora ammesso
  await page.goto("http://localhost:5055/?emulatore=1&utente_prova=ale123", { waitUntil: "load" });
  await page.waitForSelector("#vista-non-ammesso:not([hidden])", { timeout: 15000 });
  const uid = await testo("#uid");
  verifica(uid.length > 5, `account non ammesso: la pagina mostra il codice ${uid}`);
  await page.screenshot({ path: `${OUT}/1-non-ammesso.png` });

  // 2. L'agente lo ammette con registro.py, poi "riprova"
  execFileSync("python3", ["../scripts/registro.py", "ammetti", uid], {
    env: { ...process.env, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_PROJECT_ID: PROGETTO }, stdio: "inherit",
  });
  await scriviAdmin("ticket/PROVA-2", { titolo: s("UAT pagina contatore"), stato: s("In UAT"), fase: s("UAT"), assegnato_ad_ale: { booleanValue: true } });
  await scriviAdmin("ticket/PROVA-5", { titolo: s("Decidere colori"), stato: s("Attesa OK"), fase: s("Business design"), assegnato_ad_ale: { booleanValue: true } });
  await scriviAdmin("ticket/PROVA-7", { titolo: s("Pagina statistiche"), stato: s("Da fare"), fase: s("Sviluppo"), assegnato_ad_ale: { booleanValue: false } });
  await scriviAdmin("ticket/PROVA-4", { titolo: s("Vecchio"), stato: s("Fatto"), fase: s("UAT"), assegnato_ad_ale: { booleanValue: true } });
  await page.click("#riprova");
  await page.waitForSelector("#vista-app:not([hidden])", { timeout: 10000 });
  await page.waitForFunction(() => document.querySelectorAll("#elenco-task li").length > 0);
  const task = await page.$$eval("#elenco-task li strong", (l) => l.map((e) => e.textContent));
  verifica(JSON.stringify(task) === JSON.stringify(["PROVA-2", "PROVA-5"]), `I miei task: ${task.join(", ")} (il ticket Fatto è nascosto)`);

  // 3. Riga di un agente nella stessa settimana: non deve comparire tra le ore di Ale
  execFileSync("python3", ["../scripts/registro.py", "aggiungi", "--ticket", "PROVA-2", "--fase", "Test", "--agente", "Tester",
    "--inizio", new Date(Date.now() - 3 * 3600e3).toISOString(), "--durata", "30"],
  { env: { ...process.env, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_PROJECT_ID: PROGETTO } });

  // 4. Timer dal task
  await page.click("#elenco-task li button");
  await page.waitForSelector("#timer-attivo:not([hidden])", { timeout: 10000 });
  await attendi(2200);
  const crono = await testo("#cronometro");
  verifica(crono !== "00:00:00", `timer avviato su ${await testo("#attivo-ticket")}, cronometro ${crono}`);
  await page.screenshot({ path: `${OUT}/2-timer-attivo.png`, fullPage: true });

  // 5. Ricarico la pagina: il timer deve sopravvivere
  await page.goto("http://localhost:5055/?emulatore=1&utente_prova=ale123", { waitUntil: "load" });
  await page.waitForSelector("#timer-attivo:not([hidden])", { timeout: 15000 });
  verifica(true, "dopo il ricaricamento il timer è ancora attivo");
  await page.click("#ferma");
  await page.waitForSelector("#timer-fermo:not([hidden])", { timeout: 10000 });
  await page.waitForFunction(() => document.querySelectorAll("#righe-ore tr").length === 1);
  verifica(true, "timer fermato: una riga nelle mie ore (la riga del Tester non c'è)");

  // 6. Inserimento a mano
  await page.click("#dettagli-manuale summary");
  await page.type("#man-ticket", "prova-5");
  await page.select("#man-fase", "Business design");
  await page.$eval("#man-ora", (e) => { e.value = "08:15"; });
  await page.type("#man-durata", "50 min");
  await page.type("#man-descrizione", "Riunione colori");
  await page.click("#man-salva");
  await page.waitForFunction(() => document.querySelectorAll("#righe-ore tr").length === 2);
  const tot = await testo("#totale-settimana");
  verifica(tot.startsWith("0 h 5"), `inserimento a mano salvato, totale settimana ${tot}`);

  // 7. Ticket non valido
  await page.waitForFunction(() => document.querySelector("#man-ticket").value === "");
  await page.type("#man-ticket", "abc");
  await page.$eval("#man-ora", (e) => { e.value = "10:00"; });
  await page.type("#man-durata", "10");
  await page.click("#man-salva");
  await attendi(300);
  verifica(await visibile("errore-manuale"), `ticket non valido bloccato: "${await testo("#errore-manuale")}"`);
  await page.$eval("#man-ticket", (e) => { e.value = ""; });

  // 8. Correzione di una riga
  const bottoni = await page.$$("#righe-ore tr button");
  await bottoni[0].click(); // "Correggi" della prima riga (in ordine di orario: l'inserimento delle 08:15)
  await attendi(300);
  await page.$eval("#man-durata", (e) => { e.value = "60"; });
  await page.click("#man-salva");
  await page.waitForFunction(() => document.querySelector("#totale-settimana").textContent.startsWith("1 h 0"));
  verifica(true, `correzione salvata, totale ${await testo("#totale-settimana")}`);

  // 9. Una riga già sincronizzata mostra "su Jira" e non ha pulsanti
  const r = await fetch(`${REST}:runQuery`.replace("/documents:runQuery", "/documents:runQuery"), {
    method: "POST", headers: { Authorization: "Bearer owner", "content-type": "application/json" },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: "attivita" }], where: { fieldFilter: { field: { fieldPath: "origine" }, op: "EQUAL", value: s("timer") } } } }),
  });
  const docTimer = (await r.json())[0].document.name.split("/").pop();
  const upd = await fetch(`${REST}/attivita/${docTimer}?updateMask.fieldPaths=jira_worklog_id`, {
    method: "PATCH", headers: { Authorization: "Bearer owner", "content-type": "application/json" },
    body: JSON.stringify({ fields: { jira_worklog_id: s("10057") } }),
  });
  if (!upd.ok) throw new Error(await upd.text());
  await page.waitForFunction(() => document.querySelectorAll("#righe-ore .etichetta").length === 1);
  verifica(true, "riga sincronizzata: etichetta 'su Jira', niente Correggi/Elimina");
  await page.$eval("#dettagli-manuale", (e) => { e.open = false; });
  await page.screenshot({ path: `${OUT}/3-ore.png`, fullPage: true });

  // 10. Elimina la riga manuale
  await page.click("#righe-ore tr .rosso");
  await page.waitForFunction(() => document.querySelectorAll("#righe-ore tr").length === 1);
  verifica(true, "riga eliminata");

  // 10b. Registra durata, senza orari
  await page.type("#dur-ticket", "prova-2");
  await page.type("#dur-quanto", "1,5 h");
  const ante = await testo("#dur-anteprima");
  verifica(ante === "= 1 h 30", `durata capita: "1,5 h" ${ante}`);
  const spieg = await testo("#dur-spiegazione");
  verifica(spieg.includes("finisce adesso"), `spiegazione orario: ${spieg}`);
  await page.$eval("#dur-data", (e) => { e.value = "2026-12-18"; e.dispatchEvent(new Event("input")); });
  const spiegPassato = await testo("#dur-spiegazione");
  verifica(spiegPassato.startsWith("Orario registrato: 09:00–10:30"), `giorno passato: ${spiegPassato}`);
  await page.$eval("#dur-data", (e) => { e.value = new Date().toLocaleDateString("sv-SE"); e.dispatchEvent(new Event("input")); });
  await page.click("#form-durata button[type=submit]");
  await page.waitForFunction(() => document.querySelectorAll("#righe-ore tr").length === 2);
  verifica((await testo("#totale-settimana")) === "1 h 30", `durata registrata, totale ${await testo("#totale-settimana")}`);
  await page.waitForFunction(() => document.querySelector("#dur-ticket").value === "");
  await page.type("#dur-ticket", "PROVA-2");
  await page.type("#dur-quanto", "tanto");
  verifica((await testo("#dur-anteprima")).startsWith("non capito"), "durata non valida segnalata subito");
  await page.click("#form-durata button[type=submit]");
  await attendi(300);
  verifica(await visibile("errore-durata"), `e non salvata: "${await testo("#errore-durata")}"`);
  // Codice ben scritto ma inesistente su Jira
  await page.$eval("#dur-ticket", (e) => { e.value = "PROVA-99"; });
  await page.$eval("#dur-quanto", (e) => { e.value = "30 min"; e.dispatchEvent(new Event("input")); });
  await page.click("#form-durata button[type=submit]");
  await attendi(300);
  verifica((await testo("#errore-durata")).includes("non esiste su Jira"), `ticket inesistente rifiutato: "${await testo("#errore-durata")}"`);
  // Scegliendo un ticket compaiono titolo e fase
  await page.$eval("#dur-ticket", (e) => { e.value = "PROVA-5"; e.dispatchEvent(new Event("input")); });
  const fase = await page.$eval("#dur-fase", (e) => e.value);
  const tit = await page.$eval("#scheda-durata .titolo-ticket", (e) => e.textContent);
  verifica(fase === "Business design" && tit === "Decidere colori", `ticket scelto: titolo "${tit}", fase ${fase}`);
  const opzioni = await page.$$eval("#elenco-ticket option", (l) => l.map((o) => o.value));
  verifica(JSON.stringify(opzioni) === JSON.stringify(["PROVA-2", "PROVA-5"]), `suggerimenti col filtro "I miei": ${opzioni.join(", ")}`);
  // Filtro: tutti gli aperti + ricerca
  await page.click("#filtro-tutti");
  const tutti = await page.$$eval("#elenco-task li strong", (l) => l.map((e) => e.textContent));
  verifica(JSON.stringify(tutti) === JSON.stringify(["PROVA-2", "PROVA-5", "PROVA-7"]), `"Tutti gli aperti": ${tutti.join(", ")} (Fatto escluso)`);
  await page.type("#cerca-ticket", "statist");
  const trovati = await page.$$eval("#elenco-task li strong", (l) => l.map((e) => e.textContent));
  verifica(JSON.stringify(trovati) === JSON.stringify(["PROVA-7"]), `ricerca "statist": ${trovati.join(", ")}`);
  await page.click("#elenco-task li button:nth-child(2)");
  await attendi(300);
  verifica((await page.$eval("#dur-ticket", (e) => e.value)) === "PROVA-7", "pulsante Durata compila il ticket nella scheda Registra durata");
  await page.click("#filtro-miei");
  const nessuno = await testo("#task-vuoto");
  verifica(nessuno.includes("Tutti gli aperti"), `ricerca tra i miei senza risultati: "${nessuno}"`);
  await page.$eval("#cerca-ticket", (e) => { e.value = ""; e.dispatchEvent(new Event("input")); });
  await page.$eval("#dur-ticket", (e) => { e.value = ""; e.dispatchEvent(new Event("input")); });
  await page.$eval("#dur-quanto", (e) => { e.value = ""; e.dispatchEvent(new Event("input")); });
  await page.screenshot({ path: `${OUT}/5-durata.png`, fullPage: true });

  // 10c. Nuovo layout: giornata, settimana, ore agenti
  const giorni = await page.$$eval("#barre-settimana .giorno", (l) => l.length);
  verifica(giorni === 7, "La mia settimana: 7 colonne dei giorni");
  const legenda = await testo("#legenda-giorno");
  verifica(/tu 1 h 30.*agenti 0 h 30/.test(legenda), `striscia della giornata: ${legenda}`);
  const pezzi = await page.$$eval("#barra-giorno span", (l) => l.length);
  verifica(pezzi >= 1, `striscia della giornata: ${pezzi} sessioni disegnate`);
  await page.waitForFunction(() => document.querySelectorAll("#righe-agenti tr.agente").length === 1);
  const agente = await page.$eval("#righe-agenti tr.agente", (e) => e.textContent);
  verifica(agente.includes("Tester") && agente.includes("0 h 30"), `Ore agenti: ${agente}`);
  await page.click("#righe-agenti tr.agente");
  const det = await page.$eval("#righe-agenti tr.dettaglio", (e) => e.textContent);
  verifica(det.includes("PROVA-2 · Test"), `dettaglio agente: ${det}`);
  const agg = await testo("#ticket-aggiornati");
  verifica(agg.startsWith("Elenco preso da Jira") || agg === "", `nota aggiornamento ticket: "${agg}"`);
  await page.setViewport({ width: 1366, height: 900 });
  await page.screenshot({ path: `${OUT}/6-cruscotto.png`, fullPage: true });

  // 11. Vista telefono
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
  await attendi(300);
  await page.screenshot({ path: `${OUT}/4-telefono.png`, fullPage: true });

  const veri = errori.filter((e) => !/permission|PERMISSION|favicon|404|Ticket non valido|Durata non capita|non esiste su Jira/.test(e));
  verifica(veri.length === 0, `nessun errore JavaScript ${veri.length ? veri.join(" | ") : ""}`);
  console.log("TUTTO OK");
} catch (e) { console.log("ERRORI PAGINA:", errori); await page.screenshot({ path: `${OUT}/errore.png` }); throw e;
} finally {
  await browser.close();
  server.close();
}
