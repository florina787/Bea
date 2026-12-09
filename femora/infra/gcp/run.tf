# Cloud Run services. Cost controls are in the resource definitions:
#  - min_instance_count = 0 (scale to zero; nothing runs when idle)
#  - max_instance_count = 1 (bounds the worst case; see docs/GCP_COST_ANALYSIS.md)
#  - cpu_idle = true (request-based billing: CPU billed only while handling requests)
#  - startup_cpu_boost = false, 1 vCPU / 512 MiB, 30 s request timeout
locals {
  services = merge(
    { staging = { name = "femora-api-staging", env = "staging", origins = var.allowed_origins_staging } },
    var.enable_production ? { production = { name = "femora-api", env = "production", origins = var.allowed_origins_production } } : {}
  )
}

resource "google_cloud_run_v2_service" "api" {
  for_each            = local.services
  name                = each.value.name
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = false
  labels              = { app = "femora", env = each.value.env }

  template {
    service_account                  = google_service_account.runtime.email
    timeout                          = "30s"
    max_instance_request_concurrency = 40
    scaling {
      min_instance_count = 0
      max_instance_count = 1
    }
    containers {
      image = var.bootstrap_image
      resources {
        limits            = { cpu = "1", memory = "512Mi" }
        cpu_idle          = true
        startup_cpu_boost = false
      }
      env {
        name  = "FEMORA_ENV"
        value = each.value.env
      }
      env {
        name  = "FEMORA_ALLOWED_ORIGINS"
        value = each.value.origins
      }
      env {
        name  = "FEMORA_AUTH_AUDIENCES"
        value = "https://${each.value.name}-${var.project_number}.${var.region}.run.app"
      }
      env {
        name  = "FEMORA_OPERATOR_PRINCIPALS"
        value = google_service_account.deployer.email
      }
      env {
        name  = "FEMORA_RATE_LIMIT_PER_MINUTE"
        value = "60"
      }
      # Epic sandbox connector: staging only, off unless var.epic_mode = "sandbox" AND an operator turns on the
      # persistent switch (Firestore; absent = off). Public client + PKCE, so no client secret exists. State lives in
      # Firestore, tokens sealed by Cloud KMS; without var.epic_storage_enabled the connector reports "not ready".
      env {
        name  = "FEMORA_EPIC_MODE"
        value = each.key == "staging" ? var.epic_mode : "off"
      }
      env {
        name  = "FEMORA_EPIC_CLIENT_ID"
        value = each.key == "staging" ? var.epic_client_id : ""
      }
      env {
        name  = "FEMORA_EPIC_REDIRECT_URI"
        value = var.epic_redirect_uri
      }
      env {
        name  = "FEMORA_EPIC_STORE"
        value = each.key == "staging" && var.epic_storage_enabled ? "firestore" : "memory"
      }
      env {
        name  = "FEMORA_EPIC_FIRESTORE_PROJECT"
        value = each.key == "staging" && var.epic_storage_enabled ? var.project_id : ""
      }
      env {
        name  = "FEMORA_EPIC_KMS_KEY"
        value = each.key == "staging" && var.epic_storage_enabled ? google_kms_crypto_key.epic_tokens[0].id : ""
      }
      env {
        name  = "FEMORA_GOOGLE_CLIENT_IDS"
        value = each.key == "staging" ? var.epic_google_client_id : ""
      }
      env {
        name  = "FEMORA_EPIC_ALLOWLIST"
        value = each.key == "staging" ? var.epic_allowlist : ""
      }
      startup_probe {
        http_get {
          path = "/readyz"
        }
        initial_delay_seconds = 0
        period_seconds        = 3
        failure_threshold     = 10
        timeout_seconds       = 2
      }
      liveness_probe {
        http_get {
          path = "/healthz"
        }
        period_seconds    = 30
        failure_threshold = 3
        timeout_seconds   = 2
      }
    }
  }

  # CI deploys new images; Terraform owns everything else.
  lifecycle {
    ignore_changes = [template[0].containers[0].image, client, client_version, template[0].labels, template[0].revision]
  }
  depends_on = [google_project_service.apis, google_artifact_registry_repository_iam_member.run_agent_pull]
}

# The deployer may roll out new revisions of these services only (not create others, not change IAM).
resource "google_cloud_run_v2_service_iam_member" "deployer" {
  for_each = google_cloud_run_v2_service.api
  name     = each.value.name
  location = var.region
  role     = "roles/run.developer"
  member   = "serviceAccount:${google_service_account.deployer.email}"
}

resource "google_cloud_run_v2_service_iam_member" "public" {
  for_each = { for k, v in google_cloud_run_v2_service.api : k => v if(k == "staging" ? var.staging_public : true) }
  name     = each.value.name
  location = var.region
  role     = "roles/run.invoker"
  member   = "allUsers"
}
