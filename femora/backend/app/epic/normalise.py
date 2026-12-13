"""FHIR R4 → FEMORA personal health profile (schema femora.health-profile/1).

Deterministic and lossless where it matters: every item keeps its source resource type and ID, the source's
lastUpdated, clinical dates exactly as recorded, units and reference ranges as the lab reported them. Nothing is
inferred that the record does not say: a value is flagged high/low only from the record's own interpretation code or
its own reference range, and the basis is recorded. Missing data is reported, not filled in."""
from __future__ import annotations

import re
from datetime import date, datetime, timezone

SCHEMA = "femora.health-profile/1"
INTERP = {"H": "high", "HH": "high", "HU": "high", ">": "high", "L": "low", "LL": "low", "LU": "low", "<": "low",
          "N": "normal", "A": "abnormal", "AA": "abnormal"}


def _cc_text(cc: dict | None) -> str:
    if not cc:
        return ""
    return cc.get("text") or next((c.get("display") for c in cc.get("coding", []) or [] if c.get("display")), "") or \
        next((c.get("code") for c in cc.get("coding", []) or [] if c.get("code")), "")


def _codes(cc: dict | None) -> list[dict]:
    return [{k: c[k] for k in ("system", "code", "display") if c.get(k)} for c in (cc or {}).get("coding", []) or []][:5]


def _first_cc(lst) -> dict | None:
    return (lst or [None])[0]


def _src(r: dict, source: str) -> dict:
    return {"resource": r.get("resourceType"), "id": r.get("id"), "last_updated": (r.get("meta") or {}).get("lastUpdated"),
            "source": (r.get("meta") or {}).get("source") or source}


def _period_start(p: dict | None) -> str | None:
    return (p or {}).get("start")


def _qty(q: dict | None) -> dict | None:
    if not q or q.get("value") is None:
        return None
    return {"value": q.get("value"), "unit": q.get("unit") or q.get("code") or "", "comparator": q.get("comparator")}


def _ref(o: dict) -> dict | None:
    rr = _first_cc(o.get("referenceRange"))
    if not rr:
        return None
    low, high = _qty(rr.get("low")), _qty(rr.get("high"))
    out = {"low": low["value"] if low else None, "high": high["value"] if high else None,
           "unit": (low or high or {}).get("unit") or "", "text": rr.get("text") or ""}
    return out if any(v not in (None, "") for v in out.values()) else None


def _flag(o: dict, value: dict | None, ref: dict | None) -> tuple[str, str]:
    for i in o.get("interpretation", []) or []:
        for c in i.get("coding", []) or []:
            if c.get("code") in INTERP:
                return INTERP[c["code"]], "interpretation"
    if value and isinstance(value.get("value"), (int, float)) and ref and (ref["low"] is not None or ref["high"] is not None):
        if ref["unit"] and value["unit"] and ref["unit"] != value["unit"]:
            return "unknown", "reference-range-unit-mismatch"
        v = value["value"]
        if ref["high"] is not None and v > ref["high"]:
            return "high", "reference-range"
        if ref["low"] is not None and v < ref["low"]:
            return "low", "reference-range"
        return "normal", "reference-range"
    return "unknown", "none"


def _obs(o: dict, source: str) -> dict:
    value = _qty(o.get("valueQuantity"))
    vtext = o.get("valueString") or _cc_text(o.get("valueCodeableConcept")) or ""
    ref = _ref(o)
    flag, basis = _flag(o, value, ref)
    comps = []
    for c in o.get("component", []) or []:
        cv = _qty(c.get("valueQuantity"))
        comps.append({"label": _cc_text(c.get("code")), "codes": _codes(c.get("code")), "value": cv,
                      "text": c.get("valueString") or _cc_text(c.get("valueCodeableConcept")) or ""})
    return {"label": _cc_text(o.get("code")) or "Unnamed observation", "codes": _codes(o.get("code")),
            "category": [_cc_text(c) for c in o.get("category", []) or []],
            "value": value, "value_text": vtext, "components": comps, "reference_range": ref,
            "flag": flag, "flag_basis": basis, "status": o.get("status"),
            "date": o.get("effectiveDateTime") or _period_start(o.get("effectivePeriod")) or o.get("issued"),
            "issued": o.get("issued"), "src": _src(o, source)}


def _med_text(m: dict) -> str:
    return _cc_text(m.get("medicationCodeableConcept")) or ((m.get("medicationReference") or {}).get("display") or "Medication (name not provided)")


def _dosage(m: dict) -> str:
    d = _first_cc(m.get("dosageInstruction") or m.get("dosage"))
    return (d or {}).get("text") or (d or {}).get("patientInstruction") or ""


def _trend_key(o: dict) -> str | None:
    loinc = next((c.get("code") for c in (o["codes"] or []) if "loinc" in (c.get("system") or "")), None)
    if o["value"] is None or not isinstance(o["value"]["value"], (int, float)):
        return None
    return f"{loinc or o['label'].lower()}|{o['value']['unit']}"


def _day(s: str | None) -> str:
    return (s or "")[:10]


def age_on(birth: str | None, today: date) -> int | None:
    if not birth or not re.match(r"^\d{4}-\d{2}-\d{2}$", birth):
        return None
    b = date.fromisoformat(birth)
    return today.year - b.year - ((today.month, today.day) < (b.month, b.day))


def build_profile(patient: dict, data: dict[str, list[dict]], coverage: dict[str, dict], *, source_kind: str,
                  source_label: str, fhir_base: str, organisation: str, retrieved_at: str | None = None,
                  today: date | None = None) -> dict:
    retrieved_at = retrieved_at or datetime.now(timezone.utc).isoformat(timespec="seconds")
    today = today or date.fromisoformat(retrieved_at[:10])
    src = organisation
    obs = [_obs(o, src) for o in data.get("Observation", [])]
    labs = [o for o in obs if any(c.lower() in ("laboratory", "lab") for c in o["category"])]
    vitals = [o for o in obs if any("vital" in c.lower() for c in o["category"])]
    other = [o for o in obs if o not in labs and o not in vitals]

    trends: dict[str, dict] = {}
    for o in labs + vitals:
        k = _trend_key(o)
        if k and o["date"]:
            t = trends.setdefault(k, {"key": k, "label": o["label"], "unit": o["value"]["unit"],
                                      "reference_range": o["reference_range"], "points": []})
            t["points"].append({"date": o["date"], "value": o["value"]["value"], "flag": o["flag"], "src": o["src"]})
    lab_trends = []
    for t in trends.values():
        t["points"].sort(key=lambda p: p["date"])
        if len(t["points"]) >= 2:
            lab_trends.append(t)

    conditions = [{"label": _cc_text(c.get("code")) or "Unnamed condition", "codes": _codes(c.get("code")),
                   "clinical_status": _cc_text(c.get("clinicalStatus")), "verification": _cc_text(c.get("verificationStatus")),
                   "category": [_cc_text(x) for x in c.get("category", []) or []],
                   "onset": c.get("onsetDateTime") or _period_start(c.get("onsetPeriod")) or c.get("onsetString"),
                   "recorded": c.get("recordedDate"), "src": _src(c, src)} for c in data.get("Condition", [])]
    meds = [{"label": _med_text(m), "kind": m.get("resourceType"), "status": m.get("status"), "intent": m.get("intent"),
             "authored": m.get("authoredOn") or m.get("dateAsserted"),
             "period": m.get("effectivePeriod") or ((m.get("dispenseRequest") or {}).get("validityPeriod")),
             "dosage": _dosage(m), "src": _src(m, src)}
            for m in data.get("MedicationRequest", []) + data.get("MedicationStatement", [])]
    allergies = [{"label": _cc_text(a.get("code")) or "Unnamed allergy", "clinical_status": _cc_text(a.get("clinicalStatus")),
                  "verification": _cc_text(a.get("verificationStatus")), "criticality": a.get("criticality"),
                  "category": a.get("category") or [],
                  "reactions": [m for r in a.get("reaction", []) or [] for m in [_cc_text(x) for x in r.get("manifestation", []) or []] if m],
                  "recorded": a.get("recordedDate") or a.get("onsetDateTime"), "src": _src(a, src)} for a in data.get("AllergyIntolerance", [])]
    procedures = [{"label": _cc_text(p.get("code")) or "Unnamed procedure", "status": p.get("status"),
                   "date": p.get("performedDateTime") or _period_start(p.get("performedPeriod")) or p.get("performedString"),
                   "category": _cc_text(p.get("category")), "src": _src(p, src)} for p in data.get("Procedure", [])]
    reports = [{"label": _cc_text(r.get("code")) or "Unnamed report", "status": r.get("status"),
                "category": [_cc_text(c) for c in r.get("category", []) or []],
                "date": r.get("effectiveDateTime") or _period_start(r.get("effectivePeriod")), "issued": r.get("issued"),
                "conclusion": r.get("conclusion") or "", "result_count": len(r.get("result", []) or []),
                "src": _src(r, src)} for r in data.get("DiagnosticReport", [])]
    encounters = [{"label": _cc_text(_first_cc(e.get("type"))) or (e.get("class") or {}).get("display") or "Encounter",
                   "class": (e.get("class") or {}).get("code"), "status": e.get("status"),
                   "date": _period_start(e.get("period")), "end": (e.get("period") or {}).get("end"),
                   "location": ((_first_cc(e.get("location")) or {}).get("location") or {}).get("display"),
                   "src": _src(e, src)} for e in data.get("Encounter", [])]
    documents = [{"label": _cc_text(d.get("type")) or "Clinical document", "status": d.get("status"),
                  "doc_status": d.get("docStatus"), "date": d.get("date") or _period_start((d.get("context") or {}).get("period")),
                  "category": [_cc_text(c) for c in d.get("category", []) or []],
                  "author": (_first_cc(d.get("author")) or {}).get("display"),
                  "content_types": sorted({(c.get("attachment") or {}).get("contentType", "") for c in d.get("content", []) or []} - {""}),
                  "src": _src(d, src)} for d in data.get("DocumentReference", [])]

    timeline = []
    for kind, items, dkey in (("lab", labs, "date"), ("vital", vitals, "date"), ("condition", conditions, "onset"),
                              ("medication", meds, "authored"), ("allergy", allergies, "recorded"),
                              ("procedure", procedures, "date"), ("report", reports, "date"),
                              ("encounter", encounters, "date"), ("document", documents, "date")):
        for it in items:
            d = it.get(dkey) or (it.get("recorded") if kind == "condition" else None)
            if d and re.match(r"^\d{4}", str(d)):
                timeline.append({"date": d, "kind": kind, "label": it["label"], "src": it["src"]})
    timeline.sort(key=lambda t: t["date"], reverse=True)

    name = _first_cc(patient.get("name")) or {}
    display = name.get("text") or " ".join([*(name.get("given") or []), name.get("family") or ""]).strip() or "Patient"
    missing = [f"{res}: {c['status']}" for res, c in coverage.items() if c["status"] in ("forbidden", "unsupported", "error")]
    missing += [f"{res}: no records" for res, c in coverage.items() if c["status"] == "empty"]
    missing += [f"{res}: more records exist than were retrieved" for res, c in coverage.items() if c["status"] == "truncated"]
    return {
        "schema": SCHEMA,
        "source": {"kind": source_kind, "label": source_label, "fhir_base": fhir_base, "organisation": organisation, "synthetic": True},
        "retrieved_at": retrieved_at,
        "patient": {"display_name": display, "gender": patient.get("gender"), "birth_date": patient.get("birthDate"),
                    "age_years": age_on(patient.get("birthDate"), today), "src": _src(patient, src)},
        "labs": sorted(labs, key=lambda o: o["date"] or "", reverse=True),
        "vitals": sorted(vitals, key=lambda o: o["date"] or "", reverse=True),
        "other_observations": other,
        "lab_trends": sorted(lab_trends, key=lambda t: t["label"]),
        "conditions": conditions, "medications": sorted(meds, key=lambda m: m["authored"] or "", reverse=True),
        "allergies": allergies, "procedures": procedures, "reports": reports, "encounters": encounters, "documents": documents,
        "timeline": timeline[:300], "coverage": coverage, "missing": missing,
    }


def coverage_dict(outcomes: dict) -> dict[str, dict]:
    return {k: {"status": o.status, "count": o.count, "pages": o.pages, "notes": o.notes} for k, o in outcomes.items()}
