"""registro.py - registro attività ("Clockwork fatto in casa") per agenti e PC di Ale.

Una riga (documento Firestore nella raccolta "attivita") per ogni sessione di lavoro.

Comandi principali (gli agenti usano solo start e stop):

  python registro.py start --ticket PROVA-1 --fase Sviluppo --agente Sviluppatore --descrizione "Scheletro pagina"
      -> stampa l'id della sessione (una riga sola), da tenere per lo stop

  python registro.py stop <id> --esito completato
      -> scrive fine e durata. Esiti: completato | interrotto | "in attesa di Ale"

Altri comandi:
  aggiungi   registra a posteriori una sessione già finita (--inizio e --durata oppure --fine)
  aperte     elenca le sessioni senza fine (tutte, o di un --agente)
  mostra     mostra una sessione
  ammetti    autorizza un account Google alla pagina web (UID copiato dalla pagina)

Date e ore si scrivono nel fuso di Ale (Europe/Rome), es. "2026-12-18 09:30".
"""

from __future__ import annotations

import argparse
import re
import sys
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from firestore_rest import Firestore, FirestoreError

FUSO = ZoneInfo("Europe/Rome")
FASI = ["Brainstorming", "Analisi", "Business design", "Sviluppo", "Test", "UAT", "Produzione"]
ESITI = ["completato", "interrotto", "in attesa di Ale"]
RACCOLTA = "attivita"
TICKET_RE = re.compile(r"^[A-Z][A-Z0-9]*-[0-9]+$")


# --- utilità --------------------------------------------------------------
def adesso() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def leggi_data(testo: str) -> datetime:
    """'2026-12-18 09:30' (ora di Roma) oppure ISO con offset -> datetime con fuso."""
    testo = testo.strip().replace("T", " ")
    for formato in ("%Y-%m-%d %H:%M", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(testo, formato).replace(tzinfo=FUSO)
        except ValueError:
            pass
    try:
        d = datetime.fromisoformat(testo)
    except ValueError:
        raise SystemExit(f"Data non valida: {testo!r}. Usa il formato 2026-12-18 09:30")
    return d if d.tzinfo else d.replace(tzinfo=FUSO)


def mostra_data(d: datetime | None) -> str:
    return d.astimezone(FUSO).strftime("%Y-%m-%d %H:%M %z") if d else "-"


def minuti(inizio: datetime, fine: datetime) -> int:
    return max(0, round((fine - inizio).total_seconds() / 60))


def controlla_ticket(ticket: str) -> str:
    ticket = ticket.strip().upper()
    if not TICKET_RE.match(ticket):
        raise SystemExit(f"Ticket non valido: {ticket!r}. Esempio corretto: PROVA-1")
    return ticket


def controlla_fase(fase: str) -> str:
    for f in FASI:
        if f.lower() == fase.strip().lower():
            return f
    raise SystemExit(f"Fase non valida: {fase!r}. Valori ammessi: {', '.join(FASI)}")


def controlla_esito(esito: str) -> str:
    for e in ESITI:
        if e.lower() == esito.strip().lower():
            return e
    raise SystemExit(f"Esito non valido: {esito!r}. Valori ammessi: {', '.join(ESITI)}")


def nuova_riga(ticket: str, fase: str, agente: str, descrizione: str, inizio: datetime,
               progetto: str | None, origine: str) -> dict:
    ora = adesso()
    return {
        "progetto": (progetto or ticket.split("-")[0]).upper(),
        "ticket": ticket,
        "fase": fase,
        "agente": agente.strip(),
        "descrizione": descrizione.strip(),
        "inizio": inizio,
        "fine": None,
        "durata_min": None,
        "esito": None,
        "jira_worklog_id": None,
        "origine": origine,
        "creato_il": ora,
        "aggiornato_il": ora,
    }


# --- comandi --------------------------------------------------------------
def cmd_start(db: Firestore, a) -> None:
    inizio = leggi_data(a.inizio) if a.inizio else adesso()
    riga = nuova_riga(controlla_ticket(a.ticket), controlla_fase(a.fase), a.agente, a.descrizione,
                      inizio, a.progetto, "script")
    doc_id = db.crea(RACCOLTA, riga)
    print(f"Sessione avviata su {riga['ticket']} alle {mostra_data(inizio)}", file=sys.stderr)
    print(doc_id)


def cmd_stop(db: Firestore, a) -> None:
    riga = db.leggi(RACCOLTA, a.id)
    if riga is None:
        raise SystemExit(f"Sessione {a.id} non trovata.")
    if riga.get("fine"):
        raise SystemExit(f"La sessione {a.id} è già chiusa ({mostra_data(riga['fine'])}).")
    fine = leggi_data(a.fine) if a.fine else adesso()
    if fine < riga["inizio"]:
        raise SystemExit("La fine è prima dell'inizio.")
    modifiche = {"fine": fine, "durata_min": minuti(riga["inizio"], fine),
                 "esito": controlla_esito(a.esito), "aggiornato_il": adesso()}
    if a.descrizione:
        modifiche["descrizione"] = a.descrizione.strip()
    db.aggiorna(RACCOLTA, a.id, modifiche)
    print(f"Sessione chiusa: {riga['ticket']} {modifiche['durata_min']} min, esito {modifiche['esito']}")


def cmd_aggiungi(db: Firestore, a) -> None:
    inizio = leggi_data(a.inizio)
    if bool(a.durata is not None) == bool(a.fine):
        raise SystemExit("Indica --durata (minuti) oppure --fine, uno dei due.")
    fine = leggi_data(a.fine) if a.fine else inizio + timedelta(minutes=a.durata)
    if fine < inizio:
        raise SystemExit("La fine è prima dell'inizio.")
    riga = nuova_riga(controlla_ticket(a.ticket), controlla_fase(a.fase), a.agente, a.descrizione,
                      inizio, a.progetto, "manuale")
    riga.update({"fine": fine, "durata_min": minuti(inizio, fine), "esito": controlla_esito(a.esito)})
    doc_id = db.crea(RACCOLTA, riga)
    print(f"Sessione registrata: {riga['ticket']} {mostra_data(inizio)} {riga['durata_min']} min", file=sys.stderr)
    print(doc_id)


def cmd_aperte(db: Firestore, a) -> None:
    filtri = [("fine", "==", None)]
    if a.agente:
        filtri.append(("agente", "==", a.agente))
    righe = db.cerca(RACCOLTA, filtri)
    righe.sort(key=lambda r: r[1]["inizio"])
    if not righe:
        print("Nessuna sessione aperta.")
    for doc_id, r in righe:
        ore = (adesso() - r["inizio"]).total_seconds() / 3600
        avviso = "  <- aperta da più di un giorno" if ore > 24 else ""
        print(f"{doc_id}  {r['ticket']:<10} {r['fase']:<15} {r['agente']:<15} {mostra_data(r['inizio'])}{avviso}")


def cmd_mostra(db: Firestore, a) -> None:
    r = db.leggi(RACCOLTA, a.id)
    if r is None:
        raise SystemExit(f"Sessione {a.id} non trovata.")
    for k in ["progetto", "ticket", "fase", "agente", "descrizione", "inizio", "fine", "durata_min",
              "esito", "jira_worklog_id", "origine"]:
        v = r.get(k)
        print(f"{k:<16} {mostra_data(v) if isinstance(v, datetime) else ('-' if v is None else v)}")


def cmd_ammetti(db: Firestore, a) -> None:
    db.scrivi("utenti_ammessi", a.uid.strip(), {"nome": a.nome, "ammesso_il": adesso()})
    print(f"Account {a.uid} ({a.nome}) ammesso alla pagina web.")


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(description="Registro attività su Firestore")
    sub = p.add_subparsers(dest="comando", required=True)

    s = sub.add_parser("start", help="avvia una sessione e stampa il suo id")
    s.add_argument("--ticket", required=True)
    s.add_argument("--fase", required=True)
    s.add_argument("--agente", required=True, help="es. Analista, Sviluppatore, Tester, Orchestratore")
    s.add_argument("--descrizione", default="")
    s.add_argument("--progetto", help="di solito si ricava dal ticket (PROVA-1 -> PROVA)")
    s.add_argument("--inizio", help="solo se non è adesso, es. '2026-12-18 09:30'")
    s.set_defaults(fn=cmd_start)

    s = sub.add_parser("stop", help="chiude una sessione")
    s.add_argument("id")
    s.add_argument("--esito", default="completato")
    s.add_argument("--descrizione", help="sostituisce la descrizione")
    s.add_argument("--fine", help="solo se non è adesso")
    s.set_defaults(fn=cmd_stop)

    s = sub.add_parser("aggiungi", help="registra a posteriori una sessione finita")
    s.add_argument("--ticket", required=True)
    s.add_argument("--fase", required=True)
    s.add_argument("--agente", required=True)
    s.add_argument("--descrizione", default="")
    s.add_argument("--progetto")
    s.add_argument("--inizio", required=True)
    s.add_argument("--durata", type=int, help="minuti")
    s.add_argument("--fine")
    s.add_argument("--esito", default="completato")
    s.set_defaults(fn=cmd_aggiungi)

    s = sub.add_parser("aperte", help="sessioni senza fine")
    s.add_argument("--agente")
    s.set_defaults(fn=cmd_aperte)

    s = sub.add_parser("mostra", help="dettaglio di una sessione")
    s.add_argument("id")
    s.set_defaults(fn=cmd_mostra)

    s = sub.add_parser("ammetti", help="autorizza un account Google alla pagina web")
    s.add_argument("uid", help="UID mostrato dalla pagina web dopo il primo accesso")
    s.add_argument("--nome", default="Ale")
    s.set_defaults(fn=cmd_ammetti)

    a = p.parse_args(argv)
    try:
        a.fn(Firestore(), a)
    except FirestoreError as e:
        raise SystemExit(f"Errore: {e}")


if __name__ == "__main__":
    main()
