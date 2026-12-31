/** Check a balance response belongs to the selected account before enabling trades. */
export const isVerifiedBalance = (balance: any, expectedAccountId: string): boolean => {
    if (!expectedAccountId || balance?.loginid !== expectedAccountId) return false;
    const value = balance?.balance;
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return false;
    return Number.isFinite(Number(value));
};
