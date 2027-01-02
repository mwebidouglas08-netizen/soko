import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import QuickBotPage from '../index';

const mockUpdateOptions = jest.fn();
const mockOptions = jest.fn();
const mockSnapshot = { running: false, busy: false, trades: 0, wins: 0, losses: 0, profit: 0, nextStake: 1, tickCount: 0, marketTicks: {}, digits: {}, quotes: {}, rows: [], journal: [], lastMessage: '' };
jest.mock('@/bot/use-hub-session', () => ({
    useHubSession: (createOptions: () => unknown) => {
        mockOptions(createOptions());
        return { session: { updateOptions: mockUpdateOptions, start: jest.fn(), stop: jest.fn(), buyOnce: jest.fn() }, snap: mockSnapshot };
    },
}));

it('only evaluates the selected market and uses automatic trade counts', () => {
    render(<QuickBotPage />);
    const { evaluate } = mockOptions.mock.calls[0][0];
    const series = { digits: Array(10).fill(1), quotes: Array(10).fill(1.01) };
    expect(evaluate('R_50', series, { ...mockSnapshot, trades: 3 })).toBeNull();
    expect(evaluate('R_100', series, { ...mockSnapshot, trades: 1 })).toBeNull();
    expect(evaluate('R_100', series, { ...mockSnapshot, trades: 3 })).toMatchObject({ symbol: 'R_100', contractType: 'DIGITOVER' });
});

it('applies preset risk settings and restores the selected recovery multiplier', () => {
    render(<QuickBotPage />);
    fireEvent.click(screen.getByLabelText('Recovery system'));
    expect(mockUpdateOptions).toHaveBeenLastCalledWith({ martingale: 1 });
    fireEvent.click(screen.getAllByRole('button', { name: 'Load preset' })[1]);
    expect(mockUpdateOptions).toHaveBeenLastCalledWith(expect.objectContaining({ stake: 0.8, martingale: 1 }));
    fireEvent.click(screen.getByLabelText('Recovery system'));
    expect(mockUpdateOptions).toHaveBeenLastCalledWith({ martingale: 2 });
});
