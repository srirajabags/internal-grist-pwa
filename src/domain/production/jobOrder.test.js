import { describe, it, expect } from 'vitest';
import { byRollWidth, rollWidthOf } from './jobOrder';

describe('byRollWidth', () => {
    it('puts narrow rolls first, then by job id', () => {
        const jobs = [
            { id: 1502, width: '19' }, { id: 1501, width: '16' },
            { id: 1503, width: '16' }, { id: 1504, width: '42' }, { id: 1505, width: '38' }
        ];
        expect([...jobs].sort(byRollWidth).map((j) => j.id)).toEqual([1501, 1503, 1502, 1505, 1504]);
    });

    it('sends a job with no width to the end', () => {
        const jobs = [{ id: 3, width: '' }, { id: 2, width: '45' }, { id: 1, width: null }];
        expect([...jobs].sort(byRollWidth).map((j) => j.id)).toEqual([2, 1, 3]);
    });

    it('reads widths written with an inch mark or as a number', () => {
        expect(rollWidthOf('16"')).toBe(16);
        expect(rollWidthOf(4.5)).toBe(4.5);
        expect(rollWidthOf('x')).toBe(Infinity);
    });
});
