import chartApi from '../chart-api';

jest.mock('../appId', () => ({ generateDerivApiInstance: jest.fn() }));

describe('chart socket ownership', () => {
    beforeEach(() => { jest.useFakeTimers(); chartApi.api = null; chartApi.time_interval = null; });
    afterEach(() => { if (chartApi.time_interval) clearInterval(chartApi.time_interval); chartApi.time_interval = null; jest.useRealTimers(); });
    it('switches the borrowed socket without disconnecting either account connection', async () => {
        const first = { connection: { readyState: 1 }, disconnect: jest.fn(), send: jest.fn().mockResolvedValue({}) };
        const second = { connection: { readyState: 1 }, disconnect: jest.fn(), send: jest.fn().mockResolvedValue({}) };
        await chartApi.init(first);
        await chartApi.init(second);
        expect(chartApi.api).toBe(second);
        expect(first.disconnect).not.toHaveBeenCalled();
        expect(second.disconnect).not.toHaveBeenCalled();
        jest.advanceTimersByTime(30000);
        expect(second.send).toHaveBeenCalledWith({ time: 1 });
        expect(first.send).not.toHaveBeenCalled();
    });
});
