# Phase C: private CPU inference for Muse (staging only). Everything here is created only when
# enable_inference = true, which needs the owner's approval of the exact `terraform plan` (docs/PHASE_C_REMOTE_INFERENCE.md).
#
#  femora-llm-staging   private Cloud Run service: Ollama (CPU) + qwen3-vl:2b-instruct, 8 vCPU / 16 GiB, min 0 / max 1.
#                       Only femora-api-runtime may invoke it. No public (all-users) binding, ever.
#  femora-killswitch    private Cloud Run service (the backend image, FEMORA_ROLE=killswitch). The $10 budget publishes to
#                       Pub/Sub, which pushes to it; it removes femora-api-runtime's invoker binding on femora-llm-staging.
#  tfstate bucket       remote Terraform state (versioned, Montréal, public access prevented).
#  Firestore            persistent daily usage counters and the monthly compute meter (no conversation content).
#  Public access: anyone with a verified Google account may sign in; there is no allow-list and no Secret Manager.
locals {
  inference = var.enable_inference ? { staging = true } : {}
  # The (default) Firestore database and its narrow grant serve both Phase C and the Epic connector.
  firestore      = var.enable_inference || var.epic_storage_enabled ? { staging = true } : {}
  llm_name       = "femora-llm-staging"
  killswitch     = "femora-killswitch"
  runtime_member = "serviceAccount:${google_service_account.runtime.email}"
  llm_url        = "https://${local.llm_name}-${var.project_number}.${var.region}.run.app"
  killswitch_url = "https://${local.killswitch}-${var.project_number}.${var.region}.run.app"
}

resource "google_project_service" "inference_apis" {
  for_each           = var.enable_inference ? toset(["pubsub.googleapis.com", "billingbudgets.googleapis.com", "firestore.googleapis.com"]) : toset([])
  service            = each.value
  disable_on_destroy = false
}

# ---------- remote state ----------
resource "google_storage_bucket" "tfstate" {
  for_each                    = local.inference
  name                        = "${var.project_id}-tfstate"
  location                    = var.region
  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false
  versioning {
    enabled = true
  }
  lifecycle_rule {
    condition {
      num_newer_versions = 20
      with_state         = "ARCHIVED"
    }
    action {
      type = "Delete"
    }
  }
  lifecycle {
    prevent_destroy = true
  }
}

# ---------- persistent limits and the monthly compute meter (app/quota.py) ----------
# Firestore Native (default) database in Montréal. Free tier: 50k reads, 20k writes, 20k deletes per day and 1 GiB, for
# one database per project. Expected use: about 4 writes and 2 reads per reply. Shared with the Epic connector (epic.tf):
# ONE resource, created if either feature is on, keyed "staging" so the live address never changes.
resource "google_firestore_database" "default" {
  for_each                          = local.firestore
  name                              = "(default)"
  location_id                       = var.region
  type                              = "FIRESTORE_NATIVE"
  concurrency_mode                  = "OPTIMISTIC"
  point_in_time_recovery_enablement = "POINT_IN_TIME_RECOVERY_DISABLED"
  delete_protection_state           = "DELETE_PROTECTION_ENABLED"
  deletion_policy                   = "ABANDON"
  depends_on                        = [google_project_service.inference_apis, google_project_service.epic]
}

# TTL deletes old counters (daily: 3 days; monthly meter: 62 days). No single-field index is needed.
resource "google_firestore_field" "quota_ttl" {
  for_each   = var.enable_inference ? toset(["inference_quota", "inference_spend"]) : toset([])
  database   = google_firestore_database.default["staging"].name
  collection = each.value
  field      = "expire_at"
  ttl_config {}
  index_config {}
}

# Firestore has no per-database IAM resource: a project-level grant narrowed by an IAM condition to the (default)
# database. The only project-level grant in this configuration (tests/test_policy.py checks it).
resource "google_project_iam_member" "runtime_firestore" {
  for_each = local.firestore
  project  = var.project_id
  role     = "roles/datastore.user"
  member   = local.runtime_member
  condition {
    title      = "femora-default-database-only"
    expression = "resource.name.startsWith(\"projects/${var.project_id}/databases/(default)\")"
  }
}

# ---------- images ----------
resource "google_artifact_registry_repository" "llm" {
  for_each               = local.inference
  repository_id          = "femora-llm"
  location               = var.region
  format                 = "DOCKER"
  description            = "femora-llm images (Ollama CPU + pinned model, about 2 GB each)"
  cleanup_policy_dry_run = false
  cleanup_policies {
    id     = "keep-newest-2"
    action = "KEEP"
    most_recent_versions {
      keep_count = 2
    }
  }
  cleanup_policies {
    id     = "delete-older-than-1-day"
    action = "DELETE"
    condition {
      older_than = "86400s"
    }
  }
  depends_on = [google_project_service.apis]
}

resource "google_artifact_registry_repository_iam_member" "llm_deployer_push" {
  for_each   = local.inference
  repository = google_artifact_registry_repository.llm["staging"].name
  location   = var.region
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.deployer.email}"
}

resource "google_artifact_registry_repository_iam_member" "llm_run_agent_pull" {
  for_each   = local.inference
  repository = google_artifact_registry_repository.llm["staging"].name
  location   = var.region
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:service-${var.project_number}@serverless-robot-prod.iam.gserviceaccount.com"
}

# ---------- identities ----------
resource "google_service_account" "llm_runtime" {
  for_each     = local.inference
  account_id   = "femora-llm-runtime"
  display_name = "femora-llm runtime (no roles)"
}

resource "google_service_account" "killswitch" {
  for_each     = local.inference
  account_id   = "femora-killswitch"
  display_name = "FEMORA budget kill switch (removes one IAM binding)"
}

resource "google_service_account" "killswitch_push" {
  for_each     = local.inference
  account_id   = "femora-killswitch-push"
  display_name = "Pub/Sub push identity for the kill switch"
}

# A role definition (not a grant): exactly the two permissions the kill switch needs. It is bound on one service only.
resource "google_project_iam_custom_role" "killswitch" {
  for_each    = local.inference
  role_id     = "femoraKillSwitch"
  title       = "FEMORA kill switch"
  description = "Read and replace the IAM policy of one Cloud Run service."
  permissions = ["run.services.getIamPolicy", "run.services.setIamPolicy"]
}

resource "google_service_account_iam_member" "deployer_acts_as" {
  for_each           = var.enable_inference ? { llm = google_service_account.llm_runtime["staging"].name, killswitch = google_service_account.killswitch["staging"].name } : {}
  service_account_id = each.value
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deployer.email}"
}

# ---------- the model service ----------
resource "google_cloud_run_v2_service" "llm" {
  for_each            = local.inference
  name                = local.llm_name
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL" # reachable only with an invoker identity; no public binding exists
  deletion_protection = false
  # The API signs its ID tokens for local.llm_url (the deterministic URL), which Cloud Run does not accept as an
  # audience by default: without this every call is refused with 403 before it reaches the model.
  custom_audiences = [local.llm_url]
  labels           = { app = "femora", env = "staging", part = "inference" }

  template {
    service_account                  = google_service_account.llm_runtime["staging"].email
    timeout                          = "300s"
    max_instance_request_concurrency = 4
    scaling {
      min_instance_count = 0
      max_instance_count = 1
    }
    containers {
      image = var.llm_image
      ports {
        container_port = 8080
      }
      resources {
        limits            = { cpu = "8", memory = "16Gi" }
        cpu_idle          = true
        startup_cpu_boost = false
      }
      env {
        name  = "OLLAMA_NUM_PARALLEL"
        value = "4"
      }
      env {
        name  = "OLLAMA_KEEP_ALIVE"
        value = "-1"
      }
      startup_probe {
        tcp_socket {
          port = 8080
        }
        period_seconds    = 5
        failure_threshold = 48 # up to 240 s to load a 2 GB model on a cold start
        timeout_seconds   = 3
      }
    }
  }
  lifecycle {
    ignore_changes = [template[0].containers[0].image, client, client_version, template[0].labels] # revision: see run.tf
    precondition {
      condition     = var.google_client_id != ""
      error_message = "Set google_client_id (the Sign in with Google OAuth client ID) before enabling inference."
    }
  }
  depends_on = [google_artifact_registry_repository_iam_member.llm_run_agent_pull]
}

resource "google_cloud_run_v2_service_iam_member" "llm_invoker_api" {
  for_each = local.inference
  name     = google_cloud_run_v2_service.llm["staging"].name
  location = var.region
  role     = "roles/run.invoker"
  member   = local.runtime_member
}

resource "google_cloud_run_v2_service_iam_member" "llm_killswitch" {
  for_each = local.inference
  name     = google_cloud_run_v2_service.llm["staging"].name
  location = var.region
  role     = google_project_iam_custom_role.killswitch["staging"].id
  member   = "serviceAccount:${google_service_account.killswitch["staging"].email}"
}

resource "google_cloud_run_v2_service_iam_member" "llm_deployer" {
  for_each = local.inference
  name     = google_cloud_run_v2_service.llm["staging"].name
  location = var.region
  role     = "roles/run.developer"
  member   = "serviceAccount:${google_service_account.deployer.email}"
}

# ---------- the kill switch ----------
resource "google_cloud_run_v2_service" "killswitch" {
  for_each            = local.inference
  name                = local.killswitch
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL" # Pub/Sub push needs a reachable URL; only the push identity may invoke
  deletion_protection = false
  # Pub/Sub signs its push tokens for local.killswitch_url (see the subscription); accept that audience.
  custom_audiences = [local.killswitch_url]
  labels           = { app = "femora", env = "staging", part = "killswitch" }

  template {
    service_account                  = google_service_account.killswitch["staging"].email
    timeout                          = "60s"
    max_instance_request_concurrency = 10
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
        value = "staging"
      }
      env {
        name  = "FEMORA_ROLE"
        value = "killswitch"
      }
      env {
        name  = "FEMORA_AUTH_AUDIENCES"
        value = local.killswitch_url
      }
      env {
        name  = "FEMORA_KILLSWITCH_SERVICE"
        value = google_cloud_run_v2_service.llm["staging"].id
      }
      env {
        name  = "FEMORA_KILLSWITCH_MEMBER"
        value = local.runtime_member
      }
      env {
        name  = "FEMORA_KILLSWITCH_PUSH_PRINCIPAL"
        value = google_service_account.killswitch_push["staging"].email
      }
    }
  }
  lifecycle {
    ignore_changes = [template[0].containers[0].image, client, client_version, template[0].labels] # revision: see run.tf
  }
  depends_on = [google_artifact_registry_repository_iam_member.run_agent_pull]
}

resource "google_cloud_run_v2_service_iam_member" "killswitch_push_invoker" {
  for_each = local.inference
  name     = google_cloud_run_v2_service.killswitch["staging"].name
  location = var.region
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.killswitch_push["staging"].email}"
}

resource "google_cloud_run_v2_service_iam_member" "killswitch_deployer" {
  for_each = local.inference
  name     = google_cloud_run_v2_service.killswitch["staging"].name
  location = var.region
  role     = "roles/run.developer"
  member   = "serviceAccount:${google_service_account.deployer.email}"
}

# ---------- budget → Pub/Sub → kill switch ----------
resource "google_pubsub_topic" "budget" {
  for_each                   = local.inference
  name                       = "femora-budget"
  message_retention_duration = "86400s"
  depends_on                 = [google_project_service.inference_apis]
}

resource "google_pubsub_topic_iam_member" "budget_publisher" {
  for_each = local.inference
  topic    = google_pubsub_topic.budget["staging"].name
  role     = "roles/pubsub.publisher"
  member   = "serviceAccount:billing-budget-alert@system.gserviceaccount.com"
}

# Pub/Sub's service agent mints the push identity's OIDC token.
resource "google_service_account_iam_member" "pubsub_token_creator" {
  for_each           = local.inference
  service_account_id = google_service_account.killswitch_push["staging"].name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = "serviceAccount:service-${var.project_number}@gcp-sa-pubsub.iam.gserviceaccount.com"
  depends_on         = [google_project_service.inference_apis]
}

resource "google_pubsub_subscription" "killswitch" {
  for_each                   = local.inference
  name                       = "femora-killswitch"
  topic                      = google_pubsub_topic.budget["staging"].id
  ack_deadline_seconds       = 60
  message_retention_duration = "86400s"
  expiration_policy {
    ttl = "" # never expires
  }
  retry_policy {
    minimum_backoff = "10s"
    maximum_backoff = "600s"
  }
  push_config {
    push_endpoint = "${local.killswitch_url}/v1/killswitch/budget"
    oidc_token {
      service_account_email = google_service_account.killswitch_push["staging"].email
      audience              = local.killswitch_url
    }
  }
  depends_on = [google_service_account_iam_member.pubsub_token_creator, google_cloud_run_v2_service_iam_member.killswitch_push_invoker]
}

resource "google_billing_budget" "inference" {
  for_each        = local.inference
  billing_account = var.billing_account_id
  display_name    = "FEMORA inference (${var.inference_budget_usd}/month)"
  budget_filter {
    projects        = ["projects/${var.project_number}"]
    calendar_period = "MONTH"
  }
  # No currency_code: Google requires it to equal the billing account's currency (e.g. CAD) and rejects a mismatch
  # with "400 invalid argument". Omitted, the amount is in the account's own currency (10 CAD is about 7 USD: stricter).
  amount {
    specified_amount {
      units = tostring(var.inference_budget_usd)
    }
  }
  threshold_rules {
    threshold_percent = 0.5
  }
  threshold_rules {
    threshold_percent = 0.9
  }
  threshold_rules {
    threshold_percent = 1.0
  }
  threshold_rules {
    threshold_percent = 1.0
    spend_basis       = "FORECASTED_SPEND"
  }
  all_updates_rule {
    pubsub_topic                     = google_pubsub_topic.budget["staging"].id
    schema_version                   = "1.0"
    disable_default_iam_recipients   = false # billing admins also get e-mails
    enable_project_level_recipients  = false
    monitoring_notification_channels = []
  }
  lifecycle {
    precondition {
      condition     = var.billing_account_id != ""
      error_message = "Set billing_account_id in terraform.tfvars before enabling inference."
    }
  }
  depends_on = [google_pubsub_topic_iam_member.budget_publisher]
}

output "inference" {
  value = var.enable_inference ? {
    llm_url        = google_cloud_run_v2_service.llm["staging"].uri
    killswitch_url = google_cloud_run_v2_service.killswitch["staging"].uri
    llm_repository = "${var.region}-docker.pkg.dev/${var.project_id}/femora-llm"
    state_bucket   = google_storage_bucket.tfstate["staging"].name
  } : null
}
