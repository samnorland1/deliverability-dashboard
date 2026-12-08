# Deliverability Dashboard — Project Notes

## Metric Thresholds

These are the benchmarks used to color-code metric values (red/amber/green).

### Campaigns

| Metric    | Poor       | Good         | Great   |
|-----------|------------|--------------|---------|
| Open Rate | < 35%      | 35–40%       | 40%+    |
| Click Rate| < 0.5%     | 0.5–1%       | 1%+     |
| Bounce    | —          | —            | < 0.5%  |
| Unsub     | —          | —            | < 0.3%  |
| Spam      | —          | —            | < 0.02% |

### Flows

| Metric    | Poor       | Good         | Great   |
|-----------|------------|--------------|---------|
| Open Rate | < 35%      | 35–45%       | 45%+    |
| Click Rate| < 1%       | 1–1.5%       | 1.5%+   |
| Bounce    | —          | —            | < 0.5%  |
| Unsub     | —          | —            | < 0.3%  |
| Spam      | —          | —            | < 0.02% |

**Color coding:**
- 🔴 Red = Poor
- 🟡 Amber = Good (middle tier)
- 🟢 Green = Great

Bounce, Unsub, Spam only have two states: green (great) or red (not great). No amber tier.

## Tech Notes

- Next.js 16 uses `proxy.ts` (not `middleware.ts`). Must be named `proxy`.
- Admin and dashboard pages use hardcoded hex colors (NOT CSS variables) to avoid Tailwind v4 color override issues.
- `/api/sync` is the browser-safe sync route (cookie auth). `/api/cron` is for Vercel cron (CRON_SECRET header).
- Klaviyo rate limits: sequential calls only, 1.5s between campaign/flow, 2s between windows.
- `spam_complaint_rate` and `spam_complaints` are valid Klaviyo stat names.
- Periods: 7 / 30 / 90 days. `metrics_snapshots.period_days` holds the period (unique on client_id, period_days, snapshot_date). Sync Now (`/api/sync?days=N`) syncs the selected period only; the daily cron syncs all three plus Postmaster.
- Postmaster stores one row per domain per day (last 95 days); the dashboard averages DMARC and spam over the selected period and shows the most recent domain reputation.
- Priority clients (higher plans): `clients.priority` (sql/2026-12-08-add-priority.sql). Starred on each card ("Priority?" pill). Priority cards sort first in every sort mode, have an amber border, lead "Priorities to fix", sync first on Sync Now, and Ask AI covers them first (marked in the chat data context + a "Priority clients" section in SYSTEM_PROMPT). Read in its own query so the dashboard still loads if the column is missing.
