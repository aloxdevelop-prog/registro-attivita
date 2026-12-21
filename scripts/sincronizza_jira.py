"""sincronizza_jira.py - collega il registro attività (Firestore) con Jira.

Comandi:
  python sincronizza_jira.py ticket
      Copia da Jira nella raccolta "ticket" tutti i ticket dei progetti Jira (chiave, titolo,
      stato, fase, tipo, assegnato ad Ale). Serve alla pagina web per l'elenco dei ticket
      e per rifiutare i codici che non esistono. Da lanciare a fine attività.

  python sincronizza_jira.py imposta-ale --da-ticket PROVA-2
      Da fare una volta: salva quale account Jira è Ale, prendendolo dall'assegnatario
      di un ticket assegnato a lui (niente email nel codice).

  (Il passaggio delle sessioni chiuse a worklog Jira arriverà come comando "worklog".)

Credenziali Jira dall'ambiente: JIRA_EMAIL_<RUOLO> e JIRA_TOKEN_<RUOLO>, con RUOLO scelto da
JIRA_RUOLO (predefinito SVILUPPO). Firestore: come registro.py.
"""

from __future__ import annotations

import argparse
import os
from datetime import datetime, timezone

import requests

from firestore_rest import Firestore, FirestoreError

CLOUD_ID = "709686a8-4811-41a2-9e35-233a92f0aad3"  # sito aloxdevelop.atlassian.net
GATEWAY = f"https://api.atlassian.com/ex/jira/{CLOUD_ID}/rest/api/3"  # token con ambiti
SITO = "https://aloxdevelop.atlassian.net/rest/api/3"                   # token classico


class Jira:
    def __init__(self) -> None:
        ruolo = os.environ.get("JIRA_RUOLO", "SVILUPPO").upper()
        email = os.environ.get(f"JIRA_EMAIL_{ruolo}")
        token = os.environ.get(f"JIRA_TOKEN_{ruolo}")
        if not email or not token:
            raise SystemExit(f"Mancano JIRA_EMAIL_{ruolo} / JIRA_TOKEN_{ruolo} nell'ambiente.")
        self.s = requests.Session()
        self.s.auth = (email, token)
        self.s.headers["Accept"] = "application/json"
        self.base = self._scegli_indirizzo()

    def _scegli_indirizzo(self) -> str:
        """I token con ambiti funzionano solo dal gateway, quelli classici solo dal sito: prova entrambi."""
        # Gateway: risponde solo con credenziali valide. Sito: risponde anche da anonimo, quindi si
        # controlla /myself (un token classico lo legge sempre).
        for base, prova in ((GATEWAY, "/project/search"), (SITO, "/myself")):
            try:
                r = self.s.get(f"{base}{prova}", params={"maxResults": 1}, timeout=30)
            except requests.RequestException:
                continue
            if r.ok:
                print(f"Jira raggiunto da: {'gateway (token con ambiti)' if base == GATEWAY else 'sito (token classico)'}")
                chi = self.s.get(f"{base}/myself", timeout=30)
                print(f"Account: {chi.json().get('displayName', '?') if chi.ok else f'non leggibile ({chi.status_code})'}")
                return base
        raise SystemExit("Jira rifiuta email e token (401) sia dal gateway sia dal sito: "
                         "controlla che l'email sia quella dell'account che ha creato il token.")

    def get(self, percorso: str, **params) -> dict | list:
        r = self.s.get(f"{self.base}{percorso}", params=params, timeout=30)
        if r.status_code >= 400:
            raise SystemExit(f"Jira ha risposto {r.status_code} su {percorso}: {r.text[:300]}")
        return r.json()

    def id_campo(self, nome: str, jql: str) -> str | None:
        """Id del campo dal suo nome, letto dai risultati di una ricerca (basta il permesso di lettura ticket)."""
        d = self.get("/search/jql", jql=jql, fields="*all", expand="names", maxResults=1)
        return next((i for i, n in (d.get("names") or {}).items() if n == nome), None)

    def progetti(self) -> list[str]:
        chiavi, inizio = [], 0
        while True:
            d = self.get("/project/search", startAt=inizio, maxResults=50)
            chiavi += [p["key"] for p in d["values"]]
            if d.get("isLast", True):
                return chiavi
            inizio += 50

    def cerca(self, jql: str, campi: list[str]):
        token = None
        while True:
            params = {"jql": jql, "fields": ",".join(campi), "maxResults": 100}
            if token:
                params["nextPageToken"] = token
            d = self.get("/search/jql", **params)
            yield from d.get("issues", [])
            token = d.get("nextPageToken")
            if not token:
                return


def cmd_imposta_ale(db: Firestore, jira: Jira, a) -> None:
    issue = jira.get(f"/issue/{a.da_ticket}", fields="assignee")
    assegnatario = issue["fields"].get("assignee")
    if not assegnatario:
        raise SystemExit(f"{a.da_ticket} non è assegnato a nessuno.")
    db.scrivi("config", "jira", {"account_id_ale": assegnatario["accountId"],
                                 "nome_ale": assegnatario.get("displayName", ""),
                                 "aggiornato_il": datetime.now(timezone.utc).replace(microsecond=0)})
    print(f"Account Jira di Ale salvato ({assegnatario.get('displayName', '')}).")


def cmd_ticket(db: Firestore, jira: Jira, a) -> None:
    config = db.leggi("config", "jira") or {}
    id_ale = config.get("account_id_ale")
    if not id_ale:
        print("Attenzione: account Jira di Ale non impostato (comando imposta-ale): nessun ticket risulterà suo.")
    progetti = a.progetti.split(",") if a.progetti else jira.progetti()
    # Se il token non può elencare i progetti, si cercano tutti i ticket visibili.
    jql = (f"project in ({', '.join(progetti)}) ORDER BY key" if progetti
           else "created >= -36500d ORDER BY key")
    campo_fase = jira.id_campo("Fase", jql)
    campi = ["summary", "status", "assignee", "issuetype"] + ([campo_fase] if campo_fase else [])
    ora = datetime.now(timezone.utc).replace(microsecond=0)
    n = 0
    for issue in jira.cerca(jql, campi):
        f = issue["fields"]
        fase = (f.get(campo_fase) or {}).get("value") if campo_fase else None
        assegnatario = f.get("assignee") or {}
        db.scrivi("ticket", issue["key"], {
            "titolo": f.get("summary") or "",
            "stato": (f.get("status") or {}).get("name", ""),
            "fase": fase,
            "tipo": (f.get("issuetype") or {}).get("name", ""),
            "progetto": issue["key"].split("-")[0],
            "assegnato_ad_ale": bool(id_ale) and assegnatario.get("accountId") == id_ale,
            "aggiornato_il": ora,
        })
        n += 1
    if n == 0:
        raise SystemExit("Jira non ha restituito nessun ticket: il token non vede i progetti "
                         "(ambiti del token o permessi dell'account). Il registro non è stato toccato.")
    print(f"Ticket copiati da Jira: {n} (progetti {', '.join(progetti) or 'tutti quelli visibili'}).")


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(description="Sincronizzazione registro attività <-> Jira")
    sub = p.add_subparsers(dest="comando", required=True)
    s = sub.add_parser("ticket", help="copia i ticket da Jira nel registro")
    s.add_argument("--progetti", help="es. PROVA,VOL (predefinito: tutti i progetti Jira)")
    s.set_defaults(fn=cmd_ticket)
    s = sub.add_parser("imposta-ale", help="salva quale account Jira è Ale")
    s.add_argument("--da-ticket", required=True, help="un ticket assegnato ad Ale, es. PROVA-2")
    s.set_defaults(fn=cmd_imposta_ale)
    a = p.parse_args(argv)
    try:
        a.fn(Firestore(), Jira(), a)
    except FirestoreError as e:
        raise SystemExit(f"Errore Firestore: {e}")


if __name__ == "__main__":
    main()
