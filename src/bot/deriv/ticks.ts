import { WS_SERVERS, isProduction } from '@/components/shared/utils/config/config';
import { TickPoint } from '../core/types';

export interface SymbolSeries {
    symbol: string;
    pipSize: number;
    digits: number[];
    quotes: number[];
    lastEpoch: number;
    lastTickAt: number;
    tickCount: number;
    stale: boolean;
    /** Increments when continuity of the live sample is lost. */
    sampleVersion?: number;
    /** True once historical ticks have been pre-loaded for this symbol. */
    seeded?: boolean;
    /**
     * True when Deriv rejected this symbol (`InvalidSymbol`). Some 1s indexes
     * (e.g. 1HZ200V/1HZ300V) are not streamable on the public tick API, so the
     * card must say so instead of sitting blank forever.
     */
    unsupported?: boolean;
}

export interface TickFeedEvents {
    onTick?: (symbol: string, point: TickPoint, series: SymbolSeries) => void;
    onStatus?: (connected: boolean, error?: string) => void;
    /** A single symbol was rejected by the server — never a connection failure. */
    onUnavailable?: (symbol: string, reason: string) => void;
}

const MAX_DIGITS = 2000;
const MAX_QUOTES = 500;
export const STALE_MS = 8000;
const RECONNECT_MS = 2500;
const validPrecision = (value: unknown): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10;

const socketURL = (): string => {
    const base = isProduction() ? WS_SERVERS.PRODUCTION : WS_SERVERS.STAGING;
    return base.replace(/^http/, 'ws');
};

const lastDigitOf = (quote: number, pipSize: number): number => {
    const fixed = quote.toFixed(pipSize);
    return Number(fixed[fixed.length - 1]);
};

export class TickFeed {
    private socket: WebSocket | null = null;
    private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    private staleTimer: ReturnType<typeof setInterval> | null = null;
    private symbols: string[] = [];
    private pendingSubscriptions = new Set<string>();
    private subscriptions = new Map<string, string>();
    private forgottenSubscriptions = new Set<string>();
    private series = new Map<string, SymbolSeries>();
    private disposed = false;
    private events: TickFeedEvents;
    private reconnectAttempts = 0;
    private seedCount = 0;

    constructor(events: TickFeedEvents = {}) {
        this.events = events;
    }

    /**
     * Pre-load `count` historical ticks for every subscribed symbol, over the
     * SAME socket, when it next opens. Seeding this way (instead of one
     * `ticks_history` connection per symbol) keeps a scanner that watches all
     * 17 indexes down to a single WebSocket.
     */
    setSeedCount(count: number) {
        this.seedCount = Math.max(0, count);
    }

    setSymbols(symbols: string[]) {
        const next = [...new Set(symbols.filter(Boolean))];
        const desired = new Set(next);
        const ws = this.socket;
        for (const [symbol, id] of this.subscriptions) {
            if (!desired.has(symbol)) {
                this.forgottenSubscriptions.add(id);
                if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ forget: id }));
                this.subscriptions.delete(symbol);
            }
        }
        for (const old of this.symbols) {
            if (!desired.has(old)) this.series.delete(old);
        }
        this.symbols = next;
        for (const s of this.symbols) {
            if (!this.series.has(s)) {
                this.series.set(s, {
                    symbol: s,
                    pipSize: -1,
                    digits: [],
                    quotes: [],
                    lastEpoch: 0,
                    lastTickAt: 0,
                    tickCount: 0,
                    stale: true,
                });
            }
        }
        if (this.socket && this.socket.readyState === WebSocket.OPEN) {
            this.resubscribe();
        }
    }

    getSeries(symbol: string): SymbolSeries | undefined {
        return this.series.get(symbol);
    }

    seed(symbol: string, pipSize: number, quotes: number[]) {
        if (!validPrecision(pipSize)) return;
        let series = this.series.get(symbol);
        if (!series) {
            series = {
                symbol,
                pipSize: -1,
                digits: [],
                quotes: [],
                lastEpoch: 0,
                lastTickAt: 0,
                tickCount: 0,
                stale: true,
            };
            this.series.set(symbol, series);
        }
        if (series.digits.length && series.pipSize !== pipSize) { series.digits = []; series.quotes = []; }
        series.pipSize = pipSize;
        for (const q of quotes) {
            if (!Number.isFinite(q)) continue;
            series.digits.push(lastDigitOf(q, series.pipSize));
            series.quotes.push(q);
        }
        if (series.digits.length > MAX_DIGITS) series.digits = series.digits.slice(-MAX_DIGITS);
        if (series.quotes.length > MAX_QUOTES) series.quotes = series.quotes.slice(-MAX_QUOTES);
        // History is not evidence of a current live tick.
        if (!series.lastTickAt) series.stale = true;
        series.unsupported = false;
    }

    getAll(): SymbolSeries[] {
        return Array.from(this.series.values());
    }

    start() {
        if (this.socket || this.reconnectTimer) return;
        this.disposed = false;
        this.open();
    }

    stop() {
        this.disposed = true;
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        if (this.staleTimer) clearInterval(this.staleTimer);
        this.reconnectTimer = null;
        this.staleTimer = null;
        this.teardown();
        this.pendingSubscriptions.clear();
        this.subscriptions.clear();
        this.forgottenSubscriptions.clear();
    }

    private open() {
        if (this.disposed) return;
        try {
            this.socket = new WebSocket(socketURL());
        } catch {
            this.events.onStatus?.(false, 'Unable to open market data connection');
            this.scheduleReconnect();
            return;
        }
        const ws = this.socket;
        ws.onopen = () => {
            this.reconnectAttempts = 0;
            this.events.onStatus?.(true);
            this.requestSeedHistory();
            this.resubscribe();
            if (!this.staleTimer) {
                this.staleTimer = setInterval(() => this.markStale(), 2000);
            }
        };
        ws.onmessage = event => {
            try {
                const msg = JSON.parse(event.data as string);
                this.handleMessage(msg);
            } catch {
                // ignore malformed frames
            }
        };
        ws.onclose = () => {
            if (this.socket !== ws) return;
            this.socket = null;
            this.pendingSubscriptions.clear();
            this.subscriptions.clear();
            this.forgottenSubscriptions.clear();
            // A disconnection creates an unknown gap; do not treat observations
            // across that gap as a continuous strategy sample.
            for (const series of this.series.values()) {
                series.digits = [];
                series.quotes = [];
                series.sampleVersion = (series.sampleVersion || 0) + 1;
                series.lastEpoch = 0;
                series.lastTickAt = 0;
                series.tickCount = 0;
                series.stale = true;
                series.seeded = false;
            }
            this.events.onStatus?.(false, 'closed');
            this.scheduleReconnect();
        };
        ws.onerror = () => {
            if (this.socket === ws) this.events.onStatus?.(false, 'Market data connection error');
            // onclose handles reconnection
        };
    }

    private requestSeedHistory() {
        const ws = this.socket;
        if (!ws || ws.readyState !== WebSocket.OPEN || this.seedCount <= 0) return;
        for (const s of this.symbols) {
            ws.send(
                JSON.stringify({ ticks_history: s, count: this.seedCount, end: 'latest', style: 'ticks' })
            );
        }
    }

    private applyHistory(symbol: string, pipSize: number, prices: unknown[]) {
        let series = this.series.get(symbol);
        if (!series) {
            series = {
                symbol,
                pipSize: -1,
                digits: [],
                quotes: [],
                lastEpoch: 0,
                lastTickAt: 0,
                tickCount: 0,
                stale: true,
            };
            this.series.set(symbol, series);
        }
        // Without explicit precision or timestamps, never mix a late history
        // response into already-streaming data (it may overlap or be older).
        if (series.seeded || series.lastEpoch || series.digits.length || !validPrecision(pipSize)) return;
        series.seeded = true;
        series.pipSize = pipSize;
        for (const p of prices) {
            if (p === null || p === undefined || p === '') continue;
            const q = Number(p);
            if (!Number.isFinite(q)) continue;
            series.digits.push(lastDigitOf(q, series.pipSize));
            series.quotes.push(q);
        }
        if (series.digits.length > MAX_DIGITS) series.digits = series.digits.slice(-MAX_DIGITS);
        if (series.quotes.length > MAX_QUOTES) series.quotes = series.quotes.slice(-MAX_QUOTES);
        if (!series.lastTickAt) series.stale = true;
    }

    private handleMessage(msg: any) {
        if (msg?.error) {
            const code = msg.error.code;
            if (code && code !== 'AlreadySubscribed') {
                // A per-symbol rejection (e.g. InvalidSymbol) is NOT a lost
                // connection. Reporting it as one made the whole board read
                // "RECONNECTING" while every other market streamed fine.
                const symbol = msg.echo_req?.ticks || msg.echo_req?.ticks_history;
                if (symbol && this.series.has(symbol)) {
                    const series = this.series.get(symbol)!;
                    if (msg.echo_req?.ticks) {
                        this.pendingSubscriptions.delete(symbol);
                        if (code === 'InvalidSymbol') series.unsupported = true;
                    }
                    this.events.onUnavailable?.(symbol, msg.error.message || code);
                } else {
                    this.events.onStatus?.(false, msg.error.message || code);
                }
            }
            return;
        }
        if (msg?.msg_type === 'history' && Array.isArray(msg.history?.prices)) {
            const symbol = msg.echo_req?.ticks_history || msg.echo_req?.ticks;
            if (symbol && this.symbols.includes(symbol)) this.applyHistory(symbol, msg.pip_size ?? msg.history.pip_size, msg.history.prices);
            return;
        }
        if (!msg?.tick) return;
        const t = msg.tick;
        const symbol = t.symbol || (typeof msg.echo_req?.ticks === 'string' ? msg.echo_req.ticks : '');
        if (!symbol) return;
        const subscriptionId = msg.subscription?.id;
        if (typeof subscriptionId === 'string' && subscriptionId) {
            if (this.forgottenSubscriptions.has(subscriptionId)) return;
            this.pendingSubscriptions.delete(symbol);
            if (!this.symbols.includes(symbol)) {
                this.forgottenSubscriptions.add(subscriptionId);
                if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ forget: subscriptionId }));
                return;
            }
            this.subscriptions.set(symbol, subscriptionId);
        }
        // An old subscription may deliver a tick while its forget is in flight.
        // Never feed it to a strategy after the user switches markets.
        if (!this.symbols.includes(symbol)) return;
        let series = this.series.get(symbol);
        if (!series) {
            series = {
                symbol,
                pipSize: -1,
                digits: [],
                quotes: [],
                lastEpoch: 0,
                lastTickAt: 0,
                tickCount: 0,
                stale: true,
            };
            this.series.set(symbol, series);
        }
        if (t.quote === null || t.quote === undefined || t.quote === '') return;
        const quote = Number(t.quote);
        if (!Number.isFinite(quote)) return;
        if (validPrecision(t.pip_size)) {
            if (series.pipSize !== -1 && series.pipSize !== t.pip_size) {
                series.digits = [];
                series.quotes = [];
                series.tickCount = 0;
                series.sampleVersion = (series.sampleVersion || 0) + 1;
            }
            series.pipSize = t.pip_size;
        }
        if (!validPrecision(series.pipSize)) {
            this.events.onUnavailable?.(symbol, 'Tick precision unavailable');
            return;
        }
        const epoch = Number(t.epoch) || Math.floor(Date.now() / 1000);
        if (epoch <= series.lastEpoch) return;
        // A timer may have been delayed while the tab was suspended. Never
        // stitch observations from before a long interruption into a new sample.
        if (series.lastTickAt && Date.now() - series.lastTickAt > STALE_MS) {
            series.digits = [];
            series.quotes = [];
            series.tickCount = 0;
            series.sampleVersion = (series.sampleVersion || 0) + 1;
            series.seeded = false;
        }
        series.lastEpoch = epoch;
        series.lastTickAt = Date.now();
        series.stale = false;
        series.unsupported = false;
        series.tickCount += 1;
        const digit = lastDigitOf(quote, series.pipSize);
        series.digits.push(digit);
        if (series.digits.length > MAX_DIGITS) series.digits.shift();
        series.quotes.push(quote);
        if (series.quotes.length > MAX_QUOTES) series.quotes.shift();
        this.events.onTick?.(symbol, { epoch, quote, digit }, series);
    }

    private resubscribe() {
        const ws = this.socket;
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        for (const s of this.symbols) {
            // Don't re-ask for a symbol the server already rejected.
            if (this.series.get(s)?.unsupported || this.subscriptions.has(s) || this.pendingSubscriptions.has(s)) continue;
            this.pendingSubscriptions.add(s);
            ws.send(JSON.stringify({ ticks: s, subscribe: 1 }));
        }
    }

    private markStale() {
        const now = Date.now();
        for (const series of this.series.values()) {
            if (series.unsupported || !series.lastTickAt) continue;
            const wasStale = series.stale;
            series.stale = now - series.lastTickAt > STALE_MS;
            if (!wasStale && series.stale) {
                series.digits = [];
                series.quotes = [];
                series.tickCount = 0;
                series.sampleVersion = (series.sampleVersion || 0) + 1;
                series.seeded = false;
                this.events.onStatus?.(this.socket?.readyState === WebSocket.OPEN, `No ticks for ${series.symbol}`);
            }
        }
    }

    private scheduleReconnect() {
        if (this.disposed) return;
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        const delay = Math.min(RECONNECT_MS * 2 ** this.reconnectAttempts, 30000);
        this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 6);
        this.reconnectTimer = setTimeout(() => this.open(), delay);
    }

    private teardown() {
        const ws = this.socket;
        this.socket = null;
        if (ws) {
            ws.onopen = null;
            ws.onmessage = null;
            ws.onclose = null;
            ws.onerror = null;
            try {
                ws.close();
            } catch {
                // already closed
            }
        }
    }
}
