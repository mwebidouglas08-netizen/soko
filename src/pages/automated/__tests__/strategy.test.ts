import { HubSessionSnapshot } from '@/bot/engine/hub-session';
import { SymbolSeries } from '@/bot/deriv/ticks';
import { CARDS, CardSignal, evalCard } from '../strategy';

const series = (digits: number[], quotes = digits.map((_, i) => i)): SymbolSeries => ({
    symbol: 'R_100', pipSize: 2, digits, quotes, lastEpoch: 1, lastTickAt: 1, tickCount: 1, stale: false,
});
const state = (trades: number, result: 'win' | 'loss' = 'win') => ({ trades, rows: trades ? [{ result }] : [] }) as HubSessionSnapshot;
const card = (id: string) => CARDS.find(c => c.id === id)!;

describe('Automated strategy cards', () => {
    it.each([
        ['eo-digits', series([2, 2, 2, 2, 2]), 'DIGITEVEN', undefined],
        ['eo-pct', series(Array(100).fill(2)), 'DIGITEVEN', undefined],
        ['ou-digits', series([6, 7, 8]), 'DIGITOVER', 4],
        ['ou-pct', series(Array(100).fill(6)), 'DIGITOVER', 5],
        ['rf', series(Array(100).fill(2)), 'CALL', undefined],
        ['md', series(Array(100).fill(5)), 'DIGITMATCH', 5],
    ])('%s evaluates its stated condition and trade', (id, ticks, contractType, barrier) => {
        const signal = new CardSignal();
        expect(signal.evaluate(card(id), ticks, state(0))).toMatchObject({ symbol: 'R_100', contractType, ...(barrier === undefined ? {} : { barrier }) });
    });
    it('requires every one of the selected over/under digits to match', () => {
        expect(evalCard(card('ou-digits'), series([6, 3, 8]))).toBeNull();
    });
    it('requires the full percentage window and actual movement for rise/fall', () => {
        expect(evalCard(card('eo-pct'), series(Array(99).fill(2)))).toBeNull();
        const falling = { ...card('rf'), cmp: 'less' as const };
        expect(evalCard(falling, series(Array(100).fill(2), Array(100).fill(1)))).toBeNull();
    });
    it('starts on a matching first signal, reuses it, then waits for a new match at the selected trade interval', () => {
        const c = card('eo-digits');
        const signals = new CardSignal();
        const yes = series([2, 2, 2, 2, 2]);
        const no = series([1, 1, 1, 1, 1]);
        expect(signals.evaluate(c, no, state(0))).toBeNull();
        expect(signals.evaluate(c, yes, state(0))).not.toBeNull();
        expect(signals.evaluate(c, no, state(1))).not.toBeNull();
        expect(signals.evaluate(c, no, state(2))).not.toBeNull();
        expect(signals.evaluate(c, no, state(3))).toBeNull();
        expect(signals.evaluate(c, yes, state(3))).not.toBeNull();
        expect(signals.evaluate(c, no, state(4))).not.toBeNull();
    });
    it('re-analyzes after a loss, while first-entry-only retains its initial signal', () => {
        const yes = series([2, 2, 2, 2, 2]);
        const no = series([1, 1, 1, 1, 1]);
        const afterLoss = { ...card('eo-digits'), reAnalyze: 'after_loss' as const };
        const signal = new CardSignal();
        expect(signal.evaluate(afterLoss, yes, state(0))).not.toBeNull();
        expect(signal.evaluate(afterLoss, no, state(1, 'win'))).not.toBeNull();
        expect(signal.evaluate(afterLoss, no, state(2, 'loss'))).toBeNull();
        expect(signal.evaluate(afterLoss, yes, state(2, 'loss'))).not.toBeNull();
        const first = new CardSignal();
        const c = { ...afterLoss, reAnalyze: 'first_entry' as const };
        expect(first.evaluate(c, yes, state(0))).not.toBeNull();
        expect(first.evaluate(c, no, state(1, 'loss'))).not.toBeNull();
    });
    it('re-analyzes after every trade and discards cached signals on an interrupted feed', () => {
        const yes = series([2, 2, 2, 2, 2]);
        const no = series([1, 1, 1, 1, 1]);
        const c = { ...card('eo-digits'), reAnalyze: 'every_trade' as const };
        const signal = new CardSignal();
        expect(signal.evaluate(c, yes, state(0))).not.toBeNull();
        expect(signal.evaluate(c, no, state(1))).toBeNull();
        expect(signal.evaluate(c, yes, state(1))).not.toBeNull();
        expect(signal.evaluate(c, { ...yes, stale: true }, state(1))).toBeNull();
        expect(signal.evaluate({ ...c, reAnalyze: 'first_entry' }, no, state(1))).toBeNull();
        expect(signal.evaluate({ ...c, reAnalyze: 'first_entry' }, yes, state(1))).not.toBeNull();
        expect(signal.evaluate({ ...c, reAnalyze: 'first_entry' }, { ...no, sampleVersion: 1 }, state(1))).toBeNull();
    });
});
