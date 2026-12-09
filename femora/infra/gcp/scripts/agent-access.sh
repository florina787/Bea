#!/usr/bin/env bash
# Read-only Google Cloud access for Claude, without keys. Run by the project owner (Cloud Shell or a computer with gcloud).
#   bash agent-access.sh grant [hours]   create femora-agent-readonly (no keys, read-only roles), let YOUR account
#                                        impersonate it until now+hours (default 72), and create the gcloud
#                                        configuration "femora-agent" that impersonates it.
#   bash agent-access.sh revoke          remove the roles, the impersonation grant and the configuration, and disable the account.
# These are IAM changes: the owner runs them. Nothing here can create resources, read secret values or change IAM.
set -euo pipefail
P=femora-516922
SA="femora-agent-readonly@$P.iam.gserviceaccount.com"
ROLES=(roles/browser roles/run.viewer roles/artifactregistry.reader roles/iam.securityReviewer roles/iam.roleViewer
       roles/iam.workloadIdentityPoolViewer roles/serviceusage.serviceUsageViewer roles/secretmanager.viewer
       roles/pubsub.viewer roles/logging.viewer roles/monitoring.viewer)
ME=$(gcloud config get-value account 2>/dev/null)
case "${1:-}" in
grant)
  HOURS=${2:-72}
  UNTIL=$(date -u -d "+$HOURS hours" +%Y-%m-%dT%H:%M:%SZ)
  echo "Project $P: create $SA (no keys) with ${#ROLES[@]} read-only roles; $ME may impersonate it until $UNTIL."
  read -r -p "Type yes to continue: " ok; [ "$ok" = yes ] || exit 1
  gcloud iam service-accounts describe "$SA" --project $P >/dev/null 2>&1 || \
    gcloud iam service-accounts create femora-agent-readonly --project $P --display-name "Claude read-only (no keys)"
  gcloud iam service-accounts enable "$SA" --project $P >/dev/null
  for r in "${ROLES[@]}"; do gcloud projects add-iam-policy-binding $P --member "serviceAccount:$SA" --role "$r" --condition=None --quiet >/dev/null; done
  gcloud iam service-accounts add-iam-policy-binding "$SA" --project $P --member "user:$ME" --role roles/iam.serviceAccountTokenCreator \
    --condition="expression=request.time < timestamp(\"$UNTIL\"),title=claude-readonly-until-$(date -u -d "+$HOURS hours" +%Y%m%d%H%M)" --quiet >/dev/null
  gcloud config configurations describe femora-agent >/dev/null 2>&1 || gcloud config configurations create femora-agent --no-activate >/dev/null
  gcloud config set project $P --configuration femora-agent >/dev/null
  gcloud config set account "$ME" --configuration femora-agent >/dev/null
  gcloud config set auth/impersonate_service_account "$SA" --configuration femora-agent >/dev/null
  gcloud config set run/region northamerica-northeast1 --configuration femora-agent >/dev/null
  echo "Done. Check: CLOUDSDK_ACTIVE_CONFIG_NAME=femora-agent gcloud run services list   (should list services)"
  echo "      and:   CLOUDSDK_ACTIVE_CONFIG_NAME=femora-agent gcloud secrets versions access latest --secret x   (must be denied)"
  echo "Keys on $SA: $(gcloud iam service-accounts keys list --iam-account "$SA" --managed-by=user --format='value(name)' | wc -l) (must be 0)" ;;
revoke)
  for r in "${ROLES[@]}"; do gcloud projects remove-iam-policy-binding $P --member "serviceAccount:$SA" --role "$r" --all --quiet >/dev/null 2>&1 || true; done
  gcloud iam service-accounts remove-iam-policy-binding "$SA" --project $P --member "user:$ME" --role roles/iam.serviceAccountTokenCreator --all --quiet >/dev/null 2>&1 || true
  gcloud iam service-accounts disable "$SA" --project $P --quiet >/dev/null 2>&1 || true
  gcloud config configurations delete femora-agent --quiet >/dev/null 2>&1 || true
  echo "Revoked: roles removed, impersonation removed, $SA disabled, configuration deleted." ;;
*) echo "usage: $0 grant [hours] | revoke"; exit 2 ;;
esac
