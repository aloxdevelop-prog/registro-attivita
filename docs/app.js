// Mini UI del registro attività: login Google, timer, inserimento a mano, ore della settimana.
// Legge e scrive la raccolta "attivita" di Firestore (righe con agente = "Ale")
// e legge la raccolta "ticket", che riempie la sincronizzazione con Jira.

import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithCredential, signOut, onAuthStateChanged,
  connectAuthEmulator,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  getFirestore, connectFirestoreEmulator, collection, doc, getDoc, addDoc, updateDoc, deleteDoc,
  query, where, onSnapshot, Timestamp, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";
import { firebaseConfig } from "./config.js?v=2026-12-21.4";

const FASI = ["Brainstorming", "Analisi", "Business design", "Sviluppo", "Test", "UAT", "Produzione"];
const ESITI = ["completato", "interrotto", "in attesa di Ale"];
const AGENTE = "Ale";
const FUSO = "Europe/Rome";
const TICKET_RE = /^[A-Z][A-Z0-9]*-[0-9]+$/;
const STATI_CHIUSI = ["Fatto", "Eliminato"];

// --- Firebase -----------------------------------------------------------
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const parametri = new URLSearchParams(location.search);
if (["localhost", "127.0.0.1"].includes(location.hostname) && parametri.has("emulatore")) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
  // Solo per i test automatici sull'emulatore: accesso con un utente finto, senza popup.
  if (parametri.has("utente_prova")) {
    const finto = JSON.stringify({ sub: parametri.get("utente_prova"), email: "prova@example.com", name: "Utente prova" });
    signInWithCredential(auth, GoogleAuthProvider.credential(finto));
  }
}

// --- piccoli aiuti ------------------------------------------------------
const $ = (id) => document.getElementById(id);
const mostra = (id, si = true) => { $(id).hidden = !si; };
const fmtOra = new Intl.DateTimeFormat("it-IT", { timeZone: FUSO, hour: "2-digit", minute: "2-digit" });
const fmtGiorno = new Intl.DateTimeFormat("it-IT", { timeZone: FUSO, weekday: "short", day: "numeric", month: "short" });
const fmtBreve = new Intl.DateTimeFormat("it-IT", { timeZone: FUSO, day: "numeric", month: "short" });

function durataTesto(min) {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return `${h} h ${String(m).padStart(2, "0")}`;
}

// "45", "45 min", "1,5 h", "1h30", "1 ora e 30", "1:30" -> minuti interi (1..1440).
function leggiDurata(testo) {
  const t = String(testo).trim().toLowerCase().replace(",", ".").replace(/\s+/g, " ");
  let m;
  let minuti = null;
  if ((m = t.match(/^(\d+):([0-5]?\d)$/))) {
    minuti = +m[1] * 60 + +m[2];
  } else if ((m = t.match(/^(\d+(?:\.\d+)?) ?(?:h|ore|ora)(?: ?e)? ?(?:(\d{1,2}) ?(?:m|min|minuti|minuto)?)?$/))) {
    minuti = +m[1] * 60 + (m[2] ? +m[2] : 0);
  } else if ((m = t.match(/^(\d+(?:\.\d+)?) ?(?:m|min|minuti|minuto)?$/))) {
    minuti = +m[1];
  }
  if (minuti === null) throw new Error(`Durata non capita: "${testo}". Esempi: 45 min, 1,5 h, 1h30`);
  minuti = Math.round(minuti);
  if (minuti < 1 || minuti > 1440) throw new Error("La durata va da 1 minuto a 24 ore.");
  return minuti;
}

// Mostra sotto il campo come è stata capita la durata.
function anteprimaDurata(idCampo, idAnteprima) {
  const el = $(idAnteprima);
  const v = $(idCampo).value;
  if (!v.trim()) { el.textContent = ""; el.classList.remove("male"); return; }
  try {
    el.textContent = `= ${durataTesto(leggiDurata(v))}`;
    el.classList.remove("male");
  } catch {
    el.textContent = "non capito (es. 45 min, 1,5 h)";
    el.classList.add("male");
  }
}

function avviso(testo) {
  const el = $("avviso");
  el.textContent = testo;
  el.hidden = false;
  clearTimeout(avviso._t);
  avviso._t = setTimeout(() => { el.hidden = true; }, 3000);
}

function errore(id, e) {
  const el = $(id);
  if (!e) { el.hidden = true; return; }
  console.error(e);
  el.textContent = e.code === "permission-denied"
    ? "Operazione non permessa (riga già su Jira, o account non autorizzato)."
    : (e.message || String(e));
  el.hidden = false;
}

function normalizzaTicket(v) {
  const t = v.trim().toUpperCase();
  if (!TICKET_RE.test(t)) throw new Error(`Ticket non valido: "${v}". Esempio corretto: PROVA-2`);
  return t;
}

function riempiSelect(cls, valori, predefinito) {
  document.querySelectorAll(`select.${cls}`).forEach((s) => {
    s.innerHTML = "";
    valori.forEach((v) => s.add(new Option(v, v, v === predefinito, v === predefinito)));
  });
}

// Lunedì 00:00 (ora locale del browser) della settimana che contiene "d".
function inizioSettimana(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

// --- stato ---------------------------------------------------------------
let stopAscolti = [];
let ticketNoti = new Map();          // chiave -> dati ticket
let sessioneAttiva = null;           // {id, ...dati}
let tick = null;
let settimana = inizioSettimana(new Date());
let stopSettimana = null;
let inModifica = null;               // id della riga che si sta correggendo

// --- accesso -------------------------------------------------------------
$("accedi").onclick = async () => {
  errore("errore-accesso", null);
  try {
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (e) {
    errore("errore-accesso", e);
  }
};
$("esci").onclick = () => signOut(auth);
$("riprova").onclick = () => avvia(auth.currentUser);
$("copia-uid").onclick = async () => {
  await navigator.clipboard.writeText($("uid").textContent);
  avviso("Codice copiato");
};

onAuthStateChanged(auth, (utente) => avvia(utente));

async function avvia(utente) {
  stopAscolti.forEach((f) => f());
  stopAscolti = [];
  ["vista-caricamento", "vista-accesso", "vista-non-ammesso", "vista-app"].forEach((v) => mostra(v, false));
  mostra("utente", !!utente);
  if (!utente) { mostra("vista-accesso"); return; }
  $("nome-utente").textContent = utente.displayName || utente.email || "";

  mostra("vista-caricamento");
  let ammesso = false;
  try {
    ammesso = (await getDoc(doc(db, "utenti_ammessi", utente.uid))).exists();
  } catch (e) {
    console.error(e);
  }
  mostra("vista-caricamento", false);
  if (!ammesso) {
    $("uid").textContent = utente.uid;
    mostra("vista-non-ammesso");
    return;
  }
  mostra("vista-app");
  ascoltaTicket();
  ascoltaSessioneAttiva();
  ascoltaSettimana();
  ascoltaGiornata();
}

// --- ticket (I miei task e controllo dei codici) --------------------------
// La raccolta "ticket" è una copia dei ticket Jira (la scrive sincronizza_jira.py).
let tuttiTicket = new Map();         // chiave -> dati, tutti i ticket copiati da Jira
let ticketCaricati = false;

function ascoltaTicket() {
  stopAscolti.push(onSnapshot(collection(db, "ticket"), (snap) => {
    tuttiTicket = new Map(snap.docs.map((d) => [d.id, { chiave: d.id, ...d.data() }]));
    ticketCaricati = true;
    ticketNoti = new Map([...tuttiTicket].filter(([, t]) =>
      !STATI_CHIUSI.includes(t.stato) && (t.assegnato_ad_ale || t.stato === "In UAT")));
    disegnaTicket();
    // Quando è stato copiato l'elenco l'ultima volta.
    const ultimo = Math.max(0, ...[...tuttiTicket.values()].map((t) => t.aggiornato_il?.toMillis?.() || 0));
    $("ticket-aggiornati").textContent = ultimo
      ? `Elenco preso da Jira ${new Date(ultimo).toDateString() === new Date().toDateString() ? "oggi alle" : "il " + fmtBreve.format(new Date(ultimo)) + " alle"} ${fmtOra.format(new Date(ultimo))}.`
      : "";
    if (sessioneAttiva) $("attivo-titolo").textContent = tuttiTicket.get(sessioneAttiva.ticket)?.titolo || "";
  }, (e) => console.error("ticket", e)));
}

// Controlla che il ticket esista su Jira (cioè nella copia) e non sia eliminato.
function ticketValido(v) {
  const t = normalizzaTicket(v);
  if (ticketCaricati && tuttiTicket.size > 0) {
    const info = tuttiTicket.get(t);
    if (!info) throw new Error(`${t} non esiste su Jira. Se l'hai appena creato, usa "Aggiorna da Jira" nel riquadro Ticket.`);
    if (info.stato === "Eliminato") throw new Error(`${t} è nello stato Eliminato: scegli un altro ticket.`);
  }
  return t;
}

// Quando si sceglie un ticket, propone la sua fase e mostra il titolo.
function collegaCampoTicket(idTicket, idFase) {
  const campo = $(idTicket);
  let nota = campo.parentElement.querySelector(".titolo-ticket");
  if (!nota) {
    nota = document.createElement("span");
    nota.className = "titolo-ticket";
    campo.after(nota);
  }
  const aggiorna = () => {
    const t = tuttiTicket.get(campo.value.trim().toUpperCase());
    nota.textContent = t ? t.titolo || "" : "";
    if (t && FASI.includes(t.fase)) $(idFase).value = t.fase;
  };
  campo.addEventListener("input", aggiorna);
  campo.addEventListener("change", aggiorna);
  campo.form.addEventListener("reset", () => setTimeout(aggiorna));
}

// Filtro dell'elenco: "miei" (assegnati ad Ale o In UAT) oppure "tutti" gli aperti, più la ricerca.
let filtroTicket = "miei";
let mostraTuttiRisultati = false;
const MAX_RIGHE_TICKET = 8;
const ordinaChiave = (a, b) => a.chiave.localeCompare(b.chiave, "it", { numeric: true });

function ticketDelFiltro() {
  const aperti = [...tuttiTicket.values()].filter((t) => !STATI_CHIUSI.includes(t.stato));
  return filtroTicket === "miei" ? [...ticketNoti.values()] : aperti;
}

function impostaFiltro(f) {
  filtroTicket = f;
  mostraTuttiRisultati = false;
  $("filtro-miei").classList.toggle("attivo", f === "miei");
  $("filtro-tutti").classList.toggle("attivo", f === "tutti");
  $("filtro-miei").setAttribute("aria-pressed", f === "miei");
  $("filtro-tutti").setAttribute("aria-pressed", f === "tutti");
  disegnaTicket();
}

function disegnaTicket() {
  const ul = $("elenco-task");
  const dl = $("elenco-ticket");
  ul.innerHTML = "";
  dl.innerHTML = "";

  // Suggerimenti dei campi Ticket: quelli del filtro scelto.
  for (const t of ticketDelFiltro().sort(ordinaChiave)) {
    const o = document.createElement("option");
    o.value = t.chiave;
    o.label = `${t.titolo || ""}${t.stato ? ` (${t.stato})` : ""}`;
    dl.append(o);
  }

  const cerca = $("cerca-ticket").value.trim().toLowerCase();
  const elenco = ticketDelFiltro()
    .filter((t) => !cerca || t.chiave.toLowerCase().includes(cerca) || (t.titolo || "").toLowerCase().includes(cerca))
    .sort((a, b) => (a.stato === "In UAT" ? 0 : 1) - (b.stato === "In UAT" ? 0 : 1) || ordinaChiave(a, b));
  const visibili = mostraTuttiRisultati ? elenco : elenco.slice(0, MAX_RIGHE_TICKET);

  const vuoto = $("task-vuoto");
  vuoto.hidden = elenco.length > 0;
  if (!tuttiTicket.size) vuoto.textContent = "Nessun ticket ancora copiato da Jira: puoi scrivere il codice a mano.";
  else if (cerca) vuoto.textContent = filtroTicket === "miei"
    ? `Nessuno dei tuoi ticket corrisponde a "${$("cerca-ticket").value.trim()}". Prova con "Tutti gli aperti".`
    : `Nessun ticket aperto corrisponde a "${$("cerca-ticket").value.trim()}".`;
  else vuoto.textContent = filtroTicket === "miei"
    ? "Nessun ticket assegnato a te. Passa a \"Tutti gli aperti\" per cercarne un altro."
    : "Nessun ticket aperto.";

  const altri = $("altri-ticket");
  altri.hidden = elenco.length <= visibili.length;
  altri.textContent = `Mostra tutti (${elenco.length})`;

  for (const t of visibili) {
    const li = document.createElement("li");
    const testo = document.createElement("div");
    const titolo = document.createElement("div");
    const chiave = document.createElement("strong");
    chiave.textContent = t.chiave;
    titolo.append(chiave, ` ${t.titolo || ""}`);
    const meta = document.createElement("div");
    meta.className = "tenue piccolo";
    meta.textContent = [t.stato, t.fase, t.assegnato_ad_ale ? "assegnato a te" : ""].filter(Boolean).join(" · ");
    testo.append(titolo, meta);
    const azioni = document.createElement("div");
    azioni.className = "azioni-ticket";
    const b = document.createElement("button");
    b.className = "secondario piccolo";
    b.textContent = "Avvia";
    b.title = "Avvia il timer su questo ticket";
    b.disabled = !!sessioneAttiva;
    b.onclick = () => avviaTimer(t.chiave, FASI.includes(t.fase) ? t.fase : "UAT", t.titolo || "");
    const d = document.createElement("button");
    d.className = "secondario piccolo";
    d.textContent = "Durata";
    d.title = "Registra quanto hai lavorato su questo ticket";
    d.onclick = () => {
      $("dur-ticket").value = t.chiave;
      $("dur-ticket").dispatchEvent(new Event("input"));
      $("scheda-durata").scrollIntoView({ behavior: "smooth", block: "center" });
      $("dur-quanto").focus({ preventScroll: true });
    };
    azioni.append(b, d);
    li.append(testo, azioni);
    ul.append(li);
  }
}

$("filtro-miei").onclick = () => impostaFiltro("miei");
$("filtro-tutti").onclick = () => impostaFiltro("tutti");
$("cerca-ticket").addEventListener("input", () => {
  mostraTuttiRisultati = false;
  disegnaTicket();
});
$("altri-ticket").onclick = () => { mostraTuttiRisultati = true; disegnaTicket(); };

// --- timer ---------------------------------------------------------------
function ascoltaSessioneAttiva() {
  const q = query(collection(db, "attivita"), where("agente", "==", AGENTE), where("fine", "==", null));
  stopAscolti.push(onSnapshot(q, (snap) => {
    const righe = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .filter((r) => r.inizio) // durante la scrittura serverTimestamp può essere ancora vuoto
      .sort((a, b) => a.inizio.toMillis() - b.inizio.toMillis());
    sessioneAttiva = righe[0] || null;
    disegnaTimer();
    disegnaTicket();
  }, (e) => errore("errore-timer", e)));
}

function disegnaTimer() {
  clearInterval(tick);
  mostra("timer-fermo", !sessioneAttiva);
  mostra("timer-attivo", !!sessioneAttiva);
  if (!sessioneAttiva) return;
  const s = sessioneAttiva;
  $("attivo-ticket").textContent = s.ticket;
  $("attivo-titolo").textContent = tuttiTicket.get(s.ticket)?.titolo || "";
  $("attivo-fase").textContent = s.fase;
  $("attivo-descrizione").textContent = s.descrizione || "";
  $("attivo-inizio").textContent = fmtOra.format(s.inizio.toDate());
  const aggiorna = () => {
    const sec = Math.max(0, Math.floor((Date.now() - s.inizio.toMillis()) / 1000));
    const p = (n) => String(n).padStart(2, "0");
    $("cronometro").textContent = `${p(Math.floor(sec / 3600))}:${p(Math.floor(sec / 60) % 60)}:${p(sec % 60)}`;
  };
  aggiorna();
  tick = setInterval(aggiorna, 1000);
}

async function avviaTimer(ticketGrezzo, fase, descrizione) {
  errore("errore-timer", null);
  try {
    if (sessioneAttiva) throw new Error("C'è già un timer attivo: fermalo prima.");
    const ticket = ticketValido(ticketGrezzo);
    await addDoc(collection(db, "attivita"), {
      progetto: ticket.split("-")[0],
      ticket,
      fase,
      agente: AGENTE,
      descrizione: descrizione.trim(),
      inizio: Timestamp.now(),
      fine: null,
      durata_min: null,
      esito: null,
      jira_worklog_id: null,
      origine: "timer",
      creato_il: serverTimestamp(),
      aggiornato_il: serverTimestamp(),
    });
    $("form-avvia").reset();
    $("avvia-fase").value = "UAT";
    avviso(`Timer avviato su ${ticket}`);
  } catch (e) {
    errore("errore-timer", e);
  }
}

$("form-avvia").onsubmit = (ev) => {
  ev.preventDefault();
  avviaTimer($("avvia-ticket").value, $("avvia-fase").value, $("avvia-descrizione").value);
};

$("ferma").onclick = async () => {
  errore("errore-timer", null);
  const s = sessioneAttiva;
  if (!s) return;
  try {
    const fine = Timestamp.now();
    const durata = Math.max(0, Math.round((fine.toMillis() - s.inizio.toMillis()) / 60000));
    await updateDoc(doc(db, "attivita", s.id), {
      fine, durata_min: durata, esito: $("ferma-esito").value, aggiornato_il: serverTimestamp(),
    });
    avviso(`Registrati ${durata} minuti su ${s.ticket}`);
  } catch (e) {
    errore("errore-timer", e);
  }
};

$("annulla-timer").onclick = async () => {
  const s = sessioneAttiva;
  if (!s || !confirm(`Annullare il timer su ${s.ticket} senza registrare nulla?`)) return;
  try {
    await deleteDoc(doc(db, "attivita", s.id));
    avviso("Timer annullato");
  } catch (e) {
    errore("errore-timer", e);
  }
};

// --- inserimento a mano e correzione -----------------------------------
function oggiLocale() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function resetManuale() {
  inModifica = null;
  $("form-manuale").reset();
  $("man-data").value = oggiLocale();
  $("man-fase").value = "UAT";
  $("man-esito").value = "completato";
  $("man-salva").textContent = "Salva";
  mostra("manuale-modifica", false);
  errore("errore-manuale", null);
  anteprimaDurata("man-durata", "man-anteprima");
}

$("annulla-modifica").onclick = resetManuale;

$("form-manuale").onsubmit = async (ev) => {
  ev.preventDefault();
  errore("errore-manuale", null);
  try {
    const ticket = ticketValido($("man-ticket").value);
    const inizio = new Date(`${$("man-data").value}T${$("man-ora").value}`);
    if (isNaN(inizio)) throw new Error("Data o ora non valide.");
    const durata = leggiDurata($("man-durata").value);
    const dati = {
      progetto: ticket.split("-")[0],
      ticket,
      fase: $("man-fase").value,
      agente: AGENTE,
      descrizione: $("man-descrizione").value.trim(),
      inizio: Timestamp.fromDate(inizio),
      fine: Timestamp.fromMillis(inizio.getTime() + durata * 60000),
      durata_min: durata,
      esito: $("man-esito").value,
      jira_worklog_id: null,
      aggiornato_il: serverTimestamp(),
    };
    if (inModifica) {
      await updateDoc(doc(db, "attivita", inModifica), dati);
      avviso("Riga corretta");
    } else {
      await addDoc(collection(db, "attivita"), { ...dati, origine: "manuale", creato_il: serverTimestamp() });
      avviso(`Registrati ${durata} minuti su ${ticket}`);
    }
    resetManuale();
resetDurata();
collegaCampoTicket("avvia-ticket", "avvia-fase");
collegaCampoTicket("man-ticket", "man-fase");
collegaCampoTicket("dur-ticket", "dur-fase");
  } catch (e) {
    errore("errore-manuale", e);
  }
};

function correggi(r) {
  inModifica = r.id;
  const d = r.inizio.toDate();
  $("man-ticket").value = r.ticket;
  $("man-fase").value = r.fase;
  $("man-data").value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  $("man-ora").value = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  $("man-durata").value = `${Math.max(1, r.durata_min || 1)} min`;
  anteprimaDurata("man-durata", "man-anteprima");
  $("man-esito").value = r.esito || "completato";
  $("man-descrizione").value = r.descrizione || "";
  $("man-salva").textContent = "Salva correzione";
  mostra("manuale-modifica");
  $("dettagli-manuale").open = true;
  $("dettagli-manuale").scrollIntoView({ behavior: "smooth" });
}

async function elimina(r) {
  if (!confirm(`Eliminare la riga ${r.ticket} del ${fmtGiorno.format(r.inizio.toDate())} (${r.durata_min} min)?`)) return;
  try {
    await deleteDoc(doc(db, "attivita", r.id));
    avviso("Riga eliminata");
  } catch (e) {
    avviso(e.code === "permission-denied" ? "Non si può eliminare: riga già su Jira" : e.message);
  }
}

// --- registra durata (senza orari) ------------------------------------------
// Regola per l'inizio, che Jira vuole comunque:
// - giorno di oggi: la sessione finisce adesso, quindi inizio = adesso - durata;
// - un giorno passato: inizio alle 09:00 di quel giorno.
const ORA_INIZIO_GIORNI_PASSATI = 9;

function calcolaInizio(dataTesto, minuti) {
  const oggi = oggiLocale();
  if (dataTesto > oggi) throw new Error("Il giorno è nel futuro.");
  if (dataTesto === oggi) {
    const inizio = new Date(Date.now() - minuti * 60000);
    const mezzanotte = new Date(`${oggi}T00:00`);
    return inizio < mezzanotte ? mezzanotte : inizio;
  }
  return new Date(`${dataTesto}T${String(ORA_INIZIO_GIORNI_PASSATI).padStart(2, "0")}:00`);
}

function spiegaDurata() {
  anteprimaDurata("dur-quanto", "dur-anteprima");
  const el = $("dur-spiegazione");
  try {
    const minuti = leggiDurata($("dur-quanto").value);
    const inizio = calcolaInizio($("dur-data").value, minuti);
    const fine = new Date(inizio.getTime() + minuti * 60000);
    el.textContent = $("dur-data").value === oggiLocale()
      ? `Orario registrato: ${fmtOra.format(inizio)}–${fmtOra.format(fine)} (finisce adesso).`
      : `Orario registrato: ${fmtOra.format(inizio)}–${fmtOra.format(fine)} di quel giorno.`;
  } catch {
    el.textContent = "";
  }
}

function resetDurata() {
  $("form-durata").reset();
  $("dur-data").value = oggiLocale();
  $("dur-fase").value = "UAT";
  spiegaDurata();
}

["dur-quanto", "dur-data"].forEach((id) => $(id).addEventListener("input", spiegaDurata));
$("man-durata").addEventListener("input", () => anteprimaDurata("man-durata", "man-anteprima"));

$("form-durata").onsubmit = async (ev) => {
  ev.preventDefault();
  errore("errore-durata", null);
  try {
    const ticket = ticketValido($("dur-ticket").value);
    const minuti = leggiDurata($("dur-quanto").value);
    const inizio = calcolaInizio($("dur-data").value, minuti);
    await addDoc(collection(db, "attivita"), {
      progetto: ticket.split("-")[0],
      ticket,
      fase: $("dur-fase").value,
      agente: AGENTE,
      descrizione: $("dur-descrizione").value.trim(),
      inizio: Timestamp.fromDate(inizio),
      fine: Timestamp.fromMillis(inizio.getTime() + minuti * 60000),
      durata_min: minuti,
      esito: "completato",
      jira_worklog_id: null,
      origine: "durata",
      creato_il: serverTimestamp(),
      aggiornato_il: serverTimestamp(),
    });
    avviso(`Registrati ${durataTesto(minuti)} su ${ticket}`);
    resetDurata();
  } catch (e) {
    errore("errore-durata", e);
  }
};

// --- le mie ore ------------------------------------------------------------
function ascoltaSettimana() {
  if (stopSettimana) stopSettimana();
  const da = settimana;
  const a = new Date(da);
  a.setDate(a.getDate() + 7);
  const fineEtichetta = new Date(a.getTime() - 1);
  $("sett-etichetta").textContent = `${fmtBreve.format(da)} – ${fmtBreve.format(fineEtichetta)}`;
  // Filtro solo sulla data (indice automatico); le righe di Ale si scelgono qui sotto.
  const q = query(collection(db, "attivita"),
    where("inizio", ">=", Timestamp.fromDate(da)), where("inizio", "<", Timestamp.fromDate(a)));
  stopSettimana = onSnapshot(q, (snap) => {
    const tutte = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .filter((r) => r.inizio)
      .sort((x, y) => x.inizio.toMillis() - y.inizio.toMillis());
    const mie = tutte.filter((r) => r.agente === AGENTE && r.fine);
    disegnaOre(mie);
    disegnaBarreSettimana(mie, da);
    righeAgentiSettimana = tutte.filter((r) => r.agente !== AGENTE);
    disegnaAgenti();
  }, (e) => console.error("ore", e));
  stopAscolti.push(() => { if (stopSettimana) stopSettimana(); stopSettimana = null; });
}

function disegnaOre(righe) {
  const tb = $("righe-ore");
  tb.innerHTML = "";
  mostra("ore-vuoto", righe.length === 0);
  tb.closest("table").hidden = righe.length === 0;
  const perTicket = new Map();
  let totale = 0;
  for (const r of righe) {
    totale += r.durata_min || 0;
    perTicket.set(r.ticket, (perTicket.get(r.ticket) || 0) + (r.durata_min || 0));
    const tr = document.createElement("tr");
    const celle = [
      fmtGiorno.format(r.inizio.toDate()),
      r.ticket,
      r.fase,
      `${fmtOra.format(r.inizio.toDate())}–${fmtOra.format(r.fine.toDate())}`,
      durataTesto(r.durata_min || 0),
      r.descrizione || "",
    ];
    celle.forEach((c, i) => {
      const td = document.createElement("td");
      td.textContent = c;
      td.dataset.etichetta = ["Giorno", "Ticket", "Fase", "Orario", "Durata", "Nota"][i];
      tr.append(td);
    });
    const azioni = document.createElement("td");
    azioni.className = "azioni";
    if (r.jira_worklog_id) {
      const s = document.createElement("span");
      s.className = "etichetta";
      s.textContent = "su Jira";
      s.title = "Già sincronizzata: si corregge su Jira";
      azioni.append(s);
    } else {
      const m = document.createElement("button");
      m.className = "link piccolo";
      m.textContent = "Correggi";
      m.onclick = () => correggi(r);
      const e = document.createElement("button");
      e.className = "link piccolo rosso";
      e.textContent = "Elimina";
      e.onclick = () => elimina(r);
      azioni.append(m, e);
    }
    tr.append(azioni);
    tb.append(tr);
  }
  $("totale-settimana").textContent = durataTesto(totale);
  const ul = $("totali-ticket");
  ul.innerHTML = "";
  [...perTicket.entries()].sort((a, b) => b[1] - a[1]).forEach(([t, m]) => {
    const li = document.createElement("li");
    li.textContent = `${t}: ${durataTesto(m)}`;
    ul.append(li);
  });
}

$("sett-prec").onclick = () => { settimana = new Date(settimana); settimana.setDate(settimana.getDate() - 7); ascoltaSettimana(); };
$("sett-succ").onclick = () => { settimana = new Date(settimana); settimana.setDate(settimana.getDate() + 7); ascoltaSettimana(); };

// --- avvio pagina ------------------------------------------------------------
riempiSelect("sel-fase", FASI, "UAT");
riempiSelect("sel-esito", ESITI, "completato");
resetManuale();
resetDurata();
collegaCampoTicket("avvia-ticket", "avvia-fase");
collegaCampoTicket("man-ticket", "man-fase");
collegaCampoTicket("dur-ticket", "dur-fase");

// --- barre della settimana (solo le ore di Ale) ---------------------------------
function disegnaBarreSettimana(righe, lunedi) {
  const minutiGiorno = Array(7).fill(0);
  for (const r of righe) {
    const g = Math.floor((inizioGiorno(r.inizio.toDate()) - lunedi) / 86400000);
    if (g >= 0 && g < 7) minutiGiorno[g] += r.durata_min || 0;
  }
  const massimo = Math.max(480, ...minutiGiorno); // la scala parte da 8 ore
  const oggi = inizioGiorno(new Date()).getTime();
  const nomi = ["lun", "mar", "mer", "gio", "ven", "sab", "dom"];
  const box = $("barre-settimana");
  box.innerHTML = "";
  minutiGiorno.forEach((m, i) => {
    const giorno = new Date(lunedi.getTime() + i * 86400000);
    const el = document.createElement("div");
    el.className = "giorno" + (inizioGiorno(giorno).getTime() === oggi ? " oggi" : "");
    const col = document.createElement("div");
    col.className = "colonnina";
    const barra = document.createElement("i");
    barra.style.height = `${Math.round((m / massimo) * 100)}%`;
    col.append(barra);
    const nome = document.createElement("span");
    nome.textContent = nomi[i];
    const val = document.createElement("span");
    val.className = "val";
    val.textContent = m ? durataTesto(m) : "";
    el.append(col, nome, val);
    box.append(el);
  });
}

function inizioGiorno(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

// --- ore agenti (sola lettura) ---------------------------------------------------
let righeAgentiSettimana = [];
let aperteTutte = [];          // sessioni senza fine, di tutti
const agentiAperti = new Set(); // agenti con il dettaglio aperto

function disegnaAgenti() {
  const perAgente = new Map();
  for (const r of righeAgentiSettimana) {
    if (!perAgente.has(r.agente)) perAgente.set(r.agente, { minuti: 0, dettaglio: new Map() });
    const a = perAgente.get(r.agente);
    const min = r.fine ? (r.durata_min || 0) : Math.round((Date.now() - r.inizio.toMillis()) / 60000);
    a.minuti += min;
    const chiave = `${r.ticket} · ${r.fase}`;
    a.dettaglio.set(chiave, (a.dettaglio.get(chiave) || 0) + min);
  }
  const aperte = new Map();
  for (const r of aperteTutte.filter((x) => x.agente !== AGENTE)) {
    aperte.set(r.agente, [...(aperte.get(r.agente) || []), r.ticket]);
    if (!perAgente.has(r.agente)) perAgente.set(r.agente, { minuti: 0, dettaglio: new Map() });
  }
  const tb = $("righe-agenti");
  tb.innerHTML = "";
  const elenco = [...perAgente.entries()].sort((a, b) => b[1].minuti - a[1].minuti);
  mostra("agenti-vuoto", elenco.length === 0);
  tb.closest("table").hidden = elenco.length === 0;
  const massimo = Math.max(1, ...elenco.map(([, a]) => a.minuti));
  for (const [nome, a] of elenco) {
    const tr = document.createElement("tr");
    tr.className = "agente" + (agentiAperti.has(nome) ? " aperto" : "");
    tr.tabIndex = 0;
    tr.setAttribute("aria-expanded", agentiAperti.has(nome));
    const cNome = document.createElement("td");
    cNome.textContent = nome;
    cNome.dataset.etichetta = "Agente";
    const cOre = document.createElement("td");
    cOre.textContent = durataTesto(a.minuti);
    cOre.dataset.etichetta = "Ore";
    const cBarra = document.createElement("td");
    cBarra.className = "cella-barra";
    const barra = document.createElement("div");
    barra.className = "barra-agente";
    barra.style.width = `${Math.round((a.minuti / massimo) * 100)}%`;
    cBarra.append(barra);
    const cAperte = document.createElement("td");
    const ap = aperte.get(nome) || [];
    cAperte.textContent = ap.length ? ap.join(", ") : "–";
    cAperte.dataset.etichetta = "In corso";
    tr.append(cNome, cOre, cBarra, cAperte);
    const apriChiudi = () => {
      if (agentiAperti.has(nome)) agentiAperti.delete(nome); else agentiAperti.add(nome);
      disegnaAgenti();
    };
    tr.onclick = apriChiudi;
    tr.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); apriChiudi(); } };
    tb.append(tr);
    if (agentiAperti.has(nome)) {
      for (const [chiave, min] of [...a.dettaglio.entries()].sort((x, y) => y[1] - x[1])) {
        const d = document.createElement("tr");
        d.className = "dettaglio";
        const c1 = document.createElement("td");
        c1.colSpan = 2;
        c1.textContent = chiave;
        const c2 = document.createElement("td");
        c2.colSpan = 2;
        c2.textContent = durataTesto(min);
        d.append(c1, c2);
        tb.append(d);
      }
    }
  }
}

// --- la giornata di oggi (striscia nel riquadro Adesso) ------------------------------
const ORA_DA = 8, ORA_A = 20;
let righeOggi = [];

function ascoltaGiornata() {
  const oggi = inizioGiorno(new Date());
  stopAscolti.push(onSnapshot(query(collection(db, "attivita"), where("inizio", ">=", Timestamp.fromDate(oggi))),
    (snap) => { righeOggi = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => r.inizio); disegnaGiornata(); },
    (e) => console.error("giornata", e)));
  stopAscolti.push(onSnapshot(query(collection(db, "attivita"), where("fine", "==", null)),
    (snap) => { aperteTutte = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => r.inizio); disegnaAgenti(); },
    (e) => console.error("aperte", e)));
  const t = setInterval(() => { disegnaGiornata(); }, 60000);
  stopAscolti.push(() => clearInterval(t));
}

function disegnaGiornata() {
  const box = $("barra-giorno");
  box.innerHTML = "";
  const oggi = inizioGiorno(new Date());
  const da = new Date(oggi); da.setHours(ORA_DA);
  const a = new Date(oggi); a.setHours(ORA_A);
  const span = a - da;
  let mieMin = 0, agentiMin = 0;
  for (const r of righeOggi) {
    const inizio = r.inizio.toDate();
    const fine = r.fine ? r.fine.toDate() : new Date();
    const min = Math.max(0, Math.round((fine - inizio) / 60000));
    if (r.agente === AGENTE) mieMin += min; else agentiMin += min;
    const x1 = Math.max(0, (inizio - da) / span), x2 = Math.min(1, (fine - da) / span);
    if (x2 <= 0 || x1 >= 1) continue;
    const el = document.createElement("span");
    el.className = !r.fine ? "in-corso" : r.agente === AGENTE ? "di-ale" : "di-agente";
    el.style.left = `${x1 * 100}%`;
    el.style.width = `${Math.max(0, x2 - x1) * 100}%`;
    el.title = `${r.ticket} · ${r.agente} · ${fmtOra.format(inizio)}–${r.fine ? fmtOra.format(fine) : "in corso"}`;
    box.append(el);
  }
  const leg = $("legenda-giorno");
  leg.innerHTML = "";
  const voce = (classe, colore, testo) => {
    const i = document.createElement("i");
    i.style.background = colore;
    leg.append(i, testo);
  };
  voce("di-ale", "var(--ale-chiaro)", `tu ${durataTesto(mieMin)}`);
  voce("di-agente", "var(--agenti)", `agenti ${durataTesto(agentiMin)}`);
  voce("in-corso", "var(--corre-chiaro)", "in corso");
}
