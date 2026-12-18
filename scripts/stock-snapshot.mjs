// The morning stock snapshot (user, 15 Dec 2026: "daily morning 05:30 save a
// snapshot of the stock").
//
// Reads the godowns exactly as the Inventory page's "By Item Code" tab does and
// adds one row to Stock_Snapshots: the page's totals (kg, bags, sheets, bundles),
// kg by godown, and a CSV of every line with stock on it, attached to the row. One
// row a day, so the table stays small; the detail lives in the file.
//
// Runs on Railway as stock-snapshot-cron at 00:00 UTC (05:30 IST), bundled into
// STOCK_SNAPSHOT_GZ_B64 like plate-sync-cron. A second run on the same day does
// nothing unless --force.
//
// Each row also carries yesterday's rolls in the register's format (BF, used,
// return, new stock, closing, and how much was still waiting for the incharge),
// so the godown's manual book can be tallied against it line by line.
// --backfill fills those columns on rows saved before they existed.
//
//   GRIST_API_KEY=xxxx node scripts/stock-snapshot.mjs [--dry-run] [--force] [--backfill]
import {
    SUMMARY_BY_CODE_TABLE, sqlByCode, snapshotTotals, snapshotCsv,
    ROLLS_DAY_SQL, rollsDayArgs, rollsDayFields
} from '../src/domain/inventory/stockSnapshot.js';

const BASE = (process.env.GRIST_URL || 'https://grist.srirajabags.in').replace(/\/$/, '');
const KEY = process.env.GRIST_API_KEY;
const DOC = process.env.DOC_ID || '8vRFY3UUf4spJroktByH4u';
const TABLE = 'Stock_Snapshots';
const args = new Set(process.argv.slice(2));
const DRY = args.has('--dry-run');
const FORCE = args.has('--force');
const BACKFILL = args.has('--backfill');
const DAY = 86400;
// Grist Dates are that calendar day at 00:00 UTC; India's day starts 5h30 earlier.
const IST_OFFSET = 5.5 * 3600;

if (!KEY) { console.error('Set GRIST_API_KEY and try again.'); process.exit(1); }

const api = async (path, init = {}) => {
    const res = await fetch(`${BASE}/api/docs/${DOC}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${KEY}`, ...(init.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...(init.headers || {}) }
    });
    if (!res.ok) throw new Error(`${init.method || 'GET'} ${path}: ${res.status} ${await res.text().catch(() => '')}`);
    return res.json();
};
const sql = async (query, sqlArgs = []) =>
    ((await api('/sql', { method: 'POST', body: JSON.stringify({ sql: query, args: sqlArgs }) })).records || []).map((r) => r.fields);

// Today in India, as Grist stores a Date: that calendar day at 00:00 UTC.
const istDay = () => {
    const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
    const day = ist.toISOString().slice(0, 10);
    return { day, epoch: Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) / 1000 };
};

// The day before a snapshot date, in the register's terms, judged as at `asOf`.
const rollsDay = async (snapshotEpoch, asOf) => {
    const dayEpoch = snapshotEpoch - DAY;          // yesterday, as a Grist Date
    const start = dayEpoch - IST_OFFSET;           // yesterday 00:00 IST
    const [row] = await sql(ROLLS_DAY_SQL, rollsDayArgs(start, start + DAY, asOf));
    return rollsDayFields(row, dayEpoch);
};

const backfill = async () => {
    const rows = await sql(`SELECT id, Snapshot_Date AS d, Taken_At AS at FROM ${TABLE} ORDER BY Snapshot_Date`);
    const records = [];
    for (const r of rows) records.push({ id: r.id, fields: await rollsDay(num(r.d), num(r.at)) });
    records.forEach((r) => console.log(`row ${r.id}:`, JSON.stringify(r.fields)));
    if (DRY || records.length === 0) return;
    await api(`/tables/${TABLE}/records`, { method: 'PATCH', body: JSON.stringify({ records }) });
    console.log(`Filled the rolls columns on ${records.length} row(s).`);
};

const main = async () => {
    if (BACKFILL) return backfill();
    const { day, epoch } = istDay();
    if (!FORCE && !DRY) {
        const [done] = await sql(`SELECT id FROM ${TABLE} WHERE Snapshot_Date = ? LIMIT 1`, [epoch]);
        if (done) { console.log(`Snapshot for ${day} already saved (row ${done.id}); nothing to do.`); return; }
    }
    const rows = await sql(sqlByCode(SUMMARY_BY_CODE_TABLE));
    const t = snapshotTotals(rows);
    const round = (v, p = 2) => Math.round(num(v) * 10 ** p) / 10 ** p;
    const fields = {
        Snapshot_Date: epoch,
        Taken_At: Date.now() / 1000,
        Total_Kg: round(t.kg),
        Bags: Math.round(num(t.bags)),
        Sheets: Math.round(num(t.sheets)),
        Bundles: Math.round(num(t.bundles)),
        Rolls_Godown_Kg: round(t.byLocation['ROLLS GODOWN']),
        Bags_Godown_Kg: round(t.byLocation['BAGS GODOWN']),
        Lines: t.lines
    };
    Object.assign(fields, await rollsDay(epoch, fields.Taken_At));
    console.log(`Stock on ${day}:`, JSON.stringify(fields));
    if (DRY) return;
    const csv = snapshotCsv(rows);
    const form = new FormData();
    form.append('upload', new Blob([csv], { type: 'text/csv' }), `stock-${day}.csv`);
    const [attId] = await api('/attachments', { method: 'POST', body: form });
    const added = await api(`/tables/${TABLE}/records`, {
        method: 'POST',
        body: JSON.stringify({ records: [{ fields: { ...fields, Stock_File: ['L', attId] } }] })
    });
    console.log(`Saved snapshot row ${added.records?.[0]?.id} with stock-${day}.csv (${t.lines} lines).`);
};

const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);

main().catch((err) => { console.error(err.message || err); process.exit(1); });
