import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AISignalScannerPage from '../index';
import { request } from '@/bot/deriv/api';

const mockRun = jest.fn();
const market = { underlying_symbol: 'frxEURUSD', underlying_symbol_name: 'EUR/USD', market: 'forex', submarket: 'major_pairs', exchange_is_open: 1, pip_size: 0.01 };
const contract = { contract_type: 'DIGITOVER', min_contract_duration: '1t', max_contract_duration: '10t' };
const mockSocket = {};
jest.mock('@/hooks/useStore', () => ({ useStore: () => ({ run_panel: { is_running: false, has_open_contract: false, onRunButtonClick: mockRun } }) }));
jest.mock('@/hooks/useApiBase', () => ({ useApiBase: () => ({ connectionStatus: 'opened' }) }));
jest.mock('@/services/hub-navigation', () => ({ navigateToHubView: jest.fn() }));
jest.mock('@/external/bot-skeleton/services/api/api-base', () => ({ api_base: { api: {} } }));
jest.mock('@/bot/deriv/api', () => ({ request: jest.fn(), currentSocket: () => mockSocket, currentLoginId: () => 'VRTC123', isApiReady: () => true }));
jest.mock('../engine', () => ({ ...jest.requireActual('../engine'), buildBotXml: () => '<xml/>', playScanChime: jest.fn() }));

const block = (type: string, values: Record<string, string>) => ({ type, getFieldValue: (key: string) => values[key] });
const blocks = (symbol = 'frxEURUSD') => [
    block('trade_definition_market', { MARKET_LIST: 'forex', SUBMARKET_LIST: 'major_pairs', SYMBOL_LIST: symbol }),
    block('trade_definition_tradetype', { TRADETYPE_LIST: 'overunder' }),
    block('apollo_purchase', { PURCHASE_LIST: 'DIGITOVER' }), block('apollo_purchase', { PURCHASE_LIST: 'DIGITOVER' }),
];

describe('Signal AI scan and launch', () => {
    beforeEach(() => {
        jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
        jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
        (request as jest.Mock).mockImplementation(async (p: any) => {
            if (p.active_symbols) return { data: { active_symbols: [market] } };
            if (p.contracts_for) return { data: { contracts_for: { available: [contract] } } };
            return { data: { pip_size: 2, history: { prices: Array(150).fill(1.09) } } };
        });
        (window as any).Blockly = { derivWorkspace: { getAllBlocks: () => blocks() }, utils: { xml: { textToDom: () => ({}) } }, Xml: { clearWorkspaceAndLoadFromXml: jest.fn() } };
    });
    afterEach(() => { jest.restoreAllMocks(); delete (window as any).Blockly; });

    const scanAndOpen = async () => {
        render(<AISignalScannerPage />);
        await waitFor(() => expect(request).toHaveBeenCalledWith({ active_symbols: 'brief' }, 20000));
        await screen.findByRole('option', { name: 'EUR/USD' });
        fireEvent.click(screen.getByRole('button', { name: 'Analyse' }));
        await screen.findByText(/Checked 1\/1 markets/);
        fireEvent.click(screen.getByRole('button', { name: 'Load Signal Bot' }));
    };
    it('restores the decorative scrolling console without fake connection errors', async () => {
        const { container, rerender } = render(<AISignalScannerPage />);
        await screen.findByRole('option', { name: 'EUR/USD' });
        const background = container.querySelector('.signal-ai__bg[aria-hidden="true"] .signal-ai__bg-text');
        expect(background?.textContent).toContain('[INFO] MARKET ANALYSIS');
        expect(background?.textContent).not.toContain('[ERROR]');
        const initial = background?.textContent;
        rerender(<AISignalScannerPage />);
        expect(background?.textContent).toBe(initial);
    });
    it('explains when no market could be checked rather than claiming a threshold result', async () => {
        (request as jest.Mock).mockImplementation(async (p: any) => p.active_symbols
            ? { data: { active_symbols: [market] } }
            : { error: { message: 'network error' } });
        render(<AISignalScannerPage />);
        await screen.findByRole('option', { name: 'EUR/USD' });
        fireEvent.click(screen.getByRole('button', { name: 'Analyse' }));
        expect(await screen.findByText(/No markets could be evaluated/)).toBeInTheDocument();
        expect(screen.queryByText(/No market cleared/)).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Load Signal Bot' })).not.toBeInTheDocument();
    });
    it('checks actual contract and market again before starting the selected workspace', async () => {
        await scanAndOpen();
        fireEvent.click(screen.getByRole('button', { name: 'Launch Bot' }));
        await waitFor(() => expect(mockRun).toHaveBeenCalledTimes(1));
        expect((request as jest.Mock).mock.calls.filter(([p]) => p.contracts_for)).toHaveLength(2);
    });
    it('rejects a starting stake larger than the stop-loss budget before launch', async () => {
        await scanAndOpen();
        fireEvent.change(screen.getByLabelText('Stake'), { target: { value: '10' } });
        fireEvent.change(screen.getByLabelText('Stop Loss'), { target: { value: '5' } });
        fireEvent.click(screen.getByRole('button', { name: 'Launch Bot' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Stake cannot exceed');
        expect(mockRun).not.toHaveBeenCalled();
    });
    it('does not start if Blockly falls back to a different market', async () => {
        (window as any).Blockly.derivWorkspace.getAllBlocks = () => blocks('wrong');
        await scanAndOpen();
        fireEvent.click(screen.getByRole('button', { name: 'Launch Bot' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Bot was not started');
        expect(mockRun).not.toHaveBeenCalled();
    });
    it('does not start if the broker cannot verify the market at launch', async () => {
        await scanAndOpen();
        (request as jest.Mock).mockImplementation(async (p: any) => p.contracts_for ? { error: { message: 'unavailable' } } : { data: { active_symbols: [market] } });
        fireEvent.click(screen.getByRole('button', { name: 'Launch Bot' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('could not be verified');
        expect(mockRun).not.toHaveBeenCalled();
    });
});
