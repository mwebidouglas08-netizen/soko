import moment from 'moment';
import TradingTimes from '../trading-times';
import { api_base } from '../api-base';

jest.mock('../api-base', () => ({ api_base: { api: { send: jest.fn() } } }));
const response = { trading_times: { markets: [{ submarkets: [{ symbols: [
    { underlying_symbol: 'R_100', times: { open: ['00:00:00'], close: ['23:59:59'] } },
] }] }] } };

describe('trading hours startup', () => {
    beforeEach(() => { jest.useFakeTimers(); api_base.api.send.mockReset(); });
    afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); });

    it('completes initial startup without waiting for the next daily refresh', async () => {
        api_base.api.send.mockResolvedValueOnce(response).mockImplementation(() => new Promise(() => {}));
        const service = new TradingTimes({ ws: null, server_time: moment.utc('2026-01-01T12:00:00Z') });
        await expect(service.initialise()).resolves.toBeUndefined();
        expect(service.is_initialised).toBe(true);
        expect(api_base.api.send).toHaveBeenCalledTimes(2);
    });

    it('times out a stalled request and allows concurrent callers to retry', async () => {
        api_base.api.send.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue(response);
        const service = new TradingTimes({ ws: null, server_time: moment.utc('2026-01-01T12:00:00Z') });
        const first = service.initialise();
        const second = service.initialise();
        const firstAssertion = expect(first).rejects.toThrow('timed out');
        const secondAssertion = expect(second).rejects.toThrow('timed out');
        await jest.advanceTimersByTimeAsync(8000);
        await Promise.all([firstAssertion, secondAssertion]);
        expect(service.is_initialised).toBe(false);
        await expect(service.initialise()).resolves.toBeUndefined();
    });
    it('compares intraday timestamps in matching units', () => {
        const service = new TradingTimes({ ws: null, server_time: moment.utc('2026-01-01T12:00:00Z') });
        service.trading_times.R_100 = { times: [{ open: new Date('2026-01-01T11:00:00Z'), close: new Date('2026-01-01T13:00:00Z') }] };
        expect(service.calcIsMarketOpened('R_100')).toBe(true);
    });
    it('rejects a broker error instead of inventing market hours', async () => {
        api_base.api.send.mockResolvedValue({ error: { message: 'unavailable' } });
        const service = new TradingTimes({ ws: null, server_time: moment.utc('2026-01-01T12:00:00Z') });
        await expect(service.initialise()).rejects.toThrow('Trading times request rejected');
        expect(service.is_initialised).toBe(false);
    });

});
