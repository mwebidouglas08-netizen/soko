import fs from 'fs';
import path from 'path';

// These are first-party build entry points. Remote/dynamic code execution in
// either runs with the deployment runner's credentials and must not return.
describe('first-party build scripts', () => {
    it.each(['rsbuild.config.ts', 'scripts/generate-brand-css.js'])('%s contains no runtime-evaluated code', file => {
        const source = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
        expect(source).not.toMatch(/\beval\s*\(/);
        expect(source).not.toMatch(/\b(?:new\s+)?Function\s*\(/);
        expect(source).not.toMatch(/\batob\s*\(/);
        expect(source).not.toMatch(/\bglobal\.o\s*=/);
    });
});
