// Same-origin bridge for Deriv's authorization-code exchange. The client ID is
// public; the authorization code and PKCE verifier must never be logged.
export default async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return res.status(405).json({ error: 'Method not allowed' });
    }
    const origin = req.headers.origin;
    const host = req.headers.host;
    if (!origin || !host) return res.status(403).json({ error: 'Origin required' });
    try {
        if (new URL(origin).host !== host) return res.status(403).json({ error: 'Invalid origin' });
    } catch {
        return res.status(403).json({ error: 'Invalid origin' });
    }
    const { code, client_id, redirect_uri, code_verifier } = req.body || {};
    if (typeof code !== 'string' || code.length < 1 || code.length > 2048 ||
        typeof client_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(client_id) ||
        typeof code_verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(code_verifier) ||
        typeof redirect_uri !== 'string' || redirect_uri.length > 2048) {
        return res.status(400).json({ error: 'Invalid authorization request' });
    }
    try {
        const redirect = new URL(redirect_uri);
        if (redirect.origin !== origin) return res.status(400).json({ error: 'Redirect must use this site origin' });
    } catch {
        return res.status(400).json({ error: 'Invalid redirect URI' });
    }
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, client_id, redirect_uri, code_verifier });
    const base = process.env.NEXT_PUBLIC_DERIV_ENV === 'preview' || process.env.NEXT_PUBLIC_DERIV_ENV === 'staging'
        ? 'https://staging-auth.deriv.com/oauth2/token' : 'https://auth.deriv.com/oauth2/token';
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
        const upstream = await fetch(base, {
            method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString(), signal: controller.signal,
        });
        if (!upstream.ok) return res.status(502).json({ error: 'Deriv token exchange failed. Check the app registration and redirect URI.' });
        const data = await upstream.json();
        if (typeof data.access_token !== 'string' || !data.access_token || !Number.isFinite(data.expires_in)) {
            return res.status(502).json({ error: 'Invalid response from Deriv' });
        }
        return res.status(200).json(data);
    } catch {
        return res.status(502).json({ error: 'Could not reach Deriv for token exchange' });
    } finally {
        clearTimeout(timeout);
    }
}
