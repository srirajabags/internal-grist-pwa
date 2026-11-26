#!/usr/bin/env node
// Brings the plate register up to date with the orders (25 Nov 2026). Safe to
// run again at any time: it only adds what is missing and never undoes a
// change made on the floor. The rules are domain/printing/plateSync.js.
//
//   GRIST_API_KEY=xxxx node scripts/sync-printing-plates.mjs [--dry-run] [--since 2026-11-06] [--out plan.json]
//
//   --since  only orders updated to the factory on or after that day
//   --out    write the plan (every design added or changed, and why) as JSON
//
// For each new design it adds the register row, its ADDED movement and one
// Plate_Sides row per plate (TO BE VERIFIED). The nightly picture job finds
// the new designs' pictures. Then it keeps every design's plate count in step
// with its orders -- the office corrects counts in the TIFF checking dashboard
// (26 Nov 2026, PL-04868) -- adding or removing unchecked plates
// (plateCountPlan). Needs a key that can write the printing tables.

import { writeFileSync } from 'node:fs';
import { syncPlan, plateCountPlan } from '../src/domain/printing/plateSync.js';
import { sideRecords } from '../src/domain/printing/plateSets.js';
import { STATUS } from '../src/domain/printing/printingPlates.js';

const DOC_ID = '8vRFY3UUf4spJroktByH4u';
const BASE = (process.env.GRIST_URL || 'https://grist.srirajabags.in').replace(/\/$/, '');
const KEY = process.env.GRIST_API_KEY;
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const DRY_RUN = process.argv.includes('--dry-run');
const SINCE = arg('--since');
const OUT = arg('--out');
const CHUNK = 200;
if (!KEY) { console.error('Set GRIST_API_KEY and try again.'); process.exit(1); }
if (SINCE && !/^\d{4}-\d{2}-\d{2}$/.test(SINCE)) { console.error('--since takes YYYY-MM-DD'); process.exit(1); }

const api = async (path, method = 'GET', body) => {
    for (let attempt = 1; ; attempt++) {
        try {
            const res = await fetch(`${BASE}/api/docs/${DOC_ID}${path}`, {
                method, headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
                body: body ? JSON.stringify(body) : undefined
            });
            const text = await res.text();
            if (!res.ok) throw new Error(`${res.status} ${method} ${path}: ${text.slice(0, 500)}`);
            return text ? JSON.parse(text) : null;
        } catch (err) {
            if (attempt >= 3 || !/fetch failed/.test(err.message)) throw err;
        }
    }
};
const sql = async (q) => ((await api('/sql', 'POST', { sql: q })).records || []).map((r) => r.fields);
const list = (v) => { try { return (JSON.parse(v || '[]') || []).map(Number).filter(Boolean); } catch { return []; } };
const say = (m) => console.log(`${DRY_RUN ? '[dry run] ' : ''}${m}`);
const ist = (sec) => (sec ? new Date((Number(sec) + 19800) * 1000).toISOString().slice(0, 10) : '');
const today = ist(Date.now() / 1000);

// ---- read ------------------------------------------------------------------------

const designs = (await sql(`SELECT id, Customer AS customer, Plate_Type AS kind, Bag_Width AS bagW,
        Bag_Height AS bagH, Source_Sub_Order AS sourceSubOrder, Orders AS orders, Last_Used_On AS lastUsedOn
    FROM Printing_Plates`)).map((d) => ({ ...d, orders: list(d.orders) }));

const sinceSec = SINCE ? Date.parse(`${SINCE}T00:00:00+05:30`) / 1000 : 0;
const orders = (await sql(`
    SELECT so.id, so.Customer AS customer, so.Plate AS plate, so.Print AS print,
           so.Material AS material, so.Model AS model, so.Bag_Width AS bagW, so.Bag_Height AS bagH,
           so.Plate_Count AS plateCount, so.Order_Form_Date AS orderDate,
           so.Printing_Colour AS printingColour, so.Design_Version AS designVersion,
           so.Old_Plate_Available AS oldPlateAvailable, so.Status AS status, so.Cancelled AS cancelled,
           so.Reused_Plates AS reusedPlates, so.Factory_Updated_Date AS factoryDate,
           c.Shop_Name AS shop, c.City AS city
    FROM Sub_Orders so
    JOIN Customers c ON c.id = so.Customer
    WHERE so.Plate IN ('PLATE', 'STEREO')`))
    .map((o) => ({ ...o, cancelled: Boolean(o.cancelled), reusedPlates: ['L', ...list(o.reusedPlates)] }))
    // Before --since, an order is left out of the plan but still counts as
    // known if a design names it.
    .filter((o) => !sinceSec || Number(o.factoryDate) >= sinceSec);

const { adds, updates, pending } = syncPlan({ designs, orders, notes: `Added by plate sync ${today}` });

// ---- report ----------------------------------------------------------------------

const byId = new Map(orders.map((o) => [o.id, o]));
const shopOf = (subOrderId) => byId.get(subOrderId)?.shop || '';
const tally = (rows, f) => rows.reduce((m, r) => { const k = f(r); m[k] = (m[k] || 0) + 1; return m; }, {});
say(`${designs.length} designs in the register; ${pending.length} orders missing from it${SINCE ? ` (factory from ${SINCE})` : ''}`);
say(`  by factory date: ${JSON.stringify(tally(pending, (o) => ist(o.factoryDate)))}`);
say(`  by design version: ${JSON.stringify(tally(pending, (o) => o.designVersion || '(blank)'))}`);
say(`${adds.length} designs to add: ${JSON.stringify(tally(adds, (r) => r.Plate_Type))}, ` +
    `${adds.filter((r) => r.Slot).length} with a slot, ${adds.filter((r) => !r.Made_On).length} made before the records`);
say(`${updates.length} designs to update: ${JSON.stringify(tally(updates, (u) => u.why.replace(/ \d[\d, ]*/g, ' …').replace(/;.*/, '')))}`);
const remade = updates.filter((u) => /made again/.test(u.why));
if (remade.length) say(`  ${remade.length} plates made again (old plate not found): ${remade.map((u) => `PL-${String(u.id).padStart(5, '0')}`).join(', ')}`);

if (OUT) {
    writeFileSync(OUT, JSON.stringify({
        at: new Date().toISOString(), since: SINCE, dryRun: DRY_RUN,
        adds: adds.map((r) => ({ shop: shopOf(r.Source_Sub_Order), ...r })),
        updates: updates.map((u) => ({ plate: `PL-${String(u.id).padStart(5, '0')}`, shop: shopOf(u.fields.Orders.at(-1)), ...u }))
    }, null, 2));
    say(`Plan written to ${OUT}`);
}
// ---- plate counts -----------------------------------------------------------------

const countPhase = async () => {
    const ds = (await sql(`SELECT id, Plate_Count AS plateCount, Source_Sub_Order AS sourceSubOrder, Orders AS orders
        FROM Printing_Plates WHERE Source_Sub_Order > 0`)).map((d) => ({ ...d, orders: list(d.orders) }));
    const sides = (await sql(`SELECT id, Design AS design, Side_No AS sideNo, Status AS status, Picture AS picture,
        Replaces AS replaces FROM Plate_Sides`)).map((x) => ({ ...x, picture: list(x.picture) }));
    const counted = await sql(`SELECT id, Plate_Count AS plateCount, Order_Form_Date AS orderDate FROM Sub_Orders
        WHERE Plate IN ('PLATE', 'STEREO')`);
    const plan = plateCountPlan({ designs: ds, sides, orders: counted });
    const pl = (id) => `PL-${String(id).padStart(5, '0')}`;
    say(`Plate counts: ${plan.counts.length} designs to change, ${plan.addSides.length} plates to add, ${plan.removeSides.length} unchecked extra plates to remove`);
    if (plan.leftAlone.length) say(`  left for a person: ${plan.leftAlone.map((x) => `${pl(x.id)} (${x.have} -> ${x.want})`).join(', ')}`);
    if (DRY_RUN) return;
    const now = Math.floor(Date.now() / 1000);
    if (plan.counts.length) {
        await api('/apply', 'POST', [['BulkUpdateRecord', 'Printing_Plates', plan.counts.map((c) => c.id), { Plate_Count: plan.counts.map((c) => c.Plate_Count) }]]);
    }
    if (plan.removeSides.length) await api('/apply', 'POST', [['BulkRemoveRecord', 'Plate_Sides', plan.removeSides]]);
    if (plan.renumber.length) {
        await api('/apply', 'POST', [['BulkUpdateRecord', 'Plate_Sides', plan.renumber.map((r) => r.id), { Plate_No: plan.renumber.map((r) => r.Plate_No) }]]);
    }
    if (plan.addSides.length) {
        const res = await api('/apply', 'POST', [['BulkAddRecord', 'Plate_Sides', plan.addSides.map(() => null), {
            Design: plan.addSides.map((x) => x.Design), Side_No: plan.addSides.map((x) => x.Side_No), Status: plan.addSides.map((x) => x.Status)
        }]]);
        const ids = res.retValues[0];
        const rackOf = new Map((await sql('SELECT id, Rack AS rack, Slot AS slot FROM Printing_Plates')).map((r) => [r.id, r]));
        await api('/apply', 'POST', [['BulkAddRecord', 'Printing_Plate_Movements', ids.map(() => null), {
            Plate: plan.addSides.map((x) => x.Design), Side: ids,
            Action: ids.map(() => 'ADDED'), Status_After: ids.map(() => STATUS.UNVERIFIED),
            Rack: plan.addSides.map((x) => rackOf.get(x.Design)?.rack || ''), Slot: plan.addSides.map((x) => rackOf.get(x.Design)?.slot || null),
            At: ids.map(() => now),
            Notes: plan.addSides.map((x) => `Plate ${x.Side_No} added by plate sync ${today} to match the plate count on its order`)
        }]]);
    }
    say('  plate counts updated');
};

if (DRY_RUN) { await countPhase(); process.exit(0); }

// ---- write -----------------------------------------------------------------------

let added = 0;
const madeBeforeRecords = [];
for (let i = 0; i < adds.length; i += CHUNK) {
    const chunk = adds.slice(i, i + CHUNK);
    const keys = Object.keys(chunk[0]);
    const cols = Object.fromEntries(keys.map((k) => [k, chunk.map((r) => r[k])]));
    const res = await api('/apply', 'POST', [['BulkAddRecord', 'Printing_Plates', chunk.map(() => null), cols]]);
    const ids = res.retValues[0];
    ids.forEach((id, j) => { if (!chunk[j].Made_On) madeBeforeRecords.push(id); });
    const sides = ids.flatMap((id, j) => sideRecords(id, chunk[j].Plate_Count, { Status: STATUS.UNVERIFIED }));
    await api('/apply', 'POST', [
        ['BulkAddRecord', 'Printing_Plate_Movements', ids.map(() => null), {
            Plate: ids,
            Action: ids.map(() => 'ADDED'),
            Status_After: ids.map(() => STATUS.UNVERIFIED),
            Rack: chunk.map((r) => r.Rack),
            Slot: chunk.map((r) => r.Slot),
            Notes: ids.map(() => `Added by plate sync ${today}`)
        }],
        ['BulkAddRecord', 'Plate_Sides', sides.map(() => null), {
            Design: sides.map((s) => s.Design),
            Side_No: sides.map((s) => s.Side_No),
            Status: sides.map((s) => s.Status)
        }]
    ]);
    added += ids.length;
    say(`  designs added: ${added}/${adds.length}`);
}
for (let i = 0; i < updates.length; i += CHUNK) {
    await api('/apply', 'POST', updates.slice(i, i + CHUNK).map((u) => ['UpdateRecord', 'Printing_Plates', u.id, u.fields]));
    say(`  designs updated: ${Math.min(i + CHUNK, updates.length)}/${updates.length}`);
}

// Made_On is a trigger on Source_Sub_Order, and the trigger wins over a blank
// sent in the same action (seen 25 Nov 2026: 19 old designs got their repeat
// order's date, so a plate from before Oct 2025 read as fresh). A design made
// before the records is blanked in an action of its own.
const blanks = [
    ...madeBeforeRecords,
    ...updates.filter((u) => 'Made_On' in u.fields && u.fields.Made_On === null).map((u) => u.id)
];
if (blanks.length) {
    await api('/apply', 'POST', [['BulkUpdateRecord', 'Printing_Plates', blanks, { Made_On: blanks.map(() => null) }]]);
    say(`  made before the records (Made_On blank): ${blanks.length}`);
}
await countPhase();
say('Done.');
