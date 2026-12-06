import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fahrenheitToMatter } from '../src/temperature.js';

describe('fahrenheitToMatter', () => {
    it('converts freezing and a pool temperature to hundredths of °C', () => {
        assert.equal(fahrenheitToMatter(32), 0);
        assert.equal(fahrenheitToMatter(86), 3000);
    });

    it('returns null for missing readings', () => {
        assert.equal(fahrenheitToMatter(null), null);
        assert.equal(fahrenheitToMatter(undefined), null);
        assert.equal(fahrenheitToMatter(Number.NaN), null);
    });
});
