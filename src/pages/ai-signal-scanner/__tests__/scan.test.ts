import { discoverMarkets, historyDigits, SCAN_CONCURRENCY, scanMarkets, supportsOneTick, workspaceMatchesCandidate } from '../scan';
import { PROFILES } from '../engine';

const markets = Array.from({ length: 7 }, (_, i) => ({ symbol: `S${i}`, displayName: `Market ${i}`, market: 'forex', submarket: 'major_pairs', pipSize: 2 }));
const contract = { contract_type: 'DIGITOVER', min_contract_duration: '1t', max_contract_duration: '10t' };
const prices = Array.from({ length: 150 }, (_, i) => 1.01 + (i % 10) / 100);

describe('Signal AI market scanning', () => {
    it('discovers all open categories while excluding closed, suspended and duplicate symbols', () => {
        expect(discoverMarkets([
            { underlying_symbol: 'R_100', market: 'synthetic_index', submarket: 'random_index', exchange_is_open: 1, pip_size: 0.01 },
            { symbol: 'frxEURUSD', market: 'forex', submarket: 'major_pairs', exchange_is_open: true, pip: 0.0001 },
            { symbol: 'frxEURUSD', market: 'forex', submarket: 'major_pairs', exchange_is_open: true },
            { symbol: 'closed', market: 'forex', submarket: 'major_pairs', exchange_is_open: 0 },
            { symbol: 'suspended', market: 'forex', submarket: 'major_pairs', exchange_is_open: 1, is_trading_suspended: 1 },
        ]).map(m => [m.symbol, m.market, m.submarket, m.pipSize])).toEqual([
            ['R_100', 'synthetic_index', 'random_index', 2], ['frxEURUSD', 'forex', 'major_pairs', 4],
        ]);
    });
    it('uses the documented top-level history precision before the active-symbol pip increment', () => {
        expect(historyDigits({ pip_size: 5, history: { prices: [1.085] } }, { ...markets[0], pipSize: 4 }, [1.085])).toEqual([0]);
        expect(historyDigits({ history: {} }, { ...markets[0], pipSize: 3 }, [1.085])).toEqual([5]);
        expect(historyDigits({ pip_size: -1 }, markets[0], [1.085])).toBeNull();
    });
    it('requires the selected contract and an explicitly supported one-tick duration', () => {
        expect(supportsOneTick([contract], 'DIGITOVER')).toBe(true);
        expect(supportsOneTick([contract], 'DIGITUNDER')).toBe(false);
        expect(supportsOneTick([{ ...contract, min_contract_duration: '2t' }], 'DIGITOVER')).toBe(false);
        expect(supportsOneTick([{ ...contract, min_contract_duration: '1s' }], 'DIGITOVER')).toBe(false);
    });
    it('checks multiple markets concurrently with a strict bound', async () => {
        let active = 0; let peak = 0;
        const pending: Array<() => void> = [];
        const request = jest.fn((payload: Record<string, unknown>) => {
            if (payload.contracts_for) {
                active++; peak = Math.max(active, peak);
                return new Promise<any>(resolve => pending.push(() => { active--; resolve({ data: { contracts_for: { available: [contract] } } }); }));
            }
            return Promise.resolve({ data: { history: { prices, pip_size: 2 } } });
        });
        const promise = scanMarkets({ markets, strategy: 'over_under', ticks: 150, threshold: 0, history: new Map(), request, cancelled: () => false });
        expect(pending).toHaveLength(SCAN_CONCURRENCY);
        while (pending.length) {
            pending.shift()!();
            await new Promise(resolve => setTimeout(resolve, 0));
        }
        const result = await promise;
        expect(peak).toBe(SCAN_CONCURRENCY);
        expect(result.attempted).toBe(7);
        expect(result.candidates).toHaveLength(7);
        expect(result.candidates.every(c => c.profile.contractType === 'DIGITOVER' && c.market === 'forex')).toBe(true);
    });
    it('reports failures, unsupported contracts and unusable history rather than silently skipping', async () => {
        const request = jest.fn(async (p: Record<string, unknown>) => {
            if (p.contracts_for === 'S0') return { error: { message: 'network error' } };
            if (p.contracts_for === 'S1') return { data: { contracts_for: { available: [] } } };
            if (p.contracts_for) return { data: { contracts_for: { available: [contract] } } };
            return { data: { history: { prices: [null, ...prices], pip_size: 2 } } };
        });
        const result = await scanMarkets({ markets: markets.slice(0, 3), strategy: 'over_under', ticks: 150, threshold: 0, history: new Map(), request, cancelled: () => false });
        expect(result).toMatchObject({ attempted: 3, failed: 1, unsupported: 1, insufficient: 1, candidates: [] });
    });
    it('ranks qualifying verified results and does not fabricate a match above the threshold', async () => {
        const request = jest.fn(async (p: Record<string, unknown>) => {
            if (p.contracts_for) return { data: { contracts_for: { available: [contract] } } };
            const sequence = p.ticks_history === 'S0' ? Array(150).fill(1.09) : prices;
            return { data: { pip_size: 2, history: { prices: sequence } } };
        });
        const options = { markets: markets.slice(0, 2), strategy: 'over_under' as const, ticks: 150, history: new Map(), request, cancelled: () => false };
        const ranked = await scanMarkets({ ...options, threshold: 0 });
        expect(ranked.candidates).toHaveLength(2);
        expect(ranked.candidates[0].symbol).toBe('S0');
        expect(ranked.candidates[0].finalScore).toBeGreaterThan(ranked.candidates[1].finalScore);
        const noMatch = await scanMarkets({ ...options, threshold: 101, history: new Map() });
        expect(noMatch.candidates).toEqual([]);
    });
    it('cancels without scheduling further markets', async () => {
        let stop = false;
        const pending: Array<() => void> = [];
        const request = jest.fn(() => new Promise<any>(resolve => pending.push(() => resolve({ data: { contracts_for: { available: [contract] } } }))));
        const promise = scanMarkets({ markets, strategy: 'over_under', ticks: 150, threshold: 0, history: new Map(), request, cancelled: () => stop });
        stop = true;
        pending.forEach(resolve => resolve());
        const result = await promise;
        expect(result.cancelled).toBe(true);
        expect(request).toHaveBeenCalledTimes(SCAN_CONCURRENCY);
        expect(result.candidates).toEqual([]);
    });
    it('accepts exactly one selected purchase block for even/odd and rise/fall strategies', () => {
        const block = (type: string, values: Record<string, string>) => ({ type, getFieldValue: (field: string) => values[field] });
        for (const profile of [PROFILES.even_odd[0], PROFILES.rise_fall[0]]) {
            const candidate = { symbol: 'S0', marketName: 'Market 0', market: 'forex', submarket: 'major_pairs', profile, finalScore: 70, reasons: [] };
            const blocks = [block('trade_definition_market', { MARKET_LIST: 'forex', SUBMARKET_LIST: 'major_pairs', SYMBOL_LIST: 'S0' }),
                block('trade_definition_tradetype', { TRADETYPE_LIST: profile.category === 'rise_fall' ? 'callput' : 'evenodd' }),
                block('apollo_purchase', { PURCHASE_LIST: profile.contractType })];
            expect(workspaceMatchesCandidate(blocks, candidate)).toBe(true);
            blocks[2] = block('apollo_purchase', { PURCHASE_LIST: 'WRONG' });
            expect(workspaceMatchesCandidate(blocks, candidate)).toBe(false);
        }
    });
    it('blocks execution if Blockly silently chooses a different market or purchase type', () => {
        const candidate = { symbol: 'S0', marketName: 'Market 0', market: 'forex', submarket: 'major_pairs', profile: PROFILES.over_under[0], finalScore: 70, reasons: [] };
        const block = (type: string, values: Record<string, string>) => ({ type, getFieldValue: (field: string) => values[field] });
        const blocks = [block('trade_definition_market', { MARKET_LIST: 'forex', SUBMARKET_LIST: 'major_pairs', SYMBOL_LIST: 'S0' }),
            block('trade_definition_tradetype', { TRADETYPE_LIST: 'overunder' }),
            block('apollo_purchase', { PURCHASE_LIST: 'DIGITOVER' }), block('apollo_purchase', { PURCHASE_LIST: 'DIGITOVER' })];
        expect(workspaceMatchesCandidate(blocks, candidate)).toBe(true);
        blocks[0] = block('trade_definition_market', { MARKET_LIST: 'forex', SUBMARKET_LIST: 'major_pairs', SYMBOL_LIST: 'S1' });
        expect(workspaceMatchesCandidate(blocks, candidate)).toBe(false);
    });
});
