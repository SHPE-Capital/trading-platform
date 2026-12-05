# Deployment

Backend on EC2 (Docker, Caddy for TLS), frontend on Vercel, database on Supabase.
Pushing to `main` runs CI; when CI passes, [deploy.yml](../../.github/workflows/deploy.yml)
builds the backend image, pushes it to GHCR tagged with the commit SHA, copies
`deploy/` to the server, pulls the image, restarts, health-checks for ~90 s (paper
trading, plus api in full mode), and on failure rolls back to the previous image,
re-checks it, and fails the run either way. A first deploy has no previous image:
a failure there fails loudly and leaves the new image in place to fix forward.
Vercel deploys the frontend on its own from the same push. Read
[Before every deploy](#before-every-deploy) first.

## One-time setup

### AWS
1. Allocate an Elastic IP and attach it to the instance.
2. Security group inbound: 80 and 443 publicly for Caddy; SSH access is also
   needed by the current GitHub-hosted deployment runner. Your-IP-only SSH permits
   manual administration but blocks that workflow. The broad-SSH limitation and
   planned replacement are described under [Hardening](#hardening). Do not expose
   backend/database ports publicly.
3. Instance: a 2 GB box is enough (t4g.small, "unlimited" CPU credits so paper
   trading is never throttled). The memory limits in `deploy/docker-compose.prod.yml`
   assume 2 GB plus the swap file below. Disk of 16 GB or more. Run `uname -m`; if it
   prints `aarch64` (every t4g instance), set the GitHub variable
   `DEPLOY_PLATFORM=linux/arm64` **before the first deploy**: the default builds an
   amd64 image, which will not start on an arm64 box.
4. DNS: A records `api.<domain>` and `paper.<domain>` to the Elastic IP. With no
   domain, use `<ip-with-dashes>.sslip.io` as `DOMAIN` and skip DNS.

### Server (SSH as `ubuntu`)
Docker with the compose plugin installed, then:
```bash
mkdir -p ~/app && cd ~/app
nano .env && chmod 600 .env     # contents: deploy/server.env.example

# 2 GB swap: headroom so a memory spike swaps instead of killing a process.
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```
Memory per container (`deploy/docker-compose.prod.yml`): api 384 MB (heap 256),
paper-trading 768 MB (heap 512, killed last), backtest-worker 768 MB (heap 640,
killed first), caddy 128 MB. Check real use with `docker stats --no-stream` before shrinking the box.
Append the deploy public key to `~/.ssh/authorized_keys`.

### Supabase
- Run migrations from your machine, before the first deploy and after any new migration:
  `cd backend && DATABASE_URL=<session pooler URL> npm run db:migrate`
  Apply a new migration **before** deploying the backend that depends on it. Migration 0018
  (`strategy_versions.algorithm_version`) replaces `save_strategy_version` with a six-argument
  version: the migrated database still accepts an old backend's five-argument call, but a new
  backend calling an un-migrated database fails to save strategies. `npm run db:verify` checks the
  new signature.
- Authentication → URL Configuration: Site URL = the Vercel URL; add
  `https://<app>.vercel.app/**` to redirect URLs.

- Onboarding a lead (they choose their own password; you never see it):
  1. Authentication → Users → **Invite user**. The invite creates a `pending` profile.
  2. Promote them: `update app_users set role = 'lead', membership_status = 'active' where email = '…';`
  3. They open the emailed link, which signs them in and lands on `/set-password`.
  4. Later resets go through `/forgot-password`, linked from the sign-in page.
  Invite and recovery links expire quickly; re-invite or use the reset page if one lapses.
  Enable MFA for leads under Authentication → Multi-Factor if you want a second factor.

### GitHub
- Merge into `main` (the workflow only triggers from there).
- Generate a key: `ssh-keygen -t ed25519 -f deploy_key -N ""`. Public half goes on the server.
- Secrets: `EC2_HOST` (Elastic IP), `EC2_SSH_KEY` (private key, including BEGIN/END lines).
- Settings → Actions → General → Workflow permissions: read and write.
- Optional variable `DEPLOY_MODE`: `full` (default) or `lean`; see [Lean mode](#lean-mode).

### Vercel
Import the repo; Root Directory `frontend`; Production Branch `main`. Environment variables:
```
NEXT_PUBLIC_API_BASE_URL=https://paper.<DOMAIN>/api
NEXT_PUBLIC_BACKTEST_API_BASE_URL=https://api.<DOMAIN>/api
NEXT_PUBLIC_LIVE_API_BASE_URL=https://live.<DOMAIN>/api     # intentionally not served: live actions fail closed
NEXT_PUBLIC_WS_BASE_URL=wss://paper.<DOMAIN>
NEXT_PUBLIC_ENABLE_WEBSOCKET=true
NEXT_PUBLIC_BACKTEST_QUOTE_FILLS=false                     # the server refuses quote-fill backtests
NEXT_PUBLIC_BACKTESTS_ENABLED=true                         # false with DEPLOY_MODE=lean
NEXT_PUBLIC_APP_NAME=SHPE Capital Trading Platform
NEXT_PUBLIC_SUPABASE_URL=https://<project>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon key only, never the service-role key>
```
Then put the Vercel URL into the server's `CORS_ORIGIN` and restart the stack.

## Server `.env`
See [deploy/server.env.example](../../deploy/server.env.example); it lists every
setting production reads, with prod-safe values. On `APP_RUNTIME_ORIGIN=aws-prod`
the backend refuses to start if `ALPACA_TRADING_MODE` is not `paper`,
`ENABLE_LIVE_TRADING` is true, `EXECUTION_TARGET` is `alpaca-live`, or `CORS_ORIGIN`
is unset or names localhost; boolean settings must be true/false (or 1/0, yes/no,
on/off). Keep
`EXECUTION_TARGET=sim` until you intentionally move to `alpaca-paper`.
Production Compose pins `STRATEGY_POLICY_PROFILE=shared`; `aws-prod` refuses a
development policy profile. Supply `EXPECTED_BROKER_ACCOUNT` for that origin.
See [strategy policy](../architecture/strategy-policy.md) for lifecycle rules
and [broker ledger](../architecture/broker-ledger.md) for account preflight.

## Before every deploy

1. **Migrations first.** Apply every new file in `supabase/migrations/` (currently
   through `0022_member_access.sql` and `0023_snapshot_retention.sql`) with
   `npm run db:migrate`, then `npm run db:verify`, before merging the backend that
   needs them (see [Supabase](#supabase)). The deploy does not migrate.
2. **Outside market hours.** A deploy restarts paper trading. The old process hands
   its run leases back on shutdown, but if it is killed or the new one fails to boot,
   open positions go unmanaged until a runner adopts them, up to `RUN_LEASE_SECONDS`
   (90 s) and longer if the deploy rolls back. Deploy before 09:30 or after 16:00
   America/New_York, or on a weekend. CI on `main` triggers Deploy automatically, so
   time merges to `main` the same way.
3. **Early closes.** Strategies flatten off a fixed 16:00 ET close; they do not read
   the exchange calendar's early closes. On **Thursday, Dec 24, 2026 the market closes
   at 13:00 ET**: before 13:00, pause the strategies or flatten their positions by
   hand, or they will hold through the close. Do the same for any other early-close
   day (the day after Thanksgiving, Jul 3 in some years).
4. **Uptime check.** Keep an external monitor (UptimeRobot, Better Stack, ...) on
   `https://paper.<DOMAIN>/ready` every 1-5 minutes. `/health` is liveness only;
   `/ready` answers 503 when the market-data stream has been down for more than
   `READY_MAX_DISCONNECT_MINUTES` (default 5) during the regular session (weekday
   09:30-16:00 ET, holidays not excluded). The container healthcheck stays on
   `/health` on purpose: restarting does not fix a feed outage and would drop the
   run leases.

## Operating it
```bash
cd ~/app
dc="docker compose --env-file .deploy.env -f docker-compose.prod.yml"
$dc ps
$dc logs -f paper-trading
$dc up -d            # re-apply after editing .env
```
- In lean mode add `--profile backtests` to `$dc` only when starting the worker by hand (below).
- First deploy: Actions → Deploy → Run workflow.
- Rollback: re-run Deploy on an older commit.
- Health: `curl https://api.<DOMAIN>/health` (full mode), `curl https://paper.<DOMAIN>/health`;
  readiness: `curl https://paper.<DOMAIN>/ready`.
- Disk: each deploy prunes unused images older than 72 h. Check with `docker system df`.
- Trades and events: Supabase tables `orders`, `fills`, `signals`, `risk_rejections`,
  `run_events`, and `portfolio_snapshots`; use [broker ledger](../architecture/broker-ledger.md)
  for reconciliation/reporting. `event_logs` is not an automatically populated
  recording pipeline; see [replay limits](replay.md#recorded-event-playback-current-boundary).

## Lean mode

`DEPLOY_MODE=lean` (GitHub → Settings → Variables) runs only `paper-trading` and
`caddy`. The `api` and `backtest-worker` containers sit in the `backtests` Compose
profile and stay down, freeing about 1.1 GB of memory limits on a 2 GB box. Backtests
never run inside `paper-trading`: the deploy writes `BACKTESTS_ENABLED=false`, and
paper trading answers 503 to running, saving and comparing backtests. Saved
backtests still open. `https://api.<DOMAIN>` answers a plain 503 ("Backtest API
unavailable") from Caddy while api is down.

To switch:
1. Set the GitHub variable `DEPLOY_MODE=lean` and re-run Deploy. The roll-out
   removes the `api` and `backtest-worker` containers and health-checks paper
   trading only.
2. In Vercel set `NEXT_PUBLIC_BACKTESTS_ENABLED=false` and redeploy the frontend.
   The Backtest link and the run comparison buttons disappear.
3. Back to full: `DEPLOY_MODE=full` (or delete the variable), re-run Deploy, and
   set the Vercel variable back to `true`.

**Approval evidence in lean mode.** Approvals still need a saved, completed
backtest of the proposal's exact version on the deployed algorithm version, from
a clean build. In lean mode it may come from any environment, so a member runs
it on their own machine:
- Check out the deployed commit with no uncommitted changes. The backend reads
  the commit and the clean state from git; leave `APP_BUILD_SHA` and
  `APP_BUILD_DIRTY` unset.
- Point the local backend at the club Supabase project (the same `SUPABASE_URL`
  and keys as production), run the backtest, and save it.
- It then appears on the proposal and qualifies as evidence. A run from a tree
  with uncommitted changes is rejected as "uncommitted build".

## Hardening

TODO: switch the deploy from SSH to GitHub OIDC + AWS SSM Run Command. The current
pipeline needs port 22 open to `0.0.0.0/0` (GitHub-hosted runners have no fixed IPs)
and keeps a long-lived private key in the `EC2_SSH_KEY` secret. Do this before real
money or the club's Alpaca account is involved:

1. Create an IAM OIDC identity provider for `token.actions.githubusercontent.com`.
2. Create a role trusted only by this repo's `main` branch, allowed `ssm:SendCommand`
   on the instance.
3. Attach an instance profile with `AmazonSSMManagedInstanceCore`.
4. In `deploy.yml`, assume the role with `aws-actions/configure-aws-credentials` and
   replace the scp/ssh steps with SSM commands; deliver `deploy/` files via S3 or the image.
5. Close port 22 (use SSM Session Manager for shell access) and delete `EC2_HOST` and
   `EC2_SSH_KEY`.
6. Until then, keep password login off and consider `fail2ban`.

## Troubleshooting
- scp/ssh step fails: malformed `EC2_SSH_KEY` or public key not in `authorized_keys`.
- No certificate: ports 80/443 closed or DNS wrong; check `$dc logs caddy`.
- Login loops or CORS errors: `CORS_ORIGIN` or Supabase redirect URLs don't match the Vercel URL.
