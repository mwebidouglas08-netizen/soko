import React from 'react';
import { act, fireEvent, render, screen, cleanup } from '@testing-library/react';
import AppContent from '../app-content';
import { api_base, ApiHelpers } from '@/external/bot-skeleton';
import { checkPublicMarketConnection } from '@/services/deriv-market-diagnostics';

let mockStatus = 'unknown';
let mockRetrieve;
const mockSymbols = { active_symbols: [], has_initialization_error: false, retrieveActiveSymbols: (...args) => mockRetrieve(...args) };
const mockStore = {
    app: { setDBotEngineStores: jest.fn(), api_helpers_store: {} },
    common: { setSocketOpened: jest.fn(), current_language: 'EN' },
    client: { is_logged_in: false, loginid: '' },
    transactions: { recovered_transactions: [], recoverPendingContracts: jest.fn() },
};

jest.mock('mobx-react-lite', () => ({ observer: component => component }));
jest.mock('@/hooks/useStore', () => ({ useStore: () => mockStore }));
jest.mock('@/hooks/useApiBase', () => ({ useApiBase: () => ({ connectionStatus: mockStatus }) }));
jest.mock('@/hooks/useDevMode', () => () => {});
jest.mock('@/services/deriv-market-diagnostics', () => ({ checkPublicMarketConnection: jest.fn().mockResolvedValue(true) }));
jest.mock('@/hooks/useThemeSwitcher', () => () => ({ is_dark_mode_on: false }));
jest.mock('@/components/chat/useLiveChat', () => () => {});
jest.mock('@/utils/is-preview-mode', () => ({ isPreviewMode: () => true }));
jest.mock('@/utils/native-dialog-override', () => ({ installNativeDialogOverrides: () => {} }));
jest.mock('@/components/shared', () => ({ getUrlBase: () => '/' }));
jest.mock('@/external/bot-skeleton', () => ({
    api_base: { init: jest.fn(() => Promise.resolve()), api: null },
    ApiHelpers: { instance: null, setInstance: jest.fn(function () { this.instance = { active_symbols: mockSymbols }; }), disposeInstance: jest.fn(function () { this.instance = null; }) },
    ServerTime: { init: jest.fn() },
}));
jest.mock('@deriv-com/smartcharts-champion', () => ({ setSmartChartsPublicPath: jest.fn() }));
jest.mock('@deriv-com/quill-ui', () => ({ ThemeProvider: ({ children }) => <>{children}</> }));
jest.mock('react-toastify', () => ({ ToastContainer: () => null, Bounce: () => null }));
jest.mock('@/utils/gtm', () => ({ __esModule: true, default: { init: jest.fn() } }));
jest.mock('@/components/loader/chunk-loader', () => ({ __esModule: true, default: ({ message }) => <div>{message}</div> }));
jest.mock('@/components/auth-loading-wrapper', () => ({ __esModule: true, default: ({ children }) => <>{children}</> }));
jest.mock('@/components/app-dialog', () => ({ AppDialogProvider: ({ children }) => <>{children}</>, AppDialogBridge: () => null }));
jest.mock('@/components/bot-notification/bot-notification', () => ({ botNotification: jest.fn() }));
jest.mock('@/components/transaction-details', () => () => null);
jest.mock('@/components/audio', () => () => null);
jest.mock('@/components/blockly-loading', () => () => null);
jest.mock('@/components/bot-stopped', () => () => null);
jest.mock('@/pages/main', () => () => <div>Application content</div>);
jest.mock('@/pages/bot-builder', () => () => <div>Trading workspace ready</div>);

describe('workspace startup', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        mockStatus = 'unknown';
        mockSymbols.active_symbols = [];
        mockSymbols.has_initialization_error = false;
        mockRetrieve = jest.fn(() => new Promise(() => {}));
        ApiHelpers.instance = null;
        api_base.init.mockClear();
    });
    afterEach(() => { cleanup(); jest.useRealTimers(); });

    it('reveals the shell and a retry notice when the socket never opens', async () => {
        render(<AppContent />);
        expect(screen.getByText('Loading your workspace...')).toBeTruthy();
        await act(async () => { jest.advanceTimersByTime(5000); });
        expect(screen.getByText('Application content')).toBeTruthy();
        expect(screen.queryByText('Trading workspace ready')).toBeNull();
        expect(screen.getByText(/Market connection is taking longer/)).toBeTruthy();
        fireEvent.click(screen.getByText('Retry'));
        expect(api_base.init).toHaveBeenCalledWith(true);
    });

    it('offers a read-only public connectivity check without claiming account readiness', async () => {
        render(<AppContent />);
        await act(async () => { jest.advanceTimersByTime(5000); });
        await act(async () => { fireEvent.click(screen.getByText('Check connection')); });
        expect(checkPublicMarketConnection).toHaveBeenCalled();
        expect(screen.getByText(/account connection or workspace may still need attention/)).toBeTruthy();
        expect(screen.queryByText('Trading workspace ready')).toBeNull();
    });

    it('shows the shell on a stalled symbol request and recovers when it completes', async () => {
        let resolve;
        mockRetrieve = jest.fn(() => new Promise(r => { resolve = r; }));
        mockStatus = 'opened';
        render(<AppContent />);
        await act(async () => { jest.advanceTimersByTime(5000); });
        expect(screen.getByText('Application content')).toBeTruthy();
        expect(screen.queryByText('Trading workspace ready')).toBeNull();
        expect(screen.getByText(/Market data is taking longer/)).toBeTruthy();
        await act(async () => { mockSymbols.active_symbols = [{ symbol: 'R_100' }]; resolve(mockSymbols.active_symbols); });
        expect(screen.getByText('Trading workspace ready')).toBeTruthy();
        expect(screen.queryByText(/Market data is taking longer/)).toBeNull();
    });

    it('does not display a timeout notice after a successful startup', async () => {
        mockStatus = 'opened';
        mockRetrieve = jest.fn(() => {
            mockSymbols.active_symbols = [{ symbol: 'R_100' }];
            return Promise.resolve(mockSymbols.active_symbols);
        });
        await act(async () => { render(<AppContent />); });
        expect(screen.getByText('Trading workspace ready')).toBeTruthy();
        await act(async () => { jest.advanceTimersByTime(5000); });
        expect(screen.queryByText(/taking longer than expected/)).toBeNull();
    });

    it('recovers if a connection opens after the shell became visible', async () => {
        const view = render(<AppContent />);
        await act(async () => { jest.advanceTimersByTime(5000); });
        mockStatus = 'opened';
        mockRetrieve = jest.fn(() => {
            mockSymbols.active_symbols = [{ symbol: 'R_100' }];
            return Promise.resolve(mockSymbols.active_symbols);
        });
        await act(async () => { view.rerender(<AppContent />); });
        expect(screen.getByText('Trading workspace ready')).toBeTruthy();
        expect(screen.queryByText(/taking longer than expected/)).toBeNull();
    });

    it('keeps trading disabled and allows retry on a rejected market request', async () => {
        mockStatus = 'opened';
        mockRetrieve = jest.fn().mockRejectedValueOnce(new Error('unavailable')).mockImplementationOnce(() => {
            mockSymbols.active_symbols = [{ symbol: 'R_100' }];
            return Promise.resolve(mockSymbols.active_symbols);
        });
        const log = jest.spyOn(console, 'error').mockImplementation(() => {});
        await act(async () => { render(<AppContent />); });
        expect(screen.getByText(/Unable to load market data/)).toBeTruthy();
        expect(screen.queryByText('Trading workspace ready')).toBeNull();
        await act(async () => { fireEvent.click(screen.getByText('Retry')); });
        expect(screen.getByText('Trading workspace ready')).toBeTruthy();
        log.mockRestore();
    });
});
