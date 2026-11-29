# Budget Mode — cost cuts while on AWS free-plan credits

Applied **2026-06-24** to stretch the AWS free-plan credits (they were burning
~$215/mo; credits dropped $68→$32 in 5 days). The default Terraform is
**unchanged and production-safe** — budget mode is turned on only via the
(gitignored) staging `terraform.tfvars` plus one committed right-size in
`locals.tf`. **Roll back to the original setup the moment budget is in place
(see below).**

Operate everything from the CLI — **no AWS console login needed**:
profile `economicbridge` (IAM user `economicbridge-deployer`), workspace
`staging`, region `eu-west-1`, `terraform` at `~/bin/terraform.exe`.

## What budget mode changed (applied)
| Change | Where | Saving | Dashboard impact |
|---|---|---|---|
| NAT gateway removed; ECS tasks run in **public subnets** (egress via IGW; inbound still ALB-only via the task SG) | `use_nat_gateway = false` (tfvars) | ~$33/mo | **none** |
| `notifications` right-sized 0.5 vCPU/1 GB → **0.25/0.5** | `locals.tf` | ~$9/mo | **none** |
| `ml` removed from autoscaling so it *can* be parked — **left RUNNING for now** | `parked_services = ["ml"]` (tfvars) | $0 until parked | **none** |

Burn: **~$215/mo → ~$173/mo**. Verified after apply: 0 NAT gateways, all 5
services healthy (HTTP 200), `ml` running 1/1, data endpoints `success=true`.
On ~$92 credits (after claiming the +$60) that is **~16 days**.

## Lean mode (applied 2026-11-27 → live 2026-11-29)
The Activate credits run out in early January 2027 and the account is PAID, so
after that the card is charged. Lean mode cuts the bill from **~$190/mo to
~$130/mo** with no visible change to the site.

| Change | Where | Saving | Impact |
|---|---|---|---|
| ElastiCache Redis **removed**: no service reads `REDIS_URL` (no redis client anywhere in `apps/`; 0 keys in the cache on every day of the 35 days before removal) | `enable_redis = false` (variable default) | ~$13/mo | **none** |
| `ingestion`, `ml`, `notifications` on **FARGATE_SPOT** | `spot_services` (tfvars) | ~$40–45/mo | AWS can reclaim a Spot task (2-min notice); ECS restarts it within ~1–2 min. A scheduled job running at that moment waits for its next slot, and the feed watchdog flags it. `api` + `frontend` stay on-demand (a validation enforces this) |
| ECR keeps the last **5** builds per repo (was 20) | `ecr.tf` | ~$5/mo | none: task definitions pin `:latest`; old builds can be rebuilt from git |

How it went in (the order matters):
1. **Spot was switched with the CLI FIRST**, one service at a time
   (`aws ecs update-service ... --capacity-provider-strategy capacityProvider=FARGATE_SPOT,weight=1,base=0 --force-new-deployment`).
   AWS accepts this in place. The Terraform AWS provider does NOT: a
   launch_type → capacity-provider change makes it **replace** the service,
   which would also have brought `ml` back at 0 tasks (it is still in
   `parked_services`). After the CLI switch, the plan showed no service change.
2. `terraform apply`: 7 added, 0 changed, 12 destroyed (Redis + its subnet
   group, parameter group, SG and CPU alarm; 5 ECR lifecycle policies rewritten;
   new api/ingestion task-definition revisions without `REDIS_URL`).
3. api → `:9` and ingestion → `:7` rolled with
   `aws ecs update-service --task-definition <family>` (Terraform ignores
   `task_definition`; the deploy workflow only force-redeploys the CURRENT revision).
4. Verified: all 5 services healthy, every public page and health path 200,
   overview data `success=true`, no errors in the logs, follow-up plan = no changes.

**Next step if no revenue by 15 Jan 2027: Hibernate** (~$95/mo): park
`ingestion`, `ml`, `notifications` at 0 tasks (`--desired-count 0`); the site,
dashboard and login keep serving existing data. Daily feeds, forecasts, SMS and
leaf diagnosis pause. Never let the card fail: suspension puts the records at risk.

**Undo Lean:**
- Back to on-demand: per service, `aws ecs update-service ... --capacity-provider-strategy '[]' --force-new-deployment`
  (an empty list returns it to the launch type), then remove it from
  `spot_services` and plan → no change.
- Redis back: `enable_redis = true` (in the same change as code that uses it) and apply.

## Optional extra saving — park `ml` (reaches ~3 weeks)
The dashboard reads predictions **from the database**, so parking `ml` keeps
every page working; only running a **new** CropGuard leaf-prediction needs it
up. Saves ~$21/mo more (→ ~$152/mo → ~3 weeks on $92).
```
# Park (between demos):
aws ecs update-service --cluster economicbridge-staging-cluster \
  --service economicbridge-staging-ml --desired-count 0 --region eu-west-1
# Un-park (before a live CropGuard demo; ~2 min to start):
aws ecs update-service --cluster economicbridge-staging-cluster \
  --service economicbridge-staging-ml --desired-count 1 --region eu-west-1
```

## ROLLBACK to the original setup (when budget is in place)
1. In `infrastructure/terraform/terraform.tfvars` set:
   - `use_nat_gateway = true`
   - `parked_services = []`
2. (Optional, to match the exact original) In `locals.tf`, `notifications`:
   `cpu = 512`, `memory = 1024`.
3. If `ml` was parked, bring it back: `... --service economicbridge-staging-ml --desired-count 1`.
4. Apply:
   ```
   $env:AWS_PROFILE='economicbridge'
   ~/bin/terraform.exe -chdir=infrastructure/terraform apply
   ```
This **recreates the NAT gateway, moves tasks back to private subnets, restores
`ml` autoscaling and full `notifications` size**. ~2–3 min rolling redeploy, no
data loss.

## Notes
- The Resend email secret (`/economicbridge/staging/resend/api_key`) was created
  and populated with the real key during this apply — email keeps working.
- The `rds.force_ssl` parameter change in the same apply was metadata only
  (`pending-reboot`→`immediate`, value unchanged) — **no DB reboot**.
