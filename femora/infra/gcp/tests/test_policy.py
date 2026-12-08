"""Static cost and security guardrails for the Terraform. These fail CI if a change would add a paid or
risky resource without a deliberate edit to this file (which a reviewer will see)."""
import re
from pathlib import Path

TF = {p.name: p.read_text() for p in Path(__file__).parents[1].glob("*.tf")}
ALL = "\n".join(TF.values())

ALLOWED_RESOURCES = {
    "google_project_service", "google_artifact_registry_repository", "google_artifact_registry_repository_iam_member",
    "google_service_account", "google_service_account_iam_member", "google_iam_workload_identity_pool",
    "google_iam_workload_identity_pool_provider", "google_cloud_run_v2_service", "google_cloud_run_v2_service_iam_member",
}


def test_only_reviewed_resource_types():
    used = set(re.findall(r'^resource\s+"([a-z0-9_]+)"', ALL, re.M))
    assert used <= ALLOWED_RESOURCES, f"New resource types need cost review: {used - ALLOWED_RESOURCES}"


def test_no_paid_or_stateful_services():
    for banned in ("google_sql_", "google_compute_instance", "google_vertex_ai", "google_container_cluster", "google_redis",
                   "google_compute_global_address", "google_compute_url_map", "google_compute_backend", "google_storage_bucket",
                   "google_secret_manager", "nvidia", "gpu", "accelerator"):
        assert banned not in ALL.lower(), banned


def test_cloud_run_scales_to_zero_and_is_capped():
    run = TF["run.tf"]
    assert re.search(r"min_instance_count\s*=\s*0", run)
    assert re.search(r"max_instance_count\s*=\s*1\b", run)
    assert re.search(r"cpu_idle\s*=\s*true", run), "request-based billing (CPU only during requests)"
    assert re.search(r"startup_cpu_boost\s*=\s*false", run)
    assert 'memory = "512Mi"' in run and 'cpu = "1"' in run
    assert 'timeout                          = "30s"' in run


def test_production_is_off_by_default():
    assert re.search(r'variable "enable_production"[^}]*default\s*=\s*false', TF["variables.tf"], re.S)


def test_least_privilege_iam():
    for role in ("roles/owner", "roles/editor", "roles/run.admin", "roles/iam.serviceAccountAdmin", "roles/resourcemanager", "roles/billing"):
        assert role not in ALL, role
    assert "google_project_iam" not in ALL, "no project-wide grants"
    # allUsers only as Cloud Run invoker, never on accounts or the registry
    for m in re.finditer(r'resource "([a-z0-9_]+)"[^{]*\{([^}]*)allUsers', ALL):
        assert m.group(1) == "google_cloud_run_v2_service_iam_member"


def test_workload_identity_is_pinned_to_repo_and_protected_environments():
    wif = TF["wif.tf"]
    assert "assertion.repository_id ==" in wif and "assertion.repository_owner_id ==" in wif
    assert "assertion.environment in ['gcp-staging', 'gcp-production']" in wif
    assert "google_service_account_key" not in ALL, "no long-lived keys"


def test_registry_cleanup_keeps_storage_in_free_tier():
    reg = TF["registry.tf"]
    assert "keep_count = 3" in reg and "cleanup_policy_dry_run = false" in reg


def test_no_secrets_or_hosted_inference_config():
    for marker in ("HF_TOKEN", "API_KEY", "password", "private_key", "HOSTED_INFERENCE_ENABLED", "secret_key_ref"):
        assert marker.lower() not in ALL.lower(), marker


def test_apis_are_not_disabled_on_destroy():
    assert "disable_on_destroy = false" in TF["apis.tf"]


def test_epic_connector_is_off_by_default_staging_only_and_secretless():
    v, run = TF["variables.tf"], TF["run.tf"]
    assert re.search(r'variable "epic_mode"[^}]*default\s*=\s*"off"', v, re.S)
    assert 'value = each.key == "staging" ? var.epic_mode : "off"' in run, "production must never enable Epic"
    assert "EPIC_CLIENT_SECRET" not in ALL, "public client + PKCE: no Epic client secret in Terraform"
    assert "/v1/epic/callback" in run
