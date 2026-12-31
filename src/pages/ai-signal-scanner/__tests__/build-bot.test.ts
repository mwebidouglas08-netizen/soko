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
