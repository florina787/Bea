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


S = '["staging"]'
PUBLIC_ACCESS_CREATES = (
    [f'google_project_service.inference_apis["{a}.googleapis.com"]' for a in ("pubsub", "billingbudgets", "firestore")]
    + [f'google_firestore_field.quota_ttl["{c}"]' for c in ("inference_quota", "inference_spend")]
    + [f'google_service_account_iam_member.deployer_acts_as["{k}"]' for k in ("llm", "killswitch")]
    + [a + S for a in (
        "google_storage_bucket.tfstate", "google_firestore_database.default", "google_project_iam_member.runtime_firestore",
        "google_artifact_registry_repository.llm", "google_artifact_registry_repository_iam_member.llm_deployer_push",
        "google_artifact_registry_repository_iam_member.llm_run_agent_pull", "google_service_account.llm_runtime",
        "google_service_account.killswitch", "google_service_account.killswitch_push", "google_project_iam_custom_role.killswitch",
        "google_cloud_run_v2_service.llm", "google_cloud_run_v2_service_iam_member.llm_invoker_api",
        "google_cloud_run_v2_service_iam_member.llm_killswitch", "google_cloud_run_v2_service_iam_member.llm_deployer",
        "google_cloud_run_v2_service.killswitch", "google_cloud_run_v2_service_iam_member.killswitch_push_invoker",
        "google_cloud_run_v2_service_iam_member.killswitch_deployer", "google_pubsub_topic.budget",
        "google_pubsub_topic_iam_member.budget_publisher", "google_service_account_iam_member.pubsub_token_creator",
        "google_pubsub_subscription.killswitch", "google_billing_budget.inference")])


def test_public_access_plan_is_29_to_add_and_1_to_change(tmp_path):
    assert len(PUBLIC_ACCESS_CREATES) == 29
    plan = [(a, ["create"], None, {}) for a in PUBLIC_ACCESS_CREATES] + [OK[1]]
    code, out = run(tmp_path, plan)
    assert code == 0 and "29 to add, 1 to change, 0 to destroy" in out


def test_allow_list_secret_is_no_longer_expected(tmp_path):
    for extra in ['google_secret_manager_secret.leader_allowlist["staging"]',
                  'google_secret_manager_secret_iam_member.allowlist_reader["staging"]',
                  'google_project_service.inference_apis["secretmanager.googleapis.com"]']:
        code, out = run(tmp_path, OK + [(extra, ["create"], None, {})])
        assert code == 1 and "REFUSED" in out, extra


def test_audience_fix_changes_only_the_two_private_services(tmp_path):
    fix = [(f'google_cloud_run_v2_service.{n}["staging"]', ["update"], {"custom_audiences": None}, {"custom_audiences": ["u"]})
           for n in ("llm", "killswitch")]
    code, out = run(tmp_path, fix)
    assert code == 0 and "0 to add, 2 to change, 0 to destroy" in out and "custom_audiences" in out
