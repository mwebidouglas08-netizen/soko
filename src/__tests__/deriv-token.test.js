import handler from '../../api/deriv-token';

const makeRes = () => ({ setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const request = () => ({ method: 'POST', headers: { origin: 'https://example.com', host: 'example.com' }, body: {
    code: 'code', client_id: 'client', code_verifier: 'a'.repeat(43), redirect_uri: 'https://example.com/callback',
} });

describe('Deriv token exchange', () => {
    afterEach(() => jest.restoreAllMocks());
    it('rejects cross-origin requests and redirect targets', async () => {
        const res = makeRes();
        const req = request(); req.headers.origin = 'https://evil.example';
        await handler(req, res);
        expect(res.status).toHaveBeenCalledWith(403);
        req.headers.origin = 'https://example.com'; req.body.redirect_uri = 'https://evil.example';
        await handler(req, res);
        expect(res.status).toHaveBeenCalledWith(400);
    });
    it('exchanges the code through the fixed Deriv endpoint', async () => {
        const res = makeRes();
        const oldFetch = global.fetch;
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ access_token: 'token', expires_in: 60 }) });
        try {
            await handler(request(), res);
            expect(global.fetch).toHaveBeenCalledWith('https://auth.deriv.com/oauth2/token', expect.objectContaining({ method: 'POST' }));
            expect(res.status).toHaveBeenCalledWith(200);
            expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
        } finally { global.fetch = oldFetch; }
    });
});
