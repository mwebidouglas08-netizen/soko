import { checkPublicMarketConnection } from '../deriv-market-diagnostics';

jest.mock('@/components/shared/utils/config/config', () => ({
    isProduction: () => true,
    WS_SERVERS: { PRODUCTION: 'wss://example.invalid/public', STAGING: 'wss://staging.invalid/public' },
}));

describe('public market diagnostic', () => {
    let previous: typeof WebSocket;
    let socket: any;
    beforeEach(() => {
        jest.useFakeTimers(); previous = global.WebSocket;
        (global as any).WebSocket = class {
            onopen: any; onmessage: any; onerror: any; onclose: any;
            send = jest.fn(); close = jest.fn();
            constructor() { socket = this; }
        };
    });
    afterEach(() => { global.WebSocket = previous; jest.useRealTimers(); });
    it('uses only a public active-symbols request', async () => {
        const result = checkPublicMarketConnection();
        socket.onopen();
        expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({ active_symbols: 'brief', req_id: 1 });
        socket.onmessage({ data: JSON.stringify({ req_id: 1, active_symbols: [{ underlying_symbol: 'R_100' }] }) });
        await expect(result).resolves.toBe(true);
        expect(socket.close).toHaveBeenCalled();
    });
    it('closes a stalled diagnostic and reports failure', async () => {
        const result = checkPublicMarketConnection(8000);
        jest.advanceTimersByTime(8000);
        await expect(result).resolves.toBe(false);
        expect(socket.close).toHaveBeenCalled();
    });
});
