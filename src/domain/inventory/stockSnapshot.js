// What the godowns hold, worked out the one way the Inventory page and the daily
// stock snapshot both use (user, 15 Dec 2026: "daily morning 05:30 save a snapshot
// of the stock"). The page's "Total available" line and the snapshot's totals are
// the same sums over the same rows, so a saved morning can be read against the
// screen.
import { itemForm } from './itemForms';
import { SHEET_FORMS, PIECES_PER_BUNDLE, pieceKg, countToKg, primaryUnitFor, countUnitFor } from './txnDisplay';

const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);

// Grist summary tables that aggregate Inventory_Transactions. Item attributes
// (Type/Material/Colour/GSM/dimensions/readable code) live on Inventory_Item_Codes.
export const ACKED_GODOWN_FILTER = `
        s.Location IN ('ROLLS GODOWN', 'BAGS GODOWN')
        AND s.Incharge_Ack = 1
`;

export const SUMMARY_BY_CODE_TABLE = 'Inventory_Transactions_summary_Incharge_Ack_Item_Code_Location';

export const sqlByCode = (summaryTable) => `
    SELECT
        s.Item_Code AS code_ref,
        s.Location AS location,
        s.Available_Weight_Kg_ AS avail,
        s.Weight_Kg_ AS total,
        s.Available_Count_Bundles_ AS bundles,
        s.count AS cnt,
        ic.Item_Code AS name, ic.Type AS itype,
        ic.Material AS mat, ic.Colour AS col, ic.GSM AS gsm,
        ic.Width_Inches_ AS w, ic.Height_Inches_ AS h
    FROM ${summaryTable} s
    LEFT JOIN Inventory_Item_Codes ic ON ic.id = s.Item_Code
    WHERE s.Item_Code != 0
        AND ${ACKED_GODOWN_FILTER}
    ORDER BY s.Location, ic.Item_Code
`;

// Production always plans in kg, so kg is the lead denomination everywhere. Godown
// stock, though, is booked by hand in either weight or count; a count-only line is
// converted to kg via piece geometry. Sheets are counted as individual sheets;
// patty/handle in bundles of a fixed piece count.
// Forms booked one sheet at a time need no bundle multiplier (SHEET_FORMS, shared
// with the transaction views): bottom-patty and model-number sheets belong there,
// not with the patties they are cut into — booking them per bundle would
// overstate stock 50-fold. The conversion itself lives in domain/inventory/txnDisplay, so the
// stock views and the production allocator read counted stock the same way.
export const rowCountToKg = (r) => countToKg({ w: r.w, h: r.h, gsm: r.gsm, type: r.itype, name: r.name, count: r.bundles });

// Quantity for a row, always led by kg. Booked weight wins; a count-only line is
// converted to kg from geometry (`derived`), so kg stays the lead denomination.
// The native count is kept as a secondary readout.
export const rowQty = (r) => {
    const recorded = num(r.avail);
    const count = num(r.bundles);
    const kg = recorded > 0 ? recorded : rowCountToKg(r);
    return {
        kg,
        count,
        countUnit: countUnitFor(r.itype, r.name),
        // The unit the godown actually books this form in, so a reader can lead
        // with it rather than inferring one from whichever figure is non-zero.
        primaryUnit: primaryUnitFor(r.itype, r.name),
        derived: recorded <= 0 && kg > 0,
        hasCount: count > 0
    };
};

// Piece readout for the summary totals: sheets are counted individually, patty
// and handle in bundles. A line booked only by weight is converted back to a
// count from piece geometry (`derived`), so the totals cover every row they can.
export const COUNT_UNIT = {
    sheet: 'sheets', bottompattysheet: 'sheets', modelsheet: 'sheets',
    sidepatty: 'bundles', bottompatty: 'bundles',
    manualhandle: 'bundles', readymadehandle: 'bundles', pressinghandle: 'bundles',
    pressingboxbag: 'bags'
};
export const rowCount = (r) => {
    const form = itemForm(r.itype, r.name);
    const unit = COUNT_UNIT[form];
    if (!unit) return null;
    const q = rowQty(r);
    if (q.hasCount) return { unit, count: q.count, derived: false };
    const perUnit = pieceKg(r) * (SHEET_FORMS.has(form) ? 1 : (PIECES_PER_BUNDLE[form] || 0));
    return (perUnit > 0 && q.kg > 0) ? { unit, count: q.kg / perUnit, derived: true } : null;
};

// The godowns' totals, as the Inventory page's "Total available" line shows them:
// kg across every line, and pieces per counting unit (bags, sheets, bundles). Also
// kg by godown, and the lines themselves.
export const snapshotTotals = (rows) => {
    const totals = { kg: 0, bags: 0, sheets: 0, bundles: 0, byLocation: {}, lines: 0 };
    for (const r of rows || []) {
        const q = rowQty(r);
        totals.kg += q.kg;
        const loc = r.location || 'UNKNOWN';
        totals.byLocation[loc] = (totals.byLocation[loc] || 0) + q.kg;
        const c = rowCount(r);
        if (c) totals[c.unit] = (totals[c.unit] || 0) + c.count;
        if (q.kg > 0 || q.count > 0) totals.lines += 1;
    }
    return totals;
};

const csvCell = (v) => {
    const t = String(v ?? '');
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

// Every line with stock on it, for the file kept with each morning's snapshot.
export const snapshotCsv = (rows) => {
    const head = ['Location', 'Item Code', 'Type', 'Material', 'Colour / Model', 'GSM', 'Width (in)', 'Height (in)', 'Available (kg)', 'Count', 'Count unit'];
    const lines = (rows || [])
        .map((r) => ({ r, q: rowQty(r) }))
        .filter(({ q }) => q.kg > 0 || q.count > 0)
        .map(({ r, q }) => [r.location, r.name, r.itype, r.mat, r.col, r.gsm, r.w, r.h,
            (Math.round(q.kg * 1000) / 1000).toFixed(3), q.hasCount ? q.count : '', q.hasCount ? q.countUnit : '']
            .map(csvCell).join(','));
    return [head.join(','), ...lines].join('\n') + '\n';
};

// Yesterday's rolls, the way the godown's register writes them: opening balance,
// used, returned, new stock, closing. (User, 18 Dec 2026: the register could not
// be tallied against the snapshot.)
//
// The stock totals above count only acknowledged entries, which is right for "what
// is on the shelf at 05:30" but wrong for a register: the incharge acknowledges
// some of a day's returns the next morning, so the snapshot's figure fell short of
// the day's closing by whatever was still waiting. 16 Dec: 361.93 kg of returns
// acknowledged at 05:52 on the 17th, 20 minutes after the snapshot.
//
// So these figures go by the day an entry is dated, acknowledged or not, and say
// separately how much of that day was still waiting for the incharge -- the
// entries to look at first when the register does not tally.
//
// Args: [dayStart, dayStart, dayEnd, dayStart, dayEnd, dayStart, dayEnd,
//        dayStart, dayEnd, asOf] -- see rollsDayArgs.
export const ROLLS_DAY_SQL = `
    SELECT
      SUM(CASE WHEN t.Transaction_Time < ? THEN t.Weight_Change_Kg_ ELSE 0 END) AS bf,
      SUM(CASE WHEN t.Transaction_Time >= ? AND t.Transaction_Time < ? AND t.Transaction_Type = 'LESS' THEN t.Weight_Kg_ ELSE 0 END) AS used,
      SUM(CASE WHEN t.Transaction_Time >= ? AND t.Transaction_Time < ? AND t.Transaction_Type = 'ADD' THEN t.Weight_Kg_ ELSE 0 END) AS ret,
      SUM(CASE WHEN t.Transaction_Time >= ? AND t.Transaction_Time < ? AND t.Transaction_Type = 'NEW STOCK' THEN t.Weight_Kg_ ELSE 0 END) AS nw,
      SUM(CASE WHEN t.Transaction_Time >= ? AND t.Transaction_Time < ?
                AND (COALESCE(t.Incharge_Ack, 0) = 0 OR COALESCE(t.Acknowledged_At, 0) > ?)
               THEN t.Weight_Kg_ ELSE 0 END) AS waiting
      FROM Inventory_Transactions t
      JOIN Inventory_Items i ON i.id = t.Item_ID
      JOIN Inventory_Item_Codes c ON c.id = i.Item_Code
     WHERE c.Type = 'ROLL' AND t.Location = 'ROLLS GODOWN'`;

// dayStart/dayEnd in epoch seconds (IST midnight to midnight); asOf = the moment
// "waiting" is judged at, normally when the snapshot is taken.
export const rollsDayArgs = (dayStart, dayEnd, asOf) =>
    [dayStart, dayStart, dayEnd, dayStart, dayEnd, dayStart, dayEnd, dayStart, dayEnd, asOf];

const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

// The query's one row, as the snapshot's columns. Closing is worked the register's
// way -- BF − used + return + new stock -- so the two can be read side by side.
export const rollsDayFields = (row, dayEpoch) => {
    const bf = r2(row?.bf);
    const used = r2(row?.used);
    const ret = r2(row?.ret);
    const nw = r2(row?.nw);
    return {
        Rolls_Day: dayEpoch,
        Rolls_BF: bf,
        Rolls_Used: used,
        Rolls_Return: ret,
        Rolls_New_Stock: nw,
        Rolls_Closing: r2(bf - used + ret + nw),
        Rolls_Waiting_Ack: r2(row?.waiting)
    };
};
