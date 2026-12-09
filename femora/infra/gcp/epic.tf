# Persistent, multi-instance state for the Epic sandbox connector (staging). NOTHING here is created unless
# var.epic_storage_enabled = true, which needs the owner's approval of the exact plan (docs/epic/EPIC_SANDBOX_INTEGRATION.md §5).
#
#  - Firestore Native, (default) database in Montréal: pending sign-ins, sealed tokens, the kill switch, daily
#    counters. Every document has expire_at; TTL policies delete them. Expected use is inside the free tier.
#  - Cloud KMS key: seals Epic tokens before they are written (software key, $0.06/month per active version).
#  - The runtime account may use THIS database and THIS key only.
locals {
  epic_storage         = var.epic_storage_enabled ? 1 : 0
  epic_ttl_collections = var.epic_storage_enabled ? toset(["epic_pending", "epic_connections", "epic_quota"]) : toset([])
}

resource "google_project_service" "epic" {
  for_each           = var.epic_storage_enabled ? toset(["firestore.googleapis.com", "cloudkms.googleapis.com"]) : toset([])
  service            = each.value
  disable_on_destroy = false
}

resource "google_firestore_database" "epic" {
  count                             = local.epic_storage
  name                              = "(default)"
  location_id                       = var.region
  type                              = "FIRESTORE_NATIVE"
  concurrency_mode                  = "OPTIMISTIC"
  point_in_time_recovery_enablement = "POINT_IN_TIME_RECOVERY_DISABLED" # PITR would retain deleted tokens; it also costs
  delete_protection_state           = "DELETE_PROTECTION_ENABLED"
  deletion_policy                   = "ABANDON"
  depends_on                        = [google_project_service.epic]
}

# TTL: Firestore deletes each document after its expire_at (typically within 24 hours of expiry; reads treat
# expired documents as absent immediately). index_config {} removes the single-field index (fewer index writes).
resource "google_firestore_field" "epic_ttl" {
  for_each   = local.epic_ttl_collections
  database   = google_firestore_database.epic[0].name
  collection = each.value
  field      = "expire_at"
  ttl_config {}
  index_config {}
}

resource "google_kms_key_ring" "femora" {
  count      = local.epic_storage
  name       = "femora"
  location   = var.region
  depends_on = [google_project_service.epic]
}

resource "google_kms_crypto_key" "epic_tokens" {
  count           = local.epic_storage
  name            = "epic-tokens"
  key_ring        = google_kms_key_ring.femora[0].id
  purpose         = "ENCRYPT_DECRYPT"
  rotation_period = "7776000s" # 90 days
  version_template {
    algorithm        = "GOOGLE_SYMMETRIC_ENCRYPTION"
    protection_level = "SOFTWARE"
  }
  lifecycle {
    prevent_destroy = true
  }
}

resource "google_kms_crypto_key_iam_member" "runtime_seal" {
  count         = local.epic_storage
  crypto_key_id = google_kms_crypto_key.epic_tokens[0].id
  role          = "roles/cloudkms.cryptoKeyEncrypterDecrypter"
  member        = "serviceAccount:${google_service_account.runtime.email}"
}

# Firestore has no per-database IAM resource; this is a project-level grant narrowed by an IAM condition to the
# (default) database only. It is the single project-level grant in this configuration (see tests/test_policy.py).
resource "google_project_iam_member" "runtime_firestore" {
  count   = local.epic_storage
  project = var.project_id
  role    = "roles/datastore.user"
  member  = "serviceAccount:${google_service_account.runtime.email}"
  condition {
    title      = "femora-epic-default-database-only"
    expression = "resource.name.startsWith(\"projects/${var.project_id}/databases/(default)\")"
  }
}
