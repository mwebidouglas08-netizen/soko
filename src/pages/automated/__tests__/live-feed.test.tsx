import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import AutomatedPage from '../index';
import { currentLoginId, currentSocket, isAuthorized } from '@/bot/deriv/api';
import { executeBuy, monitorUntilSettled, requestSimpleQuote } from '@/bot/deriv/execution';

jest.mock('@/components/shared/utils/config/config', () => ({
    WS_SERVERS: { PRODUCTION: 'wss://api.derivws.com/trading/v1/options/ws/public', STAGING: 'wss://staging.example/ws' },
    isProduction: () => true,
}));
jest.mock('@/bot/deriv/api', () => ({ currentLoginId: jest.fn(), currentSocket: jest.fn(), isAuthorized: jest.fn() }));
jest.mock('@/bot/deriv/execution', () => ({
    requestSimpleQuote: jest.fn(), executeBuy: jest.fn(), monitorUntilSettled: jest.fn(),
    releaseQuote: jest.fn(), settlementTimeoutMs: jest.fn(() => 1000),
}));
jest.mock('@/services/sound-service', () => ({ soundService: { play: jest.fn() } }));
jest.mock('@/services/voice-service', () => ({ voiceService: { announceSettlement: jest.fn() } }));

it('processes a real TickFeed subscription into a demo proposal, buy and settlement', async () => {
    const originalWebSocket = global.WebSocket;
    const sockets: any[] = [];
    class FakeSocket {
        static OPEN = 1;
        readyState = 1;
        onopen: ((event?: any) => void) | null = null;
        onmessage: ((event: any) => void) | null = null;
        onclose: ((event?: any) => void) | null = null;
        onerror: ((event?: any) => void) | null = null;
        send = jest.fn();
        close = jest.fn();
        constructor(public url: string) { sockets.push(this); }
    }
    (global as any).WebSocket = FakeSocket;
    (isAuthorized as jest.Mock).mockReturnValue(true);
    (currentLoginId as jest.Mock).mockReturnValue('VRTC123');
    (currentSocket as jest.Mock).mockReturnValue('demo-socket');
    (requestSimpleQuote as jest.Mock).mockResolvedValue({ quote: { id: 'q' } });
    (executeBuy as jest.Mock).mockResolvedValue({ contractId: 1, payout: 1 });
    (monitorUntilSettled as jest.Mock).mockResolvedValue({ isWon: true, profit: 0.5, sellPrice: 1 });
    try {
        render(<AutomatedPage />);
        const root = screen.getByRole('heading', { name: 'Even/Odd (Digits)' }).closest('.auto-trader-card') as HTMLElement;
        fireEvent.change(within(root).getByLabelText('Even/Odd (Digits) stop loss'), { target: { value: '5' } });
        fireEvent.click(within(root).getByRole('button', { name: /start auto trad/i }));
        expect(sockets).toHaveLength(2);
        const executionSocket = sockets[1];
        act(() => executionSocket.onopen());
        expect(executionSocket.url).toBe('wss://api.derivws.com/trading/v1/options/ws/public');
        expect(executionSocket.send).toHaveBeenCalledWith(JSON.stringify({ ticks: 'R_100', subscribe: 1 }));
        for (let epoch = 1; epoch <= 5; epoch++) {
            act(() => executionSocket.onmessage({ data: JSON.stringify({
                echo_req: { ticks: 'R_100' }, tick: { quote: 100.02, pip_size: 2, epoch }, subscription: { id: 'sub-1' },
            }) }));
        }
        await waitFor(() => expect(monitorUntilSettled).toHaveBeenCalledTimes(1));
        expect(requestSimpleQuote).toHaveBeenCalledWith(expect.objectContaining({ symbol: 'R_100', contractType: 'DIGITEVEN' }));
        expect(executeBuy).toHaveBeenCalledTimes(1);
    } finally {
        cleanup();
        global.WebSocket = originalWebSocket;
    }
});
