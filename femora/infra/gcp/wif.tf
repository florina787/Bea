# Workload Identity Federation: GitHub Actions exchanges its short-lived OIDC token for a short-lived Google token.
# No service-account keys exist. Only jobs in florina787/Bea (matched by immutable numeric IDs) that run in the
# protected GitHub environments "gcp-staging" / "gcp-production" can impersonate the deployer.
resource "google_iam_workload_identity_pool" "github" {
  workload_identity_pool_id = "github"
  display_name              = "GitHub Actions"
  depends_on                = [google_project_service.apis]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "femora-bea"
  display_name                       = "florina787/Bea"
  attribute_mapping = {
    "google.subject"                = "assertion.sub"
    "attribute.repository_id"       = "assertion.repository_id"
    "attribute.repository_owner_id" = "assertion.repository_owner_id"
    "attribute.environment"         = "assertion.environment"
  }
  attribute_condition = "assertion.repository_id == '${var.github_repository_id}' && assertion.repository_owner_id == '${var.github_owner_id}' && assertion.environment in ['gcp-staging', 'gcp-production']"
  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

locals {
  pool                = "projects/${var.project_number}/locations/global/workloadIdentityPools/${google_iam_workload_identity_pool.github.workload_identity_pool_id}"
  deploy_environments = var.enable_production ? ["gcp-staging", "gcp-production"] : ["gcp-staging"]
}

resource "google_service_account_iam_member" "github_impersonates_deployer" {
  for_each           = toset(local.deploy_environments)
  service_account_id = google_service_account.deployer.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${local.pool}/attribute.environment/${each.value}"
}
