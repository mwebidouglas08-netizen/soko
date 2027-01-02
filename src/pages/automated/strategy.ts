import { HubContractType, HubSessionSnapshot, HubTradeIntent } from '@/bot/engine/hub-session';
import { SymbolSeries } from '@/bot/deriv/ticks';

export type ReAnalyze = 'every_trade' | 'after_every' | 'first_entry' | 'after_loss';
export type Cmp = 'greater' | 'less';

export interface AutoCard {
    id: string;
    title: string;
    market: string;
    n: number;
    pred: number;
    checkSide: string;
    cmp: Cmp;
    threshold: number;
    thenType: string;
    barrier: number;
    reAnalyze: ReAnalyze;
    afterN: number;
    ticks: number;
    stake: number;
    martingale: number;
    pinned: boolean;
    stopLoss: number;
    takeProfit: number;
}

export const WINDOWS = 100;

export const CARDS: AutoCard[] = [
    { id: 'eo-digits', title: 'Even/Odd (Digits)', market: 'R_100', n: 5, pred: 0, checkSide: 'even', cmp: 'greater', threshold: 60, thenType: 'DIGITEVEN', barrier: 0, reAnalyze: 'after_every', afterN: 3, ticks: 1, stake: 0.5, martingale: 1.2, pinned: false, stopLoss: 0, takeProfit: 0 },
    { id: 'eo-pct', title: 'Even/Odd (Percentages)', market: 'R_100', n: WINDOWS, pred: 0, checkSide: 'even', cmp: 'greater', threshold: 60, thenType: 'DIGITEVEN', barrier: 0, reAnalyze: 'after_every', afterN: 3, ticks: 1, stake: 0.5, martingale: 1.2, pinned: false, stopLoss: 0, takeProfit: 0 },
    { id: 'ou-digits', title: 'Over/Under (Digits)', market: 'R_100', n: 3, pred: 5, checkSide: 'greater than', cmp: 'greater', threshold: 60, thenType: 'DIGITOVER', barrier: 4, reAnalyze: 'after_every', afterN: 3, ticks: 1, stake: 0.5, martingale: 1.2, pinned: false, stopLoss: 0, takeProfit: 0 },
    { id: 'ou-pct', title: 'Over/Under (Percentages)', market: 'R_100', n: WINDOWS, pred: 5, checkSide: 'over', cmp: 'greater', threshold: 60, thenType: 'DIGITOVER', barrier: 5, reAnalyze: 'after_every', afterN: 3, ticks: 1, stake: 0.5, martingale: 1.2, pinned: false, stopLoss: 0, takeProfit: 0 },
    { id: 'rf', title: 'Rise/Fall', market: 'R_100', n: WINDOWS, pred: 0, checkSide: 'rise', cmp: 'greater', threshold: 60, thenType: 'CALL', barrier: 0, reAnalyze: 'after_every', afterN: 3, ticks: 1, stake: 0.5, martingale: 1.2, pinned: false, stopLoss: 0, takeProfit: 0 },
    { id: 'md', title: 'Matches/Differs (5)', market: 'R_100', n: WINDOWS, pred: 5, checkSide: 'matches', cmp: 'greater', threshold: 60, thenType: 'DIGITMATCH', barrier: 5, reAnalyze: 'after_every', afterN: 3, ticks: 1, stake: 0.5, martingale: 1.2, pinned: false, stopLoss: 0, takeProfit: 0 },
];

export const evalCard = (card: AutoCard, series: SymbolSeries): HubTradeIntent | null => {
    const digits = series.digits;
    const quotes = series.quotes;
    const symbol = card.market;
    switch (card.id) {
        case 'eo-digits': {
            if (digits.length < card.n) return null;
            const tail = digits.slice(-card.n);
            const hit = card.checkSide === 'even' ? tail.every(d => d % 2 === 0) : tail.every(d => d % 2 === 1);
            if (!hit) return null;
            return { symbol, contractType: card.thenType as HubContractType };
        }
        case 'eo-pct': {
            if (digits.length < WINDOWS) return null;
            const window = digits.slice(-WINDOWS);
            const evenPct = (window.filter(d => d % 2 === 0).length * 100) / window.length;
            const oddPct = 100 - evenPct;
            const watched = card.checkSide === 'even' ? evenPct : oddPct;
            const hit = card.cmp === 'greater' ? watched >= card.threshold : watched <= card.threshold;
            if (!hit) return null;
            return { symbol, contractType: card.thenType as HubContractType };
        }
        case 'ou-digits': {
            if (digits.length < card.n) return null;
            const tail = digits.slice(-card.n);
            const hit = tail.every(d =>
                card.checkSide === 'greater than' ? d > card.pred : card.checkSide === 'less than' ? d < card.pred : d === card.pred);
            if (!hit) return null;
            return { symbol, contractType: card.thenType as HubContractType, barrier: card.barrier };
        }
        case 'ou-pct': {
            if (digits.length < WINDOWS) return null;
            const window = digits.slice(-WINDOWS);
            const overPct = (window.filter(d => d > card.pred).length * 100) / window.length;
            const underPct = (window.filter(d => d < card.pred).length * 100) / window.length;
            const watched = card.checkSide === 'over' ? overPct : underPct;
            const hit = card.cmp === 'greater' ? watched >= card.threshold : watched <= card.threshold;
            if (!hit) return null;
            return { symbol, contractType: card.thenType as HubContractType, barrier: card.pred };
        }
        case 'rf': {
            if (quotes.length < WINDOWS) return null;
            const window = quotes.slice(-WINDOWS);
            let up = 0;
            let down = 0;
            for (let i = 1; i < window.length; i += 1) {
                if (window[i] > window[i - 1]) up += 1;
                else if (window[i] < window[i - 1]) down += 1;
            }
            if (up + down === 0) return null;
            const total = up + down;
            const risePct = (up * 100) / total;
            const fallPct = (down * 100) / total;
            const watched = card.checkSide === 'rise' ? risePct : fallPct;
            const hit = card.cmp === 'greater' ? watched >= card.threshold : watched <= card.threshold;
            if (!hit) return null;
            return { symbol, contractType: card.thenType as HubContractType };
        }
        case 'md': {
            if (digits.length < WINDOWS) return null;
            const window = digits.slice(-WINDOWS);
            const matchPct = (window.filter(d => d === card.pred).length * 100) / window.length;
            const differPct = 100 - matchPct;
            const watched = card.checkSide === 'matches' ? matchPct : differPct;
            const hit = card.cmp === 'greater' ? watched >= card.threshold : watched <= card.threshold;
            if (!hit) return null;
            return { symbol, contractType: card.thenType as HubContractType, barrier: card.pred };
        }
        default:
            return null;
    }
};

/** Reuses the last matched intent between the user's chosen re-analysis points. */
export class CardSignal {
    private intent: HubTradeIntent | null = null;
    private analyzedAt = -1;
    private sampleVersion: number | undefined;

    evaluate(card: AutoCard, series: SymbolSeries, state: HubSessionSnapshot): HubTradeIntent | null {
        // Never reuse a signal from a different continuous live sample.
        const version = series.sampleVersion ?? 0;
        if (this.sampleVersion !== undefined && this.sampleVersion !== version) {
            this.intent = null;
            this.analyzedAt = -1;
        }
        this.sampleVersion = version;
        const ready = card.id === 'eo-digits' || card.id === 'ou-digits'
            ? series.digits.length >= card.n
            : card.id === 'rf' ? series.quotes.length >= WINDOWS : series.digits.length >= WINDOWS;
        if (series.stale || !series.tickCount || !ready) {
            this.intent = null;
            this.analyzedAt = -1;
            return null;
        }
        const n = state.trades;
        const due = !this.intent || (this.analyzedAt !== n && (
            card.reAnalyze === 'every_trade' ||
            (card.reAnalyze === 'after_every' && n > 0 && n % card.afterN === 0) ||
            (card.reAnalyze === 'after_loss' && state.rows[0]?.result === 'loss')
        ));
        if (due) {
            this.intent = evalCard(card, series);
            if (this.intent) this.analyzedAt = n;
        }
        return this.intent;
    }
}
