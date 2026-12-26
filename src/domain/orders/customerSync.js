// Bringing the ERP's customer list into Grist's Customers table.
//
// The Order Entry Dashboard's "Sync Customer List" button has done this since
// 2025; from 23 Nov 2026 it also updates the Shop Name of customers already in
// Grist (user: "I now also want to update the Shop Name of existing customer
// IDs too ... I don't want to touch or update any other columns"). From 26 Dec
// 2026 the nightly plate sync runs the same step first (user: "ok for the
// nightly shop name sync before plate records"), so a rack number the office
// writes into an ERP shop name reaches the plate register that night even when
// nobody pressed the button.
//
//   - a Customer ID not in Grist is added with all its ERP details
//   - a Customer ID in Grist gets only its Shop Name, when the ERP's differs;
//     a difference in spacing alone is not a change, and a blank ERP name never
//     blanks a Grist one
//
// The button's own copy of these rules lives in the Grist widget (section 121,
// .local/customer-sync/sync-customer-list.js); keep the two the same.
//
// Run by a person, the button trusts what it is sent. Run unattended, the
// nightly step stops before writing anything when the list looks broken: an
// ERP export that came back short, or one that would rename far more shops
// than any day has (the first run, 23 Nov 2026, renamed 291).

export const NIGHTLY_LIMITS = { minShare: 0.9, maxRenames: 300 };

// The ERP sends tab-separated text with a header row.
export const parseErpList = (tsv) => {
    const lines = String(tsv ?? '').trim().split(/\r?\n/).filter((l) => l.trim() !== '');
    if (!lines.length) return [];
    const headers = lines[0].split('\t').map((h) => h.trim());
    return lines.slice(1).map((line) => {
        const values = line.split('\t');
        const row = {};
        headers.forEach((h, i) => { if (h) row[h] = values[i]?.trim() ?? ''; });
        return row;
    });
};

export const sameName = (a, b) => String(a ?? '').replace(/\s+/g, ' ').trim() === String(b ?? '').replace(/\s+/g, ' ').trim();

// A new customer as the button adds it: matched on Customer_ID, every ERP
// detail as sent.
export const newCustomerRecord = (c) => ({
    require: { Customer_ID: c['Customer id'] },
    fields: {
        Customer_ID: c['Customer id'],
        Shop_Name: c['Shop name'],
        Shop_Type: c['Shop type'],
        Customer_Firstname: c['Customer first name'],
        Customer_Lastname: c['Customer last name'],
        Address: c.Address,
        State: c.State,
        District: c.District,
        City: c.City,
        Phone_Number: c['Phone number'],
        Mobile_Number: c['Mobile number'],
        Email: c.Email,
        Salesmen: c['Salesmen name'],
        Date_of_Entry: c['Date of entry'],
        Secondary_Mobile_Number: c['secondary mobile'],
        Tin_Number: c['Tin number'],
        Status: c.Status
    }
});

// `grist`: Customers rows as [{ id, customerId, shopName }] (a Customer ID can
// sit on more than one row; each is renamed). `erp`: parseErpList's rows.
// `limits`: NIGHTLY_LIMITS for the unattended run, null for a person.
// Returns { adds: ERP rows to add, renames: [{ id, customerId, before, after }],
// stopped: why nothing should be written, or null }.
export const customerSyncPlan = ({ grist, erp, limits = null }) => {
    const rowsOf = new Map();
    for (const r of grist) {
        const cid = Number(r.customerId);
        if (!rowsOf.has(cid)) rowsOf.set(cid, []);
        rowsOf.get(cid).push(r);
    }
    const adds = [];
    const renames = [];
    for (const c of erp) {
        const cid = Number(c['Customer id']);
        if (!cid) continue;
        const rows = rowsOf.get(cid);
        if (!rows) { adds.push(c); continue; }
        const erpName = c['Shop name'];
        if (!erpName) continue;
        for (const r of rows) {
            if (!sameName(r.shopName, erpName)) renames.push({ id: r.id, customerId: cid, before: r.shopName, after: erpName });
        }
    }
    let stopped = null;
    if (!erp.length) stopped = 'the ERP sent an empty customer list';
    else if (limits && erp.length < limits.minShare * rowsOf.size) {
        stopped = `the ERP sent ${erp.length} customers, under ${Math.round(limits.minShare * 100)}% of the ${rowsOf.size} in Grist`;
    } else if (limits && renames.length > limits.maxRenames) {
        stopped = `${renames.length} shop names would change, more than the ${limits.maxRenames} a night allows`;
    }
    return { adds, renames, stopped };
};
