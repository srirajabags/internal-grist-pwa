import { describe, it, expect } from 'vitest';
import {
    isBoxBag, boxBagLines, stockByColour, collectionPlan, collectionRecords, collectionsQuery, collectionState,
    BOX_BAG_STOCK_SQL
} from './boxBagCollection';

// A box-bag sub-order as the printing queue reads it (Model BOX BAG, 24 Dec 2026).
const box = (fields) => ({
    id: 1, model: 'BOX BAG', material: 'BOPP LAMINATED', qtyType: 'PIECES', qty: 1000,
    bagColour: '["DARK GREEN"]', printingColour: '["GOLD"]', ...fields
});

// The godown as it stood on 24 Dec 2026 for two colours (codes 1463, 1468).
const STOCK_ROWS = [
    { item_ref: 4252, colour: 'DARK GREEN', acked_count: 3012, acked_kg: 191.7, pending_less: 0 },
    { item_ref: 4257, colour: 'WHITE', acked_count: 1830, acked_kg: 124, pending_less: 0 }
];

describe('isBoxBag', () => {
    it('knows a box bag by its model, in any case or spacing', () => {
        expect(isBoxBag(box({ model: ' box bag ' }))).toBe(true);
        expect(isBoxBag(box({ model: 'DCUT' }))).toBe(false);
        expect(isBoxBag(null)).toBe(false);
    });
});

describe('boxBagLines — what a job takes from the godown', () => {
    it('takes the bags the printing list shows: the order plus 10% extra', () => {
        const { lines } = boxBagLines([box()]);
        expect(lines).toEqual([{ colour: 'DARK GREEN', bags: 1100, subOrderIds: [1] }]);
    });

    it('adds the orders of one colour into one line, and keeps colours apart', () => {
        const { lines } = boxBagLines([box({ id: 1 }), box({ id: 2, qty: 500 }), box({ id: 3, bagColour: '["WHITE"]', qty: 600 })]);
        expect(lines).toEqual([
            { colour: 'DARK GREEN', bags: 1650, subOrderIds: [1, 2] },
            { colour: 'WHITE', bags: 660, subOrderIds: [3] }
        ]);
    });

    it('ignores orders that are not box bags', () => {
        expect(boxBagLines([box({ model: 'DCUT' })]).lines).toEqual([]);
    });

    it('sends back a row with two colours or none -- the stock is one item per colour', () => {
        const { lines, problems } = boxBagLines([box({ id: 7, bagColour: '["DARK GREEN","BLACK"]' }), box({ id: 8, bagColour: null })]);
        expect(lines).toEqual([]);
        expect(problems).toEqual([
            { subOrderId: 7, reason: 'More than one bag colour on one row' },
            { subOrderId: 8, reason: 'No bag colour' }
        ]);
    });

    it('sends back a box bag weighed in kg: bags cannot be counted from it', () => {
        const { lines, problems } = boxBagLines([box({ id: 9, qtyType: 'WEIGHT (KG)', qty: 60 })]);
        expect(lines).toEqual([]);
        expect(problems).toEqual([{ subOrderId: 9, reason: 'Quantity is not in pieces' }]);
    });
});

describe('stockByColour — free bags, acknowledged stock only', () => {
    it('takes off collections still waiting for the incharge', () => {
        const s = stockByColour([{ ...STOCK_ROWS[0], pending_less: 1100 }]);
        expect(s.get('DARK GREEN').free).toBe(1912);
        expect(s.get('DARK GREEN').acked).toBe(3012);
    });

    it('learns the weight per bag from the item itself', () => {
        expect(stockByColour(STOCK_ROWS).get('WHITE').kgPerBag).toBeCloseTo(124 / 1830, 9);
    });

    it('uses the item with more free bags when a colour has two', () => {
        const s = stockByColour([
            { item_ref: 1, colour: 'BLACK', acked_count: 100, acked_kg: 6, pending_less: 0 },
            { item_ref: 2, colour: 'black', acked_count: 900, acked_kg: 57, pending_less: 0 }
        ]);
        expect(s.get('BLACK').itemRef).toBe(2);
    });

    it('has no weight per bag when nothing is acknowledged', () => {
        expect(stockByColour([{ item_ref: 3, colour: 'SKY BLUE', acked_count: 0, acked_kg: 0 }]).get('SKY BLUE').kgPerBag).toBeNull();
    });

    it('reads acknowledged rows only, and pending LESS separately', () => {
        expect(BOX_BAG_STOCK_SQL).toMatch(/Incharge_Ack, 0\) = 1 THEN t\.Count_Change_Bundle_/);
        expect(BOX_BAG_STOCK_SQL).toMatch(/Incharge_Ack, 0\) = 0 AND t\.Transaction_Type = 'LESS'/);
        expect(BOX_BAG_STOCK_SQL).toMatch(/t\.Location = 'BAGS GODOWN'/);
    });
});

describe('collectionPlan — can each colour be booked', () => {
    const stock = stockByColour(STOCK_ROWS);

    it('books bags and kg at the item\'s weight per bag, to 10 g', () => {
        const [line] = collectionPlan([{ colour: 'DARK GREEN', bags: 1100, subOrderIds: [1] }], stock);
        expect(line.ok).toBe(true);
        expect(line.kg).toBe(Math.round(1100 * (191.7 / 3012) * 100) / 100);
        expect(line.item.itemRef).toBe(4252);
    });

    it('refuses more bags than are free', () => {
        const [line] = collectionPlan([{ colour: 'WHITE', bags: 2000, subOrderIds: [3] }], stock);
        expect(line.ok).toBe(false);
        expect(line.reason).toBe('Only 1,830 WHITE bags free');
    });

    it('counts a collection still waiting for the incharge as gone', () => {
        // Two screen-print jobs collecting DARK GREEN on one day: the first one's
        // LESS is not acknowledged yet, so acknowledged stock still shows 3,012.
        const s = stockByColour([{ ...STOCK_ROWS[0], pending_less: 2000 }]);
        const [line] = collectionPlan([{ colour: 'DARK GREEN', bags: 1100, subOrderIds: [2] }], s);
        expect(line.ok).toBe(false);
        expect(line.reason).toBe('Only 1,012 DARK GREEN bags free');
    });

    it('allows exactly the free bags', () => {
        expect(collectionPlan([{ colour: 'WHITE', bags: 1830, subOrderIds: [3] }], stock)[0].ok).toBe(true);
    });

    it('refuses a colour the godown does not hold', () => {
        const [line] = collectionPlan([{ colour: 'GOLDEN', bags: 100, subOrderIds: [4] }], stock);
        expect(line.ok).toBe(false);
        expect(line.reason).toBe('No GOLDEN box bags in BAGS GODOWN');
    });

    it('refuses when the item has no weight per bag to fill the kg', () => {
        const s = stockByColour([{ item_ref: 3, colour: 'SKY BLUE', acked_count: 0, acked_kg: 0, pending_less: -500 }]);
        const [line] = collectionPlan([{ colour: 'SKY BLUE', bags: 100, subOrderIds: [5] }], s);
        expect(line.ok).toBe(false);
        expect(line.reason).toMatch(/Weigh the bags/);
    });
});

describe('collectionRecords — the LESS entries the incharge acknowledges', () => {
    const plan = collectionPlan(
        [{ colour: 'DARK GREEN', bags: 1100, subOrderIds: [1, 2] }, { colour: 'WHITE', bags: 5000, subOrderIds: [3] }],
        stockByColour(STOCK_ROWS)
    );

    it('books only the lines that can be booked', () => {
        expect(collectionRecords(plan, 31)).toHaveLength(1);
    });

    it('is a LESS from BAGS GODOWN on the printing job, in bags and kg, never acknowledged', () => {
        const [r] = collectionRecords(plan, 31);
        expect(r).toMatchObject({ Item_ID: 4252, Transaction_Type: 'LESS', Count_Bundles_: 1100, Location: 'BAGS GODOWN', Printing_Job: 31 });
        expect(r.Weight_Kg_).toBeGreaterThan(0);
        expect('Incharge_Ack' in r).toBe(false);
        expect(r.Note).toBe('Box bags collected for printing job 31 (sub-orders 1, 2)');
    });
});

describe('collectionsQuery / collectionState', () => {
    it('asks nothing for no jobs', () => {
        expect(collectionsQuery([])).toBeNull();
    });

    it('reads box-bag LESS entries of the jobs', () => {
        const q = collectionsQuery([31, 31, 32]);
        expect(q.args).toEqual([31, 32]);
        expect(q.sql).toMatch(/Transaction_Type = 'LESS'/);
        expect(q.sql).toMatch(/c\.Type = 'PRESSING BOX BAG'/);
    });

    it('is TO COLLECT with nothing booked', () => {
        expect(collectionState([]).stage).toBe('TO COLLECT');
    });

    it('waits for the incharge while any entry is unacknowledged', () => {
        expect(collectionState([{ id: 1, acked: 1 }, { id: 2, acked: 0 }]).stage).toBe('WAITING FOR ACK');
    });

    it('says stock reduced once every entry is acknowledged', () => {
        expect(collectionState([{ id: 1, acked: 1 }]).stage).toBe('STOCK REDUCED');
    });
});
