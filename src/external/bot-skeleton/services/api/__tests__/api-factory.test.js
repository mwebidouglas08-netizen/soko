import { getSocketURL } from '@/components/shared';
import { clearDerivApiInstance, generateDerivApiInstance } from '../appId';

jest.mock('@/components/shared', () => ({ getSocketURL: jest.fn() }));
jest.mock('@deriv/deriv-api/dist/DerivAPIBasic', () => jest.fn().mockImplementation(({ connection }) => ({ connection })));
jest.mock('../api-middleware', () => jest.fn().mockImplementation(() => ({})));

describe('Deriv socket factory', () => {
    let originalWebSocket;
    beforeEach(() => {
        originalWebSocket = global.WebSocket;
        global.WebSocket = class {
            static CONNECTING = 0; static OPEN = 1;
            readyState = 0; addEventListener = jest.fn(); close = jest.fn();
            constructor(url) { this.url = url; }
        };
    });
    afterEach(() => { clearDerivApiInstance(); global.WebSocket = originalWebSocket; jest.clearAllMocks(); });
    it('does not install an older socket when a forced reconnect wins an OTP race', async () => {
        let resolveOld;
        getSocketURL.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
            .mockResolvedValueOnce('wss://new.example/socket');
        const old = generateDerivApiInstance();
        const oldFailure = expect(old).rejects.toThrow('superseded');
        const current = await generateDerivApiInstance(true);
        resolveOld('wss://old.example/socket');
        await oldFailure;
        expect(current.connection.url).toBe('wss://new.example/socket');
        expect(await generateDerivApiInstance()).toBe(current);
    });
});
