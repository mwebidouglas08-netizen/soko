import { APIBase } from '../api-base';
import { generateDerivApiInstance } from '../appId';
import chartApi from '../chart-api';

jest.mock('../appId', () => ({
    generateDerivApiInstance: jest.fn(), V2GetActiveAccountId: () => 'VRTC123',
}));
jest.mock('../chart-api', () => ({ __esModule: true, default: { init: jest.fn().mockResolvedValue(undefined) } }));
jest.mock('../api-helpers', () => ({ __esModule: true, default: { disposeInstance: jest.fn() } }));
jest.mock('@/services/derivws-accounts.service', () => ({ DerivWSAccountsService: {} }));
jest.mock('@/services/active-symbols-processor.service', () => ({ activeSymbolsProcessorService: {} }));
jest.mock('@/external/bot-skeleton/utils/observer', () => ({ observer: { getState: jest.fn(), emit: jest.fn() } }));

const socket = () => {
    const connection = { readyState: 0, addEventListener: jest.fn(), removeEventListener: jest.fn() };
    return { connection, disconnect: jest.fn(() => { connection.readyState = 3; }), send: jest.fn() };
};

describe('account connection ownership', () => {
    afterEach(() => { jest.clearAllMocks(); localStorage.clear(); jest.useRealTimers(); });

    it('serializes a forced login reconnect after pending initialization', async () => {
        const base = new APIBase();
        const first = socket();
        const second = socket();
        let resolveFirst!: (value: any) => void;
        (generateDerivApiInstance as jest.Mock)
            .mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }))
            .mockResolvedValueOnce(second);
        const opening = base.init();
        const login = base.init(true);
        expect(generateDerivApiInstance).toHaveBeenCalledTimes(1);
        resolveFirst(first);
        await Promise.all([opening, login]);
        expect(generateDerivApiInstance).toHaveBeenNthCalledWith(2, true);
        expect(first.disconnect).toHaveBeenCalledTimes(1);
        expect(base.api).toBe(second);
        expect(chartApi.init).toHaveBeenLastCalledWith(second);
    });

    it('retries a closed connection without deleting the session', async () => {
        jest.useFakeTimers();
        const base = new APIBase();
        const old = socket(); old.connection.readyState = 3;
        base.api = old as any;
        localStorage.setItem('active_loginid', 'VRTC123');
        localStorage.setItem('auth_info', 'session');
        const init = jest.spyOn(base, 'init').mockResolvedValue(undefined);
        base.reconnectIfNotConnected();
        base.reconnectIfNotConnected();
        expect(init).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1000);
        expect(init).toHaveBeenCalledTimes(1);
        expect(localStorage.getItem('auth_info')).toBe('session');
    });
});

it('closes and schedules a reconnect for a WebSocket stuck connecting', async () => {
    jest.useFakeTimers();
    const base = new APIBase();
    const stalled = socket();
    (generateDerivApiInstance as jest.Mock).mockResolvedValueOnce(stalled);
    await base.init();
    expect(stalled.disconnect).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(12000);
    expect(stalled.disconnect).toHaveBeenCalledTimes(1);
    expect(base.reconnection_attempts).toBe(1);
    jest.clearAllTimers();
    jest.useRealTimers();
});


it('automatically retries an initial account URL failure when no socket exists', async () => {
    jest.useFakeTimers();
    const base = new APIBase();
    const next = socket();
    (generateDerivApiInstance as jest.Mock).mockRejectedValueOnce(new Error('OTP unavailable')).mockResolvedValueOnce(next);
    await expect(base.init()).rejects.toThrow('OTP unavailable');
    expect(base.reconnection_attempts).toBe(1);
    await jest.advanceTimersByTimeAsync(1000);
    expect(base.api).toBe(next);
    jest.clearAllTimers();
    jest.useRealTimers();
});
