"""Writes the web app's offline synthetic sample (femora/web/src/modules/records/sampleProfile.json) by running the
FEMORA-authored synthetic FHIR record through the same normaliser the Epic connector uses. Deterministic output.

    cd femora/backend && python scripts/build_records_sample.py"""
import json
import pathlib
import sys
from datetime import date

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from app.epic.normalise import build_profile  # noqa: E402
from app.epic.synthetic import coverage, resources  # noqa: E402

OUT = pathlib.Path(__file__).resolve().parents[2] / "web" / "src" / "modules" / "records" / "sampleProfile.json"


def main() -> None:
    r = resources()
    prof = build_profile(r["Patient"][0], {k: v for k, v in r.items() if k != "Patient"}, coverage(),
                         source_kind="femora-synthetic-sample", source_label="FEMORA synthetic sample record (offline, not from Epic)",
                         fhir_base="", organisation="FEMORA synthetic sample", retrieved_at="2026-12-08T00:00:00+00:00",
                         today=date(2026, 12, 8))
    OUT.write_text(json.dumps(prof, indent=1) + "\n")
    print(OUT, len(prof["labs"]), "labs", len(prof["timeline"]), "timeline items")


if __name__ == "__main__":
    main()
