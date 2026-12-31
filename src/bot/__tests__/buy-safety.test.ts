import { buyContract, accountCurrency, currentSocket } from '../deriv/api';
import { executeBuy, executeBuyFresh, type ProposalQuote } from '../deriv/execution';

jest.mock('../deriv/api', () => ({ buyContract: jest.fn(), accountCurrency: jest.fn(), accountBalance: jest.fn(), currentSocket: jest.fn() }));

const quote = (): ProposalQuote => ({ id: 'proposal', askPrice: 1, payout: 2, longcode: '', contractType: 'CALL', barrier: '', currency: 'USD', release: jest.fn() });

describe('buy outcome handling', () => {
    beforeEach(() => {
        jest.resetAllMocks();
        (accountCurrency as jest.Mock).mockReturnValue('USD');
        (currentSocket as jest.Mock).mockReturnValue('socket');
    });
    it.each([
        { error: { code: 'RequestFailed', message: 'timeout' }, transportError: true },
        { error: { code: 'ECONNRESET', message: 'connection reset' }, transportError: true },
        { data: {} },
        { data: { buy: { contract_id: null } } },
    ])('treats missing or interrupted responses as unknown, without retrying', async response => {
        (buyContract as jest.Mock).mockResolvedValue(response);
        const refetch = jest.fn();
        const q = quote();
        const release = q.release;
        expect((await executeBuyFresh(q, 1, refetch)).outcomeUnknown).toBe(true);
        expect(buyContract).toHaveBeenCalledTimes(1);
        expect(refetch).not.toHaveBeenCalled();
        expect(release).toHaveBeenCalledTimes(1);
    });
    it('reports an explicit broker rejection without marking it unknown', async () => {
        (buyContract as jest.Mock).mockResolvedValue({ error: { code: 'InsufficientBalance', message: 'insufficient balance' } });
        expect(await executeBuy(quote(), 1)).toEqual({ error: 'insufficient balance [InsufficientBalance]' });
    });
    it('rechecks the permission callback before buying a refreshed quote', async () => {
        (buyContract as jest.Mock).mockResolvedValue({ error: { code: 'PriceMoved', message: 'price moved' } });
        const first = quote(); const second = quote(); const release = second.release;
        const canBuy = jest.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
        const result = await executeBuyFresh(first, 1, async () => ({ quote: second }), canBuy);
        expect(result.error).toBe('Order cancelled before purchase');
        expect(buyContract).toHaveBeenCalledTimes(1);
        expect(release).toHaveBeenCalledTimes(1);
    });
});
