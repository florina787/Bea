"""Read-only FHIR R4 client for one patient-authorised connection.

Pagination follows Bundle `next` links only when they stay on the same FHIR base (the access token is never sent
anywhere else). Each resource type gets an explicit outcome — ok, empty, forbidden (scope not granted / API not on
the client registration), unsupported, error — so the profile can say what is missing rather than hide it."""
from __future__ import annotations

from dataclasses import dataclass, field
from urllib.parse import urlsplit

import httpx

from .smart import EpicError

# Search parameters per resource for a standalone patient launch. Observation needs a category in Epic.
QUERIES: dict[str, list[dict]] = {
    "Observation": [{"category": "laboratory"}, {"category": "vital-signs"}, {"category": "social-history"}],
    "Condition": [{"category": "problem-list-item"}, {"category": "encounter-diagnosis"}, {"category": "health-concern"}],
    "MedicationRequest": [{}],
    "MedicationStatement": [{}],
    "AllergyIntolerance": [{}],
    "Procedure": [{}],
    "DiagnosticReport": [{}],
    "Encounter": [{}],
    "DocumentReference": [{"category": "clinical-note"}],
}


@dataclass
class Outcome:
    resource: str
    status: str = "ok"                 # ok | empty | forbidden | unsupported | error | truncated
    count: int = 0
    pages: int = 0
    notes: list[str] = field(default_factory=list)   # OperationOutcome codes only (no free text from the server)


class FhirClient:
    def __init__(self, base: str, token: str, http: httpx.AsyncClient, max_pages: int = 10, max_entries: int = 500):
        self.base, self.token, self.http = base.rstrip("/"), token, http
        self.max_pages, self.max_entries = max_pages, max_entries
        self._origin = urlsplit(self.base)

    def _same_base(self, url: str) -> bool:
        u = urlsplit(url)
        return (u.scheme, u.netloc) == (self._origin.scheme, self._origin.netloc) and u.path.startswith(self._origin.path)

    async def _get(self, url: str, params: dict | None = None) -> httpx.Response:
        try:
            return await self.http.get(url, params=params, headers={"Authorization": f"Bearer {self.token}",
                                                                    "Accept": "application/fhir+json"})
        except httpx.HTTPError:
            raise EpicError("FHIR_UNREACHABLE") from None

    async def read(self, resource: str, rid: str) -> dict:
        r = await self._get(f"{self.base}/{resource}/{rid}")
        if r.status_code == 401:
            raise EpicError("FHIR_TOKEN_INVALID", 401)
        if r.status_code != 200:
            raise EpicError(f"FHIR_READ_{r.status_code}")
        return r.json()

    async def search(self, resource: str, params: dict) -> tuple[list[dict], Outcome]:
        out, entries = Outcome(resource), []
        url, q = f"{self.base}/{resource}", params
        while url and out.pages < self.max_pages:
            r = await self._get(url, q)
            q = None                                    # next links already carry the query
            out.pages += 1
            if r.status_code == 401:
                raise EpicError("FHIR_TOKEN_INVALID", 401)
            if r.status_code == 403:
                out.status = "forbidden"
                return entries, out
            if r.status_code in (400, 404, 405, 501) and out.pages == 1:
                out.status = "unsupported"
                return entries, out
            if r.status_code != 200:
                out.status = "error"
                out.notes.append(f"http-{r.status_code}")
                return entries, out
            b = r.json()
            if b.get("resourceType") == "OperationOutcome":
                out.status = "error"
                out.notes += _issue_codes(b)
                return entries, out
            for e in b.get("entry", []) or []:
                res = e.get("resource") or {}
                if res.get("resourceType") == "OperationOutcome":       # Epic puts warnings inside the bundle
                    out.notes += _issue_codes(res)
                elif res.get("resourceType") == resource:
                    entries.append(res)
            if len(entries) >= self.max_entries:
                entries, out.status = entries[: self.max_entries], "truncated"
                break
            nxt = next((link.get("url") for link in b.get("link", []) or [] if link.get("relation") == "next"), None)
            if nxt and not self._same_base(nxt):
                out.notes.append("next-link-other-host-ignored")
                nxt = None
            url = nxt
        if url and out.status == "ok":
            out.status = "truncated"
        out.count = len(entries)
        if out.status == "ok" and not entries:
            out.status = "empty"
        return entries, out

    async def collect(self, patient: str) -> tuple[dict, dict[str, list[dict]], dict[str, Outcome]]:
        """Patient + every resource in QUERIES, de-duplicated by id."""
        patient_res = await self.read("Patient", patient)
        data: dict[str, list[dict]] = {}
        outcomes: dict[str, Outcome] = {}
        for res, queries in QUERIES.items():
            seen: dict[str, dict] = {}
            merged = Outcome(res)
            statuses = []
            for extra in queries:
                items, o = await self.search(res, {"patient": patient, **extra})
                statuses.append(o.status)
                merged.pages += o.pages
                merged.notes += o.notes
                for it in items:
                    seen.setdefault(it.get("id", f"_{len(seen)}"), it)
            data[res] = list(seen.values())
            merged.count = len(data[res])
            # Data from any category wins (truncated if any page limit was hit); otherwise the most informative failure.
            if merged.count:
                merged.status = "truncated" if "truncated" in statuses else "ok"
            else:
                merged.status = next((s for s in ("forbidden", "error", "unsupported") if s in statuses), "empty")
            merged.notes = sorted(set(merged.notes))[:10]
            outcomes[res] = merged
        return patient_res, data, outcomes


def _issue_codes(oo: dict) -> list[str]:
    out = []
    for i in oo.get("issue", []) or []:
        codes = [c.get("code") for c in ((i.get("details") or {}).get("coding") or []) if c.get("code")]
        out.append(f"{i.get('severity', '?')}:{i.get('code', '?')}" + (f":{codes[0]}" if codes else ""))
    return out
