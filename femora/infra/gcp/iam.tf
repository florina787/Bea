# Two service accounts, least privilege:
#  - femora-api-runtime: identity of the running container. It has NO project roles: the API calls no Google APIs.
#  - femora-deployer: used only by GitHub Actions (via Workload Identity Federation, no keys) to push images and
#    deploy new revisions of the FEMORA services. It can't create services, change IAM or touch billing.
resource "google_service_account" "runtime" {
  account_id   = "femora-api-runtime"
  display_name = "FEMORA API runtime (no roles)"
  depends_on   = [google_project_service.apis]
}

resource "google_service_account" "deployer" {
  account_id   = "femora-deployer"
  display_name = "FEMORA GitHub Actions deployer"
  depends_on   = [google_project_service.apis]
}

resource "google_artifact_registry_repository_iam_member" "deployer_push" {
  repository = google_artifact_registry_repository.femora.name
  location   = var.region
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.deployer.email}"
}

# Deploying a revision that runs as the runtime account requires actAs on that account only.
resource "google_service_account_iam_member" "deployer_acts_as_runtime" {
  service_account_id = google_service_account.runtime.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deployer.email}"
}

# Cloud Run's service agent pulls images from this repository.
resource "google_artifact_registry_repository_iam_member" "run_agent_pull" {
  repository = google_artifact_registry_repository.femora.name
  location   = var.region
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:service-${var.project_number}@serverless-robot-prod.iam.gserviceaccount.com"
  depends_on = [google_project_service.apis]
}
