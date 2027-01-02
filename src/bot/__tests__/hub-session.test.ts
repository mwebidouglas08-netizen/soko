import { HubSession } from '../engine/hub-session';
import { currentLoginId, currentSocket, isAuthorized } from '../deriv/api';
import { executeBuy, monitorUntilSettled, releaseQuote, requestSimpleQuote } from '../deriv/execution';
import { TickFeed } from '../deriv/ticks';

jest.mock('../deriv/api', () => ({ currentLoginId: jest.fn(), currentSocket: jest.fn(), isAuthorized: jest.fn() }));
jest.mock('../deriv/execution', () => ({
    requestSimpleQuote: jest.fn(), executeBuy: jest.fn(), releaseQuote: jest.fn(),
    monitorUntilSettled: jest.fn(), settlementTimeoutMs: jest.fn(() => 1000),
}));
jest.mock('../deriv/ticks', () => ({ TickFeed: jest.fn() }));
jest.mock('@/services/sound-service', () => ({ soundService: { play: jest.fn() } }));
jest.mock('@/services/voice-service', () => ({ voiceService: { announceSettlement: jest.fn() } }));

const options = { symbols: ['R_100'], stake: 1, martingale: 1, takeProfit: 0, stopLoss: 0, evaluate: () => null };
const intent = { symbol: 'R_100', contractType: 'DIGITEVEN' as const };

describe('HubSession order safety', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (isAuthorized as jest.Mock).mockReturnValue(true);
        (currentLoginId as jest.Mock).mockReturnValue('VRTC123');
        (currentSocket as jest.Mock).mockReturnValue('socket');
    });
    it('rejects real and unauthorized accounts before requesting a proposal', async () => {
        (currentLoginId as jest.Mock).mockReturnValue('CR123');
        const session = new HubSession(options);
        await session.buyOnce(intent);
        (isAuthorized as jest.Mock).mockReturnValue(false);
        await session.buyOnce(intent);
        expect(requestSimpleQuote).not.toHaveBeenCalled();
    });
    it('releases and does not buy a quote that resolves after stop', async () => {
        let respond: (value: any) => void = () => {};
        (requestSimpleQuote as jest.Mock).mockReturnValue(new Promise(resolve => { respond = resolve; }));
        const session = new HubSession(options);
        const pending = session.buyOnce(intent);
        session.stop();
        const quote = { id: 'q' };
        respond({ quote });
        await pending;
        expect(releaseQuote).toHaveBeenCalledWith(quote);
        expect(executeBuy).not.toHaveBeenCalled();
    });
    it('does not buy if the account changes while quoting', async () => {
        let respond: (value: any) => void = () => {};
        (requestSimpleQuote as jest.Mock).mockReturnValue(new Promise(resolve => { respond = resolve; }));
        const session = new HubSession(options);
        const pending = session.buyOnce(intent);
        (currentLoginId as jest.Mock).mockReturnValue('CR123');
        respond({ quote: { id: 'q' } });
        await pending;
        expect(executeBuy).not.toHaveBeenCalled();
    });
});

describe('HubSession unresolved buys', () => {
    it('blocks further manual orders after an indeterminate buy', async () => {
        jest.clearAllMocks();
        (isAuthorized as jest.Mock).mockReturnValue(true);
        (currentLoginId as jest.Mock).mockReturnValue('VRTC123');
        (currentSocket as jest.Mock).mockReturnValue('socket');
        (requestSimpleQuote as jest.Mock).mockResolvedValue({ quote: { id: 'q' } });
        (executeBuy as jest.Mock).mockResolvedValue({ error: 'timeout', outcomeUnknown: true });
        const session = new HubSession(options);
        await session.buyOnce(intent);
        await session.buyOnce(intent);
        expect(executeBuy).toHaveBeenCalledTimes(1);
        expect(requestSimpleQuote).toHaveBeenCalledTimes(1);
    });
});

describe('HubSession disposal', () => {
    it('does not submit a manual buy if the page is disposed while its quote is pending', async () => {
        jest.clearAllMocks();
        (isAuthorized as jest.Mock).mockReturnValue(true);
        (currentLoginId as jest.Mock).mockReturnValue('VRTC123');
        (currentSocket as jest.Mock).mockReturnValue('socket');
        let respond: (value: any) => void = () => {};
        (requestSimpleQuote as jest.Mock).mockReturnValue(new Promise(resolve => { respond = resolve; }));
        const session = new HubSession(options);
        const pending = session.buyOnce(intent);
        session.dispose();
        respond({ quote: { id: 'q' } });
        await pending;
        expect(releaseQuote).toHaveBeenCalled();
        expect(executeBuy).not.toHaveBeenCalled();
    });
});

describe('HubSession start diagnostics', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (isAuthorized as jest.Mock).mockReturnValue(true);
        (currentLoginId as jest.Mock).mockReturnValue('VRTC123');
        (currentSocket as jest.Mock).mockReturnValue('socket');
    });
    it('reports the demo-only restriction before showing a real-account bot as running', () => {
        (currentLoginId as jest.Mock).mockReturnValue('CR123');
        const session = new HubSession(options);
        expect(session.start()).toBe(false);
        expect(session.getSnapshot().running).toBe(false);
        expect(session.getSnapshot().lastMessage).toMatch(/limited to authorized demo accounts/);
    });
    it('reports invalid settings rather than starting a nonfunctional session', () => {
        const session = new HubSession({ ...options, stake: 0 });
        expect(session.start()).toBe(false);
        expect(session.getSnapshot().lastMessage).toMatch(/positive stake/);
    });
});


describe('HubSession demo execution lifecycle', () => {
    let events: any;
    beforeEach(() => {
        jest.clearAllMocks();
        (isAuthorized as jest.Mock).mockReturnValue(true);
        (currentLoginId as jest.Mock).mockReturnValue('VRTC123');
        (currentSocket as jest.Mock).mockReturnValue('socket');
        (TickFeed as jest.Mock).mockImplementation((handlers: any) => {
            events = handlers;
            return { setSymbols: jest.fn(), start: jest.fn(), stop: jest.fn(), getSeries: () => ({ pipSize: 2 }) };
        });
    });
    it('evaluates a demo tick and records a confirmed settlement', async () => {
        (requestSimpleQuote as jest.Mock).mockResolvedValue({ quote: { id: 'q', payout: 1.8 } });
        (executeBuy as jest.Mock).mockResolvedValue({ contractId: 123, buyPrice: 1, payout: 1.8 });
        (monitorUntilSettled as jest.Mock).mockResolvedValue({ contractId: 123, isWon: true, profit: 0.8, sellPrice: 1.8 });
        const session = new HubSession({ ...options, evaluate: () => intent });
        expect(session.start()).toBe(true);
        events.onTick('R_100', {}, { digits: [2], quotes: [1.22] });
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(executeBuy).toHaveBeenCalledTimes(1);
        expect(session.getSnapshot()).toMatchObject({ running: true, trades: 1, wins: 1, losses: 0, profit: 0.8 });
        session.stop();
    });
    it('stops if a demo session changes to a real account before a tick', () => {
        const session = new HubSession({ ...options, evaluate: () => intent });
        expect(session.start()).toBe(true);
        (currentLoginId as jest.Mock).mockReturnValue('CR123');
        events.onTick('R_100', {}, { digits: [2], quotes: [1.22] });
        expect(session.getSnapshot().running).toBe(false);
        expect(requestSimpleQuote).not.toHaveBeenCalled();
        expect(session.getSnapshot().lastMessage).toMatch(/account changed/i);
    });
});

describe('HubSession duration', () => {
    it('requests and monitors the configured seconds rather than converting them to ticks', async () => {
        jest.clearAllMocks();
        (isAuthorized as jest.Mock).mockReturnValue(true);
        (currentLoginId as jest.Mock).mockReturnValue('VRTC123');
        (currentSocket as jest.Mock).mockReturnValue('socket');
        (requestSimpleQuote as jest.Mock).mockResolvedValue({ quote: { id: 'q', payout: 1.8 } });
        (executeBuy as jest.Mock).mockResolvedValue({ contractId: 123, payout: 1.8 });
        (monitorUntilSettled as jest.Mock).mockResolvedValue({ contractId: 123, isWon: true, profit: 0.8, sellPrice: 1.8 });
        const session = new HubSession({ ...options, durationSeconds: 30 });
        await session.buyOnce(intent);
        expect(requestSimpleQuote).toHaveBeenCalledWith(expect.objectContaining({ duration: 30, durationUnit: 's' }));
        expect(monitorUntilSettled).toHaveBeenCalledTimes(1);
        expect(require('../deriv/execution').settlementTimeoutMs).toHaveBeenCalledWith(30, 's');
    });
});

describe('HubSession unexpected errors', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (isAuthorized as jest.Mock).mockReturnValue(true);
        (currentLoginId as jest.Mock).mockReturnValue('VRTC123');
        (currentSocket as jest.Mock).mockReturnValue('socket');
    });
    it('blocks another order if purchase unexpectedly throws after submission begins', async () => {
        (requestSimpleQuote as jest.Mock).mockResolvedValue({ quote: { id: 'q' } });
        (executeBuy as jest.Mock).mockRejectedValue(new Error('connection closed'));
        const session = new HubSession(options);
        await session.buyOnce(intent);
        await session.buyOnce(intent);
        expect(executeBuy).toHaveBeenCalledTimes(1);
        expect(session.getSnapshot().lastMessage).toMatch(/prior position/);
    });
});

describe('HubSession automated safeguards', () => {
    let events: any;
    beforeEach(() => {
        jest.clearAllMocks();
        (isAuthorized as jest.Mock).mockReturnValue(true);
        (currentLoginId as jest.Mock).mockReturnValue('VRTC123');
        (currentSocket as jest.Mock).mockReturnValue('socket');
        (TickFeed as jest.Mock).mockImplementation((handlers: any) => {
            events = handlers;
            return { setSymbols: jest.fn(), start: jest.fn(), stop: jest.fn(), getSeries: () => ({ pipSize: 2 }) };
        });
    });
    it('stops if the selected demo account changes to a different demo account', () => {
        const session = new HubSession({ ...options, evaluate: () => intent });
        expect(session.start()).toBe(true);
        (currentLoginId as jest.Mock).mockReturnValue('VRTC456');
        events.onTick('R_100', {}, { digits: [2], quotes: [1.22] });
        expect(session.getSnapshot().running).toBe(false);
        expect(requestSimpleQuote).not.toHaveBeenCalled();
    });
    it('stops an automated session on a rejected proposal instead of retrying each tick', async () => {
        (requestSimpleQuote as jest.Mock).mockResolvedValue({ error: 'Market is closed' });
        const session = new HubSession({ ...options, stopOnOrderError: true, evaluate: () => intent });
        expect(session.start()).toBe(true);
        events.onTick('R_100', {}, { digits: [2], quotes: [1.22] });
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(session.getSnapshot()).toMatchObject({ running: false, lastMessage: 'Trade error: Market is closed' });
        events.onTick('R_100', {}, { digits: [2], quotes: [1.22] });
        expect(requestSimpleQuote).toHaveBeenCalledTimes(1);
    });
});
