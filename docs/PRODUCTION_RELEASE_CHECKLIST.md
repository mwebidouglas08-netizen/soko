# Production release checklist

Use this checklist when deploying changes to the trading application. A successful
build or a READY deployment establishes that the build completed; it does not prove
that the broker connection, order execution, or a strategy is safe or profitable.

## Before merging

1. Review the pull request and wait for the GitHub CI and Vercel preview checks.
2. Check that the PR targets the intended production branch and project. A PR only
   contains its own diff; previously merged fixes are already part of the base branch.
3. Do not place credentials, account tokens, OTP URLs, or secrets in the PR or logs.

## After merging

1. In Vercel, open the production project's latest deployment. Confirm it is READY,
   has been assigned the expected production domain, and its Git commit is the new
   main-branch commit. A merge triggers a new deployment only if the project's Git
   integration and deployment settings are configured to do so.
2. Open the actual production URL and refresh it. Confirm that the app loads, the
   Signal AI background animates (unless reduced motion is enabled), and the market
   connection status is accurate. If connectivity fails, use **Check connection**
   and investigate the browser/network and broker status; the public diagnostic does
   not verify an authenticated account.
3. In Signal AI, run a scan and confirm the app either shows ranked results or
   clearly reports why no markets could be evaluated. Check that a selected market
   and contract are retained when the bot is loaded. A historical ranking is not a
   forecast or a guarantee that a qualifying market will exist.
4. Validate login, account selection, live ticks, and any order/settlement workflow
   with an authorized **demo** account before considering real-money use. Do not
   submit real orders as a deployment smoke test. If a buy or settlement is unknown,
   reconcile it with the broker before retrying or starting another position.
5. If the release does not behave as expected, stop trading and use Vercel's
   deployment controls to return to a previously verified production deployment.
   Investigate and test before promoting a replacement.

## Uncertain orders and session limits

A submitted buy can reach the broker even if the response is lost. If the app reports
an unknown buy or settlement, stop all trading and inspect the broker's transaction
and open-position history for the correct account. Already-submitted orders cannot
be cancelled by the app's stop button, and other workers may already have orders in
flight. The bot guards in this release are local to the running engine instance: they
do not persist across a reload, navigation that creates a new session, another browser
tab, or a different bot. Reloading is **not** reconciliation. Do not start another
bot or position until the broker has confirmed the status of all affected orders.
This release does not provide automatic broker reconciliation or a shared account-wide
order lock.

## Signal AI recovery

Signal AI ranks available one-tick markets from historical data; it does not use a
trained AI model, predict future prices, or automatically rescan after launching the
Blockly bot. A result is not evidence of an edge or profit. On the generated bot,
martingale is disabled by default and can be explicitly enabled at a multiplier no
higher than 2. When enabled, it stops after three consecutive losses, permitting at
most two recovery orders. The bot also stops before an order whose calculated stake
exceeds the remaining session loss budget. These safeguards do not guarantee recovery
or a maximum loss: prices, payouts, order execution, connection failures, concurrent
activity or other account activity can differ from the bot's assumptions. Test in a
demo account, inspect the journal and broker transactions, and stop trading if the
bot's behavior is unexpected. Do not use a production account to test this feature.

## Automated-bot demo verification

Some Trading Hub tools intentionally accept **demo accounts only**; they now report
this before starting instead of appearing to trade on a real account. This release
does not enable real-money orders in those tools. Other trading engines have separate
live-order controls; inspect each strategy and its risk settings before use.

After deployment, use a demo account to verify each intended bot separately: check
that its selected market receives fresh ticks, its displayed duration matches the
broker proposal, a qualifying strategy condition appears, and the transaction journal
and broker history agree on any demo order and settlement. A strategy may correctly
wait without placing a trade when its conditions or risk gates are not met. If the
feed disconnects, an order outcome is unknown, or the account changes, stop and
reconcile with the broker before restarting. These checks do not establish a trading
edge or guarantee profits; real-money execution has not been verified in CI.

### Automated cards (demo-only)

- Select an authorized demo account; set a positive stop loss at least equal to the stake. Take profit is optional. Stop loss is a local control and cannot guarantee a maximum loss.
- Start each of the six cards one at a time and observe a complete live-tick → proposal → purchase → settlement lifecycle on the broker. Percentage and rise/fall cards require 100 fresh live ticks; a matching condition is not guaranteed. No order should be placed merely because a card is running.
- Verify the chosen market, digit window, condition, contract, barrier, stake, tick duration and re-analysis interval. The last matching signal is reused until a new analysis is due; changing active settings stops the card.
- Disconnect or switch accounts while a proposal is pending and confirm no purchase follows; check the broker directly for any unknown order or settlement. A rejection stops the automated card and reports the error.
- These checks do not establish profitability. Automated Hub cards deliberately remain demo-only: unknown-outcome state is not persisted across reloads, other tabs or bot instances, and account-wide broker reconciliation is not implemented. Do not infer real-money readiness from mocked tests or a successful build.

### Automated waiting diagnostics

The active card now distinguishes a connecting or disconnected execution feed,
an unavailable market, live sample collection, a condition that has not matched,
and an order awaiting the broker. The board's preview feed is separate; a moving
preview price alone does not prove the active execution feed or trading socket works.

`NEXT_PUBLIC_DERIV_ENV` must match at build and serverless runtime. When unset,
the public feed, account API, and OAuth now all default to production; configure
`preview` explicitly for staging. Check the deployed project's environment and
OAuth app/redirect registration separately; a successful build does not verify them.
Always verify a full order lifecycle with an authorized demo account and compare
the broker's transaction history; a live feed or matching signal is not itself a trade.

### Automated / Bot Builder wait diagnostics

- Automated cards start with stop loss set to zero; enter a positive stop loss at least equal to the stake before pressing Start. Start rejections and stop reasons appear on the selected card. These controls remain demo-only.
- In Bot Builder, the generic running message does not prove a live tick or a valid purchase condition. Check the journal, selected market, live ticks and account connection. Signal AI uses the selected market and contract; its over/under recovery filter can deliberately wait for several matching digits after a loss.
- Changes to tick monitoring and the scope watcher have regression tests using simulated services. Verify market switching, real tick updates, Signal AI launch and settlement on an authorized demo account before release. These tests are not broker-connected and do not establish production reliability or profitability.
- Do not enable real-account Hub trading until unknown buy outcomes and open positions are reconciled across reloads, tabs and bot sessions. Automated retries, concurrent bots and disconnections need broker-connected verification. Never use a real order as a connectivity test.
