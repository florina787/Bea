variable "project_id" {
  type    = string
  default = "femora-516922"
}
variable "project_number" {
  type    = string
  default = "191446371903"
}
variable "region" {
  description = "Montréal. Tier 2 pricing for Cloud Run: the free allowance is consumed faster than in us-central1."
  type        = string
  default     = "northamerica-northeast1"
}
variable "github_repository" {
  type    = string
  default = "florina787/Bea"
}
variable "github_repository_id" {
  description = "Numeric GitHub IDs can't be taken over by renaming an account or repository."
  type        = string
  default     = "1464812377"
}
variable "github_owner_id" {
  type    = string
  default = "53514195"
}
variable "staging_public" {
  description = "Allow unauthenticated invocation of staging (needed for the browser to call it). Operator endpoints still require a Google ID token."
  type        = bool
  default     = true
}
variable "enable_production" {
  description = "Production service. Off until the owner approves (see docs/GCP_DEPLOYMENT.md, Phase 6)."
  type        = bool
  default     = false
}
variable "bootstrap_image" {
  description = "Google's public sample image, used only until CI deploys the FEMORA image."
  type        = string
  default     = "us-docker.pkg.dev/cloudrun/container/hello"
}
variable "allowed_origins_staging" {
  type    = string
  default = "https://florina787.github.io,http://localhost:5174,http://127.0.0.1:5174,http://127.0.0.1:4173"
}
variable "allowed_origins_production" {
  type    = string
  default = "https://florina787.github.io"
}

# ---------- Phase C (private inference, staging only) ----------
variable "enable_inference" {
  description = "Create the Phase C resources (inference.tf). Off until the owner approves the exact plan."
  type        = bool
  default     = false
}
variable "hosted_inference" {
  description = "The manual kill switch on femora-api-staging: \"on\" or \"off\". Off by default."
  type        = string
  default     = "off"
  validation {
    condition     = contains(["on", "off"], var.hosted_inference)
    error_message = "hosted_inference must be \"on\" or \"off\"."
  }
}
variable "llm_image" {
  description = "Image for femora-llm-staging until CI deploys the verified femora-llm image."
  type        = string
  default     = "us-docker.pkg.dev/cloudrun/container/hello"
}
variable "google_client_id" {
  description = "OAuth client ID for Sign in with Google (public by design). Required when enable_inference is true."
  type        = string
  default     = ""
  validation {
    condition     = var.google_client_id == "" || endswith(var.google_client_id, ".apps.googleusercontent.com")
    error_message = "google_client_id must end with .apps.googleusercontent.com."
  }
}
variable "billing_account_id" {
  description = "Billing account for the budget (format XXXXXX-XXXXXX-XXXXXX). Set in terraform.tfvars, which is not committed."
  type        = string
  default     = ""
  validation {
    condition     = var.billing_account_id == "" || can(regex("^[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}$", var.billing_account_id))
    error_message = "billing_account_id must look like 012345-6789AB-CDEF01."
  }
}
variable "inference_budget_usd" {
  type    = number
  default = 10
  validation {
    condition     = var.inference_budget_usd > 0 && var.inference_budget_usd <= 10
    error_message = "The approved budget is at most $10 per month."
  }
}
