// Test delle regole Firestore sull'emulatore.
// Avvio: npx firebase emulators:exec --only firestore --project demo-registro "node --test regole.test.mjs"
import { test, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import {
  initializeTestEnvironment, assertSucceeds, assertFails,
} from "@firebase/rules-unit-testing";
import {
  doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc, collection, query, where, getDocs, Timestamp,
} from "firebase/firestore";

let env;
const ALE = "uid-ale";
const ESTRANEO = "uid-estraneo";

const riga = (extra = {}) => ({
  progetto: "PROVA", ticket: "PROVA-2", fase: "UAT", agente: "Ale", descrizione: "test",
  inizio: Timestamp.fromDate(new Date("2026-12-21T09:00:00Z")),
  fine: null, durata_min: null, esito: null, jira_worklog_id: null, origine: "timer",
  ...extra,
});
const chiusa = (extra = {}) => riga({
  fine: Timestamp.fromDate(new Date("2026-12-21T09:45:00Z")), durata_min: 45, esito: "completato", ...extra,
});

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-registro",
    firestore: { rules: readFileSync("../firestore.rules", "utf8"), host: "127.0.0.1", port: 8080 },
  });
});
after(async () => env && env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (c) => {
    const db = c.firestore();
    await setDoc(doc(db, "utenti_ammessi", ALE), { nome: "Ale" });
    await setDoc(doc(db, "attivita", "agente1"), chiusa({ agente: "Sviluppatore", origine: "script" }));
    await setDoc(doc(db, "attivita", "sincronizzata"), chiusa({ jira_worklog_id: "10057" }));
    await setDoc(doc(db, "attivita", "mia"), chiusa());
    await setDoc(doc(db, "ticket", "PROVA-2"), { titolo: "UAT", stato: "In UAT", assegnato_ad_ale: true });
  });
});

const ale = () => env.authenticatedContext(ALE).firestore();
const estraneo = () => env.authenticatedContext(ESTRANEO).firestore();
const anonimo = () => env.unauthenticatedContext().firestore();

test("chi non è autenticato non legge niente", async () => {
  await assertFails(getDoc(doc(anonimo(), "attivita", "mia")));
  await assertFails(getDoc(doc(anonimo(), "ticket", "PROVA-2")));
});

test("un account Google non ammesso non legge e non scrive", async () => {
  await assertFails(getDoc(doc(estraneo(), "attivita", "mia")));
  await assertFails(addDoc(collection(estraneo(), "attivita"), riga()));
  await assertFails(getDocs(collection(estraneo(), "ticket")));
});

test("ognuno può controllare solo se è ammesso lui", async () => {
  await assertSucceeds(getDoc(doc(estraneo(), "utenti_ammessi", ESTRANEO)));
  await assertFails(getDoc(doc(estraneo(), "utenti_ammessi", ALE)));
  await assertFails(setDoc(doc(estraneo(), "utenti_ammessi", ESTRANEO), { nome: "io" }));
  await assertFails(getDocs(collection(ale(), "utenti_ammessi")));
});

test("Ale legge tutto il registro e i ticket", async () => {
  await assertSucceeds(getDoc(doc(ale(), "attivita", "agente1")));
  await assertSucceeds(getDocs(query(collection(ale(), "attivita"), where("agente", "==", "Ale"), where("fine", "==", null))));
  await assertSucceeds(getDocs(collection(ale(), "ticket")));
});

test("Ale avvia e ferma un timer", async () => {
  const ref = await assertSucceeds(addDoc(collection(ale(), "attivita"), riga()));
  await assertSucceeds(updateDoc(doc(ale(), "attivita", ref.id), {
    fine: Timestamp.fromDate(new Date("2026-12-21T09:30:00Z")), durata_min: 30, esito: "completato",
  }));
});

test("Ale non può scrivere righe a nome di un agente o con dati sbagliati", async () => {
  const c = collection(ale(), "attivita");
  await assertFails(addDoc(c, riga({ agente: "Sviluppatore" })));
  await assertFails(addDoc(c, riga({ fase: "Collaudo" })));
  await assertFails(addDoc(c, riga({ ticket: "prova 2" })));
  await assertFails(addDoc(c, riga({ jira_worklog_id: "123" })));
  await assertFails(addDoc(c, riga({ campo_extra: 1 })));
  await assertFails(addDoc(c, chiusa({ esito: "boh" })));
  await assertFails(addDoc(c, chiusa({ durata_min: 2000 })));
  await assertFails(addDoc(c, chiusa({ fine: Timestamp.fromDate(new Date("2026-12-21T08:00:00Z")) })));
  await assertFails(addDoc(c, riga({ durata_min: 10 }))); // aperta ma con durata
});

test("Ale corregge ed elimina le sue righe non sincronizzate", async () => {
  await assertSucceeds(updateDoc(doc(ale(), "attivita", "mia"), { descrizione: "corretta" }));
  await assertSucceeds(deleteDoc(doc(ale(), "attivita", "mia")));
});

test("Ale non tocca le righe già su Jira né quelle degli agenti", async () => {
  await assertFails(updateDoc(doc(ale(), "attivita", "sincronizzata"), { descrizione: "x" }));
  await assertFails(deleteDoc(doc(ale(), "attivita", "sincronizzata")));
  await assertFails(updateDoc(doc(ale(), "attivita", "agente1"), { descrizione: "x" }));
  await assertFails(deleteDoc(doc(ale(), "attivita", "agente1")));
  await assertFails(updateDoc(doc(ale(), "attivita", "agente1"), { agente: "Ale" }));
});

test("i ticket dalla pagina si leggono soltanto", async () => {
  await assertFails(setDoc(doc(ale(), "ticket", "PROVA-9"), { titolo: "x" }));
  await assertFails(updateDoc(doc(ale(), "ticket", "PROVA-2"), { stato: "Fatto" }));
});
