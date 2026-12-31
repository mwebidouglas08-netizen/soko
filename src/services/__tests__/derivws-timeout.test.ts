import { DerivWSAccountsService } from '../derivws-accounts.service';

jest.mock('@/components/shared', () => ({ isProduction: () => true }));

describe('account connection timeout and retry', () => {
    const originalFetch = global.fetch;
    beforeEach(() => { jest.useFakeTimers(); DerivWSAccountsService.clearCache(); });
    afterEach(() => { DerivWSAccountsService.clearCache(); global.fetch = originalFetch; jest.useRealTimers(); });
    it('times out a stalled OTP request and permits a fresh OTP immediately', async () => {
        global.fetch = jest.fn()
            .mockImplementationOnce(() => new Promise(() => {}))
            .mockResolvedValueOnce({ ok: true, json: async () => ({ data: { url: 'wss://example.invalid/new' } }) });
        const log = jest.spyOn(console, 'error').mockImplementation(() => {});
        const pending = DerivWSAccountsService.fetchOTPWebSocketURL('token', 'VRTC123');
        const failed = expect(pending).rejects.toThrow('timed out');
        await jest.advanceTimersByTimeAsync(12000);
        await failed;
        await expect(DerivWSAccountsService.fetchOTPWebSocketURL('token', 'VRTC123')).resolves.toBe('wss://example.invalid/new');
        expect(global.fetch).toHaveBeenCalledTimes(2);
        log.mockRestore();
    });
    it('requests a new single-use OTP after a completed call', async () => {
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ data: { url: 'wss://example.invalid/otp' } }) });
        await DerivWSAccountsService.fetchOTPWebSocketURL('token', 'VRTC123');
        await DerivWSAccountsService.fetchOTPWebSocketURL('token', 'VRTC123');
        expect(global.fetch).toHaveBeenCalledTimes(2);
    });
});
