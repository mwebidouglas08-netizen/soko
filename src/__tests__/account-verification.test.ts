import { isVerifiedBalance } from '../external/bot-skeleton/services/api/account-verification';

describe('account verification', () => {
    it('accepts a matching account with a finite balance', () => {
        expect(isVerifiedBalance({ loginid: 'VRTC123', balance: '0.00' }, 'VRTC123')).toBe(true);
    });
    it.each([null, '', ' ', 'not a number', Infinity, undefined])('rejects invalid balance %p', balance => {
        expect(isVerifiedBalance({ loginid: 'VRTC123', balance }, 'VRTC123')).toBe(false);
    });
    it('rejects a different or missing account', () => {
        expect(isVerifiedBalance({ loginid: 'CR123', balance: 12 }, 'VRTC123')).toBe(false);
        expect(isVerifiedBalance({ balance: 12 }, '')).toBe(false);
    });
});
