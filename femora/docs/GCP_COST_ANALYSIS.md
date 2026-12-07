# FEMORA on GCP: cost analysis

**All prices are estimates** based on Google's published list prices as I understood them when writing this. I could not verify them against your billing account (no credentials in this environment). Check them in the official tools before applying:

- Cloud Run pricing: <https://cloud.google.com/run/pricing>
- Artifact Registry pricing: <https://cloud.google.com/artifact-registry/pricing>
- Cloud Logging pricing: <https://cloud.google.com/stackdriver/pricing>
- Pricing calculator: <https://cloud.google.com/products/calculator>
- Free tier overview: <https://cloud.google.com/free/docs/free-cloud-features>

Budget alerts are **not** spending limits. Even with a Cloud Run spend cap, usage that happens before the cap triggers is billed.

## 1. What is billable at all

| Item | Billable? | Notes |
|---|---|---|
| Cloud Run `femora-api-staging` | Yes, above the free tier | Request-based billing: charged only while a request is being handled (`cpu_idle=true`, min instances 0) |
| Artifact Registry | Yes, above 0.5 GB | Cleanup policy keeps three images (~80 MB each, compressed) |
| Cloud Logging | Yes, above the free allotment (50 GiB/project/month, estimate) | Each request writes one short JSON line |
| WIF, IAM, service accounts, enabling APIs | No | |
| GitHub Actions (public repo, GitHub-hosted runner) | No | Image builds run on GitHub, not Cloud Build |
| On-device Qwen3-4B | No GCP cost | Model downloads from Hugging Face's public CDN to the user's browser. No token or account needed. |

## 2. Free tier (Cloud Run, per billing account, per month; estimate)

| Resource | Free | FEMORA usage per request (estimate) |
|---|---|---|
| vCPU-seconds | 180,000 | ~0.02–0.05 s on a warm instance; a cold start adds ~1–2 s |
| GiB-seconds | 360,000 | 0.5 GiB × the same duration |
| Requests | 2,000,000 | 1 |

Montréal is **Tier 2**. Google applies the free allowance as Tier 1-equivalent usage, so it covers fewer Tier 2 seconds. Tier 2 list rates are roughly 1.4× Tier 1 (estimate): about $0.0000336 per vCPU-s and $0.0000035 per GiB-s, versus $0.000024 and $0.0000025 for Tier 1. Requests cost about $0.40 per million.

At about 0.05 s and 1 vCPU per request (concurrency 40 makes this pessimistic), the CPU allowance covers **millions of requests a month**. In practice, the 2M request allowance is the first limit you'd hit. **Expected cost for the staging prototype: $0.**

## 3. Worst case (abuse or a runaway client)

Assumptions: one instance (the `max=1` cap) busy every second of a 30-day month.

| Item | Calculation (estimate) | Cost |
|---|---|---|
| CPU | 2.59M vCPU-s − free ≈ 2.4M × $0.0000336 | ≈ $80 |
| Memory | 1.3M GiB-s − free ≈ 0.94M × $0.0000035 | ≈ $3 |
| Requests | unbounded by the instance cap. The in-app limit is 60/min per IP, but a distributed client can exceed it; 10M extra ≈ | ≈ $4 |
| **Total** | | **≈ $85–90 / month** |

Controls, in order:
1. `max_instance_count = 1` bounds CPU and memory.
2. A per-IP rate limit and 16 KB body limit shed abusive traffic cheaply (rejections take ~ms).
3. **$1 budget + Cloud Run spend cap**, if your billing account offers it (see [GCP_DEPLOYMENT.md §5 Step 1](GCP_DEPLOYMENT.md#step-1-spend-cap-and-budget-console-before-any-resource-exists)).
4. Budget emails at 50% / 90% / 100%, plus the manual emergency stop in [GCP_DEPLOYMENT.md §7](GCP_DEPLOYMENT.md#7-rollback-emergency-stop-and-teardown).
5. The live site doesn't call the backend until a later, separately approved change, so there's no organic traffic at first.

## 4. Cost by user tier

These are illustrative estimates for the **current design** (stateless API, inference on device). They assume each monthly active user makes ~30 API calls a month at ~50 ms each. Above the free tier, more instances are needed (`max` raised, which requires approval).

| Monthly users | API calls / month | Cloud Run | Registry + logs | Est. total | Changes needed |
|---|---|---|---|---|---|
| 1–100 | ≤ 3k | $0 (free tier) | $0 | **$0** | none |
| 100–1k | ≤ 30k | $0 | $0 | **$0** | none |
| 1k–10k | ≤ 300k | $0 | $0 | **$0** (well under 2M requests) | consider `max=2–3` for latency |
| 10k–100k | ≤ 3M | ~$0.50–5 (requests over 2M + CPU) | ~$0–2 | **~$1–10** | above $0: needs approval; uptime checks |
| 100k+ | 3M+ | ~$5–100+ | ~$2–20 | **~$10–150+** | end-user auth, a database (Cloud SQL from ~$10–30+/month for the smallest instance, **no free tier**), CDN, regional logs, on-call |

What stays $0 at every tier: **inference.** Qwen3-4B runs on users' GPUs. A hosted Qwen3-4B endpoint (GPU) would cost hundreds of dollars a month or more and is excluded by the brief.

## 5. Things that would break $0 (all excluded)

Cloud SQL, Memorystore, GPUs, Compute Engine VMs, GKE, load balancers, Vertex AI endpoints, NAT, VPC connectors, `min_instance_count ≥ 1`, `cpu_idle=false` (instance-based billing), and Cloud Build above its free minutes. The Terraform policy tests reject these resource types.
