import { TickFeed, SymbolSeries, STALE_MS } from '../deriv/ticks';
import { soundService } from '@/services/sound-service';
import { voiceService } from '@/services/voice-service';
import {
    requestSimpleQuote,
    executeBuy,
    monitorUntilSettled,
    releaseQuote,
    settlementTimeoutMs,
} from '../deriv/execution';
import { pipSizeDefault } from '../core/algo-pro-ai';
import { currentLoginId, currentSocket, isAuthorized } from '../deriv/api';
import { isDemoAccount } from '@/utils/account-helpers';

export type HubContractType =
    | 'DIGITEVEN'
    | 'DIGITODD'
    | 'DIGITOVER'
    | 'DIGITUNDER'
    | 'DIGITMATCH'
    | 'DIGITDIFF'
    | 'CALL'
    | 'PUT';

export interface HubTradeIntent {
    symbol: string;
    contractType: HubContractType;
    barrier?: number;
}

export interface HubTradeRow {
    id: number;
    symbol: string;
    name: string;
    contract: string;
    stake: number;
    payout: number;
    result: 'win' | 'loss' | null;
    profit: number;
    at: number;
}

export interface HubSessionSnapshot {
    running: boolean;
    busy: boolean;
    trades: number;
    wins: number;
    losses: number;
    profit: number;
    nextStake: number;
    tickCount: number;
    marketTicks: Record<string, number>;
    digits: Record<string, number[]>;
    quotes: Record<string, number>;
    rows: HubTradeRow[];
    journal: string[];
    lastMessage: string;
    /** Public market-data state for the active session, not the page preview feed. */
    marketStatus?: 'connecting' | 'live' | 'disconnected' | 'unavailable';
    marketError?: string;
}

export interface HubSessionOptions {
    symbols: string[];
    stake: number;
    /** Multiplier applied to the stake after each loss; 1 disables recovery. */
    martingale: number;
    takeProfit: number;
    stopLoss: number;
    durationTicks?: number;
    /** When set, duration is in seconds rather than ticks. */
    durationSeconds?: number;
    nameOf?: (symbol: string) => string;
    /** Stop automatic trading on a rejected proposal or buy rather than retrying every tick. */
    stopOnOrderError?: boolean;
    /** Discard an automatic proposal if the tick which triggered it is stale. */
    requireFreshSignal?: boolean;
    evaluate: (symbol: string, series: SymbolSeries, state: HubSessionSnapshot) => HubTradeIntent | null;
}

export const nextStakeAfter = (base: number, multiplier: number, losses: number): number => {
    if (!Number.isFinite(base) || base <= 0) return 0;
    if (!Number.isFinite(multiplier) || multiplier <= 1 || losses <= 0) return base;
    return Math.round(base * Math.pow(multiplier, losses) * 100) / 100;
};

export const sessionStopReason = (
    profit: number,
    nextStake: number,
    takeProfit: number,
    stopLoss: number
): string | null => {
    if (takeProfit > 0 && profit >= takeProfit) return `Congratulations. TakeProfit Achieved: ${profit.toFixed(2)}`;
    if (stopLoss > 0 && profit <= -stopLoss) return `Sorry!!! Stop Loss Hit: ${profit.toFixed(2)}`;
    if (stopLoss > 0 && nextStake > stopLoss + profit) {
        return `Stopped. Next stake ${nextStake.toFixed(2)} exceeds the remaining loss budget of ${(stopLoss + profit).toFixed(2)}.`;
    }
    return null;
};

const contractLabel = (contractType: HubContractType, barrier?: number): string => {
    switch (contractType) {
        case 'DIGITOVER':
            return `Over ${barrier}`;
        case 'DIGITUNDER':
            return `Under ${barrier}`;
        case 'DIGITMATCH':
            return `Matches ${barrier}`;
        case 'DIGITDIFF':
            return `Differs ${barrier}`;
        default:
            return contractType.replace('DIGIT', '');
    }
};

export class HubSession {
    private opts: HubSessionOptions;
    private feed: TickFeed | null = null;
    private snap: HubSessionSnapshot;
    private consecutiveLosses = 0;
    private inFlight = false;
    private unresolvedPosition = false;
    private generation = 0;
    private tickTotal = 0;
    private idSeq = 0;
    private hooks: { onTick?: (symbol: string, series: SymbolSeries) => void };
    onSnapshot?: (s: HubSessionSnapshot) => void;

    constructor(
        opts: HubSessionOptions,
        hooks: { onSnapshot?: (s: HubSessionSnapshot) => void; onTick?: (symbol: string, series: SymbolSeries) => void } = {}
    ) {
        this.opts = opts;
        this.hooks = hooks;
        this.onSnapshot = hooks.onSnapshot;
        this.snap = this.emptySnap();
    }

    private emptySnap(): HubSessionSnapshot {
        const digits: Record<string, number[]> = {};
        const quotes: Record<string, number> = {};
        const marketTicks: Record<string, number> = {};
        for (const s of this.opts.symbols) {
            digits[s] = [];
            quotes[s] = 0;
            marketTicks[s] = 0;
        }
        return {
            running: false,
            busy: false,
            trades: 0,
            wins: 0,
            losses: 0,
            profit: 0,
            nextStake: this.opts.stake,
            tickCount: 0,
            marketTicks,
            digits,
            quotes,
            rows: [],
            journal: [],
            lastMessage: '',
            marketStatus: 'connecting',
            marketError: '',
        };
    }

    getSnapshot = (): HubSessionSnapshot => this.snap;

    updateOptions(patch: Partial<HubSessionOptions>) {
        this.opts = { ...this.opts, ...patch };
    }

    private emit() {
        this.onSnapshot?.(this.snap);
    }

    private log(message: string) {
        this.snap.lastMessage = message;
        this.snap.journal = [...this.snap.journal.slice(-199), message];
    }

    start(): boolean {
        if (this.snap.running) return false;
        if (this.inFlight || this.unresolvedPosition) {
            this.log('Cannot start: an earlier order or settlement is unresolved. Check broker transactions.');
            this.emit();
            return false;
        }
        if (!isAuthorized() || !currentLoginId() || !isDemoAccount(currentLoginId())) {
            this.log('Trading from this tool is limited to authorized demo accounts.');
            this.emit();
            return false;
        }
        const duration = this.opts.durationSeconds ?? this.opts.durationTicks ?? 1;
        if (!this.opts.symbols.length || !Number.isFinite(this.opts.stake) || this.opts.stake <= 0 ||
            !Number.isInteger(duration) || duration < 1) {
            this.log('Cannot start: choose a market, a positive stake and a valid duration.');
            this.emit();
            return false;
        }
        const sessionLogin = currentLoginId();
        this.generation++;
        this.tickTotal = 0;
        this.snap = this.emptySnap();
        this.snap.running = true;
        this.consecutiveLosses = 0;
        this.log(`Multi-Market Scanner Activated. ${this.opts.symbols.length} Markets`);
        const feed = new TickFeed({
            onStatus: (connected, error) => {
                if (!this.snap.running) return;
                if (!connected) {
                    this.snap.marketStatus = 'disconnected';
                    this.snap.marketError = error || 'reconnecting';
                    this.snap.digits = {};
                    this.log(`Market data disconnected: ${error || 'reconnecting'}.`);
                } else {
                    // A connected-but-stale feed has no usable live sample yet.
                    this.snap.marketStatus = 'connecting';
                    this.snap.marketError = error || '';
                    if (error) this.snap.digits = {};
                }
                this.emit();
            },
            onUnavailable: (symbol, reason) => {
                if (this.snap.running) {
                    this.snap.marketStatus = 'unavailable';
                    this.snap.marketError = reason;
                    this.log(`Market ${symbol}: ${reason}`);
                    this.emit();
                }
            },
            onTick: (symbol, _point, series) => {
                if (!this.snap.running) return;
                if (!isAuthorized() || currentLoginId() !== sessionLogin || !isDemoAccount(currentLoginId())) {
                    this.stop('Active account changed. Trading from this tool is limited to authorized demo accounts.');
                    return;
                }
                this.snap.marketStatus = 'live';
                this.snap.marketError = '';
                this.tickTotal += 1;
                this.snap.tickCount = this.tickTotal;
                this.snap.marketTicks = { ...this.snap.marketTicks, [symbol]: (this.snap.marketTicks[symbol] || 0) + 1 };
                this.snap.digits = { ...this.snap.digits, [symbol]: [...series.digits] };
                this.snap.quotes = { ...this.snap.quotes, [symbol]: series.quotes[series.quotes.length - 1] || 0 };
                try {
                    this.hooks.onTick?.(symbol, series);
                    if (!this.inFlight) {
                        const intent = this.opts.evaluate(symbol, series, this.snap);
                        if (intent) void this.execute(intent, undefined, false, series.lastTickAt, series.sampleVersion ?? 0);
                    }
                } catch (error) {
                    this.stop(`Strategy stopped: ${error instanceof Error ? error.message : 'evaluation failed'}`);
                }
                this.emit();
            },
        });
        this.feed = feed;
        feed.setSymbols(this.opts.symbols);
        feed.start();
        this.emit();
        return true;
    }

    stop(reason = 'Bot stopped by user') {
        this.generation++;
        if (!this.snap.running) return;
        this.snap.running = false;
        this.feed?.stop();
        this.feed = null;
        this.log(reason);
        this.emit();
    }

    /** One-shot manual buy used by Quick Bot / Speedbot / Manual Trader buttons. */
    async buyOnce(intent: HubTradeIntent, amount?: number): Promise<HubTradeRow | null> {
        return this.execute(intent, amount, true);
    }

    private async execute(intent: HubTradeIntent, amount?: number, manual = false, signalTickAt?: number, signalSampleVersion?: number): Promise<HubTradeRow | null> {
        if (this.inFlight || this.unresolvedPosition) {
            this.log('Order blocked: a prior position is still open or has an unknown outcome.');
            this.emit();
            return null;
        }
        if (!isAuthorized() || !currentLoginId() || !isDemoAccount(currentLoginId())) {
            this.log('Trading from this tool is limited to authorized demo accounts.');
            this.emit();
            return null;
        }
        const generation = this.generation;
        const login = currentLoginId();
        const socket = currentSocket();
        this.inFlight = true;
        this.snap.busy = true;
        this.emit();
        if (!manual) {
            this.snap.nextStake = this.snap.nextStake || this.opts.stake;
        }
        const stake = amount ?? (this.snap.nextStake || this.opts.stake);
        if (!Number.isFinite(stake) || stake <= 0) {
            this.inFlight = false;
            this.snap.busy = false;
            this.log('Order blocked: stake must be a positive number.');
            this.emit();
            return null;
        }
        const duration = this.opts.durationSeconds ?? this.opts.durationTicks ?? 1;
        const durationUnit = this.opts.durationSeconds !== undefined ? 's' : 't';
        let row: HubTradeRow | null = null;
        let buyInFlight = false;
        try {
            const name = this.opts.nameOf?.(intent.symbol) || intent.symbol;
            this.log(`Buy: ${contractLabel(intent.contractType, intent.barrier)} (${stake.toFixed(2)}) on ${name}`);
            const { quote, error } = await requestSimpleQuote({
                symbol: intent.symbol,
                contractType: intent.contractType,
                barrier: intent.barrier,
                amount: stake,
                duration,
                durationUnit,
            });
            if (!quote) {
                const message = `Trade error: ${error || 'no quote'}`;
                if (!manual && this.opts.stopOnOrderError) this.stop(message);
                else this.log(message);
                return null;
            }
            if (generation !== this.generation || !isAuthorized() || currentLoginId() !== login || currentSocket() !== socket || (!manual && !this.snap.running)) {
                releaseQuote(quote);
                this.log('Order cancelled before purchase: session stopped or account changed.');
                return null;
            }
            if (!manual && this.opts.requireFreshSignal) {
                const live = this.feed?.getSeries(intent.symbol);
                if (!signalTickAt || Date.now() - signalTickAt > STALE_MS || !live || live.stale || !live.lastTickAt || (live.sampleVersion ?? 0) !== signalSampleVersion) {
                    releaseQuote(quote);
                    this.log('Order cancelled: the triggering market tick is no longer fresh.');
                    return null;
                }
            }
            let buy;
            try {
                buyInFlight = true;
                buy = await executeBuy(quote, stake);
                buyInFlight = false;
            } finally {
                releaseQuote(quote);
            }
            if (buy.outcomeUnknown) {
                this.unresolvedPosition = true;
                this.stop('Buy outcome unknown. Check broker transactions before trading again.');
                this.log('Buy outcome unknown. Check broker transactions before trading again.');
                return null;
            }
            if (buy.error || !buy.contractId) {
                const message = `Trade error: ${buy.error || 'buy failed'}`;
                if (!manual && this.opts.stopOnOrderError) this.stop(message);
                else this.log(message);
                return null;
            }
            this.unresolvedPosition = true;
            const pip = this.feed?.getSeries(intent.symbol)?.pipSize ?? pipSizeDefault(intent.symbol);
            const settle = await monitorUntilSettled(
                buy.contractId,
                pip,
                undefined,
                settlementTimeoutMs(duration, durationUnit)
            );
            if ('error' in settle) {
                this.stop('Settlement unknown. Check the broker before trading again.');
                this.log(`Settlement error: ${settle.error}`);
                return null;
            }
            this.unresolvedPosition = false;
            const profit = settle.profit || 0;
            const result: 'win' | 'loss' = settle.isWon ? 'win' : 'loss';
            row = {
                id: ++this.idSeq,
                symbol: intent.symbol,
                name,
                contract: contractLabel(intent.contractType, intent.barrier),
                stake,
                payout: buy.payout ?? settle.sellPrice,
                result,
                profit,
                at: Date.now(),
            };
            if (!manual) {
                this.snap.trades += 1;
                if (result === 'win') {
                    this.snap.wins += 1;
                    this.consecutiveLosses = 0;
                    this.snap.nextStake = this.opts.stake;
                    this.log(`Contract won: ${profit >= 0 ? '+' : ''}${profit.toFixed(2)} USD`);
                } else {
                    this.snap.losses += 1;
                    this.consecutiveLosses += 1;
                    this.snap.nextStake = nextStakeAfter(this.opts.stake, this.opts.martingale, this.consecutiveLosses);
                    this.log(`Contract lost: ${profit.toFixed(2)} USD`);
                }
                this.snap.profit = Math.round((this.snap.profit + profit) * 100) / 100;
                this.snap.rows = [row, ...this.snap.rows].slice(0, 100);
                const stop = sessionStopReason(this.snap.profit, this.snap.nextStake, this.opts.takeProfit, this.opts.stopLoss);
                if (stop) this.stop(stop);
            } else {
                this.snap.rows = [row, ...this.snap.rows].slice(0, 100);
                this.log(`${result === 'win' ? 'Contract won' : 'Contract lost'}: ${profit >= 0 ? '+' : ''}${profit.toFixed(2)} USD`);
            }
            soundService.play(result === 'win' ? 'win' : 'loss');
            voiceService.announceSettlement({
                bot: 'AI Trading Hub',
                won: result === 'win',
                profit,
                market: name,
            });
            return row;
        } catch (error) {
            if (buyInFlight || this.unresolvedPosition) {
                this.unresolvedPosition = true;
                this.stop('Order or settlement outcome unknown. Check broker transactions before trading again.');
                this.log('Order or settlement outcome unknown. Check broker transactions before trading again.');
            } else {
                const message = error instanceof Error ? error.message : 'unexpected trading error';
                this.stop(`Trading stopped: ${message}`);
                this.log(`Trading stopped: ${message}`);
            }
            return null;
        } finally {
            this.inFlight = false;
            this.snap.busy = false;
            this.emit();
        }
    }

    dispose() {
        // Invalidate a manual quote as well as automatic work when unmounting.
        this.generation++;
        this.feed?.stop();
        this.feed = null;
        this.snap.running = false;
    }
}
