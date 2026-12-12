import { describe, it, expect } from 'vitest';
import { modelSheetRuns, effectiveQty } from './productionBatch';

// Job 157-1459: a J12 model order of 200 bags (12x16, 24x17 sheet holds both
// faces) whose sheets were already printed on the shelf. The job card still
// asked for the J12 plate's minimum run, and 800 plain sheets were cut for it.
const ST = 'ROLLS TO SHEETS';
const j12 = {
    id: 14317, Model: 'STITCHING', Material: 'NON-WOVEN', Print: 'MODEL NUMBER',
    Quantity: 200, Quantity_Type: 'PIECES', Sheet_Size: '24x17', Bag_Width: '12', Bag_Height: '16',
    Bag_GSM: '110', Bag_Colour: '["J12"]', Roll_Material: 'NW VIRGIN'
};

describe('modelSheetRuns — a plate run only for a model that goes through the press', () => {
    it('asks for the plate minimum when nothing printed is on the job', () => {
        const runs = modelSheetRuns(ST, [j12], 0.1);
        expect(runs.map((r) => r.model)).toEqual(['J12']);
        expect(runs[0].extraSheets).toBeGreaterThan(0);
    });

    it('asks for no run when the printed sheets answer the orders in full', () => {
        const owed = effectiveQty(ST, j12, 0.1);
        expect(modelSheetRuns(ST, [j12], 0.1, new Map([['J12', owed]]))).toEqual([]);
    });

    it('still asks for the run when the printed sheets fall short', () => {
        const owed = effectiveQty(ST, j12, 0.1);
        expect(modelSheetRuns(ST, [j12], 0.1, new Map([['J12', owed / 2]]))).toHaveLength(1);
    });

    it('does not let another model\'s sheets stand in', () => {
        const owed = effectiveQty(ST, j12, 0.1);
        expect(modelSheetRuns(ST, [j12], 0.1, new Map([['W1', owed * 3]]))).toHaveLength(1);
    });
});
