import Ticks from '../Ticks';

jest.mock('@/constants/backend-error-messages', () => ({ getLocalizedErrorMessage: jest.fn() }));
jest.mock('../../../api/api-base', () => ({ api_base: {} }));
jest.mock('../../../../utils/observer', () => ({ observer: { emit: jest.fn() } }));

const createEngine = () => {
    const listeners = [];
    const ticksService = {
        stopMonitor: jest.fn(async () => {}),
        monitor: jest.fn(async options => { listeners.push(options); return `key-${listeners.length}`; }),
    };
    const engine = new (Ticks(class {}))();
    engine.$scope = { ticksService };
    engine.store = { dispatch: jest.fn() };
    return { engine, listeners, ticksService };
};

it('detaches the previous market monitor, then starts the new market', async () => {
    const { engine, ticksService } = createEngine();
    await engine.watchTicks('R_100');
    await engine.watchTicks('R_50');
    expect(ticksService.stopMonitor).toHaveBeenCalledWith({ symbol: 'R_100', key: 'key-1' });
    expect(ticksService.monitor).toHaveBeenLastCalledWith(expect.objectContaining({ symbol: 'R_50' }));
});

it('starts a monitor even when the symbol was already set by the trade engine', async () => {
    const { engine, ticksService } = createEngine();
    engine.symbol = 'R_100';
    await engine.watchTicks('R_100');
    expect(ticksService.monitor).toHaveBeenCalledWith(expect.objectContaining({ symbol: 'R_100' }));
});

it('serializes rapid market changes and discards callbacks from replaced markets', async () => {
    const { engine, listeners, ticksService } = createEngine();
    let resolveFirst;
    ticksService.monitor.mockImplementationOnce(options => {
        listeners.push(options);
        return new Promise(resolve => { resolveFirst = resolve; });
    });
    const first = engine.watchTicks('R_100');
    const second = engine.watchTicks('R_50');
    resolveFirst('key-1');
    await Promise.all([first, second]);
    expect(ticksService.stopMonitor).toHaveBeenCalledWith({ symbol: 'R_100', key: 'key-1' });
    expect(ticksService.monitor).toHaveBeenLastCalledWith(expect.objectContaining({ symbol: 'R_50' }));
    listeners[0].callback([{ epoch: 1 }]);
    expect(engine.store.dispatch).not.toHaveBeenCalled();
    listeners[1].callback([{ epoch: 2 }]);
    expect(engine.store.dispatch).toHaveBeenCalledWith(expect.objectContaining({ payload: 2 }));
});

it('does not share a monitor key between independent engines', async () => {
    const first = createEngine();
    const second = createEngine();
    await first.engine.watchTicks('R_100');
    await second.engine.watchTicks('R_50');
    expect(second.ticksService.stopMonitor).not.toHaveBeenCalled();
});

it('can retry monitoring after a subscription failure', async () => {
    const { engine, ticksService } = createEngine();
    ticksService.monitor.mockRejectedValueOnce(new Error('disconnected'));
    await expect(engine.watchTicks('R_100')).rejects.toThrow('disconnected');
    await engine.watchTicks('R_100');
    expect(ticksService.monitor).toHaveBeenCalledTimes(2);
});
