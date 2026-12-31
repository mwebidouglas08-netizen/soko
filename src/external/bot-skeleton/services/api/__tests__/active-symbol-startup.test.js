import ActiveSymbols from '../active-symbols';
import { api_base } from '../api-base';

jest.mock('../api-base', () => ({ api_base: { has_active_symbols: true, active_symbols: [{ underlying_symbol: 'R_100', exchange_is_open: 1 }] } }));
jest.mock('../../../constants/config', () => ({ config: () => ({ DISABLED_SYMBOLS: [], DISABLED_SUBMARKETS: [] }) }));
jest.mock('@/services/active-symbol-categorization.service', () => ({ activeSymbolCategorizationService: { processActiveSymbols: jest.fn(() => ({})) } }));

describe('active symbols startup', () => {
    it('uses real active symbols even if the optional trading-hours request hangs', async () => {
        const tradingTimes = { initialise: jest.fn(() => new Promise(() => {})) };
        const service = new ActiveSymbols(tradingTimes);
        const result = await service.retrieveActiveSymbols();
        expect(result).toEqual(api_base.active_symbols);
        expect(service.has_initialization_error).toBe(false);
    });
    it('does not fabricate market hours when the optional request is rejected', async () => {
        const log = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const service = new ActiveSymbols({ initialise: jest.fn().mockRejectedValue(new Error('unavailable')) });
        await expect(service.retrieveActiveSymbols()).resolves.toEqual(api_base.active_symbols);
        expect(log).toHaveBeenCalled();
        log.mockRestore();
    });
});
