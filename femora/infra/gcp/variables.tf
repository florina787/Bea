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
