import json
import subprocess
import sys
from pathlib import Path

SCRIPT = Path(__file__).parents[1] / "scripts" / "plan-summary.py"


def run(tmp_path, changes):
    p = tmp_path / "plan.json"
    p.write_text(json.dumps({"resource_changes": [{"address": a, "change": {"actions": act, "before": b, "after": c}} for a, act, b, c in changes]}))
    r = subprocess.run([sys.executable, str(SCRIPT), str(p)], capture_output=True, text=True)
    return r.returncode, r.stdout


OK = [('google_cloud_run_v2_service.llm["staging"]', ["create"], None, {"name": "x"}),
      ('google_cloud_run_v2_service.api["staging"]', ["update"], {"timeout": "30s", "secret": "S3CRET"}, {"timeout": "300s", "secret": "S3CRET2"}),
      ('google_service_account.runtime', ["no-op"], {}, {})]


def test_expected_plan_passes_and_prints_no_values(tmp_path):
    code, out = run(tmp_path, OK)
    assert code == 0 and "1 to add, 1 to change, 0 to destroy" in out
    assert "secret, timeout" in out and "S3CRET" not in out and "300s" not in out


def test_destroy_replace_or_unexpected_change_is_refused(tmp_path):
    for extra in [('google_service_account.runtime', ["delete"], {}, None),
                  ('google_cloud_run_v2_service.api["staging"]', ["delete", "create"], {}, {}),
                  ('google_artifact_registry_repository.femora', ["update"], {"a": 1}, {"a": 2}),
                  ('google_compute_instance.surprise', ["create"], None, {})]:
        code, out = run(tmp_path, OK + [extra])
        assert code == 1 and "REFUSED" in out, extra
