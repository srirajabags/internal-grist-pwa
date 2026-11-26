// The register stopped taking in orders after 5 Nov 2026: T. Devayya Cloth
// Stores' NEW plate (sub-order 13539, factory 10 Nov) was not in it, nor ~520
// other plate orders. These hold the rules the catch-up sync adds them by.
import { describe, it, expect } from 'vitest';
import { syncPlan, registrable, plateCountPlan } from './plateSync';

const order = (fields) => ({
    id: 1, customer: 31823, shop: 'T.DEVAYYA CLOTH STORES TYPE-3 AFT A216', city: 'Atmakur(Mahbubnagar)',
    plate: 'PLATE', print: 'SINGLE COLOUR', material: 'NON-WOVEN', model: 'HANDLE',
    bagW: '16', bagH: '20', plateCount: 1, orderDate: 1794182400, printingColour: ['L', 'ORANGE'],
    designVersion: 'NEW', oldPlateAvailable: '', status: 'UPDATED TO FACTORY', cancelled: false,
    reusedPlates: null, ...fields
});
const design = (fields) => ({
    id: 100, customer: 31823, kind: 'PLATE', bagW: 16, bagH: 20, sourceSubOrder: 50,
    orders: [50], lastUsedOn: 1780000000, ...fields
});

describe('registrable', () => {
    it('takes only kept plates of orders that reached the factory', () => {
        expect(registrable(order())).toBe(true);
        expect(registrable(order({ status: 'DESIGNING' }))).toBe(false);
        expect(registrable(order({ cancelled: true }))).toBe(false);
        expect(registrable(order({ plate: 'NONE' }))).toBe(false);
        expect(registrable(order({ material: 'PLASTIC' }))).toBe(false);
        expect(registrable(order({ material: 'PLASTIC', plate: 'STEREO' }))).toBe(true);
    });
});

describe('syncPlan', () => {
    it('adds a NEW order as a design in the shop-name slot (T. Devayya, 13539)', () => {
        const { adds, updates } = syncPlan({ designs: [], orders: [order({ id: 13539 })] });
        expect(updates).toEqual([]);
        expect(adds).toHaveLength(1);
        expect(adds[0]).toMatchObject({
            Customer: 31823, Source_Sub_Order: 13539, Orders: ['L', 13539], Plate_Type: 'PLATE',
            Rack: 'A', Slot: 216, Bag_Width: 16, Bag_Height: 20, Made_On: 1794182400
        });
    });

    it('leaves alone an order already on a design', () => {
        const plan = syncPlan({ designs: [design({ orders: [50, 7] })], orders: [order({ id: 7, designVersion: 'OLD' })] });
        expect(plan.adds).toEqual([]);
        expect(plan.updates).toEqual([]);
    });

    it('files a shop with no code for the kind under its city rack, no slot', () => {
        const { adds } = syncPlan({ designs: [], orders: [order({ plate: 'STEREO' })] });
        expect(adds[0]).toMatchObject({ Plate_Type: 'STEREO', Rack: 'A', Slot: null });
    });

    it('joins a repeat to the design of exactly its size, the latest used', () => {
        const designs = [
            design({ id: 100, lastUsedOn: 1780000000 }),
            design({ id: 101, sourceSubOrder: 51, orders: [51], lastUsedOn: 1790000000 }),
            design({ id: 102, sourceSubOrder: 52, orders: [52], bagW: 20, bagH: 16, lastUsedOn: 1795000000 })
        ];
        const { adds, updates } = syncPlan({ designs, orders: [order({ id: 9, designVersion: 'OLD', orderDate: 1796000000 })] });
        expect(adds).toEqual([]);
        expect(updates).toEqual([{ id: 101, fields: { Orders: ['L', 51, 9], Last_Used_On: 1796000000 }, why: 'repeat order 9' }]);
    });

    it('takes the plate a person named on the order over the guess', () => {
        const designs = [design({ id: 100, lastUsedOn: 1 }), design({ id: 101, sourceSubOrder: 51, orders: [51], lastUsedOn: 2 })];
        const { updates } = syncPlan({ designs, orders: [order({ id: 9, designVersion: 'OLD', reusedPlates: ['L', 100] })] });
        expect(updates.map((u) => u.id)).toEqual([100]);
    });

    it('moves the making order of a repeat whose old plate was not found', () => {
        const { updates } = syncPlan({ designs: [design()], orders: [order({ id: 9, designVersion: 'OLD', oldPlateAvailable: 'NO', orderDate: 1796000000 })] });
        expect(updates[0].fields).toEqual({ Orders: ['L', 50, 9], Last_Used_On: 1796000000, Source_Sub_Order: 9, Made_On: 1796000000 });
    });

    it('fills a numbered slot with no order when a repeat has no design of its size', () => {
        const slot = design({ id: 200, sourceSubOrder: null, orders: [], bagW: null, bagH: null, lastUsedOn: null });
        const { adds, updates } = syncPlan({ designs: [slot], orders: [order({ id: 9, designVersion: 'OLD', bagW: '12', bagH: '14' })] });
        expect(adds).toEqual([]);
        expect(updates[0]).toMatchObject({
            id: 200, fields: { Orders: ['L', 9], Source_Sub_Order: 9, Bag_Width: 12, Bag_Height: 14, Made_On: null }
        });
    });

    it('starts a design older than the records for a repeat with nowhere to go', () => {
        const { adds } = syncPlan({ designs: [design()], orders: [order({ id: 9, designVersion: 'OLD', bagW: '12', bagH: '14' })] });
        expect(adds[0]).toMatchObject({ Source_Sub_Order: 9, Made_On: null, Bag_Width: 12 });
        expect(adds[0].Notes).toMatch(/made before Oct 2025 records/);
    });

    it('lets a repeat later in the same run join a design added in it', () => {
        const { adds, updates } = syncPlan({ designs: [], orders: [
            order({ id: 9, designVersion: 'OLD', orderDate: 1796000000 }),
            order({ id: 8, orderDate: 1795000000 })
        ] });
        expect(updates).toEqual([]);
        expect(adds).toHaveLength(1);
        expect(adds[0]).toMatchObject({ Source_Sub_Order: 8, Orders: ['L', 8, 9], Last_Used_On: 1796000000 });
    });

    it('lets a second repeat join a slot the first one filled', () => {
        const slot = design({ id: 200, sourceSubOrder: null, orders: [], bagW: null, bagH: null, lastUsedOn: null });
        const { adds, updates } = syncPlan({ designs: [slot], orders: [
            order({ id: 9, designVersion: 'OLD', orderDate: 1795000000 }),
            order({ id: 10, designVersion: 'OLD', orderDate: 1796000000 })
        ] });
        expect(adds).toEqual([]);
        expect(updates[0].fields.Orders).toEqual(['L', 9, 10]);
    });
});

// PL-04868 (HIRA CUT PIECE CENTER, A-485, 26 Nov 2026): the office corrected
// order 7442 to 2 plates in the TIFF checking dashboard, but the design kept
// its 1 -- Plate_Count is copied from the order only when the design is made.
// The nightly sync now keeps a design's plate count, and its plates, in step:
// the larger of its making order's and its latest order's count, as the
// register was built.
describe('plateCountPlan', () => {
    const orders = [
        { id: 7442, plateCount: 2, orderDate: 10 },
        { id: 8000, plateCount: 1, orderDate: 20 },
        { id: 9000, plateCount: 1, orderDate: 30 }
    ];
    const side = (fields) => ({ id: 1, design: 1, sideNo: 1, status: 'IN RACK', picture: [], replaces: 0, ...fields });

    it('adds the missing plate when the order now has more plates', () => {
        const plan = plateCountPlan({
            designs: [{ id: 4868, plateCount: 1, sourceSubOrder: 7442, orders: [7442] }],
            sides: [side({ id: 5858, design: 4868, sideNo: 1, picture: [42126] })],
            orders
        });
        expect(plan.counts).toEqual([{ id: 4868, Plate_Count: 2 }]);
        expect(plan.addSides).toEqual([{ Design: 4868, Side_No: 2, Status: 'TO BE VERIFIED' }]);
        expect(plan.removeSides).toEqual([]);
        // The first plate's number gains its place: Plate_No is a trigger on the
        // side's own columns, so the design's new count would not reach it.
        expect(plan.renumber).toEqual([{ id: 5858, Plate_No: 'PL-04868-1' }]);
    });

    it('takes the larger of the making and the latest order', () => {
        const plan = plateCountPlan({
            designs: [{ id: 5, plateCount: 1, sourceSubOrder: 8000, orders: [8000, 7442] }],
            sides: [side({ id: 50, design: 5 })],
            orders: orders.map((o) => (o.id === 7442 ? { ...o, orderDate: 40 } : o))
        });
        expect(plan.counts).toEqual([{ id: 5, Plate_Count: 2 }]);
    });

    it('removes an extra plate only when nobody has checked it and it has no picture', () => {
        const plan = plateCountPlan({
            designs: [
                { id: 330, plateCount: 2, sourceSubOrder: 9000, orders: [9000] },
                { id: 1030, plateCount: 2, sourceSubOrder: 9000, orders: [9000] },
                { id: 1031, plateCount: 2, sourceSubOrder: 9000, orders: [9000] }
            ],
            sides: [
                side({ id: 1, design: 330, sideNo: 1, status: 'TO BE VERIFIED' }),
                side({ id: 2, design: 330, sideNo: 2, status: 'TO BE VERIFIED' }),
                side({ id: 3, design: 1030, sideNo: 1, status: 'TO BE VERIFIED', picture: [1] }),
                side({ id: 4, design: 1030, sideNo: 2, status: 'TO BE VERIFIED', picture: [2] }),
                side({ id: 5, design: 1031, sideNo: 1 }),
                side({ id: 6, design: 1031, sideNo: 2, status: 'IN RACK' })
            ],
            orders
        });
        expect(plan.counts).toEqual([{ id: 330, Plate_Count: 1 }]);
        expect(plan.removeSides).toEqual([2]);
        expect(plan.renumber).toEqual([{ id: 1, Plate_No: 'PL-00330' }]);
        // A second plate with its own picture, or one found in the rack, is left for a person.
        expect(plan.leftAlone.map((x) => x.id)).toEqual([1030, 1031]);
    });

    it('counts a replacement plate as its place, not as an extra one', () => {
        const plan = plateCountPlan({
            designs: [{ id: 6124, plateCount: 2, sourceSubOrder: 7442, orders: [7442] }],
            sides: [
                side({ id: 1, design: 6124, sideNo: 1, status: 'DISCARDED' }),
                side({ id: 2, design: 6124, sideNo: 2 }),
                side({ id: 3, design: 6124, sideNo: 1, replaces: 1 })
            ],
            orders
        });
        expect(plan).toMatchObject({ counts: [], addSides: [], removeSides: [], leftAlone: [], renumber: [] });
    });
});
