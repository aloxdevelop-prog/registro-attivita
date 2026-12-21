# Regole per gli agenti - registro-attivita

- Leggi README.md (struttura dati, comandi) prima di modificare qualcosa.
- Branch: main = produzione (GitHub Pages serve main /docs), develop = integrazione. Lavoro su feature/<TICKET>-<descrizione> da develop; merge in develop solo con UAT positivo e ok esplicito di Ale.
- Segreti mai nel repository né in chat: la chiave di servizio è FIREBASE_SERVICE_ACCOUNT (ambiente Claude) o il file in C:\LocalCommonDev\ale-pm-registro (PC di Ale).
- Nessuna email o dato personale nel codice: il repository è pubblico.
- Se cambi firestore.rules o la pagina: rilancia i test in test/ (README, sezione Test) prima della pull request. Le regole nuove le pubblica Ale nella console (scheda Regole) dopo l'ok.
- Lo schema di attivita e ticket è condiviso con sincronizza_jira.py e report.py: se lo cambi, aggiorna README.
- Con Ale: italiano semplice, solo risultati da guardare o decisioni, niente passaggi intermedi.
- Quando cambi docs/: aggiorna il numero di versione (in index.html per style.css, app.js e piè di pagina, e in app.js per config.js), altrimenti il browser di Ale tiene i file vecchi in cache fino a 10 minuti.
