import fs from 'fs';
import path from 'path';
import { buildBotXml, PROFILES, sanitizeParams, toPrice } from '../engine';

const template = fs.readFileSync(path.join(process.cwd(), 'src/xml/ai-signal-scanner.xml'), 'utf8');
const params = sanitizeParams({ stake: 1, stopLoss: 10, numberOfWins: 3, martingale: 2, useMartingale: false });
const variableValue = (doc: Document, name: string) => {
    const block = Array.from(doc.querySelectorAll('block[type="variables_set"]')).find(b =>
        Array.from(b.children).some(f => f.tagName === 'field' && f.getAttribute('name') === 'VAR' && f.textContent === name)
    );
    return block?.querySelector('value[name="VALUE"] field[name="NUM"]')?.textContent;
};

describe('signal bot output', () => {
    it.each(PROFILES.over_under)('uses the chosen $label barrier in actual prediction variables', profile => {
        const xml = buildBotXml({ symbol: 'R_100', marketName: 'Volatility 100', market: 'synthetic_index', submarket: 'random_index', profile, finalScore: 65, reasons: [] }, params, template);
        const doc = new DOMParser().parseFromString(xml, 'text/xml');
        expect(doc.querySelector('parsererror')).toBeNull();
        expect(variableValue(doc, 'Initial Prediction')).toBe(String(profile.barrier));
        expect(variableValue(doc, 'Recovery Prediction')).toBe(String(profile.barrier));
        expect(Array.from(doc.querySelectorAll('field[name="PURCHASE_LIST"]')).every(f => f.textContent === profile.contractType)).toBe(true);
        expect(doc.querySelector('field[name="SYMBOL_LIST"]')?.textContent).toBe('R_100');
        expect(doc.querySelector('field[name="RESTARTONERROR"]')?.textContent).toBe('FALSE');
    });
    it('uses the discovered market and submarket instead of hard-coded volatility values', () => {
        const xml = buildBotXml({ symbol: 'frxEURUSD', marketName: 'EUR/USD', market: 'forex', submarket: 'major_pairs', profile: PROFILES.rise_fall[0], finalScore: 65, reasons: [] }, params, template);
        const doc = new DOMParser().parseFromString(xml, 'text/xml');
        expect(doc.querySelector('field[name="MARKET_LIST"]')?.textContent).toBe('forex');
        expect(doc.querySelector('field[name="SUBMARKET_LIST"]')?.textContent).toBe('major_pairs');
        expect(doc.querySelector('field[name="SYMBOL_LIST"]')?.textContent).toBe('frxEURUSD');
    });
    it('rejects missing or blank prices instead of converting them to zero', () => {
        expect(toPrice(null)).toBeNull();
        expect(toPrice('')).toBeNull();
        expect(toPrice('1.25')).toBe(1.25);
    });
});

describe('recovery purchase conditions', () => {
    const make = (profile: typeof PROFILES.over_under[number]) => new DOMParser().parseFromString(buildBotXml({
        symbol: 'R_100', marketName: 'R100', market: 'synthetic_index', submarket: 'random_index', profile, finalScore: 70, reasons: [],
    }, params, template), 'text/xml');
    it('uses a recovery digit filter matching the over or under direction', () => {
        expect(make(PROFILES.over_under[0]).querySelector('field[name="CONDITION"]')?.textContent).toBe('LESS_OR_EQUAL');
        expect(make(PROFILES.over_under[1]).querySelector('field[name="CONDITION"]')?.textContent).toBe('GREATER_OR_EQUAL');
    });
    it.each([...PROFILES.even_odd, ...PROFILES.rise_fall])('does not apply an unrelated digit threshold to $label', profile => {
        const doc = make(profile);
        expect(doc.querySelector('block[type="before_purchase"] block[type="last_digits_condition"]')).toBeNull();
        expect(doc.querySelectorAll('block[type="before_purchase"] block[type="apollo_purchase"]')).toHaveLength(1);
        expect(doc.querySelector('block[type="apollo_purchase"] field[name="PURCHASE_LIST"]')?.textContent).toBe(profile.contractType);
    });
});
