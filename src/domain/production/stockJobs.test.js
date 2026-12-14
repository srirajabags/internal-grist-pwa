import { describe, it, expect } from 'vitest';
import { kgPerBundle, stockSubOrders, planStockBatch, isStockJob, parseStockLines, ROLLS_PER_PASS } from './stockJobs';
import { effectiveQty, groupOutputCount, planShape } from './productionBatch';

const roll = (id, colour, gsm, kg, intakeAt = 1) => ({ id, colour, gsm: String(gsm), kg, intakeAt });

describe('stock batches — readymade handles made for the bags godown', () => {
    it('weighs a bundle of 2x13 handles by the roll it is cut from', () => {
        expect(kgPerBundle(90)).toBeCloseTo(0.151, 3);
        expect(kgPerBundle(110)).toBeCloseTo(0.1845, 3);
    });

    it('covers the 60" handle machine with thirty 2" rolls', () => {
        expect(ROLLS_PER_PASS).toBe(30);
    });

    it('reads back exactly each colour\'s target through the planner, with no extra', () => {
        const job = { id: 7, stockLines: parseStockLines('[{"colour":"White","gsm":90,"bundles":500},{"colour":"PINK","gsm":80,"bundles":600}]') };
        expect(isStockJob(job)).toBe(true);
        const [white, pink] = stockSubOrders(job).map(planShape);
        expect(groupOutputCount('ROLLS TO HANDLES', [white], 0).count).toBe(500);
        expect(groupOutputCount('ROLLS TO HANDLES', [pink], 0).count).toBe(600);
        expect(effectiveQty('ROLLS TO HANDLES', white, 0)).toBeCloseTo(500 * kgPerBundle(90), 6);
        expect(isStockJob({ id: 8 })).toBe(false);
    });

    it('gives each colour and weight its own rolls, with the core allowed for', () => {
        const rolls = [roll(1, 'WHITE', 90, 40), roll(2, 'WHITE', 90, 45), roll(3, 'PINK', 80, 60), roll(4, 'WHITE', 110, 50)];
        const { lines: [white, pink] } = planStockBatch([{ colour: 'White', gsm: 90, bundles: 500 }, { colour: 'PINK', gsm: 80, bundles: 300 }], rolls);
        expect(white.rolls.map((r) => r.id).sort()).toEqual([1, 2]);
        expect(white.rollKg).toBeGreaterThanOrEqual(white.needKg);
        expect(white.short).toBe(0);
        expect(pink.rolls.map((r) => r.id)).toEqual([3]);
    });

    it('says how many bundles short rolls can really make', () => {
        const { lines: [blue] } = planStockBatch([{ colour: 'BLUE', gsm: 110, bundles: 500 }], [roll(1, 'BLUE', 110, 87.7)]);
        expect(blue.canMake).toBe(Math.floor(87.7 / 1.05 / kgPerBundle(110)));
        expect(blue.short).toBe(500 - blue.canMake);
    });

    it('never gives one roll to two lines', () => {
        const { lines: [a, b] } = planStockBatch(
            [{ colour: 'RED', gsm: 110, bundles: 100 }, { colour: 'RED', gsm: 110, bundles: 100 }], [roll(1, 'RED', 110, 40)]
        );
        expect(a.rolls).toHaveLength(1);
        expect(b.rolls).toHaveLength(0);
        expect(b.canMake).toBe(0);
    });

    it('says when the machine is not covered, and fills it from the colours on the list', () => {
        const rolls = Array.from({ length: 40 }, (_, i) => roll(i + 1, i % 2 ? 'WHITE' : 'VIOLET', 90, 25, i));
        const lines = [{ colour: 'WHITE', gsm: 90, bundles: 300 }, { colour: 'VIOLET', gsm: 90, bundles: 50 }];
        const plain = planStockBatch(lines, rolls);
        expect(plain.covered).toBe(false);
        expect(plain.inchesCovered).toBeLessThan(60);
        const full = planStockBatch(lines, rolls, { fill: true });
        expect(full.rollCount).toBe(30);
        expect(full.covered).toBe(true);
        expect(full.inchesCovered).toBe(60);
        // Each line's target rises to what all its rolls make, never below what was asked.
        for (const l of full.lines) expect(l.canMake).toBeGreaterThanOrEqual(l.bundles);
        expect(full.lines.every((l) => l.rolls.every((r) => r.colour === l.colour))).toBe(true);
    });

    it('stops filling when the listed colours run out of rolls', () => {
        const full = planStockBatch([{ colour: 'BLACK', gsm: 110, bundles: 20 }], [roll(1, 'BLACK', 110, 9.3), roll(2, 'WHITE', 90, 30)], { fill: true });
        expect(full.rollCount).toBe(1);
        expect(full.covered).toBe(false);
    });
});
