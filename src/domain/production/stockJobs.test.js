import { describe, it, expect } from 'vitest';
import { kgPerBundle, stockSubOrder, planStockJobs, isStockJob } from './stockJobs';
import { effectiveQty, groupOutputCount, planShape } from './productionBatch';

const roll = (id, colour, gsm, kg, intakeAt = 1) => ({ id, colour, gsm: String(gsm), kg, intakeAt });

describe('stock jobs — readymade handles made for the bags godown', () => {
    it('weighs a bundle of 2x13 handles by the roll it is cut from', () => {
        expect(kgPerBundle(90)).toBeCloseTo(0.151, 3);
        expect(kgPerBundle(110)).toBeCloseTo(0.1845, 3);
    });

    it('reads back exactly the target bundles through the planner, with no extra', () => {
        const job = { id: 7, stockBundles: 500, stockColour: 'WHITE' };
        const so = planShape(stockSubOrder(job));
        expect(groupOutputCount('ROLLS TO HANDLES', [so], 0).count).toBe(500);
        // The planner weighs handles at the nominal 90 GSM.
        expect(effectiveQty('ROLLS TO HANDLES', so, 0)).toBeCloseTo(500 * kgPerBundle(90), 6);
        expect(isStockJob(job)).toBe(true);
        expect(isStockJob({ id: 8 })).toBe(false);
    });

    it('gives each colour and weight its own rolls, with the core allowed for', () => {
        const rolls = [roll(1, 'WHITE', 90, 40), roll(2, 'WHITE', 90, 45), roll(3, 'PINK', 80, 60), roll(4, 'WHITE', 110, 50)];
        const [white, pink] = planStockJobs([{ colour: 'White', gsm: 90, bundles: 500 }, { colour: 'PINK', gsm: 80, bundles: 300 }], rolls);
        expect(white.rolls.map((r) => r.id).sort()).toEqual([1, 2]);
        expect(white.rollKg).toBeGreaterThanOrEqual(white.needKg);
        expect(white.short).toBe(0);
        expect(pink.rolls.map((r) => r.id)).toEqual([3]);
    });

    it('says how many bundles short rolls can really make', () => {
        const [blue] = planStockJobs([{ colour: 'BLUE', gsm: 110, bundles: 500 }], [roll(1, 'BLUE', 110, 87.7)]);
        expect(blue.canMake).toBe(Math.floor(87.7 / 1.05 / kgPerBundle(110)));
        expect(blue.short).toBe(500 - blue.canMake);
    });

    it('never gives one roll to two lines', () => {
        const rolls = [roll(1, 'RED', 110, 40)];
        const [a, b] = planStockJobs([{ colour: 'RED', gsm: 110, bundles: 100 }, { colour: 'RED', gsm: 110, bundles: 100 }], rolls);
        expect(a.rolls).toHaveLength(1);
        expect(b.rolls).toHaveLength(0);
        expect(b.canMake).toBe(0);
    });
});
