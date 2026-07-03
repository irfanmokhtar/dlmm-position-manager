# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

> Next.js 16 + React 19. APIs differ from older versions — when unsure, read `node_modules/next/dist/docs/` before writing.

## Commands

```bash
npm run dev      # dev server (Turbopack) at http://localhost:3000
npm run worker   # background worker (snapshots, alerts, automation) — separate long-lived process
npm run build    # production build — also runs full typecheck
npm run lint     # eslint
npx tsc --noEmit # typecheck only (fast iteration)
```

No test framework is set up. Verification is done live against the configured pool/wallet (see README), or via the in-app **Preview** (dry-run simulation) on each write action.

## Pending live verification (2026-07-03 roadmap)

Everything below is code-complete, typechecked, build-green, and worker-verified in paper/simulation mode against mainnet state — but NOT yet exercised with a real signed transaction. Verify when convenient:

1. **Priority-fee send path** (`lib/tx.ts`): execute any small write action (Preview → Execute). Confirm the tx confirms, appears in the History modal with a Solscan link, and the tx on Solscan shows the two ComputeBudget instructions.
2. **Telegram delivery**: set `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` in `.env.local`, add an alert rule with a threshold that fires immediately, run the worker, expect the message.
3. **Live automation**: run a policy in paper mode ≥24h with the worker up, review the action feed (Automation modal), then flip one policy to live on a small position. Confirm: action row with signatures, Telegram notification, cooldown blocks an immediate repeat, kill switch stops the next one.

## What this is

A multi-pool Meteora DLMM management app exposing SDK power beyond the official UI: granular per-bin add/remove, custom strategy blends, add/rebalance/resize across **>70-bin extended positions**, fee/reward claims, a Jupiter swap window, plus a background worker providing alerts (Telegram), per-position automation policies (paper→live), snapshot-based performance analytics, and an OHLCV strategy backtester. Multiple local wallets can be configured and switched live in the UI. The dashboard shows every pool the wallet holds positions in (via `DLMM.getAllLbPairPositionsByUser`) plus a persisted watchlist; `POOL_ADDRESS` (default `DEFAULT_POOL_ADDRESS` in `lib/constants.ts`) is only the fallback default pool.

## Architecture

**Signing model — the load-bearing constraint.** Wallets are *local keypairs*, held only in `lib/solana.ts` as a lazy registry built from `env.WALLETS` (insertion order; first = default). `getWallet(pubkey?)` resolves one (no arg → default); `listWallets()` / `getDefaultWalletPubkey()` expose pubkey+label only. All transaction building/signing/sending happens **server-side in `app/api/*` route handlers**. Keypairs must never reach the browser: `lib/{env,solana,dlmm,tx,strategies}.ts` each throw if `window` is defined, and must not be imported from any `"use client"` component. The client only renders data and POSTs action requests.

**Wallet selection.** Each write route takes an optional `wallet` (base58 pubkey) in its body; read routes take `?wallet=` query. Both pass it to `getWallet(body.wallet)` / `getWalletPublicKey(pubkey?)` — unknown pubkey throws, omitted falls back to default. Client picks via `components/WalletSelector.tsx` backed by `lib/wallet-context.tsx` (`WalletProvider` in `app/layout.tsx`), which fetches `/api/wallets` and persists the choice in `localStorage`. The context holds pubkey+label only — secrets stay server-side.

**Read path.** `lib/dlmm.ts#getDlmm()` returns a cached `DLMM` instance and calls `refetchStates()` on every access so reads are fresh. SDK objects contain `BN`, `PublicKey`, and `Decimal` values that are not JSON-safe — route handlers pass responses through `lib/serialize.ts#serialize()` (BN/bigint→string, PublicKey→base58, Decimal→string) before returning. Client-side response shapes live in `lib/types.ts` (no SDK imports).

Additional read routes backed by the Meteora data API (not on-chain SDK):
- `/api/analytics` — GET `?wallet=`: aggregated PnL + portfolio (open + total) for the active pool/wallet.
- `/api/position/pnl` — GET `?wallet=`: per-position PnL list (`PositionPnLResponse`); fetched best-effort in Layout A.
- `/api/wallet/total-claims` — GET `?wallet=`: lifetime claimed fees + LM rewards (`WalletTotalClaimsResponse`).

**Write path.** Every write route accepts `dryRun` and routes through `lib/tx.ts`. `previewTransactions`/`sendTransactions` take `(txs, wallet, extraSigners[], meta?, opts?)`:
- `previewTransactions` simulates **only the first** tx (later chunks depend on earlier ones — e.g. bin-array init — having already landed).
- `sendTransactions` sends sequentially, confirming each before the next, stopping on first failure. Before signing, each tx gets compute-budget ixs prepended (`setComputeUnitPrice` from `PRIORITY_FEE_MICROLAMPORTS`, default 10_000; CU limit from a best-effort pre-send simulation ×1.3) — mutating a signed tx invalidates signatures, so this happens pre-`prepare`. Blockhash expiry retries exactly once with a fresh blockhash.
- `meta` (`lib/txlog.ts#TxLogMeta`: `{action, pool?, origin?}`) makes every sent tx land in the SQLite `tx_log` (status/signature/error per step); routes pass an action label like `"liquidity.add"`. Swap logs explicitly in its route (it bypasses `lib/tx.ts`).
- `signRequired` derives the required-signer set from the **compiled message** (`tx.compileMessage()`), then `partialSign`s only the signers it holds. Critical: SDK-returned legacy `Transaction`s have an **empty `tx.signatures` until compile**, so reading that array directly signs nothing (and `simulateTransaction` defaults to `sigVerify=false`, so a dry-run won't catch it). This is why a fresh position `Keypair` passed as an extra signer co-signs the creation tx without `partialSign` throwing "unknown signer" on the deposit txs.

**Swap is the exception.** `app/api/swap/{quote,execute}` (via `lib/jupiter.ts`, Jupiter v6, override base with `JUPITER_API`) does **not** route through `lib/tx.ts`: Jupiter returns a base64 **`VersionedTransaction`**, signed directly with `tx.sign([wallet])` and sent — no `dryRun`/preview. `lib/tx.ts` only handles legacy `Transaction`.

The UI mirrors this with a **Preview → Execute** flow (Execute is gated behind a successful sim + `confirm()`), see `components/{AddLiquidityPanel,RemovePanel,ActionResult}.tsx`.

**Persistence (`lib/db.ts`).** `better-sqlite3` at `data/app.db` (gitignored, WAL — Next server and worker both write). Migrations are embedded SQL strings tracked via `PRAGMA user_version` — append-only, never edit a shipped entry. Tables: `tx_log`, `pools` (watchlist), `alert_rules`/`alerts`, `snapshots`, `automation_policies`/`automation_actions`, `kv` (worker heartbeat, kill switch). Server-only helpers per domain: `lib/{txlog,pools,alerts,automation}.ts` — all throw if `window` defined. `better-sqlite3` is in Next's default `serverExternalPackages`; no config needed.

**Background worker (`worker/index.ts`, `npm run worker`).** Long-lived Node process (tsx) sharing `lib/` — same local-keypair trust model. Each tick (default 30s, `WORKER_INTERVAL_MS`) builds ONE shared state snapshot: `DLMM.getAllLbPairPositionsByUser` per wallet (position-bearing pools) + `getDlmm` for pinned watch-only pools (watchlist ∪ enabled rules ∪ active policies ∪ env default). Jobs run in order (`worker/jobs/index.ts`): `snapshots` (per-position rows every `SNAPSHOT_INTERVAL_MS`, default 5 min), `alerts` (rule evaluation → `alerts` rows + optional Telegram via `TELEGRAM_BOT_TOKEN`/`TELEGRAM_CHAT_ID`; fire-once w/ re-arm + cooldown), `automation`. Heartbeat → `kv`; UI badge (`WorkerBadge`) polls `/api/worker/status` (stale = 2 missed intervals). Worker crash ≠ app crash.

**Automation engine (`worker/jobs/automation.ts`).** Per-position policies: `auto_recenter` (out-of-range N min), `trailing_recenter` (drift > K bins), `auto_compound` (claim fees ≥ $X then re-add over same range), `stop_loss` (price cross → full exit, self-disables). New policies start in **paper** mode (full pipeline, `previewTransactions` only, zero sends); user flips to live per policy (confirm dialog). Live guardrails in order: kill switch (`kv`, global, blocks live only) → cooldown → daily cap → simulation must pass → SOL fee floor → price sanity vs data API (2%). Actions recorded **before** send (`pending`); rows still pending at worker start are flagged `needs_review`, never auto-retried; `stop_loss` disables itself in the same DB transaction that records the action (at-most-once). Execution builds txs directly from the SDK (recenter mirrors the recenter route's `simulateRebalancePositionWithBalancedStrategy` + `rebalancePosition` flow) and sends via `sendTransactions` with `origin: "automation"`. UI: per-position `AutomationPanel` (rail "Auto" tab + Layout A grid), global `AutomationModal` (kill switch, feed) from the header.

**Analytics / backtest.** `/api/position/history` serves worker snapshots; `components/PositionPerformance.tsx` (Layout A) charts value vs a HODL baseline (first snapshot's amounts marked to price) with gap-breaks, fee APR estimate. `lib/backtest.ts` replays OHLCV (1h, fetched in ≤3-day chunks — the data API caps ~100 candles/request) through real per-bin DLMM conversion math; fee attribution is a documented heuristic (pool TVL spread over ~70 bins, active-bin share). Deterministic within the hour (window end quantized, pool meta cached on that key). `POST /api/backtest`, UI `BacktestModal`.

**UI routing — two layouts, two routes.**

- **Layout B (dashboard, `app/page.tsx`)** — default view. Shows `PoolHeader`, `BinChart`, `WalletSummary` (wraps `ClaimBar`), and `PositionTable`. Clicking a position row opens a sticky right-rail (`PositionRail`, 480 px) in-place — no route change. The rail shows a compact `PositionLiqChart` + one action panel at a time (tab: add/remove/resize/rebalance). Creating a new position (`createMode`) also opens in the rail. Swap is a modal (`SwapModal`) triggered from `AppHeader`.

- **Layout A (per-position page, `app/positions/[id]/page.tsx`)** — full-width detail. Reached from the rail's expand button or direct deep link (`/positions/<base58>`). Re-fetches `/api/{pool,positions}` and `/api/position/pnl` (best-effort). Renders `PositionHeader` (with PnL), a full-width interactive `PositionLiqChart`, optional `PositionBinBreakdown`, and all four action panels in a 2×2 grid. Chart drag gestures (add band, remove band, resize edges, recenter grip) pre-fill the matching panel on release.

Both layouts: each panel takes `lockedPosition?: PositionInfo` — when set it pins `target` and hides the position dropdown (and the `＋ New position` option in Add).

**STRATA design system.** UI uses the STRATA token system. Design tokens live in `app/strata.css`, scoped under `.strata`. Dark/light theme via `lib/theme-context.tsx` (`ThemeProvider`) — sets `data-theme` on the `.strata-root` wrapper; accent (cyan) and density (balanced) are pinned. Shared primitives in `components/strata/ui.tsx`: `I` (icons), `Logo`, `TokenPair`, `Stat`, `Pill`, `PanelCard`, `Seg`, `Field`, `sx` class strings, `shortKey`, `fmtUsd`. Strata components: `AppHeader`, `WalletSummary`, `SwapModal`, `PositionRail`, `PositionLiqChart`, `PositionBinBreakdown`, `PositionHeader`. **Lint gotcha:** ~7 pre-existing `react-hooks/exhaustive-deps` / set-state-in-effect warnings in panels; `npm run build` does not gate on ESLint — do not chase these.

**Client helpers (`lib/client.ts`).** Safe to import from `"use client"` components. Exports `postJson<T>` (typed POST helper) and shared response types: `TxStepResult`, `PreviewResult`, `ActionResponse`.

**Strategy / distribution (`lib/strategies.ts`).** Two deposit paths:
- *Preset* → `StrategyParameters {minBinId, maxBinId, strategyType}` for `addLiquidityByStrategy` / `initializePositionAndAddLiquidityByStrategy`.
- *Custom blend* → weighted sum of per-bin bps from `calculate{Spot,Normal,BidAsk}Distribution`, largest-remainder normalized to 10000 bps **per side**, producing `BinAndAmount[]` for `addLiquidityByWeight` / `initializePositionAndAddLiquidityByWeight`. This is how arbitrary Spot+BidAsk mixes are expressed (the SDK has no single blended strategy type). Blend is **≤70 bins only**.

**Add liquidity by bin count (`app/api/liquidity/add`).** Branches on range width:
- **≤70 bins**: the strategy/blend paths above.
- **>70 and ≤1400 bins (preset only)**: extended-position flow matching the on-chain Solscan reference — `createExtendedEmptyPosition` (the `InitializePosition`) + `chunkDepositWithRebalanceEndpoint` (chunked `InitializeBinArray` + `RebalanceLiquidity` deposits), with `liquidityStrategyParameters` from `buildLiquidityStrategyParameters` + `getLiquidityStrategyParameterBuilder`. **Not** `addLiquidityByStrategyChunkable` — that method is itself 70-bin-limited per its own doc.
- **>1400 bins**, or **blend + >70**: rejected with a 400.

Bin↔price conversion for the by-price range UI is `lib/binmath.ts` (geometric spacing); human→raw `BN` amounts via `lib/amount.ts#toRaw`.

## DLMM SDK facts that shape the code

- **Always confirm exact signatures from `node_modules/@meteora-ag/dlmm/dist/index.d.ts`** before calling a method — it is the source of truth (large single bundled `.d.ts`).
- A position is **one account** holding up to **1400 bins** (extended positions). The 70-bin number is the per-*bin-array* size, not the position cap. Widen/narrow via `increasePositionLength`/`decreasePositionLength(position, side: ResizeSide, length, ...)` → `Transaction[]`. Rebalance via `simulateRebalancePositionWithBalancedStrategy(...)` (preview) then `rebalancePosition(simResponse, ...)`.
- Decreasing position length does **not** refund rent — only full `closePosition` does. Surface this in UI.
- `removeLiquidity` takes a single `bps` over `[fromBinId, toBinId]`, **not** a per-bin array.
- On-chain, deposits and rebalances both emit the `RebalanceLiquidity` instruction; wide ranges split across multiple txns (≈26 bins/tx, `MAX_BIN_LENGTH_PER_TX`).
- The SDK has native limit-order support (`PlaceLimitOrderParams`, `getLimitOrderLiquidity`, `isSupportLimitOrder`) — relevant to the planned limit-orders feature.

## Config / gotchas

- `next.config.ts` uses `transpilePackages: ["@meteora-ag/dlmm", "@coral-xyz/anchor"]`. Do **not** switch to `serverExternalPackages` — the SDK's ESM build directory-imports anchor subpaths, which Node's native ESM loader rejects, breaking the build.
- Env (`.env.local`, gitignored): `RPC_URL` (premium — the SDK is RPC-heavy), `WALLETS` (JSON array of `{ secret, label? }`; each `secret` is base58 **or** JSON byte array — see `lib/env.ts#parseWallets`). Legacy single `WALLET_SECRET` still works as one wallet (migration fallback). Optional: `POOL_ADDRESS`, `JUPITER_API`, `PRIORITY_FEE_MICROLAMPORTS` (0 disables), `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` (alert/automation delivery), `WORKER_INTERVAL_MS`, `SNAPSHOT_INTERVAL_MS`, `AUTOMATION_SOL_FLOOR` (lamports), `APP_URL` (deep links in Telegram messages).
- Read data also comes from Meteora's data API via `lib/meteora-api.ts` (PnL, portfolio, OHLCV, TVL, pool search) — separate from on-chain SDK reads. The worker loads env via `node --env-file=.env.local` (see the `worker` npm script) — Next's automatic `.env.local` loading doesn't apply outside Next.
- The DLMM SDK cannot be imported in `tsx -e` eval snippets (ESM directory-import issue) — use a script file under `scripts/` instead (e.g. `scripts/list-positions.ts`), run with `node --env-file=.env.local --import tsx scripts/<file>.ts`. Top-level await is unavailable there (CJS transform) — wrap in `main()`.
