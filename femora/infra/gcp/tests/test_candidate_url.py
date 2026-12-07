"""Regression tests for the candidate URL lookup used by the staging deploy (femora-gcp.yml).

An earlier gcloud --format filter silently returned an empty string, so the smoke tests ran against "".
"""
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "candidate-url.sh"
WORKFLOW = Path(__file__).resolve().parents[4] / ".github" / "workflows" / "femora-gcp.yml"
BASE = "https://femora-api-staging-ch6wyjoasa-nn.a.run.app"
CAND = "https://candidate---femora-api-staging-ch6wyjoasa-nn.a.run.app"

# In CI (GitHub sets CI=true) a missing jq must fail, not skip, so this check can never silently disappear.
pytestmark = pytest.mark.skipif(shutil.which("jq") is None and not os.environ.get("CI"), reason="jq not installed")


def run(desc):
    return subprocess.run(["bash", str(SCRIPT)], input=json.dumps(desc), capture_output=True, text=True)


def svc(traffic):
    return {"status": {"url": BASE, "traffic": traffic}}


def test_finds_tagged_candidate_among_other_entries():
    r = run(svc([
        {"percent": 100, "latestRevision": True, "revisionName": "femora-api-staging-00001-abc"},
        {"tag": "candidate", "revisionName": "femora-api-staging-00002-nax", "url": CAND},
    ]))
    assert r.returncode == 0, r.stderr
    assert r.stdout.strip() == CAND


@pytest.mark.parametrize("traffic", [
    [],
    [{"percent": 100, "revisionName": "r1"}],
    [{"tag": "other", "revisionName": "r2", "url": "https://other---x.a.run.app"}],
    [{"tag": "candidate", "revisionName": "r2"}],
])
def test_fails_loudly_when_no_candidate_url(traffic):
    r = run(svc(traffic))
    assert r.returncode != 0
    assert r.stdout == ""
    assert "candidate" in r.stderr


def test_fails_when_traffic_missing():
    r = run({"status": {"url": BASE}})
    assert r.returncode != 0 and r.stdout == ""


def test_rejects_non_candidate_url():
    r = run(svc([{"tag": "candidate", "url": "https://evil.example"}]))
    assert r.returncode != 0


def test_workflow_uses_script_and_gates_traffic():
    wf = WORKFLOW.read_text()
    assert "scripts/candidate-url.sh" in wf
    assert "filter(tag=candidate)" not in wf
    # traffic only moves after the smoke-test step
    assert wf.index("Smoke-test the candidate") < wf.index("--to-latest")
    for check in ["/v1/health", "/v1/muse/status", "evil.example", "/v1/ops/whoami", "= 413", "= 401", "= 200"]:
        assert check in wf, check
