import { describe, it, expect } from 'vitest';
import {
    byColour, MACHINES, LIST_MAKER, canMakeLists, canCorrectFigures, MACHINE_LIST, printingColours, printingState, colourKey, suggestedMachine,
    machinesFor, operatorRoleFor, machineKind, singlePress, OPERATOR_ROLES, seesMachine
} from './printingMachines';

const so = (fields) => ({ model: 'DCUT', material: 'NON-WOVEN', plate: 'PLATE', print: 'SINGLE COLOUR', ...fields });

describe('printingColours — the ink set, however Grist sent it', () => {
    it('reads SQL JSON and API lists alike, in one fixed order', () => {
        expect(printingColours(so({ printingColour: '["RED","BLUE"]' }))).toEqual(['BLUE', 'RED']);
        expect(printingColours(so({ printingColour: ['L', 'BLUE', 'RED'] }))).toEqual(['BLUE', 'RED']);
    });

    it('does not count an ink twice', () => {
        expect(printingColours(so({ printingColour: '["RED"," red "]' }))).toEqual(['RED']);
    });
});

describe('printingState — plain bags are skipped (user, 22 Dec 2026)', () => {
    it('skips NO PRINT even when the office copied the bag colour into the printing colour', () => {
        // Balaji Transports 14697: NO PRINT, printing colour IVORY. It sat on the
        // 16 Dec single-colour paper list as "NW D CUT PLAIN"; the user says skip.
        expect(printingState(so({ print: 'NO PRINT', printingColour: '["IVORY"]' }))).toBe('PLAIN');
    });

    it('skips an order with no colour', () => {
        expect(printingState(so({ printingColour: null }))).toBe('PLAIN');
        expect(printingState(so({ printingColour: '[]' }))).toBe('PLAIN');
    });

    it('prints an order with a colour', () => {
        expect(printingState(so({ printingColour: '["BLACK"]' }))).toBe('PRINT');
    });
});

describe('colourKey — what the press is dressed with', () => {
    it('treats RED + BLUE and BLUE + RED as one setup', () => {
        expect(colourKey(so({ printingColour: '["RED","BLUE"]' })))
            .toBe(colourKey(so({ printingColour: '["BLUE","RED"]' })));
    });

    it('pools every full-design order into MULTI COLOUR', () => {
        expect(colourKey(so({ printingColour: '["MULTI COLOUR","RED"]' }))).toBe('MULTI COLOUR');
        expect(colourKey(so({ print: 'MULTI COLOUR', printingColour: '["RED"]' }))).toBe('MULTI COLOUR');
    });
});

describe('suggestedMachine — the user\'s press list (22 Dec 2026)', () => {
    it('puts a box bag on the screen press, whatever its ink, material or plate', () => {
        // Dark-colour box bags (Model BOX BAG, 24 Dec 2026) are ready BOPP bags.
        // Without this rule a one-ink box bag went to a single colour offset and
        // a stereo one to the 8 colour stereo.
        const box = { model: 'BOX BAG', material: 'BOPP LAMINATED', printingColour: '["GOLD"]' };
        expect(suggestedMachine(so(box))).toBe(MACHINES.SCREEN);
        expect(suggestedMachine(so({ ...box, plate: 'STEREO' }))).toBe(MACHINES.SCREEN);
        expect(suggestedMachine(so({ ...box, printingColour: '["RED","WHITE"]' }))).toBe(MACHINES.SCREEN);
    });

    it('puts every stereo on the 8 colour stereo, whatever its inks', () => {
        // MHP Sweets 14740: plastic, stereo, BLACK + MAGENTA -- on the stereo list, not the double.
        expect(suggestedMachine(so({ material: 'PLASTIC', plate: 'STEREO', printingColour: '["MAGENTA","BLACK"]' })))
            .toBe(MACHINES.STEREO);
    });

    it('puts u-cut plastic and biodegradable on the stereo', () => {
        expect(suggestedMachine(so({ model: 'UCUT', material: 'BIO-DEGRADABLE', plate: 'PLATE', printingColour: '["GREEN"]' })))
            .toBe(MACHINES.STEREO);
    });

    it('sends d-cut and handle BOPP multi to the 3 colour offset', () => {
        // Roopa Textiles 14437 and New Sri Sai 14671: both on the 3 colour paper list.
        const bopp = { material: 'BOPP LAMINATED', print: 'MULTI COLOUR', printingColour: '["MULTI COLOUR"]' };
        expect(suggestedMachine(so({ ...bopp, model: 'DCUT' }))).toBe(MACHINES.THREE);
        expect(suggestedMachine(so({ ...bopp, model: 'HANDLE' }))).toBe(MACHINES.THREE);
    });

    it('sends digital multi and stitching BOPP multi to the 4 colour offset', () => {
        // Swathi Colours 14731: stitching, non-woven, multi -- the 4 colour list.
        expect(suggestedMachine(so({ model: 'STITCHING', print: 'MULTI COLOUR', printingColour: '["MULTI COLOUR"]' })))
            .toBe(MACHINES.FOUR);
        expect(suggestedMachine(so({ model: 'STITCHING', material: 'BOPP LAMINATED', print: 'MULTI COLOUR', printingColour: '["MULTI COLOUR"]' })))
            .toBe(MACHINES.FOUR);
    });

    it('counts inks for three and four or more', () => {
        expect(suggestedMachine(so({ printingColour: '["RED","BLUE","BLACK"]' }))).toBe(MACHINES.THREE);
        expect(suggestedMachine(so({ printingColour: '["RED","BLUE","BLACK","GOLD"]' }))).toBe(MACHINES.FOUR);
    });

    it('puts plastic plate print on the plastic single offset', () => {
        // Showman Collections 14710: d-cut plastic plate, BLACK.
        expect(suggestedMachine(so({ material: 'PLASTIC', printingColour: '["BLACK"]' }))).toBe(MACHINES.PLASTIC);
    });

    it('gives the double colour offset only two-ink work', () => {
        // The 16 Dec "double colour" paper list carried Blue-only orders; the
        // user: only double colour goes there.
        expect(suggestedMachine(so({ printingColour: '["BLUE","ORANGE"]' }))).toBe(MACHINES.DOUBLE);
        expect(suggestedMachine(so({ model: 'HANDLE', printingColour: '["BLUE"]' }))).toBe(MACHINES.SINGLE);
    });

    it('sends one ink on non-woven to the single colour offsets', () => {
        for (const model of ['DCUT', 'HANDLE', 'STITCHING']) {
            expect(suggestedMachine(so({ model, printingColour: '["BLACK"]' }))).toBe(MACHINES.SINGLE);
        }
    });
});

describe('the presses — nine, one operator each', () => {
    it('lists three single colour presses and the six others', () => {
        expect(MACHINE_LIST).toHaveLength(9);
        expect(MACHINE_LIST.slice(0, 3)).toEqual(['SINGLE COLOUR OFFSET 1', 'SINGLE COLOUR OFFSET 2', 'SINGLE COLOUR OFFSET 3']);
    });

    it('reads a press, or a batch made in Nov, as its kind', () => {
        expect(machineKind(singlePress(2))).toBe(MACHINES.SINGLE);
        expect(machineKind('MULTI COLOUR')).toBe(MACHINES.FOUR);
        expect(machineKind('PLS SINGLE COLOUR')).toBe(MACHINES.PLASTIC);
    });
});

describe('machinesFor — an operator sees their own press', () => {
    it('gives an operator only the press their role names', () => {
        expect(machinesFor([operatorRoleFor(singlePress(2))])).toEqual([singlePress(2)]);
        expect(machinesFor(['ROLLS TO DCUT OPERATOR'])).toEqual([]);
    });

    it('keeps a Nov role working on the presses of its kind', () => {
        // Nobody loses the page on the day the presses are renamed.
        expect(machinesFor([operatorRoleFor('SINGLE COLOUR')])).toEqual(MACHINE_LIST.slice(0, 3));
        expect(OPERATOR_ROLES).toContain('TWO COLOUR PRINTING OPERATOR');
    });

    it('gives a supervisor every press, and a Nov batch too', () => {
        expect(machinesFor(['FACTORY PRINTING'])).toHaveLength(9);
        expect(machinesFor(['OWNER'])).toHaveLength(9);
        expect(seesMachine(['OWNER'], 'MULTI COLOUR')).toBe(true);
        expect(seesMachine([operatorRoleFor(MACHINES.DOUBLE)], 'MULTI COLOUR')).toBe(false);
    });
});

describe('misprint orders are not printed (user, 26 Dec 2026)', () => {
    it('leaves one out though it names a colour and a plate', () => {
        expect(printingState(so({ model: 'MISPRINT', printingColour: '["BLACK"]' }))).toBe('MISPRINT');
    });
});

describe('canMakeLists', () => {
    it('lets the list maker and supervisors, not an operator or the plates incharge', () => {
        expect(canMakeLists([LIST_MAKER])).toBe(true);
        expect(canMakeLists(['OWNER'])).toBe(true);
        expect(canMakeLists(['TWO COLOUR PRINTING OPERATOR', 'PRINTING PLATES INCHARGE'])).toBe(false);
        expect(canMakeLists()).toBe(false);
    });
    it('does not make the list maker a press operator', () => {
        expect(machinesFor([LIST_MAKER])).toEqual([]);
    });
});

describe('canCorrectFigures — a saved shop is closed to the operator (user, 26 Dec 2026)', () => {
    it('is for the list maker and supervisors only', () => {
        expect(canCorrectFigures([operatorRoleFor('SINGLE COLOUR'), 'PRINTING PLATES INCHARGE'])).toBe(false);
        expect(canCorrectFigures([operatorRoleFor('SINGLE COLOUR'), 'PRINTING LIST MAKER'])).toBe(true);
        expect(canCorrectFigures(['FACTORY PRINTING'])).toBe(true);
    });
});

describe('byColour — the sequence inks are printed in (user, 28 Dec 2026)', () => {
    it('runs black, brown, red, orange, magenta, purple, blue, green', () => {
        const inks = ['GREEN', 'BLUE', 'PURPLE', 'MAGENTA', 'ORANGE', 'RED', 'BROWN', 'BLACK'];
        expect([...inks].sort(byColour)).toEqual([...inks].reverse());
    });
    it('puts other inks after, a full design last, and a set by its first ink', () => {
        expect(['MULTI COLOUR', 'GOLD', 'BLUE + RED', 'GREEN', 'RED'].sort(byColour)).toEqual(['RED', 'BLUE + RED', 'GREEN', 'GOLD', 'MULTI COLOUR']);
    });
});

describe('dark-colour bags go to the screen press (user, 2 Jan 2027)', () => {
    it('sends a black handle bag to screen print', () => {
        expect(suggestedMachine({ model: 'HANDLE', material: 'NON-WOVEN', bagColour: '["BLACK"]', printingColour: '["SILVER"]' }))
            .toBe(MACHINES.SCREEN);
    });
    it('sends a DARK colour bag to screen print', () => {
        expect(suggestedMachine({ model: 'HANDLE', material: 'BOPP LAMINATED', bagColour: '["DARK GREEN"]', printingColour: '["WHITE"]' }))
            .toBe(MACHINES.SCREEN);
    });
    it('leaves a white bag on the offset press', () => {
        expect(suggestedMachine({ model: 'HANDLE', material: 'NON-WOVEN', bagColour: '["WHITE"]', printingColour: '["BLACK"]' }))
            .toBe(MACHINES.SINGLE);
    });
});
