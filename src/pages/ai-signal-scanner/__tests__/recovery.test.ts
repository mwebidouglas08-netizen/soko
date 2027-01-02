import fs from 'fs';
import path from 'path';
import { buildBotXml, PROFILES, sanitizeParams, validateBotParams } from '../engine';

const template = fs.readFileSync(path.join(process.cwd(), 'src/xml/ai-signal-scanner.xml'), 'utf8');
const candidate = { symbol: 'R_100', marketName: 'R100', market: 'synthetic_index', submarket: 'random_index', profile: PROFILES.over_under[0], finalScore: 70, reasons: [] };

// Exercise the generated after-purchase block graph with deterministic outcomes.
// This is not a broker or Blockly interpreter integration test.
const simulate = (doc: Document, variables: Record<string, any>, profit: number, won: boolean) => {
    let tradedAgain = false;
    const child = (el: Element, tag: string, name?: string) => Array.from(el.children).find(c => c.tagName === tag && (name === undefined || c.getAttribute('name') === name));
    const field = (el: Element, name: string) => child(el, 'field', name)?.textContent ?? '';
    const value = (el: Element, name: string): any => {
        const input = child(el, 'value', name);
        if (!input) return undefined;
        const node = child(input, 'block') || child(input, 'shadow');
        return node ? expr(node) : undefined;
    };
    const expr = (el: Element): any => {
        switch (el.getAttribute('type')) {
            case 'math_number': return Number(field(el, 'NUM'));
            case 'logic_boolean': return field(el, 'BOOL') === 'TRUE';
            case 'variables_get': return variables[field(el, 'VAR')];
            case 'total_profit': return profit;
            case 'contract_check_result': return won;
            case 'math_single': return -value(el, 'NUM');
            case 'math_arithmetic': return field(el, 'OP') === 'MULTIPLY' ? value(el, 'A') * value(el, 'B') : value(el, 'A') + value(el, 'B');
            case 'logic_compare': {
                const a = value(el, 'A'); const b = value(el, 'B');
                switch (field(el, 'OP')) { case 'EQ': return a === b; case 'GTE': return a >= b; case 'LTE': return a <= b; case 'GT': return a > b; default: throw Error('Unexpected comparison'); }
            }
            case 'logic_operation': return value(el, 'A') && value(el, 'B');
            default: throw Error(`Unexpected expression: ${el.getAttribute('type')}`);
        }
    };
    const exec = (el?: Element): void => {
        if (!el) return;
        switch (el.getAttribute('type')) {
            case 'variables_set': variables[field(el, 'VAR')] = value(el, 'VALUE'); break;
            case 'math_change': variables[field(el, 'VAR')] = (variables[field(el, 'VAR')] || 0) + value(el, 'DELTA'); break;
            case 'controls_if': {
                let selected = false;
                for (let i = 0; child(el, 'value', `IF${i}`); i++) {
                    if (value(el, `IF${i}`)) { const body = child(el, 'statement', `DO${i}`); exec(body && child(body, 'block')); selected = true; break; }
                }
                if (!selected) { const body = child(el, 'statement', 'ELSE'); exec(body && child(body, 'block')); }
                break;
            }
            case 'trade_again': tradedAgain = true; break;
            case 'notify': case 'text_print': break;
            default: throw Error(`Unexpected statement: ${el.getAttribute('type')}`);
        }
        const next = child(el, 'next'); exec(next && child(next, 'block'));
    };
    const stack = doc.querySelector('block[type="after_purchase"] > statement[name="AFTERPURCHASE_STACK"]')!;
    exec(child(stack, 'block'));
    return tradedAgain;
};

const setup = (martingale: boolean, stopLoss = 50) => {
    const params = sanitizeParams({ stake: 1, stopLoss, numberOfWins: 10, martingale: 2, useMartingale: martingale });
    const doc = new DOMParser().parseFromString(buildBotXml(candidate, params, template), 'text/xml');
    const vars = { Stake: 1, 'Initial Stake': 1, Martangle: 2, 'Use Martingale': martingale, 'Stop Loss': stopLoss, 'Number of Wins': 10, 'Run Count': 0, 'Consecutive Losses': 0, 'Initial Prediction': 4, 'Recovery Prediction': 4 };
    return { doc, vars };
};

describe('bounded Signal AI recovery', () => {
    it('increases stake only when enabled and stops after two recovery attempts', () => {
        const { doc, vars } = setup(true);
        expect(simulate(doc, vars, -1, false)).toBe(true); expect(vars.Stake).toBe(2);
        expect(simulate(doc, vars, -3, false)).toBe(true); expect(vars.Stake).toBe(4);
        expect(simulate(doc, vars, -7, false)).toBe(false); expect(vars['Consecutive Losses']).toBe(3);
    });
    it('resets stake and consecutive losses after a win', () => {
        const { doc, vars } = setup(true);
        simulate(doc, vars, -1, false);
        expect(simulate(doc, vars, 0, true)).toBe(true);
        expect(vars.Stake).toBe(1); expect(vars['Consecutive Losses']).toBe(0);
    });
    it('does not place the next stake if it exceeds remaining loss budget', () => {
        const { doc, vars } = setup(true, 4);
        expect(simulate(doc, vars, -1, false)).toBe(true);
        expect(simulate(doc, vars, -3, false)).toBe(false);
    });
    it('keeps the initial stake when martingale is off', () => {
        const { doc, vars } = setup(false);
        for (let i = 1; i <= 3; i++) { expect(simulate(doc, vars, -i, false)).toBe(true); expect(vars.Stake).toBe(1); }
    });
    it('rejects invalid limits and bounds the multiplier', () => {
        expect(validateBotParams({ stake: 2, stopLoss: 1, martingale: 2, numberOfWins: 3, useMartingale: true })).toMatch(/Stake/);
        expect(validateBotParams({ stake: 1, stopLoss: 5, martingale: 3, numberOfWins: 3, useMartingale: true })).toMatch(/multiplier/);
        expect(sanitizeParams({ martingale: 30 }).martingale).toBe(2);
    });
});
