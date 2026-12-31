import { TickFeed } from '../deriv/ticks';
import { fetchHistoricalTicks } from '../deriv/history';

jest.mock('@/components/shared/utils/config/config', () => ({
    WS_SERVERS: { PRODUCTION: 'wss://api.derivws.com/trading/v1/options/ws/public', STAGING: 'wss://staging.example/ws' },
    isProduction: () => true,
}));

describe('market data precision', () => {
    it('does not fabricate digits when a tick has no precision', () => {
        const onTick = jest.fn();
        const feed = new TickFeed({ onTick });
        feed.setSymbols(['R_100']);
        (feed as any).handleMessage({ tick: { symbol: 'R_100', quote: 123.456, epoch: 1 } });
        expect(onTick).not.toHaveBeenCalled();
        (feed as any).handleMessage({ tick: { symbol: 'R_100', quote: 123.456, pip_size: 3, epoch: 2 } });
        expect(feed.getSeries('R_100')?.digits).toEqual([6]);
    });

    it('does not append old history after a live tick or accept unknown history precision', () => {
        const feed = new TickFeed();
        feed.setSymbols(['R_100']);
        (feed as any).handleMessage({ msg_type: 'history', echo_req: { ticks_history: 'R_100' }, history: { prices: [1.234] } });
        expect(feed.getSeries('R_100')?.digits).toEqual([]);
        (feed as any).handleMessage({ tick: { symbol: 'R_100', quote: 1.236, pip_size: 3, epoch: 2 } });
        (feed as any).handleMessage({ msg_type: 'history', echo_req: { ticks_history: 'R_100' }, history: { prices: [1.234], pip_size: 3 } });
        expect(feed.getSeries('R_100')?.digits).toEqual([6]);
    });

    it('uses pip_size from new active symbols for history', async () => {
        let socket: any;
        const original = global.WebSocket;
        (global as any).WebSocket = class {
            onopen: any; onmessage: any; onclose: any; onerror: any;
            send = jest.fn(); close = jest.fn();
            constructor() { socket = this; }
        };
        try {
            const result = fetchHistoricalTicks('R_100', 2);
            socket.onopen();
            socket.onmessage({ data: JSON.stringify({ active_symbols: [{ underlying_symbol: 'R_100', pip_size: 0.001 }] }) });
            socket.onmessage({ data: JSON.stringify({ msg_type: 'history', history: { prices: [1.234, 1.235] } }) });
            await expect(result).resolves.toEqual({ digits: [4, 5], quotes: [1.234, 1.235], pipSize: 3 });
        } finally { global.WebSocket = original; }
    });
});
