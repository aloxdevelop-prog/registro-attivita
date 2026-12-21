# Guida di configurazione del registro attività

Per Ale. Tempo stimato: 20-30 minuti. Tutto gratis, nessuna carta di credito.
Le parti tecniche (codice, test, collegamenti) le fanno gli agenti: qui ci sono solo i passi che richiedono il tuo account.

Regola: **nessun segreto in chat**. La chiave di servizio va solo nelle impostazioni dell'ambiente Claude o in un file sul tuo PC.
I valori di "configurazione web" del passo 5 invece non sono segreti: puoi incollarli in chat.

---

## 1. Crea il progetto Firebase

1. Apri <https://console.firebase.google.com> con il tuo account Google personale.
2. **Crea un progetto** (o "Aggiungi progetto").
3. Nome: `ale-pm-registro`. Se Firebase dice che il nome è preso, accetta l'id che propone (es. `ale-pm-registro-1a2b3`) e scrivimi l'id esatto.
4. Google Analytics: **disattivalo** (non serve).
5. **Crea progetto**. Il piano resta **Spark** (gratuito): se la console propone di passare a Blaze, rifiuta.

## 2. Crea il database Firestore

1. Menu a sinistra: **Build (Crea) > Firestore Database > Crea database**.
2. Se chiede l'edizione, scegli **Standard** (è quella con la quota gratuita).
3. Località: **eur3 (Europa)** oppure **europe-west8 (Milano)**. Attenzione: non si può cambiare dopo.
4. Modalità: **produzione** (tutto chiuso, le regole le mettiamo al passo 3).
5. Conferma e aspetta che il database sia pronto.

## 3. Pubblica le regole di sicurezza

1. Sempre in Firestore Database, scheda **Regole**.
2. Cancella tutto il testo e incolla il contenuto del file `firestore.rules` del repository.
3. **Pubblica**.

Cosa fanno: alla pagina web entra solo un account autorizzato (tu), puoi modificare solo le tue righe e solo finché non sono su Jira. Gli agenti scrivono con la chiave di servizio.

## 4. Attiva il login con Google

1. Menu: **Build > Authentication > Inizia**.
2. Scheda **Metodo di accesso** (Sign-in method) > **Google** > **Attiva**.
3. Email di assistenza: il tuo indirizzo. **Salva**.
4. Scheda **Impostazioni > Domini autorizzati > Aggiungi dominio**: `aloxdevelop-prog.github.io` (è l'indirizzo dove starà la pagina).

## 5. Registra la pagina web e copia la configurazione

1. In alto a sinistra la rotella **> Impostazioni progetto > Generali**.
2. In fondo, "Le tue app": clicca l'icona **Web `</>`**.
3. Nome: `registro-ui`. **Non** spuntare Firebase Hosting. **Registra app**.
4. Compare un blocco `const firebaseConfig = { apiKey: ..., authDomain: ..., projectId: ..., ... }`.
   Copialo e incollalo in chat: lo metto io nel file `docs/config.js`. Non è un segreto.

## 6. Crea la chiave di servizio per gli agenti

1. **Impostazioni progetto > Account di servizio** (Service accounts).
2. **Genera nuova chiave privata > Genera chiave**. Si scarica un file `.json`.
3. Spostalo nella cartella dei segreti comuni, **fuori** da qualsiasi repository:
   `C:\LocalCommonDev\ale-pm-registro\`. Non caricarlo su GitHub e non incollarlo in chat.

## 7. Metti la chiave nell'ambiente Claude

La chiave va messa su una riga sola. Su Windows:

1. Apri **PowerShell**.
2. Incolla questo comando e premi Invio (prende l'unico file .json della cartella):
   ```powershell
   Get-ChildItem "C:\LocalCommonDev\ale-pm-registro\*.json" | Select-Object -First 1 | Get-Content -Raw | ConvertFrom-Json | ConvertTo-Json -Compress -Depth 5 | Set-Clipboard
   ```
   Ora la chiave, su una riga, è negli appunti.
3. Apri le impostazioni del progetto Claude: **Project settings > Cloud environment > rotella accanto all'ambiente "Default"**.
4. Tra le **variabili d'ambiente** aggiungi:
   `FIREBASE_SERVICE_ACCOUNT=` e subito dopo incolla (Ctrl+V). Salva.
5. Scrivimi in chat "chiave Firebase inserita": dalla sessione successiva gli agenti la vedono e faccio la prova.

Sul tuo PC, per lanciare gli script da VS Code, basta invece impostare il percorso del file:
```powershell
$env:FIREBASE_SERVICE_ACCOUNT_FILE = "C:\LocalCommonDev\ale-pm-registro"
```

## 8. Copia il repository sul tuo PC

1. Apri **GitHub Desktop > File > Clone repository**.
2. Scheda **GitHub.com**, scegli `aloxdevelop-prog/registro-attivita`.
3. **Local path**: `C:\LocalCommonDev\registro-attivita`. **Clone**.
4. Il codice sta lì, la chiave resta separata in `C:\LocalCommonDev\ale-pm-registro`. Non mettere mai la chiave dentro la cartella del repository.
5. Solo se vuoi lanciare gli script dal PC: in VS Code apri un terminale nella cartella e lancia
   `pip install -r scripts\requirements.txt`.

## 9. Pubblica la pagina su GitHub Pages

GitHub Pages gratuito funziona solo con repository **pubblici**. Nel codice non ci sono segreti né la tua email: i dati restano protetti dalle regole del passo 3.

1. Su GitHub apri il repository `registro-attivita` > **Settings > General**, in fondo **Change visibility > Public**.
2. **Settings > Pages**: Source = **Deploy from a branch**, Branch = **main**, cartella **/docs**. **Save**.
3. Dopo un paio di minuti la pagina è su `https://aloxdevelop-prog.github.io/registro-attivita/`.

## 10. Primo accesso alla pagina

1. Apri la pagina e clicca **Accedi con Google**.
2. Compare "Account non ancora autorizzato" con un codice (UID). Clicca **Copia** e incollalo in chat (non è un segreto).
3. Lo autorizzo con `registro.py ammetti`. Poi clicchi **Ho fatto, riprova** ed entri.

## Cosa trovi nella pagina

- **Timer**: scegli il ticket (o scrivi la chiave, es. `PROVA-2`), la fase e cosa fai, poi **Avvia**. A fine lavoro scegli l'esito e **Ferma**. Il timer resta attivo anche se chiudi la pagina o cambi dispositivo.
- **I miei task**: i ticket assegnati a te o in UAT, con il pulsante Avvia. Si riempie quando è attiva la sincronizzazione con Jira.
- **Inserimento a mano**: per il tempo registrato a posteriori (data, ora di inizio, durata, nota).
- **Le mie ore**: le tue sessioni della settimana con totale e totale per ticket. Puoi correggere o eliminare una riga finché non è stata portata su Jira (etichetta verde "su Jira").
