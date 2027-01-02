import TicksService from '../ticks_service';
import { api_base } from '../api-base';

let onMessage;
jest.mock('../api-base', () => ({ api_base: { api: null, pushSubscription: jest.fn() } }));
jest.mock('../../tradeEngine/utils/helpers', () => ({ ...jest.requireActual('../../tradeEngine/utils/helpers'), doUntilDone: jest.fn(), getUUID: () => 'listener-1' }));
jest.mock('../../../utils/observer', () => ({ observer: { emit: jest.fn() } }));

afterEach(() => { api_base.api = null; });
it('delivers a tick identified by the original history request when tick.symbol is omitted', () => {
    api_base.api = { onMessage: () => ({ subscribe: handler => { onMessage = handler; return { unsubscribe: jest.fn() }; } }) };
    const service = new TicksService();
    const received = jest.fn();
    service.ticks = service.ticks.set('R_100', [{ epoch: 1, quote: 100.01 }]);
    service.tickListeners = service.tickListeners.setIn(['R_100', 'listener-1'], received);
    onMessage({ data: { msg_type: 'tick', echo_req: { ticks_history: 'R_100' }, subscription: { id: 'sub-1' }, tick: { epoch: 2, quote: 100.02, pip_size: 2 } } });
    expect(received).toHaveBeenCalledWith([{ epoch: 2, quote: 100.02 }]);
    expect(service.subscriptions.getIn(['tick', 'R_100'])).toBe('sub-1');
});

it('ignores incomplete ticks rather than turning missing values into zero', () => {
    api_base.api = { onMessage: () => ({ subscribe: handler => { onMessage = handler; return {}; } }) };
    const service = new TicksService();
    const received = jest.fn();
    service.ticks = service.ticks.set('R_100', [{ epoch: 1, quote: 100.01 }]);
    service.tickListeners = service.tickListeners.setIn(['R_100', 'listener-1'], received);
    onMessage({ data: { msg_type: 'tick', echo_req: { ticks: 'R_100' }, tick: { epoch: 2, quote: null, pip_size: 2 } } });
    expect(received).not.toHaveBeenCalled();
});

it('reports a failed history subscription rather than marking the bot ready', async () => {
    const { doUntilDone } = require('../../tradeEngine/utils/helpers');
    const { observer } = require('../../../utils/observer');
    const failure = new Error('history unavailable');
    doUntilDone.mockRejectedValueOnce(failure);
    api_base.api = { onMessage: () => ({ subscribe: () => ({}) }), send: jest.fn() };
    api_base.toggleRunButton = jest.fn();
    const service = new TicksService();
    await expect(service.monitor({ symbol: 'R_100', callback: jest.fn() })).rejects.toBe(failure);
    expect(observer.emit).toHaveBeenCalledWith('Error', failure);
    expect(service.tickListeners.has('R_100')).toBe(false);
});

it('feeds a live market tick through the real service into a bot engine after a market change', async () => {
    const { doUntilDone } = require('../../tradeEngine/utils/helpers');
    const Ticks = require('../../tradeEngine/trade/Ticks').default;
    const createStore = require('redux').createStore;
    const reducer = require('../../tradeEngine/trade/state/reducers').default;
    doUntilDone.mockImplementation(fn => fn());
    api_base.api = {
        onMessage: () => ({ subscribe: handler => { onMessage = handler; return {}; } }),
        send: jest.fn(async request => ({ history: { times: [1], prices: [100.01] }, pip_size: 2, subscription: { id: `sub-${request.ticks_history}` } })),
        forget: jest.fn(async () => ({})),
    };
    api_base.toggleRunButton = jest.fn();
    const service = new TicksService();
    const engine = new (Ticks(class {}))();
    engine.$scope = { ticksService: service };
    engine.store = createStore(reducer);
    await engine.watchTicks('R_100');
    engine.symbol = 'R_50'; // setSymbol assigns this before watchTicks.
    await engine.watchTicks('R_50');
    onMessage({ data: { msg_type: 'tick', echo_req: { ticks_history: 'R_50' }, subscription: { id: 'sub-R_50' }, tick: { epoch: 2, quote: 100.02, pip_size: 2 } } });
    expect(engine.store.getState().newTick).toBe(2);
    expect(await engine.getLastDigitList()).toEqual([2]);
    expect(api_base.api.forget).toHaveBeenCalledWith('sub-R_100');
});

it('forgets only the removed market and fetches a new subscription when switching back', async () => {
    const { doUntilDone } = require('../../tradeEngine/utils/helpers');
    doUntilDone.mockImplementation(fn => fn());
    api_base.api = {
        onMessage: () => ({ subscribe: () => ({}) }),
        send: jest.fn(async request => ({ history: { times: [1], prices: [100.01] }, subscription: { id: `sub-${request.ticks_history}` } })),
        forget: jest.fn(async () => ({})),
    };
    api_base.toggleRunButton = jest.fn();
    const service = new TicksService();
    const a = await service.monitor({ symbol: 'R_100', callback: jest.fn() });
    await service.monitor({ symbol: 'R_50', callback: jest.fn() });
    await service.stopMonitor({ symbol: 'R_100', key: a });
    expect(api_base.api.forget).toHaveBeenCalledTimes(1);
    expect(api_base.api.forget).toHaveBeenCalledWith('sub-R_100');
    expect(service.subscriptions.getIn(['tick', 'R_50'])).toBe('sub-R_50');
    await service.monitor({ symbol: 'R_100', callback: jest.fn() });
    expect(api_base.api.send).toHaveBeenCalledTimes(3);
});
