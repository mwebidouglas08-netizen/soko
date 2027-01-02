import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '@/hooks/useStore';
import { useApiBase } from '@/hooks/useApiBase';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { navigateToHubView } from '@/services/hub-navigation';
import { currentLoginId, currentSocket, isApiReady, request } from '@/bot/deriv/api';
import { discoverMarkets, scanMarkets, supportsOneTick, workspaceMatchesCandidate } from './scan';
import { TickFeed } from '@/bot/deriv/ticks';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import templateXml from '../../xml/ai-signal-scanner.xml';
import {
    MEDALS,
    STRATEGIES,
    TICK_OPTIONS,
    buildBotXml,
    decimalsOf,
    playScanChime,
    sanitizeParams,
    validateBotParams,
    type BotParams,
    type Candidate,
    type Market,
    type ScoreHistory,
    type StrategyId,
} from './engine';
import './ai-signal-scanner.scss';

// Decorative console texture only: real scan status is shown in the dashboard.
// Generate it once, then let CSS animate it without re-rendering the scanner.
const CONSOLE_TEXTURE = [
    '[INFO] MARKET ANALYSIS', '[INFO] TICK HISTORY', '[INFO] PATTERN SCAN',
    '[INFO] DIGIT SERIES', '[INFO] SIGNAL RANKING', '[INFO] MARKET DATA',
    '[INFO] PRICE MOVEMENT', '[INFO] STRATEGY ANALYSIS', '[INFO] RISK REVIEW',
    '[INFO] SIGNAL AI', '[INFO] HISTORICAL DATA', '[INFO] SCAN RESULTS',
];
const makeConsoleTexture = () => Array.from({ length: 200 }, (_, row) =>
    Array.from({ length: 10 }, (_, column) => CONSOLE_TEXTURE[(row * 7 + column * 5) % CONSOLE_TEXTURE.length]).join(' ')
).join('\n');

const AISignalScannerPage = () => {
    const { run_panel } = useStore() ?? {};
    const { connectionStatus } = useApiBase();

    const [strategy, setStrategy] = useState<StrategyId>('over_under');
    const [markets, setMarkets] = useState<Market[]>([]);
    const [watch, setWatch] = useState('');
    const [ticks, setTicks] = useState(3000);
    const [confidence, setConfidence] = useState(60);
    const [analysing, setAnalysing] = useState(false);
    const [done, setDone] = useState(false);
    const [pass, setPass] = useState(0);
    const [scanOutcome, setScanOutcome] = useState<'none' | 'matched' | 'no-match' | 'unavailable' | 'cancelled'>('none');
    const [consoleTexture] = useState(makeConsoleTexture);
    const [logs, setLogs] = useState<string[]>([]);
    const [results, setResults] = useState<Candidate[]>([]);
    const [loading, setLoading] = useState(false);
    const [configOpen, setConfigOpen] = useState(false);
    const [launchError, setLaunchError] = useState('');
    const [tick, setTick] = useState<{ price: number | null; digit: number | null; pipSize?: number }>({ price: null, digit: null });
    const watchPip = tick.pipSize ?? markets.find(m => m.symbol === watch)?.pipSize;
    const [params, setParams] = useState<BotParams>({
        stake: 0.5,
        martingale: 2,
        numberOfWins: 4,
        stopLoss: 50,
        useMartingale: false,
    });

    const audioRef = useRef<HTMLAudioElement | null>(null);
    const stopRef = useRef(false);
    const launchRef = useRef(false);
    const scoreHistory = useRef<ScoreHistory>(new Map());

    // Re-run discovery whenever the socket becomes available or reconnects.
    useEffect(() => {
        if (connectionStatus !== CONNECTION_STATUS.OPENED) {
            stopRef.current = true;
            setMarkets([]);
            setResults([]);
            return;
        }
        let cancelled = false;
        (async () => {
            const { data } = await request<any>({ active_symbols: 'brief' }, 20000);
            const list = discoverMarkets(Array.isArray(data?.active_symbols) ? data.active_symbols : []);
            if (!cancelled && list.length) setMarkets(list);
        })().catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [connectionStatus]);

    // Live "Latest Tick" readout for the chosen watch market.
    useEffect(() => {
        if (!watch) {
            setTick({ price: null, digit: null });
            return;
        }
        setTick({ price: null, digit: null });
        const pip = markets.find(m => m.symbol === watch)?.pipSize;
        if (pip === undefined) return;
        const feed = new TickFeed({ onTick: (_symbol, point, series) => setTick({ price: point.quote, digit: point.digit, pipSize: series.pipSize }) });
        feed.setSymbols([watch]);
        feed.seed(watch, pip, []);
        feed.start();
        return () => feed.stop();
    }, [watch, markets]);

    const pushLog = useCallback((line: string) => {
        setLogs(prev => [...prev.slice(-30), line]);
    }, []);

    const clearTimers = useCallback(() => {
        const audio = audioRef.current;
        if (audio) {
            audio.pause();
            audio.currentTime = 0;
        }
    }, []);

    useEffect(() => () => { stopRef.current = true; clearTimers(); }, [clearTimers]);

    const stopScan = useCallback(() => {
        stopRef.current = true;
        pushLog('[INFO] Stop requested — finishing in-flight requests...');
    }, [pushLog]);

    const analyse = useCallback(async () => {
        if (!api_base.api) {
            setLogs(['[ERROR] Market connection is not ready. Reconnect and try again.']);
            setScanOutcome('none'); setPass(0); setDone(true);
            return;
        }
        if (!markets.length) {
            setLogs(['[ERROR] No open markets discovered yet. Try again in a moment.']);
            setScanOutcome('none'); setPass(0); setDone(true);
            return;
        }
        stopRef.current = false;
        setAnalysing(true);
        setDone(false);
        setResults([]);
        setScanOutcome('none');
        setPass(0);
        setLogs([`[INFO] Checking ${markets.length} open markets for supported one-tick contracts and history...`]);
        setPass(1);
        const audio = audioRef.current;
        if (audio) {
            audio.currentTime = 0;
            audio.loop = true;
            audio.play().catch(() => undefined);
        }
        try {
            const summary = await scanMarkets({
                markets, strategy, ticks, threshold: confidence, history: scoreHistory.current, request,
                cancelled: () => stopRef.current,
                onProgress: (completed, total) => setLogs([`[INFO] Checked ${completed} of ${total} markets...`]),
            });
            const detail = `Checked ${summary.attempted}/${markets.length} markets; ${summary.unsupported} lack a supported one-tick contract, ${summary.insufficient} lack usable history, ${summary.failed} requests failed.`;
            setLogs([detail]);
            const scored = summary.attempted - summary.unsupported - summary.insufficient - summary.failed;
            setScanOutcome(summary.cancelled ? 'cancelled' : summary.candidates.length ? 'matched' : scored > 0 ? 'no-match' : 'unavailable');
            setResults(summary.cancelled ? [] : summary.candidates.slice(0, 10));
            if (!summary.cancelled && summary.candidates.length > 0) playScanChime();
        } finally {
            clearTimers();
            setAnalysing(false);
            setDone(true);
        }
    }, [markets, strategy, ticks, confidence, clearTimers]);

    const best = results[0] ?? null;
    const openConfig = useCallback(() => {
        if (best) { setLaunchError(''); setConfigOpen(true); }
    }, [best]);

    const launchBot = useCallback(async () => {
        if (!best || launchRef.current) return;
        const paramsError = validateBotParams(params);
        if (paramsError) { setLaunchError(paramsError); return; }
        if (run_panel?.is_running || run_panel?.has_open_contract) {
            setLaunchError('Stop the current bot and resolve any open contract before loading another strategy.');
            return;
        }
        const blockly = (window as any).Blockly;
        if (!blockly?.derivWorkspace) { setLaunchError('Trading workspace is not ready. Reconnect and try again.'); return; }
        launchRef.current = true;
        setLaunchError('');
        setLoading(true);
        try {
            const socket = currentSocket();
            const login = currentLoginId();
            if (!isApiReady() || !socket) throw new Error('Connection unavailable. Reconnect and rescan.');
            const [availability, currentMarkets] = await Promise.all([
                request<any>({ contracts_for: best.symbol }, 20000),
                request<any>({ active_symbols: 'brief' }, 20000),
            ]);
            const available = availability.data?.contracts_for?.available;
            const liveMarket = discoverMarkets(Array.isArray(currentMarkets.data?.active_symbols) ? currentMarkets.data.active_symbols : [])
                .find(m => m.symbol === best.symbol && m.market === best.market && m.submarket === best.submarket);
            if (availability.error || currentMarkets.error || !liveMarket || !Array.isArray(available) ||
                !supportsOneTick(available, best.profile.contractType)) {
                throw new Error('Market or one-tick contract availability could not be verified. Rescan before starting.');
            }
            if (!isApiReady() || currentSocket() !== socket || currentLoginId() !== login || run_panel?.is_running || run_panel?.has_open_contract) {
                throw new Error('Connection, account, or bot state changed. Rescan before starting.');
            }
            const safe = sanitizeParams(params);
            const xml = buildBotXml(best, safe, templateXml);
            const dom = blockly.utils.xml.textToDom(xml);
            blockly.Xml.clearWorkspaceAndLoadFromXml(dom, blockly.derivWorkspace);
            if (!workspaceMatchesCandidate(blockly.derivWorkspace.getAllBlocks(), best)) {
                throw new Error('Workspace could not load the selected market and contract. Bot was not started.');
            }
            blockly.derivWorkspace.strategy_to_load = xml;
            setConfigOpen(false);
            navigateToHubView('bot-builder');
            if (!run_panel?.is_running) await run_panel?.onRunButtonClick?.();
            setResults([]);
            setDone(false);
            setLogs([]);
        } catch (error) {
            setLaunchError(error instanceof Error ? error.message : 'Could not load the selected bot. Check the workspace and try again.');
        } finally {
            launchRef.current = false;
            setLoading(false);
        }
    }, [best, params, run_panel]);

    const popupVisible = analysing || done;

    return (
        <div className='signal-ai-page'>
            <div className='signal-ai__bg' aria-hidden='true'>
                <div className='signal-ai__bg-text'>{consoleTexture}</div>
            </div>
            <div className='signal-ai__container'>
                <h1>Signal AI</h1>
                <p>Scans open markets with supported one-tick contracts. Ranking reflects historical patterns, not a probability of winning. Trading can lose money.</p>
                <div className='signal-ai__row signal-ai__row--primary'>
                    <div>
                        <label className='signal-ai__label' htmlFor='signal-ai-strategy'>
                            Select Strategy
                        </label>
                        <select
                            id='signal-ai-strategy'
                            className='signal-ai__dropdown'
                            value={strategy}
                            onChange={e => {
                                setStrategy(e.target.value as StrategyId);
                                setResults([]);
                                setDone(false);
                            }}
                            disabled={analysing}
                        >
                            {Object.keys(STRATEGIES).map(key => (
                                <option key={key} value={key}>
                                    {STRATEGIES[key as StrategyId]}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className='signal-ai__label' htmlFor='signal-ai-watch'>
                            Watch Market
                        </label>
                        <select
                            id='signal-ai-watch'
                            className='signal-ai__dropdown'
                            value={watch}
                            onChange={e => setWatch(e.target.value)}
                        >
                            <option value=''>— Off —</option>
                            {markets.map(m => (
                                <option key={m.symbol} value={m.symbol}>
                                    {m.displayName}
                                </option>
                            ))}
                        </select>
                    </div>
                </div>
                <div className='signal-ai__row'>
                    <div>
                        <label className='signal-ai__label' htmlFor='signal-ai-ticks'>
                            Ticks
                        </label>
                        <select
                            id='signal-ai-ticks'
                            className='signal-ai__dropdown'
                            value={ticks}
                            onChange={e => setTicks(Number(e.target.value))}
                            disabled={analysing}
                        >
                            {TICK_OPTIONS.map(option => (
                                <option key={option} value={option}>
                                    {option}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className='signal-ai__label' htmlFor='signal-ai-confidence'>
                            Minimum ranking score
                        </label>
                        <input
                            id='signal-ai-confidence'
                            type='number'
                            className='signal-ai__dropdown'
                            min={50}
                            max={95}
                            step={5}
                            value={confidence}
                            onChange={e => setConfidence(Number(e.target.value))}
                            disabled={analysing}
                        />
                    </div>
                </div>
                <div className='signal-ai__contain'>
                    <div className='signal-ai__latest-tick'>
                        Latest Tick:{' '}
                        {tick.price !== null ? (
                            <span className='signal-ai__market-price'>
                                {tick.price.toFixed((watchPip ?? decimalsOf(tick.price))).slice(0, -1)}
                                <strong className='signal-ai__market-last-digit'>
                                    {tick.price.toFixed((watchPip ?? decimalsOf(tick.price))).slice(-1)}
                                </strong>
                            </span>
                        ) : (
                            <span>--</span>
                        )}
                    </div>
                </div>
                <div className='signal-ai__buttons'>
                    <button type='button' className='signal-ai__analyse' onClick={analyse} disabled={analysing}>
                        {analysing ? 'Analysing...' : 'Analyse'}
                    </button>
                </div>
            </div>
            {popupVisible && (
                <div className='signal-ai__popup'>
                    <div className='signal-ai__popup-content'>
                        <button
                            type='button'
                            className='signal-ai__close-btn'
                            onClick={() => {
                                if (analysing) stopScan();
                                setDone(false);
                                setResults([]);
                            }}
                        >
                            X
                        </button>
                        <div className='signal-ai__terminal-header'>
                            <span className='signal-ai__dot signal-ai__dot--red' />
                            <span className='signal-ai__dot signal-ai__dot--yellow' />
                            <span className='signal-ai__dot signal-ai__dot--green' />
                        </div>
                        <div className='signal-ai__terminal-dashboard'>
                            {analysing
                                ? `Analysis Dashboard — ${STRATEGIES[strategy]} — Pass ${pass}`
                                : results.length
                                    ? 'Analysis Complete!'
                                    : scanOutcome === 'cancelled' ? 'Scan stopped' : 'No qualifying result'}
                        </div>
                        {analysing && (
                            <>
                                <div className='signal-ai__terminal-scroll'>
                                    {logs.map((line, i) => (
                                        <p key={`${line}-${i}`} className='signal-ai__log-line'>
                                            {line}
                                        </p>
                                    ))}
                                </div>
                                <div className='signal-ai__buttons'>
                                    <button type='button' className='signal-ai__stop-btn' onClick={stopScan}>
                                        Stop Scanning
                                    </button>
                                </div>
                            </>
                        )}
                        {!analysing && done && logs.map((line, i) => <p className='signal-ai__log-line' key={i}>{line}</p>)}
                        {!analysing && done && scanOutcome === 'no-match' && (
                            <p className='signal-ai__log-line signal-ai__log-line--red'>
                                No market cleared the {confidence} ranking threshold after {pass} pass
                                {pass === 1 ? '' : 'es'}. Try again shortly.
                            </p>
                        )}
                        {!analysing && done && scanOutcome === 'unavailable' && (
                            <p className='signal-ai__log-line signal-ai__log-line--red'>
                                No markets could be evaluated. Check the connection, contract availability and history, then try again.
                            </p>
                        )}
                        {!analysing && done && scanOutcome === 'cancelled' && (
                            <p className='signal-ai__log-line'>Scan stopped; incomplete results were discarded.</p>
                        )}
                        {!analysing && results.length > 0 && best && (
                            <div className='signal-ai__results'>
                                <table className='signal-ai__leaderboard'>
                                    <thead>
                                        <tr>
                                            <th>Rank</th>
                                            <th>Market</th>
                                            <th>Signal</th>
                                            <th>Score</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {results.map((row, i) => (
                                            <tr key={`${row.symbol}-${row.profile.id}`} className={i === 0 ? 'is-best' : ''}>
                                                <td>{MEDALS[i] ?? i + 1}</td>
                                                <td>{row.marketName}</td>
                                                <td>{row.profile.label}</td>
                                                <td>{row.finalScore}/100</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                                <div className='signal-ai__best-opportunity'>
                                    <p className='signal-ai__best-title'>Top historical ranking</p>
                                    <p>
                                        Market: <strong>{best.marketName}</strong>
                                    </p>
                                    <p>
                                        Trade: <strong>{best.profile.label}</strong>
                                    </p>
                                    <p>
                                        Score: <strong>{best.finalScore}/100</strong>
                                    </p>
                                    <p>Reason:</p>
                                    <ul>
                                        {best.reasons.map(reason => (
                                            <li key={reason}>{reason}</li>
                                        ))}
                                    </ul>
                                </div>
                                <div className='signal-ai__buttons'>
                                    <button type='button' className='signal-ai__analyse' onClick={analyse} disabled={analysing}>
                                        Scan Again
                                    </button>
                                    <button
                                        type='button'
                                        className='signal-ai__analyse signal-ai__analyse--load'
                                        onClick={openConfig}
                                        disabled={loading}
                                    >
                                        {loading ? 'Loading...' : 'Load Signal Bot'}
                                    </button>
                                </div>
                            </div>
                        )}
                        {!analysing && done && results.length === 0 && (
                            <div className='signal-ai__buttons'>
                                <button type='button' className='signal-ai__analyse' onClick={analyse}>
                                    Scan Again
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            )}
            {configOpen && best && (
                <div className='signal-ai__popup-overlay' onClick={() => !loading && setConfigOpen(false)}>
                    <div className='signal-ai__config-popup' onClick={e => e.stopPropagation()}>
                        <h3>Bot Parameters</h3>
                        {launchError && <p role='alert'>{launchError}</p>}
                        <p>The ranking uses past data; it is not a win probability. The bot uses one selected market and does not rescan while running. Over/under waits for a last-digit condition after a loss; other strategies do not. Martingale is optional, capped at 2× and stops after three consecutive losses (at most two recovery orders). It can rapidly increase losses and does not guarantee recovery. The bot avoids a next stake larger than the remaining loss budget, but losses can still exceed the stop loss. Test on a demo account.</p>
                        <div className='signal-ai__config-body'>
                            <label>
                                <span>Stake</span>
                                <input
                                    type='number'
                                    min='0.35'
                                    step='0.01'
                                    value={params.stake}
                                    onChange={e => setParams(prev => ({ ...prev, stake: Number(e.target.value) }))}
                                    disabled={loading}
                                />
                            </label>
                            <label>
                                <span>Martingale multiplier (max 2×)</span>
                                <input
                                    type='number'
                                    min='1'
                                    max='2'
                                    step='0.1'
                                    value={params.martingale}
                                    onChange={e => setParams(prev => ({ ...prev, martingale: Number(e.target.value) }))}
                                    disabled={loading}
                                />
                            </label>
                            <label>
                                <span>Number of Wins (stop after)</span>
                                <input
                                    type='number'
                                    min='1'
                                    step='1'
                                    value={params.numberOfWins}
                                    onChange={e => setParams(prev => ({ ...prev, numberOfWins: Number(e.target.value) }))}
                                    disabled={loading}
                                />
                            </label>
                            <label>
                                <span>Stop Loss</span>
                                <input
                                    type='number'
                                    min='1'
                                    step='1'
                                    value={params.stopLoss}
                                    onChange={e => setParams(prev => ({ ...prev, stopLoss: Number(e.target.value) }))}
                                    disabled={loading}
                                />
                            </label>
                            <div className='signal-ai__config-toggle'>
                                <span>Use Martingale (higher loss risk)</span>
                                <button
                                    type='button'
                                    className={`signal-ai__toggle-switch ${params.useMartingale ? 'is-on' : 'is-off'}`}
                                    onClick={() => setParams(prev => ({ ...prev, useMartingale: !prev.useMartingale }))}
                                    disabled={loading}
                                >
                                    <span className='signal-ai__toggle-knob' />
                                    <span className='signal-ai__toggle-label'>{params.useMartingale ? 'ON' : 'OFF'}</span>
                                </button>
                            </div>
                        </div>
                        <div className='signal-ai__buttons'>
                            <button type='button' onClick={() => setConfigOpen(false)} disabled={loading}>
                                Cancel
                            </button>
                            <button type='button' className='signal-ai__analyse' onClick={launchBot} disabled={loading}>
                                {loading ? 'Loading...' : 'Launch Bot'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
            <audio ref={audioRef} preload='auto' src='https://www.fesliyanstudios.com/play-mp3/4386' />
        </div>
    );
};

export default AISignalScannerPage;
