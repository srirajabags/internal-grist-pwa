import { describe, it, expect } from 'vitest';
import { OUTPUT_BOOKED_SQL, firstBooked } from './outputBooked';

describe('output already booked', () => {
    it('asks only about ADDs that are not half of a swap or a shelf draw', () => {
        expect(OUTPUT_BOOKED_SQL).toMatch(/Production_Job = \?/);
        expect(OUTPUT_BOOKED_SQL).toMatch(/NOT EXISTS/);
        expect(OUTPUT_BOOKED_SQL).toMatch(/l\.Item_ID = a\.Item_ID/);
    });

    it('reads the first row, or nothing', () => {
        expect(firstBooked([{ fields: { id: 14743, at: 1797488883 } }])).toEqual({ id: 14743, at: 1797488883 });
        expect(firstBooked([])).toBeNull();
        expect(firstBooked(undefined)).toBeNull();
    });
});
