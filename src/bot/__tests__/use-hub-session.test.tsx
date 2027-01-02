import React from 'react';
import { renderHook } from '@testing-library/react';
import { useHubSession } from '../use-hub-session';
import { HubSession } from '../engine/hub-session';

jest.mock('../deriv/api', () => ({ currentLoginId: jest.fn(), currentSocket: jest.fn(), isAuthorized: jest.fn() }));
jest.mock('../deriv/ticks', () => ({ TickFeed: jest.fn() }));
jest.mock('@/services/sound-service', () => ({ soundService: { play: jest.fn() } }));
jest.mock('@/services/voice-service', () => ({ voiceService: { announceSettlement: jest.fn() } }));

it('keeps the same usable session after React Strict Mode replays effects', () => {
    const options = { symbols: ['R_100'], stake: 1, martingale: 1, takeProfit: 0, stopLoss: 0, evaluate: () => null };
    const { result, rerender, unmount } = renderHook(() => useHubSession(() => options), { wrapper: React.StrictMode });
    const session = result.current.session;
    expect(session).toBeInstanceOf(HubSession);
    rerender();
    expect(result.current.session).toBe(session);
    expect(session.getSnapshot().running).toBe(false);
    unmount();
});
