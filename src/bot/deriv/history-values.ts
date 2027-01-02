/** The history API returns decimal precision at the top level. Older shapes
 * put it inside history. A present but invalid value must not be guessed. */
export const historyPrecision = (response: any, fallback?: number): number | undefined => {
    const precision = response?.pip_size ?? response?.history?.pip_size ?? fallback;
    return typeof precision === 'number' && Number.isInteger(precision) && precision >= 0 && precision <= 10
        ? precision : undefined;
};

export const historyPrices = (response: any): number[] => {
    const prices = response?.history?.prices;
    if (!Array.isArray(prices)) return [];
    return prices.flatMap((value: unknown) => {
        if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return [];
        if (typeof value !== 'number' && typeof value !== 'string') return [];
        const price = Number(value);
        return Number.isFinite(price) ? [price] : [];
    });
};
