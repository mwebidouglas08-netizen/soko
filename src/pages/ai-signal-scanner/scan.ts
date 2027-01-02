import { lastDigit, PROFILES, scoreOutcome, toPrice, type Candidate, type Market, type ScoreHistory, type StrategyId } from './engine';

// Limit concurrent broker requests rather than firing one per market at once.
export const SCAN_CONCURRENCY = 4;

type Request = (payload: Record<string, unknown>, timeoutMs?: number) => Promise<{ data?: any; error?: { message?: string } }>;

export const discoverMarkets = (symbols: any[]): Market[] => {
    const seen = new Set<string>();
    return symbols.flatMap(s => {
        const symbol = s?.underlying_symbol || s?.symbol;
        if (typeof symbol !== 'string' || !symbol || seen.has(symbol) || !s.market || !s.submarket ||
            (s.exchange_is_open !== 1 && s.exchange_is_open !== true) || s.is_trading_suspended === 1 || s.is_trading_suspended === true) return [];
        seen.add(symbol);
        const pip = Number(s.pip_size ?? s.pip);
        return [{
            symbol, market: s.market, submarket: s.submarket,
            displayName: s.underlying_symbol_name || s.display_name || symbol,
            pipSize: Number.isFinite(pip) && pip > 0 ? Math.max(0, Math.min(10, -Math.floor(Math.log10(pip)))) : undefined,
        }];
    });
};

// The generated Blockly bot has a fixed 1-tick duration. Only present a type
// when the broker explicitly reports that one tick is in its duration range.
export const supportsOneTick = (contracts: any[], type: string): boolean => contracts.some(c => {
    if (c?.contract_type !== type) return false;
    const min = /^(\d+)t$/.exec(String(c.min_contract_duration ?? ''));
    const max = /^(\d+)t$/.exec(String(c.max_contract_duration ?? ''));
    return !!min && !!max && Number(min[1]) <= 1 && Number(max[1]) >= 1;
});

/** The history response exposes decimal places at the top level. Active-symbol
 * pip_size is a tick increment, so it is only a fallback when history omits it. */
export const historyDigits = (data: any, market: Market, prices: number[]): number[] | null => {
    const decimals = data?.pip_size ?? data?.history?.pip_size ?? market.pipSize;
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 10) return null;
    return prices.map(p => lastDigit(p, decimals) as number);
};

export interface ScanSummary {
    candidates: Candidate[];
    attempted: number;
    failed: number;
    unsupported: number;
    insufficient: number;
    cancelled: boolean;
}

export const scanMarkets = async (opts: {
    markets: Market[]; strategy: StrategyId; ticks: number; threshold: number; history: ScoreHistory;
    request: Request; cancelled: () => boolean; onProgress?: (completed: number, total: number) => void;
}): Promise<ScanSummary> => {
    const { markets, strategy, ticks, threshold, history, request, cancelled, onProgress } = opts;
    const result: ScanSummary = { candidates: [], attempted: 0, failed: 0, unsupported: 0, insufficient: 0, cancelled: false };
    let cursor = 0;
    let completed = 0;
    const worker = async () => {
        while (!cancelled()) {
            const index = cursor++;
            if (index >= markets.length) break;
            const market = markets[index];
            result.attempted++;
            try {
                const contracts = await request({ contracts_for: market.symbol }, 20000);
                if (cancelled()) break;
                if (contracts.error || !Array.isArray(contracts.data?.contracts_for?.available)) { result.failed++; continue; }
                const supported = PROFILES[strategy].filter(p => supportsOneTick(contracts.data!.contracts_for.available, p.contractType));
                if (!supported.length) { result.unsupported++; continue; }
                const response = await request({ ticks_history: market.symbol, count: ticks, end: 'latest', style: 'ticks' }, 20000);
                if (cancelled()) break;
                if (response.error || !Array.isArray(response.data?.history?.prices)) { result.failed++; continue; }
                const prices = response.data!.history.prices.map(toPrice);
                if (prices.some((p: number | null) => p === null) || prices.length < 100) { result.insufficient++; continue; }
                let sequence: unknown[];
                if (strategy === 'rise_fall') {
                    sequence = [];
                    for (let i = 1; i < prices.length; i++) {
                        if (prices[i] > prices[i - 1]) sequence.push('up');
                        else if (prices[i] < prices[i - 1]) sequence.push('down');
                    }
                } else {
                    const digits = historyDigits(response.data, market, prices);
                    if (!digits) { result.insufficient++; continue; }
                    sequence = digits;
                }
                let best: Candidate | null = null;
                for (const profile of supported) {
                    const score = scoreOutcome(sequence, profile, `${strategy}:${market.symbol}:${profile.id}`, history);
                    if (score && (!best || score.finalScore > best.finalScore)) {
                        best = { symbol: market.symbol, marketName: market.displayName, market: market.market, submarket: market.submarket,
                            profile, finalScore: score.finalScore, reasons: score.reasons };
                    }
                }
                if (!best) result.insufficient++;
                else if (best.finalScore >= threshold) result.candidates.push(best);
            } catch { result.failed++; }
            finally { completed++; if (!cancelled()) onProgress?.(completed, markets.length); }
        }
    };
    await Promise.all(Array.from({ length: Math.min(SCAN_CONCURRENCY, markets.length) }, worker));
    result.cancelled = cancelled();
    result.candidates.sort((a, b) => b.finalScore - a.finalScore || a.symbol.localeCompare(b.symbol));
    return result;
};

// Blockly dropdowns can silently fall back when a market or contract is not
// available. Do not execute a strategy different from the selected candidate.
export const workspaceMatchesCandidate = (blocks: any[], candidate: Candidate): boolean => {
    const market = blocks.find(b => b.type === 'trade_definition_market');
    const type = blocks.find(b => b.type === 'trade_definition_tradetype');
    const expectedType = candidate.profile.category === 'rise_fall' ? 'callput' : candidate.profile.category === 'even_odd' ? 'evenodd' : 'overunder';
    const purchases = blocks.filter(b => b.type === 'apollo_purchase');
    return !!market && !!type && market.getFieldValue('MARKET_LIST') === candidate.market &&
        market.getFieldValue('SUBMARKET_LIST') === candidate.submarket && market.getFieldValue('SYMBOL_LIST') === candidate.symbol &&
        type.getFieldValue('TRADETYPE_LIST') === expectedType && purchases.length === (candidate.profile.category === 'over_under' ? 2 : 1) &&
        purchases.every(b => b.getFieldValue('PURCHASE_LIST') === candidate.profile.contractType);
};
