import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import AutoAIPage from '../index';

const mockUpdateOptions = jest.fn();
const mockOptions = jest.fn();
jest.mock('@/bot/use-hub-session', () => ({
    useHubSession: (createOptions: () => unknown) => {
        mockOptions(createOptions());
        return {
            session: { updateOptions: mockUpdateOptions, start: jest.fn(), stop: jest.fn() },
            snap: { running: false, trades: 0, wins: 0, losses: 0, profit: 0, nextStake: 1, tickCount: 0, marketTicks: {}, digits: {}, quotes: {}, rows: [], journal: [] },
        };
    },
}));

it('passes the selected number of seconds to the session without converting it to ticks', () => {
    render(<AutoAIPage />);
    expect(mockOptions.mock.calls[0][0]).toMatchObject({ durationSeconds: 30 });
    fireEvent.click(screen.getAllByRole('button', { name: /load strategy/i })[0]);
    fireEvent.change(screen.getByLabelText('Duration (seconds)'), { target: { value: '60' } });
    expect(mockUpdateOptions).toHaveBeenLastCalledWith(expect.objectContaining({ durationSeconds: 60 }));
});


it('keeps martingale disabled when another setting is changed', () => {
    render(<AutoAIPage />);
    fireEvent.click(screen.getAllByRole('button', { name: /load strategy/i })[0]);
    fireEvent.change(screen.getByLabelText(/Martingale/), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Duration (seconds)'), { target: { value: '15' } });
    expect(mockUpdateOptions).toHaveBeenLastCalledWith(expect.objectContaining({ martingale: 1, durationSeconds: 15 }));
});
