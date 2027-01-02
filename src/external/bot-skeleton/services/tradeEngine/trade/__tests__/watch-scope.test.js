import { createStore } from 'redux';
import { watchScope } from '../index';
import reducer from '../state/reducers';
import * as constants from '../state/constants';

const before = store => watchScope({ store, stopScope: constants.DURING_PURCHASE, passScope: constants.BEFORE_PURCHASE, passFlag: 'proposalsReady' });

it('resolves after purchase even when there is no subsequent tick', async () => {
    const store = createStore(reducer);
    store.dispatch({ type: constants.START });
    store.dispatch({ type: constants.PROPOSALS_READY });
    const pending = before(store);
    store.dispatch({ type: constants.PURCHASE_SUCCESSFUL });
    await expect(pending).resolves.toBe(false);
});

it('allows independent stores to react to ticks with the same epoch', async () => {
    const stores = [createStore(reducer), createStore(reducer)];
    stores.forEach(store => { store.dispatch({ type: constants.START }); store.dispatch({ type: constants.PROPOSALS_READY }); });
    const pending = stores.map(before);
    stores.forEach(store => store.dispatch({ type: constants.NEW_TICK, payload: 123 }));
    await expect(Promise.all(pending)).resolves.toEqual([true, true]);
});

it('waits for a new tick and does not rerun on unrelated state updates', async () => {
    const store = createStore(reducer);
    store.dispatch({ type: constants.START });
    store.dispatch({ type: constants.PROPOSALS_READY });
    store.dispatch({ type: constants.NEW_TICK, payload: 123 });
    let finished = false;
    const pending = before(store).then(value => { finished = true; return value; });
    store.dispatch({ type: constants.PROPOSALS_READY });
    await Promise.resolve();
    expect(finished).toBe(false);
    store.dispatch({ type: constants.NEW_TICK, payload: 124 });
    await expect(pending).resolves.toBe(true);
});
