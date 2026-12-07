terraform {
  required_version = ">= 1.9"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
  }
  # State: local file in the operator's Cloud Shell home directory (persistent, private, no extra resource).
  # Moving to a GCS backend is a later step: it creates a bucket, which needs its own approval.
}

provider "google" {
  project = var.project_id
  region  = var.region
}
