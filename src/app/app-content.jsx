import React, { lazy, Suspense, useEffect } from 'react';
import { observer } from 'mobx-react-lite';
import { Bounce, ToastContainer } from 'react-toastify';
import { AppDialogBridge, AppDialogProvider } from '@/components/app-dialog';
import { installNativeDialogOverrides } from '@/utils/native-dialog-override';
import AuthLoadingWrapper from '@/components/auth-loading-wrapper';
import { botNotification } from '@/components/bot-notification/bot-notification';
import useLiveChat from '@/components/chat/useLiveChat';
import ChunkLoader from '@/components/loader/chunk-loader';
import { getUrlBase } from '@/components/shared';
import TransactionDetailsModal from '@/components/transaction-details';
import { api_base, ApiHelpers, ServerTime } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import useDevMode from '@/hooks/useDevMode';
import { useStore } from '@/hooks/useStore';
import useThemeSwitcher from '@/hooks/useThemeSwitcher';
import { isPreviewMode } from '@/utils/is-preview-mode';
import { checkPublicMarketConnection } from '@/services/deriv-market-diagnostics';
import { ThemeProvider } from '@deriv-com/quill-ui';
import { setSmartChartsPublicPath } from '@deriv-com/smartcharts-champion';
import { localize } from '@deriv-com/translations';
import Audio from '../components/audio';
import BlocklyLoading from '../components/blockly-loading';
import BotStopped from '../components/bot-stopped';
import BotBuilder from '../pages/bot-builder';
import Main from '../pages/main';
import './app.scss';
import 'react-toastify/dist/ReactToastify.css';
import '../components/bot-notification/bot-notification.scss';

// App Builder live-preview branding listener. Mounted only in the preview deployment
// (NEXT_PUBLIC_APP_BUILD === 'true'); the inline check is constant-folded by rsbuild so
// the import — and all of src/preview/ — is dead-code-eliminated from standalone partner
// builds (where the BFF strips src/preview/ entirely).
const PreviewBranding =
    process.env.NEXT_PUBLIC_APP_BUILD === 'true' ? lazy(() => import('../preview/preview-branding')) : null;

const AppContent = observer(() => {
    const [is_api_initialized, setIsApiInitialized] = React.useState(false);
    const [is_loading, setIsLoading] = React.useState(true);
    const [workspace_ready, setWorkspaceReady] = React.useState(false);
    const workspace_ready_ref = React.useRef(false);
    const [bootstrap_error, setBootstrapError] = React.useState('');
    const [retry_generation, setRetryGeneration] = React.useState(0);
    const [diagnostic, setDiagnostic] = React.useState('');
    const diagnostic_controller = React.useRef(null);
    useEffect(() => () => diagnostic_controller.current?.abort(), []);

    const store = useStore();
    const { app, transactions, common, client } = store;
    const { is_dark_mode_on } = useThemeSwitcher();

    const { recovered_transactions, recoverPendingContracts } = transactions;
    const is_subscribed_to_msg_listener = React.useRef(false);
    const msg_listener = React.useRef(null);
    const { connectionStatus } = useApiBase();

    // Initialize dev mode keyboard shortcuts
    useDevMode();

    // Warn (once) when the OAuth app id isn't configured, so a developer running
    // locally understands why Log in / Sign up are disabled. Skipped inside the
    // App Builder static preview, which intentionally runs without env vars.
    useEffect(() => {
        if (isPreviewMode()) return;
        if (!process.env.NEXT_PUBLIC_DERIV_APP_ID) {
            botNotification(localize('Waiting for environment variables to be set…'), undefined, { type: 'warning' });
        }
    }, []);

    const livechat_client_information = {
        is_client_store_initialized: client?.is_logged_in ? true : !!client,
        is_logged_in: client?.is_logged_in,
        loginid: client?.loginid,
        currency: client?.currency,
        residence: client?.residence,
        email: '',
        first_name: '',
        last_name: '',
    };

    useLiveChat(livechat_client_information);

    // NOTE: Disabled Intercom until further notice
    // const token = V2GetActiveToken() ?? null;
    // useIntercom(token);

    useEffect(() => {
        if (connectionStatus === CONNECTION_STATUS.OPENED) {
            setIsApiInitialized(true);
            common.setSocketOpened(true);
        } else if (connectionStatus !== CONNECTION_STATUS.OPENED) {
            common.setSocketOpened(false);
        }
    }, [common, connectionStatus]);

    const { current_language } = common;
    const html = document.documentElement;
    React.useEffect(() => {
        html?.setAttribute('lang', current_language.toLowerCase());
        html?.setAttribute('dir', current_language.toLowerCase() === 'ar' ? 'rtl' : 'ltr');
    }, [current_language, html]);

    const handleMessage = React.useCallback(
        ({ data }) => {
            if (data?.msg_type === 'proposal_open_contract' && !data?.error) {
                const { proposal_open_contract } = data;
                if (
                    proposal_open_contract?.status !== 'open' &&
                    !recovered_transactions?.includes(proposal_open_contract?.contract_id)
                ) {
                    recoverPendingContracts(proposal_open_contract);
                }
            }
        },
        [recovered_transactions, recoverPendingContracts]
    );

    useEffect(() => {
        installNativeDialogOverrides();
    }, []);

    useEffect(() => {
        setSmartChartsPublicPath(getUrlBase('/js/smartcharts/'));
    }, []);

    React.useEffect(() => {
        // Check if api is initialized and then subscribe to the api messages
        // Also we should only subscribe to the messages once user is logged in
        // And is not already subscribed to the messages
        if (!is_subscribed_to_msg_listener.current && client.is_logged_in && is_api_initialized && api_base?.api) {
            is_subscribed_to_msg_listener.current = true;
            msg_listener.current = api_base.api.onMessage()?.subscribe(handleMessage);
        }
        return () => {
            if (is_subscribed_to_msg_listener.current && msg_listener.current) {
                is_subscribed_to_msg_listener.current = false;
                msg_listener.current.unsubscribe?.();
            }
        };
    }, [is_api_initialized, client.is_logged_in, client.loginid, handleMessage, connectionStatus]);

    const init = () => {
        ServerTime.init(common);
        app.setDBotEngineStores();
        ApiHelpers.setInstance(app.api_helpers_store);
        import('@/utils/gtm').then(({ default: GTM }) => {
            GTM.init(store);
        });
    };

    // The shell must remain usable if the broker is slow or offline. Trading
    // and Blockly are not started until their market data has actually loaded.
    useEffect(() => {
        const timer = window.setTimeout(() => {
            setIsLoading(false);
            if (!workspace_ready_ref.current) setBootstrapError(current => current || 'Market connection is taking longer than expected. Trading is unavailable until it reconnects.');
        }, 5000);
        return () => window.clearTimeout(timer);
    }, []);

    useEffect(() => {
        if (connectionStatus !== CONNECTION_STATUS.OPENED) return;
        let cancelled = false;
        const timer = window.setTimeout(() => {
            if (!cancelled) {
                setIsLoading(false);
                setBootstrapError('Market data is taking longer than expected. Trading is unavailable until it loads.');
            }
        }, 5000);

        const prepareWorkspace = async () => {
            try {
                init();
                const activeSymbols = ApiHelpers.instance?.active_symbols;
                if (!activeSymbols) throw new Error('Market data service is unavailable');
                await activeSymbols.retrieveActiveSymbols(true);
                if (activeSymbols.has_initialization_error || !activeSymbols.active_symbols?.length) {
                    throw new Error('No market data was returned');
                }
                if (!cancelled) {
                    workspace_ready_ref.current = true;
                    setWorkspaceReady(true);
                    setBootstrapError('');
                    setIsLoading(false);
                }
            } catch (error) {
                console.error('[AppContent] Failed to prepare market data:', error);
                if (!cancelled) {
                    setIsLoading(false);
                    setBootstrapError('Unable to load market data. Trading is unavailable; retry the connection.');
                }
            } finally {
                window.clearTimeout(timer);
            }
        };
        void prepareWorkspace();
        return () => { cancelled = true; window.clearTimeout(timer); };
        // Rebuild/retry when a connection or account changes, without hiding
        // an already-rendered shell or destroying an existing Blockly workspace.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [connectionStatus, client.loginid, retry_generation]);

    React.useEffect(() => {
        let is_mounted = true;
        const initApi = async () => {
            try {
                await api_base.init();
            } catch (error) {
                console.error('[AppContent] Failed to initialize API:', error);
                if (is_mounted) {
                    setIsLoading(false);
                    setBootstrapError('Unable to connect to the market. Trading is unavailable; retry the connection.');
                }
            }
        };
        void initApi();
        return () => { is_mounted = false; };
    }, []);

    const retryConnection = () => {
        setBootstrapError('Reconnecting to market data… Trading remains unavailable until it is ready.');
        if (connectionStatus === CONNECTION_STATUS.OPENED) {
            // A failed helper can retain an unresolved initialisation promise.
            // Recreate it only before Blockly has started using it.
            if (!workspace_ready) ApiHelpers.disposeInstance();
            setRetryGeneration(value => value + 1);
        } else {
            Promise.resolve(api_base.init(true)).catch(error => {
                console.error('[AppContent] Reconnection failed:', error);
                setBootstrapError('Unable to connect to the market. Trading is unavailable; retry the connection.');
            });
        }
    };

    const diagnoseConnection = async () => {
        diagnostic_controller.current?.abort();
        const controller = new AbortController();
        diagnostic_controller.current = controller;
        setDiagnostic('Checking the public market connection…');
        const reachable = await checkPublicMarketConnection(8000, controller.signal);
        if (controller.signal.aborted) return;
        setDiagnostic(reachable
            ? 'Public market data is reachable. The account connection or workspace may still need attention.'
            : 'The public market-data check failed. Check your network or browser restrictions, then retry.');
    };

    if (common?.error) return null;

    return (
        <React.Fragment>
            {PreviewBranding && (
                <Suspense fallback={null}>
                    <PreviewBranding uiReady={!is_loading} />
                </Suspense>
            )}
            {is_loading ? (
                <ChunkLoader message={localize('Loading your workspace...')} />
            ) : (
                <AuthLoadingWrapper>
                    <ThemeProvider theme={is_dark_mode_on ? 'dark' : 'light'}>
                        <AppDialogProvider>
                            <AppDialogBridge />
                            {workspace_ready && <BlocklyLoading />}
                            <div className='bot-dashboard bot' data-testid='dt_bot_dashboard'>
                                {(bootstrap_error || connectionStatus === CONNECTION_STATUS.CLOSED) && (
                                    <div className='workspace-connection-warning' role='status'>
                                        <span>{bootstrap_error || 'Market connection lost. Trading is unavailable until it reconnects.'}</span>
                                        <button type='button' onClick={retryConnection}>Retry</button>
                                        <button type='button' onClick={diagnoseConnection}>Check connection</button>
                                        {diagnostic && <span>{diagnostic}</span>}
                                    </div>
                                )}
                                <Audio />
                                <Main />
                                {workspace_ready && <BotBuilder />}
                                <BotStopped />
                                <TransactionDetailsModal />
                                <ToastContainer
                                    limit={3}
                                    draggable={false}
                                    transition={Bounce}
                                    position='top-right'
                                    autoClose={4000}
                                    pauseOnHover
                                    pauseOnFocusLoss
                                    closeOnClick
                                    role='status'
                                    aria-live='polite'
                                    theme={is_dark_mode_on ? 'dark' : 'light'}
                                />
                            </div>
                        </AppDialogProvider>
                    </ThemeProvider>
                </AuthLoadingWrapper>
            )}
        </React.Fragment>
    );
});

export default AppContent;
