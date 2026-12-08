# Phase C: operator runbook (inspect, back up, plan)

Every step here is **read-only or local**, except step 2 (an IAM change you choose to make) and step 4 (an OAuth client,
$0). Nothing is applied or deployed. Each step prints only what is safe to paste into the chat: names, counts, checksums,
addresses and actions. No state, no secret values, no tokens. If anything prints something you don't expect, stop and
don't paste it.

Where: **Cloud Shell**, in the clone that holds the live `terraform.tfstate` (`~/Bea/femora/infra/gcp`).

## 1. Get the branch (keeps your state file: it is untracked and git-ignored)

```bash
cd ~/Bea && git fetch origin feature/femora-remote-inference && git checkout feature/femora-remote-inference && git pull
```

## 2. Optional: read-only access for Claude (only if Remote Control can attach to a folder)

Creates `femora-agent-readonly` (no keys, read roles only) and lets your account impersonate it for 72 hours. Claude then
uses only the `femora-agent` gcloud configuration. Undo with `revoke`.

```bash
bash ~/Bea/femora/infra/gcp/scripts/agent-access.sh grant 72
```

## 3. Inventory (read-only)

```bash
bash ~/Bea/femora/infra/gcp/scripts/inspect-readonly.sh
```

Paste the output. It lists services, settings, IAM members, API names, secret NAMES and bucket names.

## 4. Back up the state

```bash
bash ~/Bea/femora/infra/gcp/scripts/state-backup.sh
```

This writes a mode-600 copy to `~/femora-tfstate-backups/` and prints the path, its SHA-256 and the resource count.
Also download that file (Cloud Shell menu → Download) so a copy exists outside Cloud Shell. Paste only the printed lines.

## 5. Plan (applies nothing)

Before the first plan, create the OAuth client ($0). In the Console, go to APIs & Services → Credentials → OAuth client
ID → Web application, with these JavaScript origins:
- `https://florina787.github.io`
- `http://localhost:5174`
- `http://127.0.0.1:5174`

Put the consent screen in **Testing** mode and add the leaders as test users. Then create `terraform.tfvars` (git-ignored;
never commit it):

```bash
cd ~/Bea/femora/infra/gcp && nano terraform.tfvars
```

with:

```
enable_inference   = true
google_client_id   = "<the client ID>.apps.googleusercontent.com"
billing_account_id = "<billing account ID, format XXXXXX-XXXXXX-XXXXXX>"
```

Then:

```bash
bash ~/Bea/femora/infra/gcp/scripts/phase-c-plan.sh
```

The script:
1. backs up the state again;
2. writes the plan file to `~/femora-plans/` (mode 600, outside the repository);
3. prints every resource with its action. For updates it prints the **names** of changed attributes, never their values.

Expected: **32 to add, 1 to change, 0 to destroy**. The only change is `google_cloud_run_v2_service.api["staging"]`.
The script refuses (exit 1) if anything would be destroyed or replaced, or if anything outside the approved list changes.

Paste the summary. Do not paste the `.tfplan`, `.json` or `.log` files: they can contain state values.

## 6. After approval only

Apply the **exact reviewed plan file**, nothing else:

```bash
cd ~/Bea/femora/infra/gcp && terraform apply ~/femora-plans/phase-c.<timestamp>.tfplan
```

Then continue with `PHASE_C_REMOTE_INFERENCE.md` §7 (allow-list secret value, deploy, benchmark, browser test).
Rollback: §8.
