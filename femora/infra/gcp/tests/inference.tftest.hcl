# Plans the configuration with a mocked Google provider (no credentials, nothing created).
# Run: terraform init -backend=false && terraform test
mock_provider "google" {
  mock_resource "google_cloud_run_v2_service" {
    defaults = {
      id  = "projects/femora-516922/locations/northamerica-northeast1/services/femora-llm-staging"
      uri = "https://femora-llm-staging-191446371903.northamerica-northeast1.run.app"
    }
  }
  mock_resource "google_project_iam_custom_role" {
    defaults = { id = "projects/femora-516922/roles/femoraKillSwitch" }
  }
  mock_resource "google_pubsub_topic" {
    defaults = { id = "projects/femora-516922/topics/femora-budget" }
  }
}

override_resource {
  target          = google_service_account.runtime
  override_during = plan
  values = {
    email = "femora-api-runtime@femora-516922.iam.gserviceaccount.com"
    name  = "projects/femora-516922/serviceAccounts/femora-api-runtime@femora-516922.iam.gserviceaccount.com"
  }
}

run "default_creates_no_phase_c_resources" {
  command = plan
  assert {
    condition     = length(google_cloud_run_v2_service.llm) == 0 && length(google_billing_budget.inference) == 0 && length(google_storage_bucket.tfstate) == 0
    error_message = "Phase C resources must not exist unless enable_inference is true."
  }
  assert {
    condition     = google_cloud_run_v2_service.api["staging"].template[0].timeout == "30s"
    error_message = "The staging API timeout stays 30 s while Phase C is off."
  }
  assert {
    condition     = length([for e in google_cloud_run_v2_service.api["staging"].template[0].containers[0].env : e if startswith(e.name, "FEMORA_LLM") || e.name == "FEMORA_HOSTED_INFERENCE"]) == 0
    error_message = "No inference settings on the API while Phase C is off."
  }
}

run "enabled_plan_matches_the_approved_design" {
  command = plan
  variables {
    enable_inference   = true
    google_client_id   = "000000000000-test.apps.googleusercontent.com"
    billing_account_id = "000000-000000-000000"
  }
  assert {
    condition     = google_cloud_run_v2_service.llm["staging"].template[0].scaling[0].max_instance_count == 1 && google_cloud_run_v2_service.llm["staging"].template[0].scaling[0].min_instance_count == 0
    error_message = "femora-llm must scale 0..1."
  }
  assert {
    condition     = google_cloud_run_v2_service.llm["staging"].template[0].containers[0].resources[0].limits.cpu == "8" && google_cloud_run_v2_service.llm["staging"].template[0].containers[0].resources[0].limits.memory == "16Gi"
    error_message = "femora-llm is 8 vCPU / 16 GiB at most."
  }
  assert {
    condition     = google_cloud_run_v2_service_iam_member.llm_invoker_api["staging"].member == "serviceAccount:femora-api-runtime@femora-516922.iam.gserviceaccount.com" && google_cloud_run_v2_service_iam_member.llm_invoker_api["staging"].role == "roles/run.invoker"
    error_message = "Only the API runtime invokes femora-llm."
  }
  assert {
    condition     = google_billing_budget.inference["staging"].amount[0].specified_amount[0].units == "10"
    error_message = "Budget is $10."
  }
  assert {
    condition     = google_cloud_run_v2_service.api["staging"].template[0].timeout == "300s"
    error_message = "Staging API timeout is 300 s with Phase C on."
  }
  assert {
    condition     = one([for e in google_cloud_run_v2_service.api["staging"].template[0].containers[0].env : e.value if e.name == "FEMORA_HOSTED_INFERENCE"]) == "off"
    error_message = "The manual kill switch defaults to off."
  }
  assert {
    condition     = contains(google_cloud_run_v2_service.llm["staging"].custom_audiences, one([for e in google_cloud_run_v2_service.api["staging"].template[0].containers[0].env : e.value if e.name == "FEMORA_LLM_URL"]))
    error_message = "The model service must accept tokens signed for the URL the API calls (else every call gets 403)."
  }
  assert {
    condition     = contains(google_cloud_run_v2_service.killswitch["staging"].custom_audiences, google_pubsub_subscription.killswitch["staging"].push_config[0].oidc_token[0].audience)
    error_message = "The kill switch must accept tokens signed for the push subscription's audience (else budget alerts get 403)."
  }
  assert {
    condition     = google_pubsub_subscription.killswitch["staging"].push_config[0].push_endpoint == "https://femora-killswitch-191446371903.northamerica-northeast1.run.app/v1/killswitch/budget"
    error_message = "Budget notifications go to the kill switch."
  }
  assert {
    condition     = one([for e in google_cloud_run_v2_service.api["staging"].template[0].containers[0].env : e.value if e.name == "FEMORA_PER_USER_DAILY"]) == "10" && one([for e in google_cloud_run_v2_service.api["staging"].template[0].containers[0].env : e.value if e.name == "FEMORA_GLOBAL_DAILY"]) == "200"
    error_message = "Public access limits: 10 replies per person and 200 overall per day."
  }
  assert {
    condition     = length([for e in google_cloud_run_v2_service.api["staging"].template[0].containers[0].env : e if e.name == "FEMORA_LEADER_ALLOWLIST"]) == 0
    error_message = "There is no allow-list in public access."
  }
}

run "enabling_without_a_billing_account_fails" {
  command = plan
  variables {
    enable_inference = true
    google_client_id = "000000000000-test.apps.googleusercontent.com"
  }
  expect_failures = [google_billing_budget.inference]
}

run "budget_above_ten_dollars_is_rejected" {
  command = plan
  variables {
    inference_budget_usd = 25
  }
  expect_failures = [var.inference_budget_usd]
}
