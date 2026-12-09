import { describe, it, expect } from 'vitest';
import { waitingOrders, rollsToBringIn, rollFor } from './waitingForRoll';

const DAY = 86400;
const NOW = Date.UTC(2026, 11, 9, 6);
const dcut = (over) => ({
    id: 13921, Model: 'DCUT', Material: 'NON-WOVEN', Print: 'SINGLE COLOUR', Roll_Material: 'NW REGULAR',
    Bag_Colour: '["IVORY"]', Bag_GSM: '80', Bag_Width: '12', Bag_Height: '18',
    Quantity: 10, Quantity_Type: 'WEIGHT (KG)', shop: 'Kavarthapu Handloom Sarees', orderId: 'SRB-8277',
    waitingSince: NOW / 1000 - 5 * DAY, jobTypes: null, ...over
});

describe('waitingOrders — what a left-out order is waiting for', () => {
    it('names the roll the planner groups a D-cut order on', () => {
        const [o] = waitingOrders([dcut()], NOW);
        expect(o.needs).toHaveLength(1);
        expect(o.needs[0].batchType).toBe('ROLLS TO DCUT');
        expect(o.needs[0].roll.label).toMatch(/^Ivory · NW Regular · 80 GSM · \d+″ roll$/);
        expect(o.needs[0].kg).toBeCloseTo(11, 6);
        expect(o.days).toBe(5);
    });

    it('drops a flagged order that has since got every job it needs', () => {
        expect(waitingOrders([dcut({ jobTypes: 'ROLLS TO DCUT' })], NOW)).toEqual([]);
    });

    it('lists only the machines a stitching bag has no job on yet', () => {
        const stitch = dcut({
            id: 2, Model: 'STITCHING', Quantity: 1000, Quantity_Type: 'PIECES', Bag_Width: '16', Bag_Height: '18',
            Sheet_Size: '16x19', Sidepatty_Width: '6', Sidepatty_Colour: 'RED', Sidepatty_GSM: '75', Handle_Colour: 'BLACK',
            jobTypes: 'ROLLS TO SHEETS|ROLLS TO SIDEPATTY'
        });
        const [o] = waitingOrders([stitch], NOW);
        expect(o.needs.map((n) => n.batchType)).toEqual(['ROLLS TO HANDLES']);
        // Handles come off a 2" roll of either weight, 90 first.
        expect(o.needs[0].roll.label).toBe('Black · NW Regular · 90 or 110 GSM · 2″ roll');
    });

    it('puts the longest wait first', () => {
        const rows = [dcut({ id: 1, waitingSince: NOW / 1000 - DAY }), dcut({ id: 2, waitingSince: NOW / 1000 - 9 * DAY })];
        expect(waitingOrders(rows, NOW).map((o) => o.id)).toEqual([2, 1]);
    });
});

describe('rollsToBringIn — the shopping list', () => {
    it('adds up the orders and kilos each roll is holding up', () => {
        const orders = waitingOrders([dcut({ id: 1 }), dcut({ id: 2, Quantity: 20 }), dcut({ id: 3, Bag_Colour: '["WHITE"]' })], NOW);
        const [first, second] = rollsToBringIn(orders);
        expect(first.label).toMatch(/^Ivory/);
        expect(first.orders).toBe(2);
        expect(first.kg).toBeCloseTo(33, 6);
        expect(second.label).toMatch(/^White/);
        expect(second.orders).toBe(1);
    });

    it('keeps two widths of the same colour apart', () => {
        // A 12x18 D-cut comes off a 42" roll, a 10x14 off a 32" one.
        expect(rollFor('ROLLS TO DCUT', dcut()).label).toBe('Ivory · NW Regular · 80 GSM · 42″ roll');
        expect(rollFor('ROLLS TO DCUT', dcut({ Bag_Width: '10', Bag_Height: '14' })).label).toBe('Ivory · NW Regular · 80 GSM · 32″ roll');
        const rolls = rollsToBringIn(waitingOrders([dcut({ id: 1 }), dcut({ id: 2, Bag_Width: '10', Bag_Height: '14' })], NOW));
        expect(rolls).toHaveLength(2);
    });
});
