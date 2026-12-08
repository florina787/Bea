# Plans the configuration against a MOCK Google provider: no credentials, no API calls, nothing created.
#   terraform init -backend=false && terraform test
mock_provider "google" {
  mock_data "google_project" {
    defaults = { number = "191446371903" }
  }
}

run "default_creates_no_epic_storage" {
  command = plan
  assert {
    condition     = length(google_firestore_database.epic) == 0 && length(google_kms_crypto_key.epic_tokens) == 0 && length(google_project_iam_member.runtime_firestore) == 0 && length(google_firestore_field.epic_ttl) == 0
    error_message = "Epic storage must not be created unless epic_storage_enabled = true"
  }
  assert {
    condition     = [for e in google_cloud_run_v2_service.api["staging"].template[0].containers[0].env : e.value if e.name == "FEMORA_EPIC_MODE"][0] == "off"
    error_message = "The Epic connector must be off by default"
  }
}

run "enabled_creates_exactly_the_reviewed_set" {
  command = plan
  variables {
    epic_storage_enabled  = true
    epic_mode             = "sandbox"
    epic_client_id        = "example-nonprod-client-id"
    epic_google_client_id = "example.apps.googleusercontent.com"
    epic_allowlist        = "leader@example.test"
  }
  assert {
    condition     = google_firestore_database.epic[0].location_id == "northamerica-northeast1" && google_firestore_database.epic[0].type == "FIRESTORE_NATIVE" && google_firestore_database.epic[0].delete_protection_state == "DELETE_PROTECTION_ENABLED" && google_firestore_database.epic[0].point_in_time_recovery_enablement == "POINT_IN_TIME_RECOVERY_DISABLED"
    error_message = "Firestore must be Native mode in Montréal, delete-protected, without PITR"
  }
  assert {
    condition     = toset(keys(google_firestore_field.epic_ttl)) == toset(["epic_pending", "epic_connections", "epic_quota"])
    error_message = "Every connector collection needs a TTL policy"
  }
  assert {
    condition     = google_kms_crypto_key.epic_tokens[0].version_template[0].protection_level == "SOFTWARE" && google_kms_crypto_key.epic_tokens[0].rotation_period == "7776000s"
    error_message = "KMS key must be a software key rotated every 90 days"
  }
  assert {
    condition     = google_project_iam_member.runtime_firestore[0].role == "roles/datastore.user" && strcontains(google_project_iam_member.runtime_firestore[0].condition[0].expression, "databases/(default)")
    error_message = "Firestore access must be conditioned to the (default) database"
  }
  assert {
    condition     = google_kms_crypto_key_iam_member.runtime_seal[0].role == "roles/cloudkms.cryptoKeyEncrypterDecrypter"
    error_message = "Runtime gets encrypt/decrypt on the one key only"
  }
  assert {
    condition     = [for e in google_cloud_run_v2_service.api["staging"].template[0].containers[0].env : e.value if e.name == "FEMORA_EPIC_STORE"][0] == "firestore"
    error_message = "Staging must use Firestore when storage is enabled"
  }
  assert {
    condition     = google_cloud_run_v2_service.api["staging"].template[0].scaling[0].max_instance_count == 1
    error_message = "Instance cap unchanged"
  }
}

run "production_never_gets_the_connector" {
  command = plan
  variables {
    enable_production    = true
    epic_storage_enabled = true
    epic_mode            = "sandbox"
  }
  assert {
    condition     = [for e in google_cloud_run_v2_service.api["production"].template[0].containers[0].env : e.value if e.name == "FEMORA_EPIC_MODE"][0] == "off"
    error_message = "Production must never run the Epic connector"
  }
}
