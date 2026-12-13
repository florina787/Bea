"""FEMORA-authored SYNTHETIC FHIR R4 patient record. Not a real person, not copied from Epic.

Used for: backend tests (served by a mock Epic server), and the offline "synthetic sample" in the web app's My Health
Records page, so leadership can explore the experience even before Epic's sandbox registration is in place. Every
resource carries meta.source = "femora-synthetic" and the patient's name says it is synthetic."""
from __future__ import annotations

PATIENT_ID = "femora-synthetic-ava"
SOURCE = "femora-synthetic"
LOINC = "http://loinc.org"


def _meta(updated: str) -> dict:
    return {"lastUpdated": updated, "source": SOURCE}


def _lab(i: int, code: str, label: str, date: str, value: float, unit: str, low=None, high=None, ref_text: str = "",
         interp: str | None = None, category: str = "laboratory") -> dict:
    o = {"resourceType": "Observation", "id": f"obs-{i}", "meta": _meta(date + "T12:00:00Z"), "status": "final",
         "category": [{"coding": [{"system": "http://terminology.hl7.org/CodeSystem/observation-category", "code": category,
                                   "display": "Laboratory" if category == "laboratory" else "Vital Signs"}],
                       "text": "Laboratory" if category == "laboratory" else "Vital Signs"}],
         "code": {"coding": [{"system": LOINC, "code": code, "display": label}], "text": label},
         "subject": {"reference": f"Patient/{PATIENT_ID}"}, "effectiveDateTime": date + "T08:30:00Z", "issued": date + "T15:00:00Z",
         "valueQuantity": {"value": value, "unit": unit, "system": "http://unitsofmeasure.org", "code": unit}}
    if low is not None or high is not None or ref_text:
        rr: dict = {}
        if low is not None:
            rr["low"] = {"value": low, "unit": unit}
        if high is not None:
            rr["high"] = {"value": high, "unit": unit}
        if ref_text:
            rr["text"] = ref_text
        o["referenceRange"] = [rr]
    if interp:
        o["interpretation"] = [{"coding": [{"system": "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation", "code": interp}]}]
    return o


def resources() -> dict[str, list[dict]]:
    labs = [
        # TSH trend, mIU/L
        _lab(1, "3016-3", "TSH", "2024-03-14", 5.8, "mIU/L", 0.4, 4.0, interp="H"),
        _lab(2, "3016-3", "TSH", "2024-09-20", 3.1, "mIU/L", 0.4, 4.0),
        _lab(3, "3016-3", "TSH", "2025-06-11", 2.4, "mIU/L", 0.4, 4.0),
        _lab(4, "3016-3", "TSH", "2026-05-06", 4.6, "mIU/L", 0.4, 4.0),
        # Ferritin, ng/mL
        _lab(5, "2276-4", "Ferritin", "2025-01-22", 9, "ng/mL", 15, 150, interp="L"),
        _lab(6, "2276-4", "Ferritin", "2025-07-30", 18, "ng/mL", 15, 150),
        _lab(7, "2276-4", "Ferritin", "2026-05-06", 24, "ng/mL", 15, 150),
        # Haemoglobin, g/dL
        _lab(8, "718-7", "Hemoglobin", "2025-01-22", 10.9, "g/dL", 12.0, 15.5, interp="L"),
        _lab(9, "718-7", "Hemoglobin", "2026-05-06", 12.6, "g/dL", 12.0, 15.5),
        _lab(10, "4548-4", "Hemoglobin A1c", "2026-05-06", 5.4, "%", 4.0, 5.6),
        # No single numeric range for FSH/estradiol: the lab gives text only, so FEMORA cannot flag them.
        _lab(11, "15067-2", "FSH", "2026-05-06", 28.4, "mIU/mL", ref_text="Varies with cycle phase and menopausal status"),
        _lab(12, "2243-4", "Estradiol", "2026-05-06", 41, "pg/mL", ref_text="Varies with cycle phase and menopausal status"),
        # Old result (stale) above the lab's range
        _lab(13, "13457-7", "LDL cholesterol (calculated)", "2023-10-02", 142, "mg/dL", high=130),
    ]
    vitals = [
        _lab(20, "29463-7", "Body weight", "2025-06-11", 71.2, "kg", category="vital-signs"),
        _lab(21, "29463-7", "Body weight", "2026-05-06", 73.0, "kg", category="vital-signs"),
        {**_lab(22, "85354-9", "Blood pressure", "2026-05-06", 0, "mm[Hg]", category="vital-signs"),
         "valueQuantity": None,
         "component": [{"code": {"coding": [{"system": LOINC, "code": "8480-6", "display": "Systolic"}], "text": "Systolic"},
                        "valueQuantity": {"value": 128, "unit": "mm[Hg]"}},
                       {"code": {"coding": [{"system": LOINC, "code": "8462-4", "display": "Diastolic"}], "text": "Diastolic"},
                        "valueQuantity": {"value": 82, "unit": "mm[Hg]"}}]},
    ]
    for v in vitals:
        if v.get("valueQuantity") is None:
            v.pop("valueQuantity", None)

    def cond(i, text, code, onset, category="problem-list-item", status="active"):
        return {"resourceType": "Condition", "id": f"cond-{i}", "meta": _meta(onset + "T12:00:00Z"),
                "clinicalStatus": {"coding": [{"code": status}], "text": status.capitalize()},
                "verificationStatus": {"coding": [{"code": "confirmed"}], "text": "Confirmed"},
                "category": [{"coding": [{"code": category}], "text": "Problem List Item" if category == "problem-list-item" else "Encounter Diagnosis"}],
                "code": {"coding": [{"system": "http://snomed.info/sct", "code": code, "display": text}], "text": text},
                "subject": {"reference": f"Patient/{PATIENT_ID}"}, "onsetDateTime": onset, "recordedDate": onset}

    def med(i, text, authored, dosage, status="active", kind="MedicationRequest"):
        m = {"resourceType": kind, "id": f"med-{i}", "meta": _meta(authored + "T12:00:00Z"), "status": status,
             "medicationCodeableConcept": {"text": text}, "subject": {"reference": f"Patient/{PATIENT_ID}"}}
        if kind == "MedicationRequest":
            m |= {"intent": "order", "authoredOn": authored, "dosageInstruction": [{"text": dosage}]}
        else:
            m |= {"dateAsserted": authored, "dosage": [{"text": dosage}]}
        return m

    return {
        "Patient": [{"resourceType": "Patient", "id": PATIENT_ID, "meta": _meta("2026-05-06T12:00:00Z"),
                     "name": [{"use": "official", "text": "Ava Synthetic (FEMORA demo — not a real person)", "family": "Synthetic", "given": ["Ava"]}],
                     "gender": "female", "birthDate": "1978-04-19"}],
        "Observation": labs + vitals,
        "Condition": [cond(1, "Hypothyroidism", "40930008", "2024-03-20"),
                      cond(2, "Iron deficiency anemia", "87522002", "2025-01-25"),
                      cond(3, "Heavy menstrual bleeding", "386692008", "2024-11-08"),
                      cond(4, "Migraine without aura", "56097005", "2019-02-01", status="inactive"),
                      cond(5, "Hot flushes", "198436008", "2026-05-06", category="encounter-diagnosis")],
        "MedicationRequest": [med(1, "Levothyroxine 75 mcg tablet", "2024-03-20", "Take 1 tablet by mouth once daily before breakfast"),
                              med(2, "Ferrous sulfate 325 mg tablet", "2025-01-25", "Take 1 tablet by mouth every other day"),
                              med(3, "Sumatriptan 50 mg tablet", "2019-02-01", "Take 1 tablet at migraine onset; may repeat once after 2 hours", status="stopped")],
        "MedicationStatement": [med(4, "Vitamin D3 1000 unit capsule", "2025-06-11", "1 capsule daily", kind="MedicationStatement")],
        "AllergyIntolerance": [{"resourceType": "AllergyIntolerance", "id": "alg-1", "meta": _meta("2016-08-01T12:00:00Z"),
                                "clinicalStatus": {"coding": [{"code": "active"}], "text": "Active"},
                                "verificationStatus": {"coding": [{"code": "confirmed"}], "text": "Confirmed"},
                                "category": ["medication"], "criticality": "low",
                                "code": {"text": "Penicillins"}, "patient": {"reference": f"Patient/{PATIENT_ID}"},
                                "recordedDate": "2016-08-01", "reaction": [{"manifestation": [{"text": "Hives"}]}]}],
        "Procedure": [{"resourceType": "Procedure", "id": "proc-1", "meta": _meta("2025-07-30T12:00:00Z"), "status": "completed",
                       "code": {"text": "Cervical cytology (Pap) with HPV co-test"}, "subject": {"reference": f"Patient/{PATIENT_ID}"},
                       "performedDateTime": "2025-07-30"},
                      {"resourceType": "Procedure", "id": "proc-2", "meta": _meta("2024-11-15T12:00:00Z"), "status": "completed",
                       "code": {"text": "Pelvic ultrasound, transvaginal"}, "subject": {"reference": f"Patient/{PATIENT_ID}"},
                       "performedDateTime": "2024-11-15"}],
        "DiagnosticReport": [{"resourceType": "DiagnosticReport", "id": "rep-1", "meta": _meta("2026-05-06T15:00:00Z"), "status": "final",
                              "category": [{"text": "Laboratory"}], "code": {"text": "Thyroid, iron and hormone panel"},
                              "subject": {"reference": f"Patient/{PATIENT_ID}"}, "effectiveDateTime": "2026-05-06T08:30:00Z",
                              "issued": "2026-05-06T15:00:00Z",
                              "result": [{"reference": f"Observation/obs-{i}"} for i in (4, 7, 9, 10, 11, 12)]},
                             {"resourceType": "DiagnosticReport", "id": "rep-2", "meta": _meta("2024-11-16T12:00:00Z"), "status": "final",
                              "category": [{"text": "Imaging"}], "code": {"text": "Pelvic ultrasound report"},
                              "subject": {"reference": f"Patient/{PATIENT_ID}"}, "effectiveDateTime": "2024-11-15T10:00:00Z",
                              "issued": "2024-11-16T09:00:00Z",
                              "conclusion": "Synthetic report: uterus within normal size; no focal lesion described."}],
        "Encounter": [{"resourceType": "Encounter", "id": f"enc-{i}", "meta": _meta(d + "T12:00:00Z"), "status": "finished",
                       "class": {"code": "AMB", "display": "Ambulatory"}, "type": [{"text": t}],
                       "subject": {"reference": f"Patient/{PATIENT_ID}"}, "period": {"start": d + "T09:00:00Z", "end": d + "T09:30:00Z"},
                       "location": [{"location": {"display": "Synthetic Women's Health Clinic"}}]}
                      for i, d, t in ((1, "2024-03-20", "Office visit"), (2, "2025-01-25", "Office visit"), (3, "2026-05-06", "Annual wellness visit"))],
        "DocumentReference": [{"resourceType": "DocumentReference", "id": "doc-1", "meta": _meta("2026-05-06T16:00:00Z"),
                               "status": "current", "docStatus": "final", "type": {"text": "Progress note"},
                               "category": [{"text": "Clinical Note"}], "subject": {"reference": f"Patient/{PATIENT_ID}"},
                               "date": "2026-05-06T16:00:00Z", "author": [{"display": "Synthetic Clinician, MD"}],
                               "content": [{"attachment": {"contentType": "text/html", "url": "Binary/synthetic-note-1"}}]}],
    }


def coverage() -> dict[str, dict]:
    return {k: {"status": "ok" if v else "empty", "count": len(v), "pages": 1, "notes": []}
            for k, v in resources().items() if k != "Patient"}
