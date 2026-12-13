"""Audit of the PUBLIC Epic catalogue artefacts in femora/docs/epic (run: python -m pytest femora/tools/epic-catalogue).

open.epic's terms allow keeping copies for ourselves but distributing the Materials only by linking directly to them.
So the public index may hold only identifying metadata (IDs, names, methods, URL templates, parameter NAMES, Epic's
category and audience labels), FEMORA's own analysis, and direct links to the specification pages. No descriptions,
samples, remarks, error tables, change logs or response structures; those stay in the private copy, which must never
be committed."""
from __future__ import annotations

import csv
import json
import re
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
DOCS = ROOT / "femora" / "docs" / "epic"
INDEX = json.loads((DOCS / "epic_api_catalogue.json").read_text(encoding="utf-8"))
APIS = INDEX["apis"]

ALLOWED_FIELDS = {
    # identifying metadata as listed by Epic
    "epic_id", "name", "is_fhir", "item_type", "api_type", "categories", "is_uscdi", "certification_products",
    "http_method", "url_template", "supports_oauth2", "documented_audience", "performs_scope_validation",
    "request_parameter_names", "response_element_names",
    # derived by FEMORA from the above / from the public CapabilityStatement
    "resource", "interaction", "variant", "fhir_version", "sandbox_support", "extraction_status", "missing_fields",
    "spec_url", "has_description", "has_sample_request", "has_sample_response", "has_remarks",
    "listing_fetched_at", "detail_fetched_at",
    # FEMORA's own analysis
    "access_class", "access_basis", "smart_scope_documented", "smart_scope_inferred", "womens_health_domains",
    "provenance",
}
FORBIDDEN_FIELDS = {"description", "sample_request", "sample_response", "remarks", "errors", "change_log", "changelog",
                    "parameters", "response_structure", "banners", "usage_scopes_html", "mychart_activity"}
SPEC = re.compile(r"^https://fhir\.epic\.com/Specifications\?api=(\d+)$")
# Every link in the public artefacts must be a direct link to Epic's own site.
ALLOWED_URL = re.compile(r"^https://fhir\.epic\.com/(Specifications(\?api=\d+|/Selections|/Api\?id=\{id\})?|"
                         r"interconnect-fhir-oauth/(api/FHIR/R4|oauth2(/authorize|/token)?|"
                         r"api/epic/2019/Security/Open/PublicKeys/\d+/OIDC))$")
PUBLIC_FILES = sorted(p for p in DOCS.iterdir() if p.is_file() and p.suffix in (".json", ".csv", ".md"))


def walk(v, path=""):
    if isinstance(v, dict):
        for k, x in v.items():
            yield from walk(x, f"{path}.{k}")
    elif isinstance(v, list):
        for x in v:
            yield from walk(x, f"{path}[]")
    else:
        yield path, v


def test_counts():
    ids = [a["epic_id"] for a in APIS]
    assert len(APIS) == 719 == INDEX["meta"]["entries"]
    assert len(set(ids)) == 719 and len({a["name"] for a in APIS}) == 719


def test_only_permitted_fields():
    for a in APIS:
        assert set(a) <= ALLOWED_FIELDS, (a["epic_id"], set(a) - ALLOWED_FIELDS)
        assert not set(a) & FORBIDDEN_FIELDS
        assert set(a["provenance"]) <= {"epic", "derived", "femora", "unavailable"}


def test_each_entry_links_directly_to_its_epic_page():
    for a in APIS:
        m = SPEC.match(a["spec_url"])
        assert m and int(m.group(1)) == a["epic_id"], a["spec_url"]


def test_no_copied_prose_samples_or_markup():
    for path, v in walk(APIS):
        if not isinstance(v, str):
            continue
        assert not re.search(r"<\s*(p|div|span|br|table|a|ul|li|b|code)\b", v, re.I), path
        assert '"resourceType"' not in v and "<?xml" not in v, path          # no sample payloads
        limit = 1000 if path.endswith(".url_template") else 200            # URL templates are long but are metadata
        assert len(v) <= limit, (path, len(v))
        if path.endswith(".url_template"):
            assert not re.search(r"\s{2,}|\n", v), path
    # parameter / element NAMES only (no descriptions)
    for a in APIS:
        for n in a["request_parameter_names"] + a["response_element_names"]:
            assert len(n) <= 200 and "\n" not in n


def test_every_link_in_every_public_file_is_a_direct_epic_link():
    seen = set()
    for f in PUBLIC_FILES:
        for u in re.findall(r"https?://[^\s)\]\"'<>|,`]+", f.read_text(encoding="utf-8", errors="strict")):
            u = u.rstrip(".;:")
            assert ALLOWED_URL.match(u), (f.name, u)
            seen.add(u)
    assert len(seen) > 700


def test_csv_matches_json_and_has_only_permitted_columns():
    with open(DOCS / "epic_api_catalogue.csv", encoding="utf-8-sig", newline="") as fh:
        rows = list(csv.DictReader(fh))
    assert len(rows) == 719
    assert set(rows[0]) <= ALLOWED_FIELDS
    by_id = {a["epic_id"]: a for a in APIS}
    for r in rows:
        a = by_id[int(r["epic_id"])]
        assert r["name"] == a["name"] and r["spec_url"] == a["spec_url"]


def test_no_credentials_or_private_copy_in_the_repository():
    tracked = subprocess.run(["git", "ls-files", "femora/docs/epic", "femora/tools/epic-catalogue"], cwd=ROOT,
                             capture_output=True, text=True, check=True).stdout.split()
    assert not [t for t in tracked if "/private/" in t or "/raw/" in t or "full" in Path(t).name]
    for f in PUBLIC_FILES:
        t = f.read_text(encoding="utf-8")
        # Epic's sandbox test-patient logins, and any "password = value" (parameter NAMES such as AuditUserPassword
        # and URL-template placeholders such as {AuditUserPassword} are metadata and allowed).
        assert not re.search(r"epicepic|fhircamila|fhirderrick|fhirdesiree", t, re.I), f.name
        assert not re.search(r"password\s*[:=]\s*(?![{\s])\S", t, re.I), f.name
    ignore = (ROOT / "femora" / "tools" / "epic-catalogue" / ".gitignore").read_text()
    assert "raw/" in ignore and "private/" in ignore


@pytest.mark.skipif(not __import__("os").environ.get("EPIC_LIVE"), reason="network: set EPIC_LIVE=1 to compare with the live listing")
def test_live_listing_count_matches():
    import urllib.request
    req = urllib.request.Request("https://fhir.epic.com/Specifications/Selections",
                                 headers={"Accept": "application/json", "X-Requested-With": "XMLHttpRequest"})
    items = json.load(urllib.request.urlopen(req, timeout=30))["Data"]["Items"]
    assert len(items) == len(APIS)
