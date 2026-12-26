// Dark-colour box bags: ready bags taken from the godown and printed on the
// screen-print press.
//
// A box bag is never cut from a roll. The office enters it as Model = BOX BAG
// (Grist, 24 Dec 2026) and it goes straight to the printing list. When the bags
// are collected near the printing list, the stock is reduced through
// acknowledgement (user, 24 Dec 2026): the app books a LESS from BAGS GODOWN
// against the printing job and leaves it unacknowledged, and the godown incharge
// acknowledges it in the queue. Stock only counts acknowledged entries, so the
// godown balance drops when the incharge signs, not when the button is pressed,
// and the person who collected cannot sign their own entry (two-person rule).
//
// The stock is the PRESSING BOX BAG type, one item per colour, booked in bags
// AND kg on every entry (pressing-box-bag-stock, 10 Dec 2026).

import { parseChoiceList } from '../../grist/gristValues.js';
import { bagsFor } from './printingSheet.js';

export const BOX_BAG_MODEL = 'BOX BAG';
export const BOX_BAG_TYPE = 'PRESSING BOX BAG';
export const BOX_BAG_GODOWN = 'BAGS GODOWN';

const norm = (v) => String(v ?? '').trim().toUpperCase();
const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);

export const isBoxBag = (so) => norm(so?.model) === BOX_BAG_MODEL;

// What one printing job needs from the godown, one line per bag colour, in the
// bags its printing list shows (the order and 10% extra, as every list).
// A sub-order must name exactly one colour: the stock is one item per colour,
// so "DARK GREEN, BLACK" on one row cannot be booked and is sent back.
export const boxBagLines = (subOrders) => {
    const byColour = new Map();
    const problems = [];
    for (const so of subOrders || []) {
        if (!isBoxBag(so)) continue;
        const colours = [...new Set(parseChoiceList(so.bagColour).map(norm).filter(Boolean))];
        if (colours.length !== 1) {
            problems.push({ subOrderId: so.id, reason: colours.length ? 'More than one bag colour on one row' : 'No bag colour' });
            continue;
        }
        const bags = bagsFor(so);
        if (!bags || bags.approx || !(bags.count > 0)) {
            problems.push({ subOrderId: so.id, reason: 'Quantity is not in pieces' });
            continue;
        }
        const line = byColour.get(colours[0]) || { colour: colours[0], bags: 0, subOrderIds: [] };
        line.bags += bags.count;
        line.subOrderIds.push(so.id);
        byColour.set(colours[0], line);
    }
    return { lines: [...byColour.values()].sort((a, b) => a.colour.localeCompare(b.colour)), problems };
};

// The godown balance of every box-bag item, from acknowledged entries only, less
// collections still waiting for the incharge -- so two jobs collecting the same
// colour on one day cannot both take the last bags.
export const BOX_BAG_STOCK_SQL = `
    SELECT t.Item_ID AS item_ref, c.Colour AS colour,
           SUM(CASE WHEN COALESCE(t.Incharge_Ack, 0) = 1 THEN t.Count_Change_Bundle_ ELSE 0 END) AS acked_count,
           SUM(CASE WHEN COALESCE(t.Incharge_Ack, 0) = 1 THEN t.Weight_Change_Kg_ ELSE 0 END) AS acked_kg,
           SUM(CASE WHEN COALESCE(t.Incharge_Ack, 0) = 0 AND t.Transaction_Type = 'LESS' THEN t.Count_Bundles_ ELSE 0 END) AS pending_less
    FROM Inventory_Transactions t
    JOIN Inventory_Item_Codes c ON c.id = t.Item_Code
    WHERE c.Type = '${BOX_BAG_TYPE}' AND t.Location = '${BOX_BAG_GODOWN}'
    GROUP BY t.Item_ID, c.Colour`;

// One item per colour. If the godown ever holds two items of a colour, the one
// with more bags free is used.
export const stockByColour = (rows) => {
    const out = new Map();
    for (const r of rows || []) {
        const colour = norm(r.colour);
        const acked = num(r.acked_count);
        const free = acked - num(r.pending_less);
        const item = {
            itemRef: num(r.item_ref), colour, acked, free,
            kgPerBag: acked > 0 && num(r.acked_kg) > 0 ? num(r.acked_kg) / acked : null
        };
        const best = out.get(colour);
        if (!best || item.free > best.free) out.set(colour, item);
    }
    return out;
};

// Each line matched to its stock item, with the kg the entry carries: the bags
// at the item's own weight per bag, to 10 g as the godown scale reads. A line
// that cannot be booked says why, and nothing is booked for it.
export const collectionPlan = (lines, stock) => (lines || []).map((line) => {
    const item = stock.get(line.colour);
    if (!item) return { ...line, ok: false, reason: `No ${line.colour} box bags in ${BOX_BAG_GODOWN}` };
    const kg = item.kgPerBag == null ? null : Math.round(line.bags * item.kgPerBag * 100) / 100;
    if (line.bags > item.free) {
        return { ...line, item, kg, ok: false, reason: `Only ${Math.max(0, item.free).toLocaleString('en-IN')} ${line.colour} bags free` };
    }
    if (kg == null) return { ...line, item, kg, ok: false, reason: 'Weigh the bags: no weight per bag on this item' };
    return { ...line, item, kg, ok: true };
});

// The LESS entries for the lines that can be booked. Incharge_Ack is left unset
// on purpose; Created_by and Transaction_Time are filled by Grist.
export const collectionRecords = (plan, jobId) => (plan || [])
    .filter((l) => l.ok)
    .map((l) => ({
        Item_ID: l.item.itemRef,
        Transaction_Type: 'LESS',
        Count_Bundles_: l.bags,
        Weight_Kg_: l.kg,
        Location: BOX_BAG_GODOWN,
        Printing_Job: num(jobId),
        Note: `Box bags collected for printing job ${num(jobId)} (sub-orders ${l.subOrderIds.join(', ')})`
    }));

// The box-bag collections already booked on a set of jobs.
export const collectionsQuery = (jobIds) => {
    const ids = [...new Set((jobIds || []).map(num).filter(Boolean))];
    if (!ids.length) return null;
    return {
        sql: `SELECT t.id, t.Printing_Job AS job_id, t.Item_ID AS item_ref, c.Colour AS colour,
                     t.Count_Bundles_ AS bags, t.Weight_Kg_ AS kg, COALESCE(t.Incharge_Ack, 0) AS acked
              FROM Inventory_Transactions t
              JOIN Inventory_Item_Codes c ON c.id = t.Item_Code
              WHERE c.Type = '${BOX_BAG_TYPE}' AND t.Transaction_Type = 'LESS'
                AND t.Printing_Job IN (${ids.map(() => '?').join(',')})
              ORDER BY t.id`,
        args: ids
    };
};

// Where a job stands: nothing booked, booked and waiting for the incharge, or
// acknowledged (stock reduced). A job is collected once, so any booking means
// the button is not offered again.
export const collectionState = (entries) => {
    const list = entries || [];
    if (!list.length) return { stage: 'TO COLLECT', waiting: [], acked: [] };
    const waiting = list.filter((e) => !num(e.acked));
    const acked = list.filter((e) => num(e.acked));
    return { stage: waiting.length ? 'WAITING FOR ACK' : 'STOCK REDUCED', waiting, acked };
};
