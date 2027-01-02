jest.mock('@deriv-com/translations', () => ({ getInitialLanguage: jest.fn(() => 'EN') }));
jest.mock('@/services/derivws-accounts.service', () => ({ DerivWSAccountsService: {} }));
jest.mock('@/external/deriv-core', () => ({ getAuthInfo: jest.fn(() => null) }));

import { isProduction, getSocketURL } from '../config';
import { getApiBaseUrl, getAuthBaseUrl, getPublicWsUrl } from '@/external/deriv-core/config/urls';

describe('Deriv environment alignment', () => {
    const originalEnv = process.env.NEXT_PUBLIC_DERIV_ENV;
    const originalLocation = window.location;
    afterEach(() => {
        if (originalEnv === undefined) delete process.env.NEXT_PUBLIC_DERIV_ENV;
        else process.env.NEXT_PUBLIC_DERIV_ENV = originalEnv;
        Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    });
    it.each(['', undefined])('defaults all public and authorization endpoints to production for an unset environment (%s)', async env => {
        if (env === undefined) delete process.env.NEXT_PUBLIC_DERIV_ENV;
        else process.env.NEXT_PUBLIC_DERIV_ENV = env;
        Object.defineProperty(window, 'location', { configurable: true, value: { ...originalLocation, hostname: 'partner.vercel.app' } });
        expect(isProduction()).toBe(true);
        expect(await getSocketURL()).toBe(getPublicWsUrl());
        expect(getApiBaseUrl()).toContain('api.derivws.com');
        expect(getAuthBaseUrl()).toContain('auth.deriv.com');
    });
    it.each(['preview', 'staging'])('uses staging consistently for explicit %s', async env => {
        process.env.NEXT_PUBLIC_DERIV_ENV = env;
        expect(isProduction()).toBe(false);
        expect(await getSocketURL()).toBe(getPublicWsUrl());
        expect(getApiBaseUrl()).toContain('staging-api.derivws.com');
        expect(getAuthBaseUrl()).toContain('staging-auth.deriv.com');
    });
});
