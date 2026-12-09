#!/usr/bin/env python3
"""Step 2 of the Epic catalogue extraction: turn the downloaded catalogue into FEMORA's artefacts.

Two outputs, because of the open.epic Terms of Use for developers: "You can keep copies of the Materials for
yourself. You may distribute them only by linking others directly to the Materials on the website."

  --out      (committed, public repository): a factual index — identifiers, names, resource, FHIR version,
             HTTP method, URL template, documented audience, categories, parameter NAMES, counts, sandbox
             support from the sandbox's own CapabilityStatement, FEMORA's classification — and, for every
             entry, the direct link to Epic's page. No Epic prose, examples or parameter descriptions.
  --private  (git-ignored, for your own use only): the full extraction, including descriptions, parameter
             descriptions, sample requests/responses, remarks and change logs as plain text.

Every field is labelled by provenance: "epic" (verbatim from Epic's JSON), "derived" (computed mechanically from
Epic's data, e.g. FHIR version parsed from the name), "femora" (FEMORA's own judgement), "unavailable".
"""
from __future__ import annotations

import argparse
import collections
import csv
import html
import json
import pathlib
import re
from datetime import datetime, timezone

SPEC_URL = "https://fhir.epic.com/Specifications?api={id}"
VERSION_RE = re.compile(r"\s*\((R4|STU3|DSTU2)\)\s*$")
NAME_RE = re.compile(r"^(?P<res>[A-Za-z][A-Za-z0-9]*)\.(?P<op>\$?[A-Za-z][\w\-]*)\s*(?P<rest>.*)$")
INTERACTIONS = {"Read": "read", "Search": "search-type", "Create": "create", "Update": "update", "Delete": "delete",
                "Patch": "patch", "VRead": "vread", "History": "history-instance"}

# FEMORA's women's-health domains. Matching is on Epic's API name and description text (the description is used for
# matching only and is not republished). Resource rules are exact; keyword rules are case-insensitive word starts.
DOMAINS: dict[str, dict] = {
    "menstrual_health": {"kw": [r"menstrua", r"menses", r"last menstrual", r"\bLMP\b"]},
    "menopause_perimenopause": {"kw": [r"menopaus", r"perimenopaus", r"hot flash"]},
    "obstetrics": {"kw": [r"obstetric", r"labor and delivery", r"newborn delivery", r"prenatal", r"postpartum", r"\bOB\b"]},
    "pregnancy": {"kw": [r"pregnan", r"gestation"]},
    "fertility_reproductive": {"kw": [r"fertility", r"reproductive", r"contracept"]},
    "gynaecology": {"kw": [r"gyn(a)?ecolog", r"\bpap\b", r"cervical cytology"]},
    "hormone_observations": {"kw": [r"hormone", r"estradiol", r"\bFSH\b", r"progesterone", r"testosterone"]},
    "thyroid_metabolic": {"kw": [r"thyroid", r"\bTSH\b", r"glucose", r"\bA1c\b", r"metabolic", r"lipid"]},
    "laboratory_results": {"res": ["DiagnosticReport", "Specimen"], "kw": [r"\blabs?\b", r"laborator"]},
    "medications": {"res": ["MedicationRequest", "MedicationStatement", "MedicationDispense", "MedicationAdministration",
                            "Medication", "MedicationOrder"]},
    "allergies": {"res": ["AllergyIntolerance"]},
    "diagnoses": {"res": ["Condition"]},
    "clinical_notes": {"res": ["DocumentReference", "Binary"], "kw": [r"clinical notes?"]},
    "procedures": {"res": ["Procedure"]},
    "surgical_history": {"kw": [r"surgical history", r"surgical hx"]},
    "family_history": {"res": ["FamilyMemberHistory"]},
    "vital_signs": {"kw": [r"vital signs?"]},
    "sleep_activity": {"kw": [r"\bsleep", r"physical activity", r"activities of daily living", r"\bsteps\b"]},
    "questionnaires": {"res": ["Questionnaire", "QuestionnaireResponse"]},
    "patient_reported": {"kw": [r"patient[- ]entered", r"patient[- ]reported", r"patient-generated"]},
    "imaging_diagnostic_reports": {"res": ["ImagingStudy", "DiagnosticReport"], "kw": [r"imaging", r"radiolog"]},
}
# Where data for a domain lives when no Epic API is named for it (FEMORA's mapping, from FHIR/US Core conventions).
WHERE = {
    "menopause_perimenopause": "No dedicated API. Look in Condition (Problems / Health Concerns / Encounter Diagnosis) for "
                               "menopausal-status diagnoses, Observation (Obstetrics and Gynecology / Social History), and "
                               "FSH / estradiol lab results via Observation.Search (Labs) by LOINC code.",
    "hormone_observations": "Observation.Search (Labs) (R4) filtered by LOINC, e.g. FSH 15067-2, LH 10501-5, estradiol 2243-4, "
                            "progesterone 2839-9, testosterone 2986-8, AMH 38476-3.",
    "thyroid_metabolic": "Observation.Search (Labs) (R4) filtered by LOINC, e.g. TSH 3016-3, free T4 3024-7, HbA1c 4548-4, "
                         "glucose 2345-7, lipid panel 57698-3; Condition (Problems) for diagnoses.",
    "menstrual_health": "Observation (Social History / Obstetrics and Gynecology) and Condition; there is no cycle-tracking API.",
    "sleep_activity": "Mostly patient-generated data outside the EHR; Epic Observation (Activities of Daily Living / Flowsheets) are clinician-facing.",
}
# Resources FEMORA's first release would read (patient-authorised, read-only).
FEMORA_V1 = ["Patient", "Observation", "Condition", "MedicationRequest", "MedicationStatement", "AllergyIntolerance",
             "Procedure", "DiagnosticReport", "Encounter", "DocumentReference"]


def text(s: str | None) -> str:
    if not s:
        return ""
    s = re.sub(r"<(br|/p|/div|/tr|/li|/h\d)\s*/?>", "\n", s, flags=re.I)
    s = html.unescape(re.sub(r"<[^>]+>", " ", s))
    return re.sub(r"[ \t]+", " ", re.sub(r"\n\s*\n+", "\n", s)).strip()


def params(root: dict | None, depth: int = 0, max_depth: int = 1) -> list[dict]:
    out = []
    for name, p in ((root or {}).get("Children") or {}).items():
        out.append({"name": p.get("Name") or name, "type": p.get("Type"), "array": bool(p.get("IsArray")),
                    "cardinality": p.get("Cardinality") or None, "description": text(p.get("Description")),
                    "children": params(p, depth + 1, max_depth) if depth < max_depth else []})
    return out


def flat_names(ps: list[dict], prefix: str = "") -> list[str]:
    out = []
    for p in ps:
        out.append(prefix + p["name"])
        out += flat_names(p["children"], prefix + p["name"] + ".")
    return out


def classify_audience(usage: str | None, oauth: bool | None) -> tuple[str, str]:
    u = (usage or "").lower()
    if not u:
        return "D", "Audience not documented in the specification"
    if "patients" in u and oauth:
        return "A", "Epic documents Patients as a supported audience (patient-authorised via MyChart / SMART on FHIR)"
    if "clinicians" in u:
        return "B", "Epic documents clinician/administrative users (and/or backend) only"
    if "backend" in u:
        return "C", "Epic documents backend systems / non-OAuth only"
    return "D", "Audience value not recognised: " + usage


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", default="raw")
    ap.add_argument("--out", default="../../docs/epic")
    ap.add_argument("--private", default="private")
    a = ap.parse_args()
    raw, out, priv = pathlib.Path(a.raw), pathlib.Path(a.out), pathlib.Path(a.private)
    out.mkdir(parents=True, exist_ok=True)
    priv.mkdir(parents=True, exist_ok=True)

    sel_doc = json.loads((raw / "selections.json").read_text())
    items = sel_doc["Data"]["Items"]
    listing_at = sel_doc.get("_fetched_at")
    cap = json.loads((raw / "sandbox_metadata.json").read_text()) if (raw / "sandbox_metadata.json").exists() else None
    smart = json.loads((raw / "sandbox_smart_configuration.json").read_text()) if (raw / "sandbox_smart_configuration.json").exists() else None
    sandbox = {r["type"]: sorted(i["code"] for i in r.get("interaction", [])) for r in (cap or {}).get("rest", [{}])[0].get("resource", [])}
    sandbox_params = {r["type"]: sorted(p["name"] for p in r.get("searchParam", [])) for r in (cap or {}).get("rest", [{}])[0].get("resource", [])}

    public, full = [], []
    for it in items:
        d = {}
        p = raw / "api" / f"{it['Id']}.json"
        detail_at = None
        if p.exists():
            j = json.loads(p.read_text())
            detail_at = j.get("_fetched_at")
            d = j.get("Data") if j.get("Success") else {}
        name = it["Name"]
        vm = VERSION_RE.search(name)
        base = VERSION_RE.sub("", name)
        nm = NAME_RE.match(base)
        url_t = (d or {}).get("UrlTemplate") or ""
        fhir_version = vm.group(1) if vm else (re.search(r"api/FHIR/(R4|STU3|DSTU2)/", url_t, re.I) or [None, None])[1]
        resource = nm.group("res") if nm and it["IsFhir"] else None
        op = nm.group("op") if nm and it["IsFhir"] else None
        variant = (nm.group("rest").strip()[1:-1] if nm and nm.group("rest").strip().startswith("(") else (nm.group("rest").strip() if nm else "")) or None
        root = (d or {}).get("Parameters") or {}
        req, resp = params(root.get("RequestRootType")), params(root.get("ResponseRootType"))
        desc = text((d or {}).get("Description"))
        audience, audience_basis = classify_audience((d or {}).get("UsageScopes"), (d or {}).get("SupportsOAuth2")) if d else ("D", "Specification unavailable")
        interaction = INTERACTIONS.get(op or "")
        if resource and resource in sandbox:
            sb = "supported" if (interaction in sandbox[resource] or (op or "").startswith("$")) else "resource supported; interaction not listed"
        elif resource:
            sb = "not in sandbox CapabilityStatement"
        else:
            sb = "not applicable (non-FHIR)" if not it["IsFhir"] else "unknown"
        if fhir_version != "R4" and resource:
            sb = "sandbox CapabilityStatement is R4 only; " + sb
        hay = f"{name}\n{desc}"
        domains = []
        for dom, rule in DOMAINS.items():
            if resource and resource in rule.get("res", []):
                domains.append(dom)
            elif any(re.search(k, hay, re.I) for k in rule.get("kw", [])):
                domains.append(dom)
        missing = [f for f, v in (("description", desc), ("http_method", (d or {}).get("HttpMethod")), ("url_template", url_t),
                                  ("request_parameters", req), ("response_structure", resp),
                                  ("sample_request", (d or {}).get("SampleRequest"))) if not v]
        status = "unavailable" if not d else ("complete" if not missing else "partial")
        scope_inferred = None
        if resource and audience == "A" and interaction:
            verb = "read" if interaction in ("read", "search-type", "vread") else "write"
            scope_inferred = f"patient/{resource}.{verb}"
        rec = {
            "epic_id": it["Id"], "name": name, "spec_url": SPEC_URL.format(id=it["Id"]),
            "is_fhir": it["IsFhir"], "item_type": it["ItemType"], "api_type": it.get("API_TypeName"),
            "categories": it.get("Categories") or [], "is_uscdi": it.get("IsUSCDI"),
            "certification_products": it.get("CertificationProducts") or [],
            "resource": resource, "interaction": op, "variant": variant, "fhir_version": fhir_version,
            "http_method": (d or {}).get("HttpMethod") or None, "url_template": url_t or None,
            "supports_oauth2": (d or {}).get("SupportsOAuth2") if d else None,
            "documented_audience": (d or {}).get("UsageScopes") or None,
            "performs_scope_validation": (d or {}).get("PerformsScopeValidation") if d else None,
            "access_class": audience, "access_basis": audience_basis,
            "smart_scope_documented": None,
            "smart_scope_inferred": scope_inferred,
            "request_parameter_names": flat_names(req), "response_element_names": flat_names(resp),
            "sandbox_support": sb, "womens_health_domains": domains,
            "has_description": bool(desc), "has_sample_request": bool((d or {}).get("SampleRequest")),
            "has_sample_response": bool((d or {}).get("SampleResponse")), "has_remarks": bool(text((d or {}).get("Remarks"))),
            "extraction_status": status, "missing_fields": missing,
            "listing_fetched_at": listing_at, "detail_fetched_at": detail_at,
            "provenance": {
                "epic": ["epic_id", "name", "is_fhir", "item_type", "api_type", "categories", "is_uscdi", "certification_products",
                         "http_method", "url_template", "supports_oauth2", "documented_audience", "performs_scope_validation",
                         "request_parameter_names", "response_element_names"],
                "derived": ["resource", "interaction", "variant", "fhir_version", "sandbox_support", "extraction_status", "missing_fields", "spec_url"],
                "femora": ["access_class", "access_basis", "smart_scope_inferred", "womens_health_domains"],
                "unavailable": ["smart_scope_documented"] + missing,
            },
        }
        public.append(rec)
        full.append({**rec, "description": desc, "request_parameters": req, "response_structure": resp,
                     "sample_request": text((d or {}).get("SampleRequest")), "sample_response": text((d or {}).get("SampleResponse")),
                     "remarks": text((d or {}).get("Remarks")), "change_log": text((d or {}).get("ChangeLog")),
                     "errors": (d or {}).get("Errors") or [], "banners": (d or {}).get("Banners") or []})

    built_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    meta = {"source": "https://fhir.epic.com/Specifications", "listing_endpoint": "https://fhir.epic.com/Specifications/Selections",
            "detail_endpoint": "https://fhir.epic.com/Specifications/Api?id={id}", "listing_fetched_at": listing_at,
            "built_at": built_at, "entries": len(public),
            "sandbox": {"fhir_base": "https://fhir.epic.com/interconnect-fhir-oauth/api/FHIR/R4",
                        "software": (cap or {}).get("software"), "fhirVersion": (cap or {}).get("fhirVersion"),
                        "capability_date": (cap or {}).get("date"), "resource_types": len(sandbox), "smart_configuration": smart},
            "licence_note": "Index of facts and links only. Epic's descriptions, examples and parameter documentation are not "
                            "redistributed (open.epic Terms of Use: distribute only by linking). Run the tools in "
                            "femora/tools/epic-catalogue to make a full private copy."}
    (out / "epic_api_catalogue.json").write_text(json.dumps({"meta": meta, "apis": public}, indent=1))
    (priv / "epic_api_catalogue_full.json").write_text(json.dumps({"meta": meta, "apis": full}, indent=1))

    cols = ["epic_id", "name", "resource", "interaction", "variant", "fhir_version", "http_method", "url_template", "api_type",
            "categories", "is_uscdi", "documented_audience", "access_class", "supports_oauth2", "smart_scope_inferred",
            "sandbox_support", "womens_health_domains", "request_parameter_names", "extraction_status", "missing_fields",
            "spec_url", "detail_fetched_at"]
    with open(out / "epic_api_catalogue.csv", "w", newline="", encoding="utf-8-sig") as f:   # BOM: Excel reads UTF-8
        w = csv.writer(f)
        w.writerow(cols)
        for r in public:
            w.writerow(["; ".join(map(str, r[c])) if isinstance(r[c], list) else ("" if r[c] is None else r[c]) for c in cols])

    write_reports(out, public, meta, sandbox, sandbox_params)
    print(json.dumps(stats(public), indent=1))
    return 0


def stats(rows: list[dict]) -> dict:
    C = collections.Counter
    dup = C((r["resource"], r["interaction"], r["variant"]) for r in rows if r["resource"])
    return {
        "entries": len(rows), "unique_ids": len({r["epic_id"] for r in rows}), "unique_names": len({r["name"] for r in rows}),
        "fhir": sum(r["is_fhir"] for r in rows), "non_fhir": sum(not r["is_fhir"] for r in rows),
        "by_version": dict(C(r["fhir_version"] or "none" for r in rows)),
        "by_status": dict(C(r["extraction_status"] for r in rows)),
        "by_access_class": dict(C(r["access_class"] for r in rows)),
        "r4_patient_facing": sum(r["access_class"] == "A" and r["fhir_version"] == "R4" for r in rows),
        "womens_health_related": sum(bool(r["womens_health_domains"]) for r in rows),
        "womens_health_related_r4_patient": sum(bool(r["womens_health_domains"]) and r["access_class"] == "A" and r["fhir_version"] == "R4" for r in rows),
        "same_operation_multiple_versions": sum(1 for k, v in dup.items() if v > 1),
        "missing_documented_scope": sum(r["smart_scope_documented"] is None for r in rows),
        "by_type": dict(C(r["api_type"] or "none" for r in rows)),
    }


def md_table(rows: list[list], head: list[str]) -> str:
    esc = lambda v: str(v if v is not None else "").replace("|", "\\|").replace("\n", " ")  # noqa: E731
    return "\n".join(["| " + " | ".join(head) + " |", "|" + "---|" * len(head)] + ["| " + " | ".join(esc(c) for c in r) + " |" for r in rows])


def link(r: dict) -> str:
    return f"[{r['epic_id']}]({r['spec_url']})"


def write_reports(out: pathlib.Path, rows: list[dict], meta: dict, sandbox: dict, sandbox_params: dict) -> None:
    s = stats(rows)
    hdr = (f"_Generated by `femora/tools/epic-catalogue/build.py` at {meta['built_at']} from Epic's public catalogue "
           f"(listing fetched {meta['listing_fetched_at']}). Facts and links only; follow each link for Epic's full "
           f"specification._\n\n")
    # 1. catalogue
    by_cat = collections.defaultdict(list)
    for r in rows:
        by_cat[(r["categories"] or ["(uncategorised)"])[0]].append(r)
    parts = [f"# Epic API catalogue — index\n\n{hdr}**{s['entries']} entries** ({s['fhir']} FHIR, {s['non_fhir']} other). "
             "Access class: A = patient-authorised (Epic documents Patients as an audience), B = clinician/administrative, "
             "C = backend only, D = unknown.\n"]
    for cat in sorted(by_cat):
        rs = sorted(by_cat[cat], key=lambda r: r["name"])
        parts.append(f"\n## {cat} ({len(rs)})\n\n" + md_table(
            [[link(r), r["name"], r["fhir_version"] or "", r["http_method"] or "", r["access_class"], r["extraction_status"]] for r in rs],
            ["Epic ID", "Name", "Version", "Method", "Access", "Extraction"]))
    (out / "epic_api_catalogue.md").write_text("\n".join(parts) + "\n")

    # 2. R4 inventory by resource
    r4 = [r for r in rows if r["fhir_version"] == "R4" and r["resource"]]
    by_res = collections.defaultdict(list)
    for r in r4:
        by_res[r["resource"]].append(r)
    inv = [f"# Epic FHIR R4 inventory\n\n{hdr}{len(r4)} R4 specifications across {len(by_res)} resources. The sandbox column comes from the "
           f"sandbox's own CapabilityStatement ({(meta['sandbox']['software'] or {}).get('name', '')} {(meta['sandbox']['software'] or {}).get('version', '')}, FHIR {meta['sandbox']['fhirVersion']}, "
           f"{meta['sandbox']['resource_types']} resource types).\n\n"]
    inv.append(md_table([[res, len(v), ", ".join(sorted({x['interaction'] for x in v})), sum(x["access_class"] == "A" for x in v),
                          ", ".join(sandbox.get(res, [])) or "not in sandbox",
                          ", ".join(sorted({x['variant'] for x in v if x['variant']}))[:300]]
                         for res, v in sorted(by_res.items())],
                        ["Resource", "Specs", "Interactions", "Patient-facing (A)", "Sandbox interactions", "Epic variants"]))
    (out / "epic_fhir_r4_inventory.md").write_text("".join(inv) + "\n")

    # 3. scope matrix
    sc = [f"# SMART scope matrix\n\n{hdr}"
          "**Epic does not document a SMART scope string per API.** Epic grants an app the APIs selected on its client "
          "registration (Build Apps); the scopes granted are returned in the token response's `scope` parameter. The "
          "`inferred` column is FEMORA's SMART v1 mapping (`patient/<Resource>.read` for read/search) and is unverified until "
          "a registered client receives a token. In the sandbox, `scope=openid` (plus `fhirUser`) is sufficient on the "
          "authorize request; `launch/patient` is used for standalone patient context.\n\n"]
    a = sorted([r for r in rows if r["access_class"] == "A" and r["fhir_version"] == "R4"], key=lambda r: r["name"])
    sc.append(f"## Patient-authorised R4 APIs ({len(a)})\n\n")
    sc.append(md_table([[link(r), r["name"], r["smart_scope_inferred"] or "", r["documented_audience"], "yes" if r["resource"] in FEMORA_V1 else ""]
                        for r in a], ["Epic ID", "Name", "Inferred SMART v1 scope", "Documented audience", "FEMORA v1"]))
    (out / "epic_smart_scope_matrix.md").write_text("".join(sc) + "\n")

    # 4. FEMORA integration matrix
    im = [f"# FEMORA × Epic integration matrix\n\n{hdr}Domains are matched by FEMORA on Epic's API names and descriptions "
          "(FEMORA's classification, not Epic's). Only R4, patient-authorised (class A) APIs are candidates for FEMORA's first "
          "release. A domain with no dedicated API is still listed, with where the data usually lives.\n\n"]
    for dom in DOMAINS:
        rs = sorted([r for r in rows if dom in r["womens_health_domains"]], key=lambda r: (r["access_class"], r["name"]))
        ra = [r for r in rs if r["access_class"] == "A" and r["fhir_version"] == "R4"]
        im.append(f"\n## {dom.replace('_', ' ').capitalize()} — {len(rs)} matching specs, {len(ra)} R4 patient-authorised\n\n")
        if not rs:
            im.append(f"_No Epic API names or describes this domain. Where the data lives: {WHERE.get(dom, 'see epic_api_gaps.md')}_\n")
            continue
        im.append(md_table([[link(r), r["name"], r["access_class"], r["sandbox_support"], "yes" if r["resource"] in FEMORA_V1 else ""]
                            for r in rs[:60]], ["Epic ID", "Name", "Access", "Sandbox", "FEMORA v1 resource"]))
        if len(rs) > 60:
            im.append(f"\n\n…and {len(rs) - 60} more in epic_api_catalogue.csv (filter womens_health_domains).\n")
        im.append("\n")
    (out / "femora_epic_integration_matrix.md").write_text("".join(im))

    # 5. gaps
    empty = [d for d in DOMAINS if not any(d in r["womens_health_domains"] for r in rows)]
    no_a = [d for d in DOMAINS if d not in empty and not any(d in r["womens_health_domains"] and r["access_class"] == "A" and r["fhir_version"] == "R4" for r in rows)]
    partial = [r for r in rows if r["extraction_status"] != "complete"]
    v1_missing_sandbox = [res for res in FEMORA_V1 if res not in sandbox]
    v1_no_r4_a = [res for res in FEMORA_V1 if not any(r["resource"] == res and r["fhir_version"] == "R4" and r["access_class"] == "A" for r in rows)]
    gp = [f"# Epic API gaps for FEMORA\n\n{hdr}",
          "## Domains with no matching Epic API\n\n" + ("\n".join(f"- **{d.replace('_', ' ')}** — {WHERE.get(d, 'no mapping recorded')}" for d in empty) or "- none") + "\n\n",
          "## Domains with matches but no R4 patient-authorised API\n\n" + ("\n".join(f"- {d.replace('_', ' ')}" for d in no_a) or "- none") + "\n\n",
          "## Facts Epic does not document per API\n\n- SMART scope strings (all entries): granted from the client registration, "
          "returned in the token response.\n- Sandbox availability per API: only resource-level support is published (CapabilityStatement) "
          "plus the test-patient table; per-API sandbox data must be found by calling it.\n- Whether a given Epic customer has licensed "
          "or enabled an API: organisation-specific.\n\n",
          f"## FEMORA v1 resources missing from the sandbox CapabilityStatement\n\n{', '.join(v1_missing_sandbox) or 'none'}\n\n",
          f"## FEMORA v1 resources with no R4 patient-authorised specification\n\n{', '.join(v1_no_r4_a) or 'none'} "
          "(listed in the sandbox CapabilityStatement, but Epic's catalogue only documents older FHIR versions; a patient app "
          "should expect it to be refused or empty).\n\n",
          f"## Incomplete or unavailable specifications ({len(partial)})\n\n"
          + md_table([[link(r), r["name"], r["extraction_status"], ", ".join(r["missing_fields"])] for r in partial],
                     ["Epic ID", "Name", "Status", "Missing"]) + "\n"]
    (out / "epic_api_gaps.md").write_text("".join(gp))

    # 6. extraction report
    rp = [f"# Epic catalogue extraction report\n\n{hdr}",
          "## Method\n\nThe Specifications page is a Knockout.js app. It loads the full list from `GET /Specifications/Selections` "
          "(one JSON response, no pagination; filtering is client-side) and each specification from `GET /Specifications/Api?id=<Id>`. "
          "Both are public and need no sign-in. `fetch.py` calls the same endpoints at about one request per second with backoff on "
          "429/5xx, caches every response, and can be re-run (`--refresh`) when Epic updates the catalogue. No authentication, access "
          "control or rate limit was bypassed. fhir.epic.com serves no robots.txt (404).\n\n",
          "## Counts\n\n" + md_table([[k, json.dumps(v) if isinstance(v, dict) else v] for k, v in s.items()], ["Measure", "Value"]) + "\n\n",
          "## Provenance labels\n\n- **epic**: copied from Epic's JSON.\n- **derived**: computed mechanically from Epic's data.\n"
          "- **femora**: FEMORA's judgement (access class, domains, inferred scopes).\n- **unavailable**: not published by Epic.\n\n",
          "## Licence\n\n" + meta["licence_note"] + "\n"]
    (out / "epic_api_extraction_report.md").write_text("".join(rp))


if __name__ == "__main__":
    raise SystemExit(main())
