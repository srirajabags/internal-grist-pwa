import { describe, it, expect } from 'vitest';
import { countToKg, primaryUnitFor, countUnitFor, pieceKg, booksBothUnits, kgPerPiece, pairedKg } from './txnDisplay';
import { itemForm, typeName } from './itemForms';

// The godown books each form in one unit and only one. Reading stock back in the
// other unit is how a job that had signed out 25 bundles of side patty reported
// "0.00 kg collected" -- true, and no use to anybody.
describe('primaryUnitFor — the unit the godown actually books in', () => {
    it('weighs rolls and finished bags', () => {
        for (const t of ['ROLL', 'DCUT BAG', 'UCUT BAG', 'WCUT BAG', 'HANDLE BAG']) {
            expect(primaryUnitFor(t, `${t} - NW REGULAR - RED - 75GSM (12x16)`)).toBe('kg');
        }
    });

    it('counts patty, sheets and handles', () => {
        for (const t of ['SIDEPATTY', 'BOTTOMPATTY', 'SHEET', 'MODEL NUMBER SHEET',
                         'BOTTOMPATTY SHEET', 'READYMADE HANDLE', 'PRESSING HANDLE']) {
            expect(primaryUnitFor(t, `${t} - NW REGULAR - RED - 75GSM (6x46)`)).toBe('count');
        }
    });

    it('counts sheets one at a time and patty by the bundle', () => {
        expect(countUnitFor('SHEET', 'SHEET - NW VIRGIN - WHITE - 110GSM (16x19)')).toBe('sheets');
        expect(countUnitFor('SIDEPATTY', 'SIDEPATTY - NW REGULAR - RED - 75GSM (6x46)')).toBe('bundles');
    });
});

describe('countToKg — what a counted holding weighs', () => {
    it('converts a bundle of side patty through its 50 strips', () => {
        const per = pieceKg({ w: 6, h: 46, gsm: 75 });
        expect(countToKg({ w: 6, h: 46, gsm: 75, type: 'SIDEPATTY', count: 25 }))
            .toBeCloseTo(25 * 50 * per, 9);
    });

    it('converts a sheet one at a time', () => {
        expect(countToKg({ w: 16, h: 19, gsm: 110, type: 'SHEET', count: 250 }))
            .toBeCloseTo(250 * pieceKg({ w: 16, h: 19, gsm: 110 }), 9);
    });

    it('returns 0 rather than a guess when the geometry is missing', () => {
        expect(countToKg({ w: 6, h: null, gsm: 75, type: 'SIDEPATTY', count: 25 })).toBe(0);
        expect(countToKg({ w: 36, h: null, gsm: 80, type: 'ROLL', count: 10 })).toBe(0);
    });

    it('will not talk a weighed article up out of a stray count', () => {
        // A DCUT bag has no pieces-per-bundle, so a count on one converts to nothing
        // and the booked weight stands.
        expect(countToKg({ w: 12, h: 16, gsm: 75, type: 'DCUT BAG', count: 10 })).toBe(0);
    });
});

// Readymade pressing box bags (owner, 10 Dec 2026): bought in, printed over, sold
// by the piece. Never to be read as a D-cut bag.
describe('pressing box bags', () => {
    const name = 'PRESSING BOX BAG - NW BOPP - DARK RED - 110GSM (16x16)';

    it('is its own form, not a D-cut bag', () => {
        expect(itemForm('PRESSING BOX BAG', name)).toBe('pressingboxbag');
        expect(typeName('NW BOPP', 'PRESSING BOX BAG', name)).toBe('Non-Woven Pressing Box Bag');
        // The neighbours keep what they were.
        expect(itemForm('PRESSING HANDLE')).toBe('pressinghandle');
        expect(itemForm('DCUT BAG')).toBe('dcut');
        expect(itemForm('HANDLE BAG')).toBe('handlebag');
    });

    it('is counted in bags and booked in bags and kg together', () => {
        expect(primaryUnitFor('PRESSING BOX BAG', name)).toBe('count');
        expect(countUnitFor('PRESSING BOX BAG', name)).toBe('bags');
        expect(booksBothUnits('PRESSING BOX BAG', name)).toBe(true);
        expect(booksBothUnits('DCUT BAG', 'DCUT BAG - NW BOPP - WHITE - 80GSM (16x19)')).toBe(false);
    });

    it('never guesses kg from flat geometry', () => {
        expect(countToKg({ w: 16, h: 16, gsm: 110, type: 'PRESSING BOX BAG', count: 3130 })).toBe(0);
    });

    it('learns grams per bag from its own balance', () => {
        expect(kgPerPiece(190.65, 3130)).toBeCloseTo(0.0609, 4);
        expect(kgPerPiece(0, 3130)).toBeNull();
        expect(kgPerPiece(190.65, 0)).toBeNull();
    });

    it('books the kg beside the bags: weighed if typed, else at the item\'s own g per bag', () => {
        const per = kgPerPiece(190.65, 3130);
        expect(pairedKg({ count: 100, typedKg: '', perPiece: per })).toBe(6.09);
        expect(pairedKg({ count: 100, typedKg: '6.5', perPiece: per })).toBe(6.5);
        // Nothing to learn the weight from, nothing typed: the entry has to wait.
        expect(pairedKg({ count: 100, typedKg: '', perPiece: null })).toBeNull();
        expect(pairedKg({ count: 100, typedKg: '0', perPiece: per })).toBeNull();
        expect(pairedKg({ count: 0, typedKg: '', perPiece: per })).toBeNull();
    });
});
