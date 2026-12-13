"""Summarises `terraform show -json <plan>` without printing any attribute values: address, type and action only.
Exits 1 if anything would be destroyed or replaced, or if anything changes that isn't on the expected list."""
import json
import re
import sys

EXPECTED_CREATE = re.compile(r"^(google_project_service\.inference_apis\[\"(pubsub|billingbudgets|firestore)\.googleapis\.com\"\]|google_firestore_database\.default\[\"staging\"\]"
    r"|google_firestore_field\.quota_ttl\[\"inference_(quota|spend)\"\]|google_project_iam_member\.runtime_firestore\[\"staging\"\]"
    r"|google_storage_bucket\.tfstate\[\"staging\"\]|google_artifact_registry_repository\.llm\[\"staging\"\]"
    r"|google_artifact_registry_repository_iam_member\.llm_(deployer_push|run_agent_pull)\[\"staging\"\]"
    r"|google_service_account\.(llm_runtime|killswitch|killswitch_push)\[\"staging\"\]"
    r"|google_project_iam_custom_role\.killswitch\[\"staging\"\]|google_service_account_iam_member\.deployer_acts_as\[\"(llm|killswitch)\"\]"
    r"|google_cloud_run_v2_service\.(llm|killswitch)\[\"staging\"\]"
    r"|google_cloud_run_v2_service_iam_member\.(llm_invoker_api|llm_killswitch|llm_deployer|killswitch_push_invoker|killswitch_deployer)\[\"staging\"\]"
    r"|google_pubsub_topic\.budget\[\"staging\"\]|google_pubsub_topic_iam_member\.budget_publisher\[\"staging\"\]"
    r"|google_service_account_iam_member\.pubsub_token_creator\[\"staging\"\]|google_pubsub_subscription\.killswitch\[\"staging\"\]"
    r"|google_billing_budget\.inference\[\"staging\"\])$")
EXPECTED_UPDATE = {'google_cloud_run_v2_service.api["staging"]',
                   'google_cloud_run_v2_service.llm["staging"]', 'google_cloud_run_v2_service.killswitch["staging"]'}

plan = json.load(open(sys.argv[1]))
rows, bad = [], []
for rc in plan.get("resource_changes", []):
    actions = rc["change"]["actions"]
    if actions in (["no-op"], ["read"]):
        continue
    a = "replace" if set(actions) == {"delete", "create"} else "+".join(actions)
    rows.append((a, rc["address"]))
    if "delete" in actions:
        bad.append(f"DESTROY/REPLACE: {rc['address']}")
    elif a == "create" and not EXPECTED_CREATE.match(rc["address"]):
        bad.append(f"UNEXPECTED CREATE: {rc['address']}")
    elif a == "update" and rc["address"] not in EXPECTED_UPDATE:
        bad.append(f"UNEXPECTED UPDATE: {rc['address']}")
    if a == "update":
        b, c = rc["change"].get("before") or {}, rc["change"].get("after") or {}
        keys = sorted(k for k in set(b) | set(c) if b.get(k) != c.get(k))
        rows.append(("  changed attributes", ", ".join(keys)))   # names only, no values
for a, addr in rows:
    print(f"{a:10} {addr}")
counts = {k: sum(1 for a, _ in rows if a == k) for k in ("create", "update", "replace", "delete")}
print(f"\nSUMMARY: {counts['create']} to add, {counts['update']} to change, {counts['delete'] + counts['replace']} to destroy/replace")
if bad:
    print("\nREFUSED: the plan differs from the approved design:")
    print("\n".join(bad))
    sys.exit(1)
print("OK: every change is on the expected list. Nothing will be destroyed.")
