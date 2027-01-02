/* eslint-disable no-confusing-arrow */
import { Map } from 'immutable';
import { getLast, historyToTicks } from '../../utils/binary-utils';
import { observer as globalObserver } from '../../utils/observer';
import { doUntilDone, getUUID } from '../tradeEngine/utils/helpers';
import { api_base } from './api-base';

const parseTick = tick => ({
    epoch: Number(tick?.epoch),
    quote: Number(tick?.quote),
});

const parseOhlc = ohlc => ({
    open: Number(ohlc?.open),
    high: Number(ohlc?.high),
    low: Number(ohlc?.low),
    close: Number(ohlc?.close),
    epoch: Number(ohlc?.open_time || ohlc?.epoch),
});

const parseCandles = candles => (Array.isArray(candles) ? candles.map(t => parseOhlc(t)) : []);

const updateTicks = (ticks, newTick) => {
    const list = Array.isArray(ticks) ? ticks : [];
    if (!newTick || !Number.isFinite(newTick.epoch) || !Number.isFinite(newTick.quote)) return list;
    const last = getLast(list);
    if (last && Number.isFinite(last.epoch) && last.epoch >= newTick.epoch) return list;
    if (list.length === 0) return [newTick];
    return [...list.slice(1), newTick];
};

const updateCandles = (candles, ohlc) => {
    const list = Array.isArray(candles) ? candles : [];
    if (!ohlc || !Number.isFinite(ohlc.epoch)) return list;
    const lastCandle = getLast(list);
    if (!lastCandle) return [ohlc];
    if (
        (lastCandle.open === ohlc.open &&
            lastCandle.high === ohlc.high &&
            lastCandle.low === ohlc.low &&
            lastCandle.close === ohlc.close &&
            lastCandle.epoch === ohlc.epoch) ||
        (Number.isFinite(lastCandle.epoch) && lastCandle.epoch > ohlc.epoch)
    ) {
        return list;
    }
    const prevCandles = lastCandle.epoch === ohlc.epoch ? list.slice(0, -1) : list.slice(1);
    return [...prevCandles, ohlc];
};

const getType = isCandle => (isCandle ? 'candles' : 'ticks');

export default class TicksService {
    constructor() {
        this.ticks = new Map();
        this.candles = new Map();
        this.tickListeners = new Map();
        this.ohlcListeners = new Map();
        this.subscriptions = new Map();
        this.ticks_history_promise = null;
        this.active_symbols_promise = null;
        this.candles_promise = null;

        this.observe();
    }

    requestPipSizes() {
        if (this.pipSizes) {
            return Promise.resolve(this.pipSizes);
        }

        if (!this.active_symbols_promise) {
            this.active_symbols_promise = new Promise(resolve => {
                this.pipSizes = api_base.pip_sizes;
                resolve(this.pipSizes);
            });
        }
        return this.active_symbols_promise;
    }

    async request(options) {
        return new Promise((resolve, reject) => {
            const { symbol, granularity } = options || {};
            const style = getType(granularity);

            if (style === 'ticks' && this.ticks.has(symbol)) {
                resolve(this.ticks.get(symbol) || []);
                return;
            }

            if (style === 'candles' && this.candles.hasIn([symbol, Number(granularity)])) {
                resolve(this.candles.getIn([symbol, Number(granularity)]) || []);
                return;
            }
            this.requestStream({ ...(options || {}), style })
                .then(res => {
                    resolve(Array.isArray(res) ? res : []);
                })
                .catch(e => {
                    reject(e);
                });
        });
    }

    monitor(options) {
        return new Promise((resolve, reject) => {
            const { symbol, granularity, callback } = options;

            const type = getType(granularity);

            const key = getUUID();
            this.request(options)
                .then(() => {
                    if (type === 'ticks') {
                        this.tickListeners = this.tickListeners.setIn([symbol, key], callback);
                        globalObserver.emit('bot.bot_ready');
                        api_base.toggleRunButton(false);
                    } else {
                        this.ohlcListeners = this.ohlcListeners.setIn([symbol, Number(granularity), key], callback);
                    }
                    resolve(key);
                })
                .catch(e => {
                    globalObserver.emit('Error', e);
                    this.ticks_history_promise = null;
                    api_base.toggleRunButton(false);
                    reject(e);
                });
        });
    }

    async stopMonitor(options) {
        const { symbol, granularity, key } = options;
        const type = getType(granularity);

        if (type === 'ticks' && this.tickListeners.hasIn([symbol, key])) {
            this.tickListeners = this.tickListeners.deleteIn([symbol, key]);
        }

        if (type === 'candles' && this.ohlcListeners.hasIn([symbol, Number(granularity), key])) {
            this.ohlcListeners = this.ohlcListeners.deleteIn([symbol, Number(granularity), key]);
        }

        await this.unsubscribeIfEmptyListeners(options);
    }

    async unsubscribeIfEmptyListeners(options) {
        const { symbol, granularity } = options;
        const subscriptionsToForget = [];
        const tickListeners = this.tickListeners.get(symbol);
        if (tickListeners && !tickListeners.size) {
            this.tickListeners = this.tickListeners.delete(symbol);
            this.ticks = this.ticks.delete(symbol);
            const id = this.subscriptions.getIn(['tick', symbol]);
            if (id) subscriptionsToForget.push(id);
            this.subscriptions = this.subscriptions.deleteIn(['tick', symbol]);
            this.ticks_history_promise = null;
        }

        const candleGranularity = Number(granularity);
        const ohlcListeners = this.ohlcListeners.getIn([symbol, candleGranularity]);
        if (ohlcListeners && !ohlcListeners.size) {
            this.ohlcListeners = this.ohlcListeners.deleteIn([symbol, candleGranularity]);
            this.candles = this.candles.deleteIn([symbol, candleGranularity]);
            const id = this.subscriptions.getIn(['ohlc', symbol, candleGranularity]);
            if (id) subscriptionsToForget.push(id);
            this.subscriptions = this.subscriptions.deleteIn(['ohlc', symbol, candleGranularity]);
            this.candles_promise = null;
        }

        await Promise.all(subscriptionsToForget.map(id => doUntilDone(() => api_base.api.forget(id))));
    }

    updateTicksAndCallListeners(symbol, ticks) {
        if (this.ticks.get(symbol) === ticks) {
            return;
        }
        this.ticks = this.ticks.set(symbol, ticks);

        const listeners = this.tickListeners.get(symbol);

        if (listeners) {
            listeners.forEach(callback => callback(this.ticks.get(symbol)));
        }
    }

    updateCandlesAndCallListeners(address, candles) {
        if (this.ticks.getIn(address) === candles) {
            return;
        }
        this.candles = this.candles.setIn(address, candles);

        const listeners = this.ohlcListeners.getIn(address);

        if (listeners) {
            listeners.forEach(callback => callback(this.candles.getIn(address)));
        }
    }

    observe() {
        if (api_base.api) {
            const subscription = api_base.api.onMessage().subscribe(({ data }) => {
                if (data.msg_type === 'tick') {
                    const { tick } = data;
                    if (!tick) return;
                    const symbol = tick.symbol || data.echo_req?.ticks_history || data.echo_req?.ticks;
                    const id = data.subscription?.id || tick.id;
                    if (typeof symbol === 'string' && this.ticks.has(symbol)) {
                        if (id) this.subscriptions = this.subscriptions.setIn(['tick', symbol], id);
                        if (Number.isInteger(tick.pip_size) && tick.pip_size >= 0 && tick.pip_size <= 20) {
                            this.pipSizes = { ...this.pipSizes, [symbol]: tick.pip_size };
                        }
                        if (tick.epoch == null || tick.quote == null) return;
                        this.updateTicksAndCallListeners(symbol, updateTicks(this.ticks.get(symbol), parseTick(tick)));
                    }
                }

                if (data.msg_type === 'ohlc') {
                    const { ohlc } = data;
                    const { symbol, granularity, id } = ohlc;
                    if (this.candles.hasIn([symbol, Number(granularity)])) {
                        this.subscriptions = this.subscriptions.setIn(['ohlc', symbol, Number(granularity)], id);
                        const address = [symbol, Number(granularity)];
                        this.updateCandlesAndCallListeners(
                            address,
                            updateCandles(this.candles.getIn(address), parseOhlc(ohlc))
                        );
                    }
                }
            });
            api_base.pushSubscription(subscription);
        }
    }

    requestStream(options) {
        const { style } = options;
        const stringified_options = JSON.stringify(options);

        if (style === 'ticks') {
            // Check if we already have a promise for these exact options
            if (!this.ticks_history_promise || this.ticks_history_promise.stringified_options !== stringified_options) {
                this.ticks_history_promise = {
                    promise: this.requestPipSizes().then(() => this.requestTicks(options)),
                    stringified_options,
                };
            }

            return this.ticks_history_promise.promise;
        }

        if (style === 'candles') {
            // Check if we already have a promise for these exact options
            if (!this.candles_promise || this.candles_promise.stringified_options !== stringified_options) {
                this.candles_promise = {
                    promise: this.requestPipSizes().then(() => this.requestTicks(options)),
                    stringified_options,
                };
            }

            return this.candles_promise.promise;
        }

        return [];
    }

    requestTicks(options) {
        const { symbol, granularity, style } = options || {};
        const request_object = {
            ticks_history: symbol === 'na' ? 'R_100' : symbol,
            subscribe: 1,
            end: 'latest',
            count: 1000,
            granularity: granularity ? Number(granularity) : undefined,
            style,
        };
        return new Promise((resolve, reject) => {
            if (!api_base.api) {
                reject(new Error('Market data connection is unavailable.'));
                return;
            }
            doUntilDone(() => api_base.api.send(request_object), ['AlreadySubscribed'], api_base)
                .then(r => {
                    try {
                        if (style === 'ticks') {
                            const ticks = historyToTicks(r?.history);
                            if (Number.isInteger(r?.pip_size) && r.pip_size >= 0 && r.pip_size <= 20) {
                                this.pipSizes = { ...this.pipSizes, [symbol]: r.pip_size };
                            }
                            if (r?.subscription?.id) this.subscriptions = this.subscriptions.setIn(['tick', symbol], r.subscription.id);
                            this.updateTicksAndCallListeners(symbol, ticks);
                            resolve(ticks);
                        } else {
                            const candles = parseCandles(r?.candles);
                            this.updateCandlesAndCallListeners([symbol, Number(granularity)], candles);
                            resolve(candles);
                        }
                    } catch (e) {
                        reject(e);
                    }
                })
                .catch(error => {
                    if (error?.error?.code === 'AlreadySubscribed') {
                        if (style === 'ticks' && this.ticks.has(symbol)) {
                            resolve(this.ticks.get(symbol) || []);
                        } else if (style === 'candles' && this.candles.hasIn([symbol, Number(granularity)])) {
                            resolve(this.candles.getIn([symbol, Number(granularity)]) || []);
                        } else {
                            reject(error);
                        }
                        return;
                    }
                    if (style === 'ticks' && this.ticks.has(symbol)) {
                        resolve(this.ticks.get(symbol) || []);
                    } else if (style === 'candles' && this.candles.hasIn([symbol, Number(granularity)])) {
                        resolve(this.candles.getIn([symbol, Number(granularity)]) || []);
                    } else {
                        reject(error);
                    }
                });
        });
    }

    forget = () => {
        return new Promise((resolve, reject) => {
            if (api_base?.api) {
                try {
                    api_base.api
                        .forgetAll('ticks')
                        .then(() => {
                            resolve();
                        })
                        .catch(reject);
                } catch (e) {
                    console.log('Error in forget ticks', e);
                }
            } else {
                resolve();
            }
        });
    };

    forgetCandleSubscription = () => {
        return new Promise((resolve, reject) => {
            if (api_base?.api) {
                try {
                    api_base.api
                        .forgetAll('candles')
                        .then(() => {
                            resolve();
                        })
                        .catch(reject);
                } catch (e) {
                    console.log('Error in forget candles', e);
                }
            } else {
                resolve();
            }
        });
    };

    unsubscribeFromTicksService() {
        return new Promise((resolve, reject) => {
            this.forget()
                .then(() => {
                    try {
                        this.forgetCandleSubscription()
                            .then(() => {
                                resolve();
                            })
                            .catch(reject);
                    } catch (e) {
                        console.log('Error in unsubscribeFromTicksService', e);
                    }
                })
                .catch(reject);
            this.ticks_history_promise = null;
        });
    }
}
