import { WS_SERVERS, isProduction } from '@/components/shared/utils/config/config';

/** Read-only diagnostic. Never uses an account token, OTP, proposal, or order. */
export const checkPublicMarketConnection = (timeoutMs = 8000, signal?: AbortSignal): Promise<boolean> =>
    new Promise(resolve => {
        let socket: WebSocket | undefined;
        let done = false;
        const finish = (result: boolean) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            if (socket) {
                socket.onopen = null;
                socket.onmessage = null;
                socket.onerror = null;
                socket.onclose = null;
                try { socket.close(); } catch { /* already closed */ }
            }
            resolve(result);
        };
        const abort = () => finish(false);
        const timer = setTimeout(() => finish(false), timeoutMs);
        if (signal?.aborted) return finish(false);
        signal?.addEventListener('abort', abort, { once: true });
        try {
            const base = isProduction() ? WS_SERVERS.PRODUCTION : WS_SERVERS.STAGING;
            socket = new WebSocket(base.replace(/^http/, 'ws'));
            socket.onopen = () => socket?.send(JSON.stringify({ active_symbols: 'brief', req_id: 1 }));
            socket.onmessage = event => {
                try {
                    const response = JSON.parse(String(event.data));
                    if (response.req_id !== 1) return;
                    finish(!response.error && Array.isArray(response.active_symbols) && response.active_symbols.length > 0);
                } catch { finish(false); }
            };
            socket.onerror = () => finish(false);
            socket.onclose = () => finish(false);
        } catch { finish(false); }
    });
