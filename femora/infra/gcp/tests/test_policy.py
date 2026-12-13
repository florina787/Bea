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
    # Epic connector state (epic.tf), all behind var.epic_storage_enabled (default false). Cost reviewed in
    # docs/epic/EPIC_SANDBOX_INTEGRATION.md §7: free tier for Firestore, $0.06/month per KMS key version.
    "google_firestore_database", "google_firestore_field", "google_kms_key_ring", "google_kms_crypto_key",
    "google_kms_crypto_key_iam_member", "google_project_iam_member",
}
# Phase C (reviewed in docs/PHASE_C_REMOTE_INFERENCE.md): allowed in inference.tf only, and only behind enable_inference.
PHASE_C_RESOURCES = {
    "google_storage_bucket", "google_project_iam_custom_role", "google_pubsub_topic", "google_pubsub_topic_iam_member",
    "google_pubsub_subscription", "google_billing_budget", "google_firestore_database", "google_firestore_field",
    "google_project_iam_member",
}
INF = TF["inference.tf"]
BASE = "\n".join(v for k, v in TF.items() if k != "inference.tf")


def test_only_reviewed_resource_types():
    used = set(re.findall(r'^resource\s+"([a-z0-9_]+)"', BASE, re.M))
    assert used <= ALLOWED_RESOURCES, f"New resource types need cost review: {used - ALLOWED_RESOURCES}"
    used = set(re.findall(r'^resource\s+"([a-z0-9_]+)"', INF, re.M))
    assert used <= ALLOWED_RESOURCES | PHASE_C_RESOURCES, f"New resource types need cost review: {used - ALLOWED_RESOURCES - PHASE_C_RESOURCES}"


def test_no_paid_or_stateful_services():
    for banned in ("google_storage_bucket", "google_secret_manager", "google_pubsub", "google_billing"):
        assert f'resource "{banned}' not in BASE, banned
    for banned in ("google_sql_", "google_compute_instance", "google_vertex_ai", "google_container_cluster", "google_redis",
                   "google_compute_global_address", "google_compute_url_map", "google_compute_backend", "nvidia", "gpu",
                   "accelerator", "google_storage_bucket_object", "google_storage_bucket_iam"):
        assert banned not in ALL.lower(), banned


def test_cloud_run_scales_to_zero_and_is_capped():
    run = TF["run.tf"]
    assert re.search(r"min_instance_count\s*=\s*0", run)
    assert re.search(r"max_instance_count\s*=\s*1\b", run)
    assert re.search(r"cpu_idle\s*=\s*true", run), "request-based billing (CPU only during requests)"
    assert re.search(r"startup_cpu_boost\s*=\s*false", run)
    assert 'memory = "512Mi"' in run and 'cpu = "1"' in run
    assert 'var.enable_inference ? "300s" : "30s"' in run


def test_production_is_off_by_default():
    assert re.search(r'variable "enable_production"[^}]*default\s*=\s*false', TF["variables.tf"], re.S)


def test_least_privilege_iam():
    for role in ("roles/owner", "roles/editor", "roles/run.admin", "roles/iam.serviceAccountAdmin", "roles/resourcemanager", "roles/billing"):
        assert role not in ALL, role
    for grant in ("google_project_iam_binding", "google_project_iam_policy"):
        assert grant not in ALL, "no project-wide grants"
    # Exactly one project-level grant: Firestore data access, conditioned to the (default) database.
    grants = re.findall(r'resource "google_project_iam_member" "([a-z_]+)" \{(.*?)\n\}', ALL, re.S)
    assert [g[0] for g in grants] == ["runtime_firestore"]
    body = grants[0][1]
    assert 'role     = "roles/datastore.user"' in body and "databases/(default)" in body and "condition {" in body
    assert "for_each = local.firestore" in body, "one grant, shared by Phase C and the Epic connector"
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
    for marker in ("HF_TOKEN", "API_KEY", "password", "private_key", "HOSTED_INFERENCE_ENABLED", "secret_data"):
        assert marker.lower() not in ALL.lower(), marker
    # Public access for Muse: no allow-list, no Secret Manager, no secret references at all. The only allow-list is
    # the Epic sandbox connector's (personal records), and it never reaches the Muse/inference settings.
    assert "secret_key_ref" not in ALL and "secretmanager" not in ALL
    assert "allowlist" not in INF.lower()
    assert re.findall(r"[a-z_]*allowlist[a-z_]*", ALL.lower()) and set(re.findall(r"[a-z_]*allowlist[a-z_]*", ALL.lower())) <= {"epic_allowlist", "femora_epic_allowlist"}


def test_apis_are_not_disabled_on_destroy():
    assert "disable_on_destroy = false" in TF["apis.tf"]


# ---------- Phase C ----------

def test_phase_c_is_off_by_default_and_gated():
    assert re.search(r'variable "enable_inference"[^}]*default\s*=\s*false', TF["variables.tf"], re.S)
    assert re.search(r'variable "hosted_inference"[^}]*default\s*=\s*"off"', TF["variables.tf"], re.S)
    for m in re.finditer(r'^resource "([a-z0-9_]+)" "([a-z0-9_]+)" \{\n\s+for_each\s+=\s+([^\n]+)', INF, re.M):
        assert any(k in m.group(3) for k in ("local.inference", "var.enable_inference", "local.firestore")), m.group(2)
    assert len(re.findall(r'^resource ', INF, re.M)) == len(re.findall(r'^resource "[^"]+" "[^"]+" \{\n\s+for_each', INF, re.M))


def test_model_service_is_private_capped_and_cpu_only():
    llm = INF.split('resource "google_cloud_run_v2_service" "llm"')[1].split("\nresource ")[0]
    assert re.search(r"min_instance_count = 0", llm) and re.search(r"max_instance_count = 1\b", llm)
    assert 'cpu = "8", memory = "16Gi"' in llm and "cpu_idle          = true" in llm
    assert "max_instance_request_concurrency = 4" in llm and 'timeout                          = "300s"' in llm
    assert "allUsers" not in INF and "allAuthenticatedUsers" not in ALL
    invokers = re.findall(r'role\s+=\s+"roles/run.invoker"\n\s+member\s+=\s+([^\n]+)', INF)
    assert invokers == ["local.runtime_member", '"serviceAccount:${google_service_account.killswitch_push["staging"].email}"']


def test_killswitch_role_has_exactly_two_permissions():
    assert 'permissions = ["run.services.getIamPolicy", "run.services.setIamPolicy"]' in INF
    assert INF.count("google_project_iam_custom_role.killswitch") == 1   # bound once, on femora-llm-staging only


def test_budget_is_ten_dollars_at_most_and_feeds_the_kill_switch():
    v = TF["variables.tf"]
    assert re.search(r'variable "inference_budget_usd"[^}]*default\s*=\s*10\b', v, re.S)
    assert "var.inference_budget_usd <= 10" in v
    assert "pubsub_topic                     = google_pubsub_topic.budget" in INF
    assert '/v1/killswitch/budget' in INF and "oidc_token" in INF


def test_state_bucket_is_private_and_versioned():
    assert 'public_access_prevention    = "enforced"' in INF and "uniform_bucket_level_access = true" in INF
    assert re.search(r"versioning \{\n\s+enabled = true", INF) and "prevent_destroy = true" in INF


def test_llm_registry_keeps_two_images():
    assert "keep_count = 2" in INF


def test_no_billing_account_or_client_id_committed():
    assert not re.search(r"[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}\"", ALL.replace("012345-6789AB-CDEF01", ""))
    assert ".apps.googleusercontent.com\"" not in ALL.replace('endswith(var.google_client_id, ".apps.googleusercontent.com")', "")


def test_quota_store_is_firestore_on_staging_and_cap_follows_budget():
    run = TF["run.tf"]
    assert 'FEMORA_QUOTA_STORE                  = "firestore"' in run
    assert "FEMORA_MONTHLY_COMPUTE_CAP_USD      = tostring(var.inference_budget_usd)" in run
    assert 'point_in_time_recovery_enablement = "POINT_IN_TIME_RECOVERY_DISABLED"' in INF and 'deletion_policy                   = "ABANDON"' in INF


# ---------- Epic sandbox connector ----------

def test_epic_connector_is_off_by_default_staging_only_and_secretless():
    v, run = TF["variables.tf"], TF["run.tf"]
    assert re.search(r'variable "epic_mode"[^}]*default\s*=\s*"off"', v, re.S)
    assert 'value = each.key == "staging" ? var.epic_mode : "off"' in run, "production must never enable Epic"
    assert "EPIC_CLIENT_SECRET" not in ALL, "public client + PKCE: no Epic client secret in Terraform"
    assert "epic_redirect_uri" in run and "FEMORA_EPIC_ALLOWLIST" in run


def test_epic_storage_is_opt_in_and_protected():
    epic = TF["epic.tf"]
    for res in re.findall(r'^resource "([a-z0-9_]+)" "([a-z_]+)" \{\n(.*?)\n\}', epic, re.S | re.M):
        assert re.search(r"(count|for_each)\s*=\s*(local\.epic_storage|local\.epic_ttl_collections|var\.epic_storage_enabled)", res[2]), res[:2]
    assert re.search(r'variable "epic_storage_enabled"[^}]*default\s*=\s*false', TF["variables.tf"], re.S)
    assert 'resource "google_firestore_database"' not in epic, "Epic reuses the one (default) database in inference.tf"
    assert 'google_firestore_database.default["staging"].name' in epic
    assert re.search(r'firestore\s+= var.enable_inference \|\| var.epic_storage_enabled', INF)
    assert '"POINT_IN_TIME_RECOVERY_DISABLED"' in INF and '"DELETE_PROTECTION_ENABLED"' in INF
    assert 'protection_level = "SOFTWARE"' in epic and "prevent_destroy = true" in epic
    assert "ttl_config {}" in epic
    assert 'default     = "https://florina787.github.io/Bea/epic-callback.html"' in TF["variables.tf"]
    assert "/v1/epic/callback" not in TF["run.tf"], "the API must never be the OAuth redirect URI"
