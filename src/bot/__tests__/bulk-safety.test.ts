import { BulkTraderEngine } from '../engine/bulk-trader';
import { currentLoginId, currentSocket, isApiReady, isAuthorized } from '../deriv/api';
import { executeBuyFresh, monitorUntilSettled, requestContractQuote } from '../deriv/execution';

jest.mock('../deriv/api', () => ({ currentLoginId: jest.fn(), currentSocket: jest.fn(), isApiReady: jest.fn(), isAuthorized: jest.fn(), refreshBalance: jest.fn() }));
jest.mock('../deriv/execution', () => ({
    requestContractQuote: jest.fn(), executeBuyFresh: jest.fn(), monitorUntilSettled: jest.fn(),
    settlementTimeoutMs: jest.fn(() => 1000), releaseQuote: jest.fn(),
}));
jest.mock('../deriv/ticks', () => ({ TickFeed: jest.fn() }));
jest.mock('@/services/sound-service', () => ({ soundService: { play: jest.fn() } }));
jest.mock('@/services/voice-service', () => ({ voiceService: { announceSettlement: jest.fn() } }));

const config = { paperTrading: false, count: 2, maxConcurrent: 1 };
const quote = { id: 'q', payout: 2 };

describe('bulk trader safety', () => {
    beforeEach(() => {
        jest.resetAllMocks();
        (currentLoginId as jest.Mock).mockReturnValue('VRTC123');
        (currentSocket as jest.Mock).mockReturnValue('socket');
        (isApiReady as jest.Mock).mockReturnValue(true);
        (isAuthorized as jest.Mock).mockReturnValue(true);
        (requestContractQuote as jest.Mock).mockResolvedValue({ quote });
    });
    it('stops and blocks restart if a buy response is unknown', async () => {
        (executeBuyFresh as jest.Mock).mockResolvedValue({ error: 'timeout', outcomeUnknown: true });
        const bot = new BulkTraderEngine();
        await bot.start(config);
        await bot.start(config);
        expect(executeBuyFresh).toHaveBeenCalledTimes(1);
        expect(bot.getState().status).toBe('error');
        expect(bot.getState().trades[0].stage).toBe('submitted');
        expect(bot.getState().progress.failed).toBe(0);
    });
    it('stops and preserves a confirmed contract when settlement is unknown', async () => {
        (executeBuyFresh as jest.Mock).mockResolvedValue({ contractId: 123 });
        (monitorUntilSettled as jest.Mock).mockResolvedValue({ error: 'timeout' });
        const bot = new BulkTraderEngine();
        await bot.start(config);
        await bot.start(config);
        expect(executeBuyFresh).toHaveBeenCalledTimes(1);
        expect(bot.getState().status).toBe('error');
        expect(bot.getState().trades[0]).toMatchObject({ contractId: 123, stage: 'confirmed', error: 'timeout' });
        expect(bot.getState().progress.failed).toBe(0);
    });
    it('rechecks stop and account/socket identity at purchase time', async () => {
        let gate: ((q: any) => boolean) | undefined;
        (executeBuyFresh as jest.Mock).mockImplementation(async (_q, _s, _r, canBuy) => {
            gate = canBuy;
            expect(gate!(quote)).toBe(true);
            (currentLoginId as jest.Mock).mockReturnValue('CR123');
            expect(gate!(quote)).toBe(false);
            (currentLoginId as jest.Mock).mockReturnValue('VRTC123');
            (currentSocket as jest.Mock).mockReturnValue('new-socket');
            expect(gate!(quote)).toBe(false);
            bot.stop();
            return { error: 'Order cancelled before purchase' };
        });
        const bot = new BulkTraderEngine();
        await bot.start(config);
        expect(gate).toBeDefined();
    });
});
