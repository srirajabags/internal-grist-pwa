// Orders the batch planner left out for want of stock, and the roll each is
// waiting for (user, 9 Dec 2026).
//
// Batch creation already marks such an order: No_Stock_Identified is set when the
// order was postponed in every plan it appeared in, and cleared once a later batch
// takes it. Grist stamps No_Stock_Identified_At the first time the flag goes on, so
// it is the day the order started waiting. Until now nothing showed the flag after
// the batch review closed, and Kavarthapu Handloom Sarees' order waited eleven
// days without anyone seeing it.
//
// The roll is worked out the way the planner groups the order: the same attributes
// (groupAttrs) and the same roll width, for each machine the order still needs.
import {
    BATCH_TYPES, typeNeedsSubOrder, groupAttrs, groupRollWidth, forcedRollColour,
    effectiveQty, overageRate
} from './productionBatch';

const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);
const norm = (v) => String(v ?? '').trim().toUpperCase();

// Flagged orders still at the factory, with what the planner reads and the machines
// they already have a job on. A cancelled order is not waiting for anything.
export const waitingSql = () => `
    SELECT so.id AS id, so.Model AS Model, so.Material AS Material, so.Print AS Print,
           so.Roll_Material AS Roll_Material, so.Bag_Colour AS Bag_Colour, so.Bag_GSM AS Bag_GSM,
           so.Bag_Width AS Bag_Width, so.Bag_Height AS Bag_Height,
           so.Sidepatty_Colour AS Sidepatty_Colour, so.Sidepatty_GSM AS Sidepatty_GSM,
           so.Sidepatty_Width AS Sidepatty_Width, so.Handle_Colour AS Handle_Colour,
           so.Sheet_Size AS Sheet_Size, so.Quantity AS Quantity, so.Quantity_Type AS Quantity_Type,
           so.Factory_Updated_Date AS Factory_Updated_Date,
           so.No_Stock_Identified_At AS waitingSince,
           o.Order_ID AS orderId, c.Shop_Name AS shop,
           (SELECT group_concat(b.Type, '|')
              FROM json_each(COALESCE(so.Factory_Production_Jobs, '[]')) e
              JOIN Factory_Production_Jobs j ON j.id = e.value
              JOIN Factory_Production_Job_Batches b ON b.id = j.Factory_Production_Job_Batch) AS jobTypes
    FROM Sub_Orders so
    LEFT JOIN Customers c ON c.id = so.Customer
    LEFT JOIN Orders o ON o.id = so."Order"
    WHERE so.No_Stock_Identified = 1
      AND so.Status = 'UPDATED TO FACTORY'
      AND COALESCE(so.Cancelled, 0) = 0`;

// What each machine turns the roll into, in the floor's words.
export const MAKES = {
    'ROLLS TO DCUT': 'bags',
    'ROLLS TO SHEETS': 'sheets',
    'ROLLS TO SIDEPATTY': 'side patty',
    'ROLLS TO BOTTOMPATTY SHEETS': 'bottom patty sheets',
    'ROLLS TO HANDLES': 'handles',
    'ROLLS TO PRESSING HANDLES': 'pressing handles'
};

const titleCase = (s) => String(s ?? '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

// The roll a machine needs for this order: material, colour, weight and width.
export const rollFor = (batchType, so) => {
    const a = groupAttrs(batchType, so);
    const colour = forcedRollColour(a) ?? a.colour ?? '';
    const gsms = a.rollGsmChoices?.length ? a.rollGsmChoices : [a.gsm].filter(Boolean);
    // A bottom-patty sheet group names its roll in `width`, outside the roll-width types.
    const width = groupRollWidth(batchType, a) || (batchType === 'ROLLS TO BOTTOMPATTY SHEETS' ? num(a.width) : 0);
    const parts = [
        colour ? titleCase(colour) : null,
        a.material ? titleCase(a.material).replace(/^Nw /, 'NW ') : null,
        gsms.length ? `${gsms.join(' or ')} GSM` : null,
        width ? `${width}″ roll` : 'roll'
    ].filter(Boolean);
    return {
        key: [norm(a.material), norm(colour), gsms.join('/'), width].join('|'),
        label: parts.join(' · ')
    };
};

const daysSince = (epochSeconds, nowMs) => {
    const at = num(epochSeconds);
    if (!at) return null;
    return Math.max(0, Math.floor((nowMs - at * 1000) / 86400000));
};

// One line per waiting order: the machines it has no job on yet, each with its
// roll and the kg it would ask of that roll (with the usual production extra).
export const waitingOrders = (rows, nowMs = Date.now()) => (rows || [])
    .map((so) => {
        const has = new Set(String(so.jobTypes || '').split('|').map(norm).filter(Boolean));
        const needs = BATCH_TYPES
            .filter((bt) => typeNeedsSubOrder(bt, so) && !has.has(bt))
            .map((bt) => {
                const kg = effectiveQty(bt, so, overageRate(bt));
                return { batchType: bt, makes: MAKES[bt] || bt, roll: rollFor(bt, so), kg: Number.isFinite(kg) ? kg : 0 };
            });
        return {
            id: so.id,
            shop: so.shop || `Order ${so.orderId || so.id}`,
            orderId: so.orderId || null,
            model: so.Model,
            bag: [titleCase(String(so.Bag_Colour || '').replace(/[[\]"]/g, '').split(',')[0]),
                so.Model ? titleCase(so.Model).replace('Dcut', 'D-cut') : null,
                so.Bag_Width && so.Bag_Height ? `${so.Bag_Width}×${so.Bag_Height}` : null].filter(Boolean).join(' '),
            qty: so.Quantity,
            qtyType: so.Quantity_Type,
            since: num(so.waitingSince) || null,
            days: daysSince(so.waitingSince, nowMs),
            needs
        };
    })
    // A flag left on an order that has since got every job it needs says nothing.
    .filter((o) => o.needs.length > 0)
    .sort((a, b) => (b.days ?? -1) - (a.days ?? -1) || a.id - b.id);

// The rolls to bring in, most-waited-for first: how many orders and kilos each holds up.
export const rollsToBringIn = (orders) => {
    const byRoll = new Map();
    for (const o of orders || []) {
        for (const n of o.needs) {
            const e = byRoll.get(n.roll.key) || { key: n.roll.key, label: n.roll.label, orders: new Set(), kg: 0, oldest: 0 };
            e.orders.add(o.id);
            e.kg += n.kg;
            e.oldest = Math.max(e.oldest, o.days ?? 0);
            byRoll.set(n.roll.key, e);
        }
    }
    return [...byRoll.values()]
        .map((e) => ({ ...e, orders: e.orders.size, kg: Math.round(e.kg * 10) / 10 }))
        .sort((a, b) => b.orders - a.orders || b.kg - a.kg || b.oldest - a.oldest);
};
