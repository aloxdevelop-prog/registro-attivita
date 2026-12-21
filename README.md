# Registro attività ("Clockwork fatto in casa")

Registro delle sessioni di lavoro di agenti Claude e di Ale, su Cloud Firestore gratuito
(progetto Firebase `ale-pm-registro`). È la fonte della reportistica; Jira riceve le sessioni
come worklog tramite `sincronizza_jira.py`.

| Cartella / file | Cosa c'è |
|---|---|
| `docs/` | Mini UI web per Ale (GitHub Pages pubblica questa cartella) |
| `scripts/registro.py` | Comandi per gli agenti: `start`, `stop`, `aggiungi`, `aperte`, `mostra`, `ammetti` |
| `scripts/sincronizza_jira.py` | `ticket`: copia i ticket Jira nel registro (lista e controllo codici nella pagina); `imposta-ale` |
| `scripts/firestore_rest.py` | Accesso a Firestore via REST con la chiave di servizio |
| `firestore.rules` | Regole di sicurezza (da pubblicare nella console Firebase) |
| `test/` | Test delle regole e della pagina sull'emulatore Firebase |
| `GUIDA_SETUP.md` | Configurazione passo passo per Ale |

## Uso per gli agenti

```bash
pip install -r scripts/requirements.txt
ID=$(python scripts/registro.py start --ticket PROVA-1 --fase Sviluppo --agente Sviluppatore --descrizione "Scheletro pagina")
# ... lavoro ...
python scripts/registro.py stop "$ID" --esito completato      # oppure interrotto / "in attesa di Ale"
python scripts/registro.py aperte                              # sessioni rimaste aperte
python scripts/registro.py aggiungi --ticket VOL-3 --fase Analisi --agente Analista \
       --durata "1,5 h" --descrizione "registrata a posteriori"     # oggi: finisce adesso
python scripts/registro.py aggiungi --ticket VOL-3 --fase Analisi --agente Analista \
       --durata "45 min" --giorno 2026-12-18                         # giorno passato: dalle 09:00
```

Variabili d'ambiente:
- `FIREBASE_SERVICE_ACCOUNT`: contenuto JSON della chiave di servizio, su una riga (ambiente Claude).
- `FIREBASE_SERVICE_ACCOUNT_FILE`: in alternativa, percorso del file `.json` o della cartella che lo contiene. Sul PC di Ale la chiave sta in `C:\LocalCommonDev\ale-pm-registro\` (fuori dai repository).
- `FIRESTORE_EMULATOR_HOST` + `FIREBASE_PROJECT_ID`: solo per i test sull'emulatore.

Durata senza orari (pagina "Registra durata" e `aggiungi --durata`): se il giorno è oggi la sessione
finisce adesso (inizio = adesso - durata), se è un giorno passato inizia alle 09:00. Jira vuole comunque un inizio.

Valori ammessi: fasi `Brainstorming, Analisi, Business design, Sviluppo, Test, UAT, Produzione`;
esiti `completato, interrotto, in attesa di Ale`. Orari nel fuso Europe/Rome.
Agenti: `Analista`, `Sviluppatore`, `Tester`, `Orchestratore`; la pagina web scrive sempre `Ale`.

## Struttura dati

**`attivita/{id automatico}`** – una sessione di lavoro

| Campo | Tipo | Note |
|---|---|---|
| progetto | stringa | chiave progetto Jira (`PROVA`, `VOL`) |
| ticket | stringa | `PROVA-1` |
| fase | stringa | una delle 7 fasi |
| agente | stringa | ruolo dell'agente oppure `Ale` |
| descrizione | stringa | una riga |
| inizio | timestamp | |
| fine | timestamp o null | null = sessione in corso |
| durata_min | intero o null | calcolata alla chiusura |
| esito | stringa o null | |
| jira_worklog_id | stringa o null | null = non ancora sincronizzata |
| origine | stringa | `script`, `manuale`, `timer`, `durata` (solo quantità, inizio calcolato) |
| creato_il, aggiornato_il | timestamp | |

**`ticket/{CHIAVE}`** – copia minima dei ticket Jira per la pagina (la scrive solo `sincronizza_jira.py`)

| Campo | Tipo | Note |
|---|---|---|
| titolo | stringa | summary Jira |
| stato | stringa | `Da fare`, `In corso`, `Attesa OK`, `In UAT`, `Fatto`, `Eliminato` |
| fase | stringa | campo Fase |
| tipo | stringa | Epic, Story, Task, Bug, Change Request |
| progetto | stringa | |
| assegnato_ad_ale | booleano | true se l'assegnatario è Ale |
| aggiornato_il | timestamp | |

La pagina usa tutta la raccolta per l'elenco selezionabile e rifiuta un codice che non c'è (o è Eliminato).
"I miei task" mostra i ticket con `assegnato_ad_ale = true` oppure `stato = "In UAT"`, esclusi Fatto ed Eliminato.

**`config/jira`** – `account_id_ale` (chi è Ale su Jira), salvato con `sincronizza_jira.py imposta-ale --da-ticket PROVA-2`.
Chiusa alla pagina.

Aggiornare i ticket: lo fa da sola l'automazione GitHub `.github/workflows/aggiorna-ticket.yml` (ogni 2 ore dalle 7 alle 21, o a mano da Actions > Run workflow; segreti `JIRA_EMAIL_LETTURA`, `JIRA_TOKEN_LETTURA`, `FIREBASE_SERVICE_ACCOUNT`). A mano: `python scripts/sincronizza_jira.py ticket` (credenziali `JIRA_EMAIL_<RUOLO>`/`JIRA_TOKEN_<RUOLO>`,
ruolo da `JIRA_RUOLO`, predefinito SVILUPPO). Gli agenti lo lanciano a fine attività.

**`utenti_ammessi/{uid}`** – account Google ammessi alla pagina (`nome`, `ammesso_il`).
Si aggiunge con `registro.py ammetti <uid>`.

## Sicurezza
- Dalla pagina si entra solo con un account il cui UID è in `utenti_ammessi`; nel codice non ci sono email.
- Dalla pagina si scrivono solo righe con `agente = "Ale"`, e si correggono/cancellano solo se non ancora su Jira.
- La chiave di servizio (agenti) scavalca le regole: va solo nei segreti dell'ambiente Claude o in un file fuori dal repository.

## Test (emulatore)
Richiede Node 20+ e Java 21 (firebase-tools 14).
```bash
cd test && npm install
npx firebase emulators:exec --config ../firebase.json --only firestore --project demo-registro "node --test regole.test.mjs"
npx firebase emulators:exec --config ../firebase.json --only firestore,auth --project demo-registro "node prova_pagina.mjs"
```
`prova_pagina.mjs` usa Chrome (`CHROME_PATH`) e i file CDN del pacchetto npm `firebase` 13.5.1 (`SDK_DIR`).
