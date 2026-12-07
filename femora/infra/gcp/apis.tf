# Enabling an API is free. These are the only APIs this deployment needs.
locals {
  apis = [
    "run.googleapis.com",              # Cloud Run
    "artifactregistry.googleapis.com", # container images
    "iam.googleapis.com",              # service accounts
    "iamcredentials.googleapis.com",   # short-lived tokens for Workload Identity Federation
    "sts.googleapis.com",              # Security Token Service (GitHub OIDC exchange)
  ]
}

resource "google_project_service" "apis" {
  for_each           = toset(local.apis)
  service            = each.value
  disable_on_destroy = false # never disable APIs on destroy: other resources may depend on them
}
