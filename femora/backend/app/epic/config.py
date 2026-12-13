"""Epic connector settings. Environment variables only.

Two independent keys must both be turned before anything reaches Epic:
  1. Deployment ceiling: FEMORA_EPIC_MODE=sandbox (Terraform, staging only; production is forced off in code).
  2. Runtime switch: a document in Firestore that an operator turns on and off. It is OFF when absent, OFF when it
     cannot be read, and it survives restarts and new deployments (see routes.py, /v1/epic/control).

Only Epic's public developer sandbox is allowed in this release. Real MyChart (production) needs a code change,
Epic production approval and a reviewed configuration: there is deliberately no environment switch for it."""
from __future__ import annotations

import os
import re
from dataclasses import dataclass
from urllib.parse import urlsplit

SANDBOX_FHIR_BASE = "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4"
SANDBOX_HOSTS = frozenset({"fhir.epic.com"})
# Read-only resources FEMORA's first release asks for. Epic grants the APIs selected on the client registration;
# these must match it (see docs/epic/EPIC_SANDBOX_REGISTRATION.md).
RESOURCES = ("Patient", "Observation", "Condition", "MedicationRequest", "MedicationStatement", "AllergyIntolerance",
             "Procedure", "DiagnosticReport", "Encounter", "DocumentReference")
SCOPE = "openid fhirUser launch/patient " + " ".join(f"patient/{r}.read" for r in RESOURCES)


LOCAL_ENVIRONMENTS = frozenset({"local", "test"})
KMS_KEY = re.compile(r"^projects/[a-z][a-z0-9-]{4,28}[a-z0-9]/locations/[a-z0-9-]+/keyRings/[A-Za-z0-9_-]+/cryptoKeys/[A-Za-z0-9_-]+$")
CALLBACK_PAGE = "epic-callback.html"


def _https(url: str) -> bool:
    u = urlsplit(url)
    return u.scheme == "https" and bool(u.netloc) and not u.query and not u.fragment


def _loopback(url: str) -> bool:
    u = urlsplit(url)
    return u.scheme == "http" and u.hostname in ("localhost", "127.0.0.1") and not u.query and not u.fragment


def _csv(name: str) -> tuple[str, ...]:
    return tuple(x.strip() for x in os.environ.get(name, "").split(",") if x.strip())


@dataclass(frozen=True)
class EpicSettings:
    mode: str = "off"                      # off | sandbox  (deployment ceiling)
    environment: str = "local"             # local | test | staging | production
    client_id: str = ""                    # Epic NON-PRODUCTION client ID (public identifier, not a secret)
    client_secret: str = ""                # only for a confidential client; injected from Secret Manager, never logged
    # The web app's static callback page (…/epic-callback.html), registered with Epic. Epic sends the browser there
    # with ?code&state; the page moves them into the body of a POST, so this API never sees them in a URL.
    redirect_uri: str = ""
    fhir_base: str = SANDBOX_FHIR_BASE
    allow_refresh: bool = False            # refresh tokens only when explicitly approved (confidential client needed)
    session_ttl_s: int = 3600              # a connection is erased after this long at most
    max_pages: int = 10                    # per resource
    max_entries: int = 500                 # per resource
    # Persistent state (shared by all instances, survives restarts). "memory" is for local/test only.
    store: str = "memory"                  # memory | firestore
    firestore_project: str = ""
    firestore_database: str = "(default)"
    kms_key: str = ""                      # projects/…/locations/…/keyRings/…/cryptoKeys/…
    # Who may use the connector: Google sign-in (ID token audience = these OAuth client IDs) + an allow-list.
    google_client_ids: tuple[str, ...] = ()
    allowlist: tuple[str, ...] = ()
    # Abuse and cost limits (Firestore counters, shared across instances).
    connects_per_user_day: int = 10
    syncs_per_user_day: int = 60
    connects_per_day: int = 200
    sync_interval_s: int = 30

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
        local = self.environment in LOCAL_ENVIRONMENTS
        ok_uri = _https(self.redirect_uri) or (local and _loopback(self.redirect_uri))
        if not ok_uri or not urlsplit(self.redirect_uri).path.endswith("/" + CALLBACK_PAGE):
            out.append(f"FEMORA_EPIC_REDIRECT_URI must be the web app's https …/{CALLBACK_PAGE} page")
        if urlsplit(self.fhir_base).hostname not in SANDBOX_HOSTS:
            out.append("Only Epic's public sandbox is allowed in this release")
        if not self.google_client_ids or not self.allowlist:
            out.append("Google sign-in (FEMORA_GOOGLE_CLIENT_IDS) and the allow-list (FEMORA_EPIC_ALLOWLIST) are required")
        if self.store not in ("memory", "firestore"):
            out.append("FEMORA_EPIC_STORE must be memory or firestore")
        if not local:
            if self.store != "firestore" or not self.firestore_project:
                out.append("Persistent storage (FEMORA_EPIC_STORE=firestore, FEMORA_EPIC_FIRESTORE_PROJECT) is required outside local/test")
            if not KMS_KEY.match(self.kms_key):
                out.append("A Cloud KMS key (FEMORA_EPIC_KMS_KEY) is required outside local/test")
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
            environment=environment,
            client_id=os.environ.get("FEMORA_EPIC_CLIENT_ID", "").strip(),
            client_secret=os.environ.get("FEMORA_EPIC_CLIENT_SECRET", "").strip(),
            redirect_uri=os.environ.get("FEMORA_EPIC_REDIRECT_URI", "").strip(),
            fhir_base=SANDBOX_FHIR_BASE,   # not configurable: sandbox only
            allow_refresh=os.environ.get("FEMORA_EPIC_ALLOW_REFRESH", "off") == "on",
            store=os.environ.get("FEMORA_EPIC_STORE", "memory").strip().lower(),
            firestore_project=os.environ.get("FEMORA_EPIC_FIRESTORE_PROJECT", "").strip(),
            firestore_database=os.environ.get("FEMORA_EPIC_FIRESTORE_DATABASE", "(default)").strip(),
            kms_key=os.environ.get("FEMORA_EPIC_KMS_KEY", "").strip(),
            google_client_ids=_csv("FEMORA_GOOGLE_CLIENT_IDS"),
            allowlist=tuple(e.lower() for e in _csv("FEMORA_EPIC_ALLOWLIST")),
        )
