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
import { firebaseConfig } from "./config.js";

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
}

// --- ticket (I miei task) ------------------------------------------------
function ascoltaTicket() {
  const parziali = { assegnati: [], uat: [] };
  const aggiorna = () => {
    ticketNoti = new Map();
    [...parziali.assegnati, ...parziali.uat].forEach((t) => ticketNoti.set(t.chiave, t));
    disegnaTicket();
  };
  const gestisci = (nome) => (snap) => {
    parziali[nome] = snap.docs.map((d) => ({ chiave: d.id, ...d.data() }))
      .filter((t) => !STATI_CHIUSI.includes(t.stato));
    aggiorna();
  };
  const err = (e) => console.error("ticket", e);
  stopAscolti.push(
    onSnapshot(query(collection(db, "ticket"), where("assegnato_ad_ale", "==", true)), gestisci("assegnati"), err),
    onSnapshot(query(collection(db, "ticket"), where("stato", "==", "In UAT")), gestisci("uat"), err),
  );
}

function disegnaTicket() {
  const ul = $("elenco-task");
  const dl = $("elenco-ticket");
  ul.innerHTML = "";
  dl.innerHTML = "";
  const elenco = [...ticketNoti.values()].sort((a, b) =>
    (a.stato === "In UAT" ? 0 : 1) - (b.stato === "In UAT" ? 0 : 1) || a.chiave.localeCompare(b.chiave, "it", { numeric: true }));
  mostra("task-vuoto", elenco.length === 0);
  for (const t of elenco) {
    dl.append(new Option(`${t.chiave} ${t.titolo || ""}`.trim(), t.chiave));
    const li = document.createElement("li");
    const testo = document.createElement("div");
    const titolo = document.createElement("div");
    const chiave = document.createElement("strong");
    chiave.textContent = t.chiave;
    titolo.append(chiave, ` ${t.titolo || ""}`);
    const meta = document.createElement("div");
    meta.className = "tenue piccolo";
    meta.textContent = [t.stato, t.fase].filter(Boolean).join(" · ");
    testo.append(titolo, meta);
    const b = document.createElement("button");
    b.className = "secondario piccolo";
    b.textContent = "Avvia";
    b.disabled = !!sessioneAttiva;
    b.onclick = () => avviaTimer(t.chiave, FASI.includes(t.fase) ? t.fase : "UAT", t.titolo || "");
    li.append(testo, b);
    ul.append(li);
  }
}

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
    const ticket = normalizzaTicket(ticketGrezzo);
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
}

$("annulla-modifica").onclick = resetManuale;

$("form-manuale").onsubmit = async (ev) => {
  ev.preventDefault();
  errore("errore-manuale", null);
  try {
    const ticket = normalizzaTicket($("man-ticket").value);
    const inizio = new Date(`${$("man-data").value}T${$("man-ora").value}`);
    if (isNaN(inizio)) throw new Error("Data o ora non valide.");
    const durata = parseInt($("man-durata").value, 10);
    if (!(durata > 0 && durata <= 1440)) throw new Error("La durata va da 1 a 1440 minuti.");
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
  $("man-durata").value = Math.max(1, r.durata_min || 1);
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
    const righe = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .filter((r) => r.agente === AGENTE && r.fine)
      .sort((x, y) => x.inizio.toMillis() - y.inizio.toMillis());
    disegnaOre(righe);
  }, (e) => console.error("ore", e));
  stopAscolti.push(() => { if (stopSettimana) stopSettimana(); stopSettimana = null; });
}

function disegnaOre(righe) {
  const tb = $("righe-ore");
  tb.innerHTML = "";
  mostra("ore-vuoto", righe.length === 0);
  document.querySelector("table.ore").hidden = righe.length === 0;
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
