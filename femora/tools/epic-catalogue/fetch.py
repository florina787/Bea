#!/usr/bin/env python3
"""Step 1 of the Epic catalogue extraction: download the public catalogue and every specification, politely.

Uses the same public JSON endpoints the https://fhir.epic.com/Specifications page itself loads (no sign-in, no
credentials, nothing behind a login). Responses are cached in --raw so a re-run only fetches what is missing;
pass --refresh to re-download everything when Epic updates the catalogue.

    python3 fetch.py --raw ./raw            # ~0.8 s between requests; about 10 minutes for the full catalogue
    python3 build.py --raw ./raw --out ../../docs/epic
"""
from __future__ import annotations

import argparse
import json
import pathlib
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

BASE = "https://fhir.epic.com"
SANDBOX = BASE + "/interconnect-fhir-oauth/api/FHIR/R4"
UA = "FEMORA-catalogue-research/1.0 (public documentation index; low request rate)"


def get(path: str, tries: int = 4, absolute: bool = False, accept: str = "application/json") -> dict:
    req = urllib.request.Request(path if absolute else BASE + path, headers={
        "User-Agent": UA, "Accept": accept, "X-Requested-With": "XMLHttpRequest",
        "Referer": BASE + "/Specifications"})
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt < tries - 1:
                time.sleep(5 * (attempt + 1) ** 2)       # back off hard if Epic signals load
                continue
            return {"_http_error": e.code}
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt < tries - 1:
                time.sleep(5 * (attempt + 1))
                continue
            return {"_network_error": str(getattr(e, "reason", e))[:200]}
    return {"_network_error": "exhausted"}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", default="raw")
    ap.add_argument("--delay", type=float, default=0.8, help="seconds between requests")
    ap.add_argument("--refresh", action="store_true")
    ap.add_argument("--limit", type=int, default=0, help="only the first N specifications (testing)")
    a = ap.parse_args()
    raw = pathlib.Path(a.raw)
    (raw / "api").mkdir(parents=True, exist_ok=True)

    sel_path = raw / "selections.json"
    if a.refresh or not sel_path.exists():
        sel = get("/Specifications/Selections")
        if not sel.get("Success"):
            print("catalogue listing unavailable:", {k: v for k, v in sel.items() if k.startswith("_")}, file=sys.stderr)
            return 1
        sel["_fetched_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        sel_path.write_text(json.dumps(sel))
    # Sandbox discovery documents (public, unauthenticated): the CapabilityStatement shows which resources and
    # interactions the sandbox actually supports; the SMART configuration gives the OAuth endpoints.
    for name, url in (("sandbox_metadata.json", SANDBOX + "/metadata"),
                      ("sandbox_smart_configuration.json", SANDBOX + "/.well-known/smart-configuration")):
        if a.refresh or not (raw / name).exists():
            d = get(url, absolute=True, accept="application/fhir+json")
            if isinstance(d, dict) and not any(k.startswith("_") for k in d):
                (raw / name).write_text(json.dumps(d))
            time.sleep(a.delay)
    items = json.loads(sel_path.read_text())["Data"]["Items"]
    if a.limit:
        items = items[: a.limit]
    print(f"catalogue entries: {len(items)}", flush=True)

    fetched = failed = cached = 0
    for n, it in enumerate(items, 1):
        p = raw / "api" / f"{it['Id']}.json"
        if p.exists() and not a.refresh:
            cached += 1
            continue
        d = get(f"/Specifications/Api?id={it['Id']}")
        d["_fetched_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        p.write_text(json.dumps(d))
        ok = d.get("Success") is True and d.get("Data")
        fetched += 1
        failed += 0 if ok else 1
        if n % 50 == 0 or not ok:
            print(f"{n}/{len(items)} id={it['Id']} {'ok' if ok else 'UNAVAILABLE'}", flush=True)
        time.sleep(a.delay)
    print(f"done: fetched={fetched} cached={cached} unavailable={failed}", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
