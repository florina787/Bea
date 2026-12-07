# One Docker repository. Free tier: 0.5 GB of storage per billing account. The cleanup policies keep only the
# newest 3 images (about 60 MB each compressed), so storage stays well under the free allowance.
resource "google_artifact_registry_repository" "femora" {
  repository_id          = "femora"
  location               = var.region
  format                 = "DOCKER"
  description            = "FEMORA API images (no model weights)"
  cleanup_policy_dry_run = false

  cleanup_policies {
    id     = "keep-newest-3"
    action = "KEEP"
    most_recent_versions {
      keep_count = 3
    }
  }
  cleanup_policies {
    id     = "delete-older-than-7-days"
    action = "DELETE"
    condition {
      older_than = "604800s"
    }
  }
  depends_on = [google_project_service.apis]
}
