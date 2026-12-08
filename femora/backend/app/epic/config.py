"""Epic connector settings. Environment variables only; the connector is OFF unless FEMORA_EPIC_MODE=sandbox.

Only Epic's public developer sandbox is allowed in this release. Real MyChart (production) needs a code change,
Epic production approval and a reviewed configuration: there is deliberately no environment switch for it."""
from __future__ import annotations

import os
from dataclasses import dataclass
from urllib.parse import urlsplit

SANDBOX_FHIR_BASE = "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4"
SANDBOX_HOSTS = frozenset({"fhir.epic.com"})
# Read-only resources FEMORA's first release asks for. Epic grants the APIs selected on the client registration;
# these must match it (see docs/epic/EPIC_SANDBOX_REGISTRATION.md).
RESOURCES = ("Patient", "Observation", "Condition", "MedicationRequest", "MedicationStatement", "AllergyIntolerance",
             "Procedure", "DiagnosticReport", "Encounter", "DocumentReference")
SCOPE = "openid fhirUser launch/patient " + " ".join(f"patient/{r}.read" for r in RESOURCES)


def _https(url: str) -> bool:
    u = urlsplit(url)
    return u.scheme == "https" and bool(u.netloc) and not u.query and not u.fragment


@dataclass(frozen=True)
class EpicSettings:
    mode: str = "off"                      # off | sandbox
    client_id: str = ""                    # Epic NON-PRODUCTION client ID (public identifier, not a secret)
    client_secret: str = ""                # only for a confidential client; injected from Secret Manager, never logged
    redirect_uri: str = ""                 # this API's /v1/epic/callback, registered with Epic
    app_return_url: str = ""               # where the browser lands afterwards (the FEMORA web app's records page)
    fhir_base: str = SANDBOX_FHIR_BASE
    allow_refresh: bool = False            # refresh tokens only when explicitly approved (confidential client needed)
    session_ttl_s: int = 3600              # a connection lives at most this long in memory, then everything is erased
    max_connections: int = 200             # memory guard for one instance
    max_pages: int = 10                    # per resource
    max_entries: int = 500                 # per resource

    @property
    def enabled(self) -> bool:
        return self.mode == "sandbox"

    def problems(self) -> list[str]:
        """What is missing before the sandbox flow can run. Empty list = ready."""
        if not self.enabled:
            return ["FEMORA_EPIC_MODE is off"]
        out = []
        if not self.client_id:
            out.append("Epic non-production client ID not configured (register the app at fhir.epic.com → Build Apps)")
        if not _https(self.redirect_uri):
            out.append("FEMORA_EPIC_REDIRECT_URI must be this API's https …/v1/epic/callback")
        if not _https(self.app_return_url):
            out.append("FEMORA_EPIC_APP_RETURN_URL must be the https URL of the web app's records page")
        if urlsplit(self.fhir_base).hostname not in SANDBOX_HOSTS:
            out.append("Only Epic's public sandbox is allowed in this release")
        return out

    @property
    def ready(self) -> bool:
        return not self.problems()

    @classmethod
    def from_env(cls, environment: str) -> "EpicSettings":
        mode = os.environ.get("FEMORA_EPIC_MODE", "off").strip().lower()
        if mode != "sandbox" or environment == "production":
            mode = "off"                   # anything else, and any production deployment, is off
        return cls(
            mode=mode,
            client_id=os.environ.get("FEMORA_EPIC_CLIENT_ID", "").strip(),
            client_secret=os.environ.get("FEMORA_EPIC_CLIENT_SECRET", "").strip(),
            redirect_uri=os.environ.get("FEMORA_EPIC_REDIRECT_URI", "").strip(),
            app_return_url=os.environ.get("FEMORA_EPIC_APP_RETURN_URL", "").strip(),
            fhir_base=SANDBOX_FHIR_BASE,   # not configurable: sandbox only
            allow_refresh=os.environ.get("FEMORA_EPIC_ALLOW_REFRESH", "off") == "on",
        )
