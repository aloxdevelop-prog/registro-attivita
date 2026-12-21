"""Accesso minimo a Cloud Firestore via REST, con la chiave di servizio Firebase.

Usato da registro.py (e dagli altri script del registro). Niente librerie pesanti:
solo `requests` e `google-auth`, così funziona uguale dal cloud Claude e dal PC di Ale.

Da dove prende la chiave di servizio (in quest'ordine):
  1. FIREBASE_SERVICE_ACCOUNT       = il contenuto JSON della chiave (segreto ambiente Claude)
  2. FIREBASE_SERVICE_ACCOUNT_FILE  = il percorso del file .json, o della cartella che lo contiene
                                      (sul PC di Ale: C:\\LocalCommonDev\\ale-pm-registro)
Se è impostata FIRESTORE_EMULATOR_HOST (es. localhost:8080) usa l'emulatore locale
e non serve nessuna chiave: basta FIREBASE_PROJECT_ID.
"""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from typing import Any

import requests

SCOPES = ["https://www.googleapis.com/auth/datastore"]


class FirestoreError(RuntimeError):
    pass


class Firestore:
    def __init__(self) -> None:
        self.emulatore = os.environ.get("FIRESTORE_EMULATOR_HOST")
        self._credenziali = None
        info = None
        if not self.emulatore:
            info = _leggi_chiave_servizio()
            from google.oauth2 import service_account  # import qui: non serve con l'emulatore

            self._credenziali = service_account.Credentials.from_service_account_info(info, scopes=SCOPES)
        self.progetto = os.environ.get("FIREBASE_PROJECT_ID") or (info or {}).get("project_id")
        if not self.progetto:
            raise FirestoreError("Manca l'id del progetto Firebase (FIREBASE_PROJECT_ID).")
        host = f"http://{self.emulatore}" if self.emulatore else "https://firestore.googleapis.com"
        self.radice = f"projects/{self.progetto}/databases/(default)/documents"
        self.base = f"{host}/v1/{self.radice}"
        self.sessione = requests.Session()

    # --- autenticazione -------------------------------------------------
    def _intestazioni(self) -> dict[str, str]:
        if self.emulatore:
            return {"Authorization": "Bearer owner"}
        from google.auth.transport.requests import Request

        if not self._credenziali.valid:
            self._credenziali.refresh(Request())
        return {"Authorization": f"Bearer {self._credenziali.token}"}

    def _chiama(self, metodo: str, url: str, **kw) -> Any:
        r = self.sessione.request(metodo, url, headers=self._intestazioni(), timeout=30, **kw)
        if r.status_code >= 400:
            raise FirestoreError(f"Firestore ha risposto {r.status_code}: {r.text[:500]}")
        return r.json() if r.text else {}

    # --- operazioni -----------------------------------------------------
    def crea(self, raccolta: str, dati: dict, doc_id: str | None = None) -> str:
        params = {"documentId": doc_id} if doc_id else None
        res = self._chiama("POST", f"{self.base}/{raccolta}", params=params, json={"fields": a_firestore(dati)})
        return res["name"].rsplit("/", 1)[-1]

    def leggi(self, raccolta: str, doc_id: str) -> dict | None:
        r = self.sessione.get(f"{self.base}/{raccolta}/{doc_id}", headers=self._intestazioni(), timeout=30)
        if r.status_code == 404:
            return None
        if r.status_code >= 400:
            raise FirestoreError(f"Firestore ha risposto {r.status_code}: {r.text[:500]}")
        return da_firestore(r.json().get("fields", {}))

    def aggiorna(self, raccolta: str, doc_id: str, dati: dict) -> None:
        """Aggiorna solo i campi indicati; il documento deve esistere."""
        params = [("updateMask.fieldPaths", k) for k in dati] + [("currentDocument.exists", "true")]
        self._chiama("PATCH", f"{self.base}/{raccolta}/{doc_id}", params=params, json={"fields": a_firestore(dati)})

    def scrivi(self, raccolta: str, doc_id: str, dati: dict) -> None:
        """Crea o sostituisce per intero il documento."""
        self._chiama("PATCH", f"{self.base}/{raccolta}/{doc_id}", json={"fields": a_firestore(dati)})

    def cerca(self, raccolta: str, filtri: list[tuple[str, str, Any]], ordina: str | None = None,
              limite: int | None = None) -> list[tuple[str, dict]]:
        """filtri: [(campo, op, valore)] con op tra == < <= > >= ; valore None = 'è vuoto'."""
        ops = {"==": "EQUAL", "<": "LESS_THAN", "<=": "LESS_THAN_OR_EQUAL",
               ">": "GREATER_THAN", ">=": "GREATER_THAN_OR_EQUAL", "!=": "NOT_EQUAL"}
        condizioni = []
        for campo, op, valore in filtri:
            if valore is None and op == "==":
                condizioni.append({"unaryFilter": {"field": {"fieldPath": campo}, "op": "IS_NULL"}})
            else:
                condizioni.append({"fieldFilter": {"field": {"fieldPath": campo}, "op": ops[op],
                                                   "value": _valore(valore)}})
        q: dict[str, Any] = {"from": [{"collectionId": raccolta}]}
        if len(condizioni) == 1:
            q["where"] = condizioni[0]
        elif condizioni:
            q["where"] = {"compositeFilter": {"op": "AND", "filters": condizioni}}
        if ordina:
            q["orderBy"] = [{"field": {"fieldPath": ordina}, "direction": "ASCENDING"}]
        if limite:
            q["limit"] = limite
        url = f"{self.base.rsplit('/documents', 1)[0]}/documents:runQuery"
        res = self._chiama("POST", url, json={"structuredQuery": q})
        return [(r["document"]["name"].rsplit("/", 1)[-1], da_firestore(r["document"].get("fields", {})))
                for r in res if "document" in r]


# --- conversione valori Python <-> Firestore --------------------------------
def _valore(v: Any) -> dict:
    if v is None:
        return {"nullValue": None}
    if isinstance(v, bool):
        return {"booleanValue": v}
    if isinstance(v, int):
        return {"integerValue": str(v)}
    if isinstance(v, float):
        return {"doubleValue": v}
    if isinstance(v, datetime):
        if v.tzinfo is None:
            raise ValueError("Le date devono avere il fuso orario")
        return {"timestampValue": v.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")}
    if isinstance(v, str):
        return {"stringValue": v}
    if isinstance(v, dict):
        return {"mapValue": {"fields": a_firestore(v)}}
    if isinstance(v, (list, tuple)):
        return {"arrayValue": {"values": [_valore(x) for x in v]}}
    raise TypeError(f"Tipo non gestito: {type(v)}")


def a_firestore(d: dict) -> dict:
    return {k: _valore(v) for k, v in d.items()}


def _da_valore(v: dict) -> Any:
    (tipo, x), = v.items()
    if tipo == "nullValue":
        return None
    if tipo == "integerValue":
        return int(x)
    if tipo == "timestampValue":
        return datetime.fromisoformat(x.replace("Z", "+00:00"))
    if tipo == "mapValue":
        return da_firestore(x.get("fields", {}))
    if tipo == "arrayValue":
        return [_da_valore(y) for y in x.get("values", [])]
    return x


def da_firestore(campi: dict) -> dict:
    return {k: _da_valore(v) for k, v in campi.items()}


def _leggi_chiave_servizio() -> dict:
    testo = os.environ.get("FIREBASE_SERVICE_ACCOUNT")
    if testo:
        try:
            return json.loads(testo)
        except json.JSONDecodeError as e:
            raise FirestoreError("FIREBASE_SERVICE_ACCOUNT non contiene un JSON valido.") from e
    percorso = os.environ.get("FIREBASE_SERVICE_ACCOUNT_FILE")
    if percorso:
        if os.path.isdir(percorso):
            file_json = sorted(f for f in os.listdir(percorso) if f.lower().endswith(".json"))
            if len(file_json) != 1:
                raise FirestoreError(f"Nella cartella {percorso} serve esattamente un file .json (trovati {len(file_json)}).")
            percorso = os.path.join(percorso, file_json[0])
        with open(percorso, encoding="utf-8") as f:
            return json.load(f)
    raise FirestoreError(
        "Manca la chiave di servizio Firebase: imposta FIREBASE_SERVICE_ACCOUNT (contenuto JSON) "
        "oppure FIREBASE_SERVICE_ACCOUNT_FILE (percorso del file)."
    )
