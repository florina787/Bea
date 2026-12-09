#!/usr/bin/env bash
# Read-only inventory of femora-516922: names, settings and IAM members only. Prints no secret values, no
# environment variable values, no logs and no state. Safe to paste into a chat.
set -uo pipefail
# Never prompt: gcloud otherwise offers to ENABLE a disabled API (e.g. Firestore), which would change the project.
export CLOUDSDK_CORE_DISABLE_PROMPTS=1
P=femora-516922; R=northamerica-northeast1
echo "## Project";      gcloud projects describe $P --format='value(projectId,projectNumber,lifecycleState)'
echo "## Billing";      gcloud billing projects describe $P --format='value(billingEnabled)' 2>/dev/null || echo "(no permission)"
echo "## Enabled APIs"; gcloud services list --enabled --project $P --format='value(config.name)' | sort
echo "## Cloud Run";    gcloud run services list --project $P --region $R --format='table(metadata.name,status.url,spec.template.spec.containers[0].resources.limits,spec.template.metadata.annotations."autoscaling.knative.dev/maxScale")'
for s in $(gcloud run services list --project $P --region $R --format='value(metadata.name)'); do
  echo "### $s invokers"; gcloud run services get-iam-policy "$s" --project $P --region $R --format='value(bindings.members)' 2>/dev/null
  echo "### $s env names"; gcloud run services describe "$s" --project $P --region $R --format=json | python3 -c 'import json,sys; c=json.load(sys.stdin)["spec"]["template"]["spec"]["containers"][0]; print(sorted(e["name"] for e in c.get("env",[])))'
done
echo "## Service accounts"; gcloud iam service-accounts list --project $P --format='value(email,disabled)'
echo "## User-managed keys (should be none)"
for sa in $(gcloud iam service-accounts list --project $P --format='value(email)'); do gcloud iam service-accounts keys list --iam-account "$sa" --managed-by=user --format='value(name)' 2>/dev/null | sed "s|^|$sa |"; done
echo "## Artifact Registry"; gcloud artifacts repositories list --project $P --location $R --format='table(name.basename(),format,sizeBytes)'
echo "## Project IAM (roles → member count)"; gcloud projects get-iam-policy $P --format=json | python3 -c 'import json,sys; [print(b["role"], len(b["members"]), "(conditional)" if b.get("condition") else "") for b in json.load(sys.stdin).get("bindings",[])]'
echo "## Firestore";   gcloud firestore databases list --project $P --format='value(name,locationId,type)' </dev/null 2>/dev/null || echo "(none or API off)"
echo "## Secrets (names only)"; gcloud secrets list --project $P --format='value(name)' </dev/null 2>/dev/null || echo "(none or API off)"
echo "## Buckets";     gcloud storage buckets list --project $P --format='value(name,location)' 2>/dev/null
