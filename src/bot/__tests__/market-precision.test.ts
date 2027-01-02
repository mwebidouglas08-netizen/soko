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

describe('history and streaming lifecycle', () => {
    it('seeds using top-level precision and waits for a live tick before marking data fresh', () => {
        const feed = new TickFeed();
        feed.setSymbols(['R_100']);
        (feed as any).handleMessage({ msg_type: 'history', echo_req: { ticks_history: 'R_100' }, pip_size: 3, history: { prices: [1.234, null, 1.235] } });
        expect(feed.getSeries('R_100')).toMatchObject({ pipSize: 3, digits: [4, 5], stale: true, lastTickAt: 0 });
        (feed as any).handleMessage({ echo_req: { ticks: 'R_100' }, tick: { quote: 1.236, pip_size: 3, epoch: 2 } });
        expect(feed.getSeries('R_100')).toMatchObject({ digits: [4, 5, 6], stale: false });
    });
    it('uses history response precision in preference to active-symbol metadata', async () => {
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
            socket.onmessage({ data: JSON.stringify({ active_symbols: [{ underlying_symbol: 'R_100', pip_size: 0.01 }] }) });
            socket.onmessage({ data: JSON.stringify({ msg_type: 'history', pip_size: 3, history: { prices: [1.234, 1.235] } }) });
            await expect(result).resolves.toEqual({ digits: [4, 5], quotes: [1.234, 1.235], pipSize: 3 });
        } finally { global.WebSocket = original; }
    });
    it('forgets removed subscriptions and never delivers late ticks from the previous market', () => {
        let socket: any;
        const original = global.WebSocket;
        (global as any).WebSocket = class {
            static OPEN = 1;
            readyState = 1;
            onopen: any; onmessage: any; onclose: any; onerror: any;
            send = jest.fn(); close = jest.fn();
            constructor() { socket = this; }
        };
        const onTick = jest.fn();
        try {
            const feed = new TickFeed({ onTick });
            feed.setSymbols(['R_100']); feed.start(); socket.onopen();
            socket.onmessage({ data: JSON.stringify({ tick: { symbol: 'R_100', quote: 1.23, pip_size: 2, epoch: 1 }, subscription: { id: 'sub-1' } }) });
            feed.setSymbols(['R_50']);
            expect(socket.send.mock.calls.map(([value]: [string]) => JSON.parse(value))).toContainEqual({ forget: 'sub-1' });
            socket.onmessage({ data: JSON.stringify({ tick: { symbol: 'R_100', quote: 1.24, pip_size: 2, epoch: 2 } }) });
            expect(onTick).toHaveBeenCalledTimes(1);
            expect(feed.getSeries('R_100')).toBeUndefined();
            feed.stop();
        } finally { global.WebSocket = original; }
    });
    it('forgets a removed subscription when its first acknowledgement arrives late', () => {
        let socket: any;
        const original = global.WebSocket;
        (global as any).WebSocket = class {
            static OPEN = 1; readyState = 1;
            onopen: any; onmessage: any; onclose: any; onerror: any;
            send = jest.fn(); close = jest.fn();
            constructor() { socket = this; }
        };
        try {
            const feed = new TickFeed(); feed.setSymbols(['R_100']); feed.start(); socket.onopen();
            feed.setSymbols(['R_50']);
            socket.onmessage({ data: JSON.stringify({ echo_req: { ticks: 'R_100' }, tick: { quote: 1.23, pip_size: 2, epoch: 1 }, subscription: { id: 'late' } }) });
            expect(socket.send.mock.calls.map(([value]: [string]) => JSON.parse(value))).toContainEqual({ forget: 'late' });
            feed.stop();
        } finally { global.WebSocket = original; }
    });
});

describe('interrupted live samples', () => {
    it('discards pre-gap observations when a tick arrives after a long pause even if the timer was delayed', () => {
        const clock = jest.spyOn(Date, 'now');
        try {
            const feed = new TickFeed(); feed.setSymbols(['R_100']);
            clock.mockReturnValue(1000);
            (feed as any).handleMessage({ tick: { symbol: 'R_100', quote: 1.23, pip_size: 2, epoch: 1 } });
            clock.mockReturnValue(10001);
            (feed as any).handleMessage({ tick: { symbol: 'R_100', quote: 1.24, pip_size: 2, epoch: 2 } });
            expect(feed.getSeries('R_100')).toMatchObject({ digits: [4], quotes: [1.24], tickCount: 1, stale: false });
        } finally { clock.mockRestore(); }
    });
});

describe('market data connection diagnostics', () => {
    it('reports a WebSocket constructor failure instead of silently waiting', () => {
        const original = global.WebSocket;
        jest.useFakeTimers();
        (global as any).WebSocket = class { constructor() { throw new Error('blocked'); } };
        try {
            const onStatus = jest.fn();
            const feed = new TickFeed({ onStatus });
            feed.setSymbols(['R_100']);
            feed.start();
            expect(onStatus).toHaveBeenCalledWith(false, 'Unable to open market data connection');
            feed.stop();
        } finally {
            global.WebSocket = original;
            jest.useRealTimers();
        }
    });
});
