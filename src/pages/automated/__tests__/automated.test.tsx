import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import AutomatedPage from '../index';
import { TickFeed } from '@/bot/deriv/ticks';
import { currentLoginId, currentSocket, isAuthorized } from '@/bot/deriv/api';
import { requestSimpleQuote, executeBuy, monitorUntilSettled } from '@/bot/deriv/execution';

jest.mock('@/bot/deriv/api', () => ({ currentLoginId: jest.fn(), currentSocket: jest.fn(), isAuthorized: jest.fn() }));
jest.mock('@/bot/deriv/execution', () => ({
    requestSimpleQuote: jest.fn(), executeBuy: jest.fn(), monitorUntilSettled: jest.fn(),
    releaseQuote: jest.fn(), settlementTimeoutMs: jest.fn(() => 1000),
}));
jest.mock('@/bot/deriv/ticks', () => ({ TickFeed: jest.fn(), STALE_MS: 8000 }));
jest.mock('@/services/sound-service', () => ({ soundService: { play: jest.fn() } }));
jest.mock('@/services/voice-service', () => ({ voiceService: { announceSettlement: jest.fn() } }));

let feeds: any[];
let live: any;
beforeEach(() => {
    jest.clearAllMocks();
    feeds = [];
    live = undefined;
    (isAuthorized as jest.Mock).mockReturnValue(true);
    (currentLoginId as jest.Mock).mockReturnValue('VRTC123');
    (currentSocket as jest.Mock).mockReturnValue('socket');
    (TickFeed as jest.Mock).mockImplementation((events: any) => {
        feeds.push(events);
        return { setSymbols: jest.fn(), start: jest.fn(), stop: jest.fn(), getSeries: jest.fn(() => live || ({ pipSize: 2, digits: [], quotes: [] })) };
    });
    (requestSimpleQuote as jest.Mock).mockResolvedValue({ quote: { id: 'q' } });
    (executeBuy as jest.Mock).mockResolvedValue({ contractId: 1, payout: 1 });
    (monitorUntilSettled as jest.Mock).mockResolvedValue({ isWon: true, profit: 0.5, sellPrice: 1 });
});
afterEach(cleanup);

const findCard = (title: string) => screen.getByRole('heading', { name: title }).closest('.auto-trader-card') as HTMLElement;
const tick = (digits: number[]) => (live = { symbol: 'R_100', pipSize: 2, digits, quotes: digits.map((_, i) => i), tickCount: 1, stale: false, lastTickAt: Date.now() });

it.each([
    ['Even/Odd (Digits)', Array(5).fill(2), 'DIGITEVEN'],
    ['Even/Odd (Percentages)', Array(100).fill(2), 'DIGITEVEN'],
    ['Over/Under (Digits)', [6, 7, 8], 'DIGITOVER'],
    ['Over/Under (Percentages)', Array(100).fill(6), 'DIGITOVER'],
    ['Rise/Fall', Array(100).fill(2), 'CALL'],
    ['Matches/Differs (5)', Array(100).fill(5), 'DIGITMATCH'],
])('%s runs its default strategy through demo order settlement on a matching tick', async (title, digits, contractType) => {
    render(<AutomatedPage />);
    const root = findCard(title);
    fireEvent.change(within(root).getByLabelText(`${title} stop loss`), { target: { value: '5' } });
    fireEvent.click(within(root).getByRole('button', { name: /start auto trad/i }));
    expect(feeds).toHaveLength(2);
    act(() => feeds[1].onTick('R_100', {}, tick(digits)));
    await waitFor(() => expect(monitorUntilSettled).toHaveBeenCalledTimes(1));
    expect(requestSimpleQuote).toHaveBeenCalledWith(expect.objectContaining({ symbol: 'R_100', contractType, amount: 0.5, duration: 1, durationUnit: 't' }));
    expect(executeBuy).toHaveBeenCalledTimes(1);
});

it('requires an explicit loss budget and stops when active settings change', async () => {
    render(<AutomatedPage />);
    const title = 'Even/Odd (Digits)';
    const root = findCard(title);
    fireEvent.click(within(root).getByRole('button', { name: /start auto trad/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/positive stop loss/i);
    expect(within(root).getByText(/Not running:.*positive stop loss/i)).toBeInTheDocument();
    expect(feeds).toHaveLength(1);
    fireEvent.change(within(root).getByLabelText(`${title} stop loss`), { target: { value: '5' } });
    fireEvent.click(within(root).getByRole('button', { name: /start auto trad/i }));
    expect(within(root).getByRole('button', { name: /stop auto trad/i })).toBeInTheDocument();
    fireEvent.change(within(root).getByLabelText(`${title} stop loss`), { target: { value: '6' } });
    expect(within(root).getByRole('button', { name: /start auto trad/i })).toBeInTheDocument();
    act(() => feeds[1].onTick('R_100', {}, tick(Array(5).fill(2))));
    expect(requestSimpleQuote).not.toHaveBeenCalled();
});

it('releases a proposal without buying if its triggering live tick has gone stale', async () => {
    let resolveQuote: (value: any) => void = () => {};
    (requestSimpleQuote as jest.Mock).mockReturnValue(new Promise(resolve => { resolveQuote = resolve; }));
    render(<AutomatedPage />);
    const title = 'Even/Odd (Digits)';
    const root = findCard(title);
    fireEvent.change(within(root).getByLabelText(`${title} stop loss`), { target: { value: '5' } });
    fireEvent.click(within(root).getByRole('button', { name: /start auto trad/i }));
    act(() => feeds[1].onTick('R_100', {}, tick(Array(5).fill(2))));
    expect(requestSimpleQuote).toHaveBeenCalledTimes(1);
    live.stale = true;
    await act(async () => resolveQuote({ quote: { id: 'q' } }));
    expect(executeBuy).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent(/no longer fresh/i);
});

it('does not buy a proposal from a previous live-data sample after a feed gap', async () => {
    let resolveQuote: (value: any) => void = () => {};
    (requestSimpleQuote as jest.Mock).mockReturnValue(new Promise(resolve => { resolveQuote = resolve; }));
    render(<AutomatedPage />);
    const title = 'Even/Odd (Digits)';
    const root = findCard(title);
    fireEvent.change(within(root).getByLabelText(`${title} stop loss`), { target: { value: '5' } });
    fireEvent.click(within(root).getByRole('button', { name: /start auto trad/i }));
    act(() => feeds[1].onTick('R_100', {}, tick(Array(5).fill(2))));
    live.sampleVersion = 1;
    await act(async () => resolveQuote({ quote: { id: 'q' } }));
    expect(executeBuy).not.toHaveBeenCalled();
});

it('distinguishes connecting, sample warmup, no matching condition and feed failure on digit cards', () => {
    render(<AutomatedPage />);
    const title = 'Even/Odd (Digits)';
    const root = findCard(title);
    expect(within(root).getByText('Not running')).toBeInTheDocument();
    fireEvent.change(within(root).getByLabelText(`${title} stop loss`), { target: { value: '5' } });
    fireEvent.click(within(root).getByRole('button', { name: /start auto trad/i }));
    expect(within(root).getByText('Connecting to live market data')).toBeInTheDocument();
    act(() => feeds[1].onTick('R_100', {}, tick([1, 1, 1])));
    expect(within(root).getByText('Collecting live ticks: 3 / 5')).toBeInTheDocument();
    act(() => feeds[1].onTick('R_100', {}, tick([1, 1, 1, 1, 1])));
    expect(within(root).getByText('Live data received; waiting for the configured condition')).toBeInTheDocument();
    expect(requestSimpleQuote).not.toHaveBeenCalled();
    act(() => feeds[1].onUnavailable('R_100', 'Market closed'));
    expect(within(root).getByText('Market unavailable: Market closed')).toBeInTheDocument();
    act(() => feeds[1].onStatus(false, 'closed'));
    expect(within(root).getByText('Market data disconnected: closed')).toBeInTheDocument();
});

it('shows the real-account restriction instead of an idle waiting indicator', () => {
    (currentLoginId as jest.Mock).mockReturnValue('CR123');
    render(<AutomatedPage />);
    const title = 'Even/Odd (Digits)';
    const root = findCard(title);
    fireEvent.change(within(root).getByLabelText(`${title} stop loss`), { target: { value: '5' } });
    fireEvent.click(within(root).getByRole('button', { name: /start auto trad/i }));
    expect(screen.getByRole('status')).toHaveTextContent(/limited to authorized demo accounts/i);
    expect(within(root).getByText(/Not running:.*limited to authorized demo accounts/i)).toBeInTheDocument();
    expect(requestSimpleQuote).not.toHaveBeenCalled();
});

it('shows an execution failure on the card that stopped', async () => {
    (requestSimpleQuote as jest.Mock).mockResolvedValue({ quote: null, error: 'Market closed' });
    render(<AutomatedPage />);
    const title = 'Even/Odd (Digits)';
    const root = findCard(title);
    fireEvent.change(within(root).getByLabelText(`${title} stop loss`), { target: { value: '5' } });
    fireEvent.click(within(root).getByRole('button', { name: /start auto trad/i }));
    act(() => feeds[1].onTick('R_100', {}, tick(Array(5).fill(2))));
    await waitFor(() => expect(within(root).getByText(/Not running:.*Market closed/i)).toBeInTheDocument());
    expect(executeBuy).not.toHaveBeenCalled();
});
