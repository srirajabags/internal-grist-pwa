import React, { useState, useEffect, useRef } from 'react';
import {
    ArrowLeft, Warehouse, AlertCircle, Loader2, RefreshCw, Search, X, Package,
    LayoutGrid, List, ChevronDown, ShieldAlert, Plus, Minus, ScanLine, PackagePlus, QrCode, Download,
    CalendarRange, ScrollText, Copy, Check, AlertTriangle
} from 'lucide-react';
import Card from '../components/Card';
import InventoryTxnModal from '../components/InventoryTxnModal';
import PendingAckModal from '../components/PendingAckModal';
import StockAdjustModal from '../components/StockAdjustModal';
import RollPickerModal from '../components/RollPickerModal';
import QrScanModal from '../components/QrScanModal';
import NewRollStockModal from '../components/NewRollStockModal';
import RollMovementsModal from '../components/RollMovementsModal';
import GodownLedgerModal from '../components/GodownLedgerModal';
import ItemLabelModal from '../components/ItemLabelModal';
import { makeItemLabelPng, itemLabelLines, makeLabelsZip } from '../domain/inventory/itemLabel';
import Button from '../components/Button';
import { ItemVisual, Dim } from '../components/itemVisuals';
import { colourToCss, itemForm, typeName, FORM_LABEL } from '../domain/inventory/itemForms';
import { SHEET_FORMS, PIECES_PER_BUNDLE, pieceKg, countToKg, primaryUnitFor, countUnitFor } from '../domain/inventory/txnDisplay';
import { downloadCsv } from '../utils/csvFile';
import { fetchIsDocOwner } from '../grist/docAccess';
import { rollsBelowZero, ROLL_EPS } from '../domain/inventory/rollGuard';

const DOC_ID = '8vRFY3UUf4spJroktByH4u';

// Grist summary tables that aggregate Inventory_Transactions. Item attributes
// (Type/Material/Colour/GSM/dimensions/readable code) live on Inventory_Item_Codes;
// the physical item id (e.g. "ROLL_26-06-2026_1") lives on Inventory_Items.
const ACKED_GODOWN_FILTER = `
        s.Location IN ('ROLLS GODOWN', 'BAGS GODOWN')
        AND s.Incharge_Ack = 1
`;
const ACKED_ROLLS_GODOWN_FILTER = `
        s.Location = 'ROLLS GODOWN'
        AND s.Incharge_Ack = 1
`;

const SUMMARY_BY_CODE_TABLE = 'Inventory_Transactions_summary_Incharge_Ack_Item_Code_Location';
const SUMMARY_BY_ID_TABLE = 'Inventory_Transactions_summary_Incharge_Ack_Item_Code_Item_ID_Location';

const sqlByCode = (summaryTable) => `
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

const sqlById = (summaryTable) => `
    SELECT
        it.Item_ID AS iid,
        s.Item_ID AS item_ref,
        s.Item_Code AS code_ref,
        s.Location AS location,
        s.Available_Weight_Kg_ AS avail,
        s.Weight_Kg_ AS total,
        s.Initial_Weight_Kg_ AS initial,
        ic.Type AS itype,
        s.count AS cnt,
        ic.Item_Code AS name,
        ic.Material AS mat, ic.Colour AS col, ic.GSM AS gsm,
        ic.Width_Inches_ AS w, ic.Height_Inches_ AS h
    FROM ${summaryTable} s
    LEFT JOIN Inventory_Item_Codes ic ON ic.id = s.Item_Code
    LEFT JOIN Inventory_Items it ON it.id = s.Item_ID
    WHERE s.Item_Code != 0
        AND ${ACKED_ROLLS_GODOWN_FILTER}
        AND ic.Type LIKE '%ROLL%'
    ORDER BY s.Location, ic.Item_Code, it.Item_ID
`;

const TABS = [
    { key: 'code', label: 'By Item Code', sql: sqlByCode(SUMMARY_BY_CODE_TABLE) },
    { key: 'id', label: 'Rolls Inventory', sql: sqlById(SUMMARY_BY_ID_TABLE) }
];

// The table wants room for ten columns, so desktop opens on it and narrower
// screens open on cards — using the same 1024px desktop breakpoint as
// useDeviceType. This seeds the initial view only; once the user picks one from
// the header toggle, their choice stands for the rest of the session.
const defaultView = () => (window.matchMedia('(min-width: 1024px)').matches ? 'list' : 'grid');

const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);
const fmtKg = (v) => num(v).toFixed(2);
// Size shown in the table and used as the size filter's value. Bags carry both
// dimensions; a roll is specified by its width alone, so a lone dimension prints
// as the bare measurement rather than as one half of a pair.
const sizeLabel = (r) => {
    if (r.w && r.h) return `${r.w}″ × ${r.h}″`;
    if (r.w || r.h) return `${r.w || r.h}″`;
    return '—';
};

// A roll id — ROLL_22-08-2026_0074 — is the intake date the godown assigned plus
// a serial. The table prints the serial the roll is called by with its intake
// date under it; the id in full stays on the cell's tooltip, in search, and in
// the CSV, so it still matches the printed label.
// The serial is whatever follows the date — the godown writes plain numbers on
// some intakes and a supplier prefix on others (SRB101, SRB-1-1234), so anything
// after the date counts. An id that does not carry a date at all still renders:
// it prints in full too, on as many lines as it needs. Nothing here is ever
// shortened — a half-read roll number is worse than a tall row, and the column
// is wide enough that wrapping is the rare case rather than the usual one.
const ROLL_ID_PARTS = /^(?:ROLL[_-])?(\d{2})-(\d{2})-(\d{4})[_-](.+)$/i;
const rollParts = (iid) => {
    const m = ROLL_ID_PARTS.exec(String(iid || '').trim());
    if (!m) return null;
    const [, dd, mm, yyyy, serial] = m;
    const date = new Date(Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd)));
    return { serial, date: date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) };
};
// Columns whose filter value is computed rather than read straight off the row —
// keyed so the filter always offers exactly what the cell displays.
const DERIVED_COL = {
    size: sizeLabel,
    item: (r) => typeName(r.mat, r.itype, r.name)
};

// Production always plans in kg, so kg is the lead denomination everywhere. Godown
// stock, though, is booked by hand in either weight or count; a count-only line is
// converted to kg via piece geometry. Sheets are counted as individual sheets;
// patty/handle in bundles of a fixed piece count.
// Forms booked one sheet at a time need no bundle multiplier (SHEET_FORMS, shared
// with the transaction views): bottom-patty and model-number sheets belong there,
// not with the patties they are cut into — booking them per bundle would
// overstate stock 50-fold. The conversion itself lives in domain/inventory/txnDisplay, so the
// stock views and the production allocator read counted stock the same way.
const rowCountToKg = (r) => countToKg({ w: r.w, h: r.h, gsm: r.gsm, type: r.itype, name: r.name, count: r.bundles });

// Quantity for a row, always led by kg. Booked weight wins; a count-only line is
// converted to kg from geometry (`derived`), so kg stays the lead denomination.
// The native count is kept as a secondary readout.
const rowQty = (r) => {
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
const COUNT_UNIT = {
    sheet: 'sheets', bottompattysheet: 'sheets', modelsheet: 'sheets',
    sidepatty: 'bundles', bottompatty: 'bundles',
    manualhandle: 'bundles', readymadehandle: 'bundles', pressinghandle: 'bundles',
    pressingboxbag: 'bags'
};
const rowCount = (r) => {
    const form = itemForm(r.itype, r.name);
    const unit = COUNT_UNIT[form];
    if (!unit) return null;
    const q = rowQty(r);
    if (q.hasCount) return { unit, count: q.count, derived: false };
    const perUnit = pieceKg(r) * (SHEET_FORMS.has(form) ? 1 : (PIECES_PER_BUNDLE[form] || 0));
    return (perUnit > 0 && q.kg > 0) ? { unit, count: q.kg / perUnit, derived: true } : null;
};
const fmtCount = (v) => Math.round(v).toLocaleString();

// CSV of exactly what the list is showing — the rows left after the search, the
// type chips and the column filters, in the order they appear on screen. Size
// goes out as two numeric columns so a spreadsheet can sort and filter on width,
// and kg leads as it does everywhere else, with the native count beside it for
// the forms booked by count.
const CSV_SHARED = [
    ['Item', (r) => typeName(r.mat, r.itype, r.name)],
    ['Item Code', (r) => r.name ?? ''],
    ['Material', (r) => r.mat ?? ''],
    ['Colour / Model', (r) => r.col ?? ''],
    ['GSM', (r) => r.gsm ?? ''],
    ['Location', (r) => r.location ?? ''],
    ['Width (in)', (r) => r.w ?? ''],
    ['Height (in)', (r) => r.h ?? ''],
    ['Available (kg)', (r) => fmtKg(rowQty(r).kg)]
];
const CSV_COLUMNS = {
    code: [
        ...CSV_SHARED,
        ['Count', (r) => (rowQty(r).hasCount ? rowQty(r).count : '')],
        ['Count unit', (r) => (rowQty(r).hasCount ? rowQty(r).countUnit : '')],
        ['Txns', (r) => num(r.cnt)]
    ],
    id: [
        ['Roll #', (r) => r.iid ?? ''],
        ...CSV_SHARED,
        ['Initial (kg)', (r) => fmtKg(r.initial)],
        ['Txns', (r) => num(r.cnt)]
    ]
};
const csvName = (tab) => `inventory-${tab === 'id' ? 'rolls' : 'by-item-code'}_${new Date().toLocaleDateString('en-CA')}.csv`;
const downloadRowsCsv = (tab, rows) => {
    const cols = CSV_COLUMNS[tab] || CSV_COLUMNS.code;
    downloadCsv(csvName(tab), cols.map(([h]) => h), rows.map((r) => cols.map(([, get]) => get(r))));
};

// Copying a roll id. navigator.clipboard needs a secure context and can still be
// refused, so the off-screen textarea covers the godown's tablets.
const copyText = async (text) => {
    const s = String(text || '');
    if (!s) return false;
    try {
        await navigator.clipboard.writeText(s);
        return true;
    } catch { /* no clipboard API here; try the old way */ }
    try {
        const ta = document.createElement('textarea');
        ta.value = s;
        ta.style.cssText = 'position:fixed;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
    } catch { return false; }
};

// The id in full, on one click. The table shows a roll by its short serial, but
// the whole id is what gets pasted into a message, a sheet, or a search box.
const CopyId = ({ value, className = '', children }) => {
    const [done, setDone] = useState(false);
    const timer = useRef(null);
    useEffect(() => () => clearTimeout(timer.current), []);
    const copy = async (e) => {
        e.stopPropagation();
        if (!await copyText(value)) return;
        setDone(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setDone(false), 1200);
    };
    return (
        <button type="button" onClick={copy} title={done ? 'Copied' : `Copy ${value}`} className={className}>
            {children}
            {done
                ? <Check size={12} className="shrink-0 mt-0.5 text-emerald-600" />
                : <Copy size={12} className="shrink-0 mt-0.5 opacity-50" />}
        </button>
    );
};

const Chip = ({ children }) => (
    <span className="inline-flex px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-600">{children}</span>
);

// Type filter above the list. `form` draws the same illustration the rows use, so
// the chips read as the item they filter to rather than as text alone.
// The transaction count, as the way into an item's history — same affordance as
// the table's TXNS cell.
const TxnLink = ({ count, onClick }) => (
    count > 0 ? (
        <button
            type="button"
            onClick={onClick}
            title="View transaction history"
            className="font-semibold text-teal-700 underline decoration-dotted underline-offset-2 hover:text-teal-900 hover:decoration-solid"
        >
            {count} txn{count !== 1 ? 's' : ''}
        </button>
    ) : <span>{count} txns</span>
);

const FormChip = ({ label, form, active, onClick }) => (
    <button
        onClick={onClick}
        className={`inline-flex items-center gap-1.5 ${form ? 'pl-1.5 pr-3.5' : 'px-3.5'} py-1 rounded-full text-sm font-medium whitespace-nowrap border transition-colors ${active
            ? 'bg-teal-600 text-white border-teal-600'
            : 'bg-white text-slate-600 border-slate-200 hover:border-teal-300'
            }`}
    >
        {form && (
            <span className={`w-7 shrink-0 rounded-full ${active ? 'bg-white/15' : ''}`}>
                <ItemVisual form={form} size="xs" />
            </span>
        )}
        {label}
    </button>
);

// An item is specified by either a colour or a model number, and both live in the
// same `Colour` field — so model-number stock renders as a code badge rather than
// a meaningless colour swatch.
const isModelCode = (r) => itemForm(r.itype, r.name) === 'modelsheet';

// The roll's own number, as the table's first column: the serial in the size the
// floor reads it at, the intake date under it, and the id in full on hover for
// anyone matching the table against a printed label.
const RollIdCell = ({ iid, className }) => {
    const parts = rollParts(iid);
    if (!iid) return <td className={className}><span className="text-slate-400">—</span></td>;
    return (
        <td className={className}>
            <CopyId value={iid} className="flex items-start gap-1 max-w-full text-left font-bold text-teal-800 hover:text-teal-900">
                <span className="break-words leading-tight">#{parts ? parts.serial : iid}</span>
            </CopyId>
            {parts && <div className="text-[11px] font-normal text-slate-400">{parts.date}</div>}
        </td>
    );
};

// `flex` (not inline-flex) so the cell's width bounds it — an inline box sizes to
// its content and a long colour name then prints straight over the next column.
const ColourCell = ({ col, asModel }) => (asModel ? (
    <span className="flex min-w-0">
        <span className="truncate px-1.5 py-0.5 rounded text-[11px] font-bold tracking-wide bg-slate-100 text-slate-700">
            {col || '—'}
        </span>
    </span>
) : (
    <span className="flex items-center gap-1.5 min-w-0">
        <span className="w-3 h-3 rounded-full border border-slate-300 shrink-0" style={{ background: colourToCss(col) }} />
        <span className="truncate">{col || '—'}</span>
    </span>
));

// Per-column multi-select filter shown under a table heading. `values` is the list
// of selected options (empty = no filter); the popover toggles each option.
const ColFilter = ({ values, options, onToggle, onClear }) => {
    const [open, setOpen] = useState(false);
    const ref = useRef(null);
    useEffect(() => {
        if (!open) return;
        const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
        document.addEventListener('mousedown', onDown);
        return () => document.removeEventListener('mousedown', onDown);
    }, [open]);
    const count = values.length;
    const label = count === 0 ? 'All' : count === 1 ? values[0] : `${count} selected`;
    return (
        <div ref={ref} className="relative mt-1 font-normal normal-case max-w-[150px]">
            <button
                type="button"
                onClick={() => setOpen((o) => !o)}
                className={`w-full text-[11px] rounded border px-1.5 py-1 flex items-center justify-between gap-1 bg-white cursor-pointer ${count ? 'border-teal-400 text-teal-700' : 'border-slate-200 text-slate-500'}`}
            >
                <span className="truncate">{label}</span>
                <ChevronDown size={12} className="shrink-0" />
            </button>
            {open && (
                <div className="absolute z-20 mt-1 min-w-full w-max max-w-[220px] max-h-64 overflow-auto rounded-lg border border-slate-200 bg-white shadow-lg py-1">
                    {count > 0 && (
                        <button type="button" onClick={onClear} className="w-full text-left px-2.5 py-1 text-[11px] text-slate-500 hover:bg-slate-50">
                            Clear ({count})
                        </button>
                    )}
                    {options.map((o) => (
                        <label key={o} className="flex items-center gap-2 px-2.5 py-1 text-[11px] text-slate-700 hover:bg-slate-50 cursor-pointer">
                            <input type="checkbox" checked={values.includes(o)} onChange={() => onToggle(o)} className="accent-teal-600 shrink-0" />
                            <span className="truncate">{o}</span>
                        </label>
                    ))}
                </div>
            )}
        </div>
    );
};

// A column filter that is on or off rather than a list of values: the Available
// column's switch for hiding rows with nothing left on them. Empty stock stays
// listed by default, because a zero row is still where you go to book stock back
// in — and a negative one is a discrepancy somebody needs to see.
const ToggleFilter = ({ on, label, title, onToggle }) => (
    <button
        type="button"
        onClick={onToggle}
        title={title}
        className={`mt-1 w-full text-[11px] rounded border px-1.5 py-1 flex items-center justify-center gap-1 cursor-pointer font-normal normal-case ${on ? 'border-teal-400 bg-teal-50 text-teal-700' : 'border-slate-200 bg-white text-slate-500'}`}
    >
        {on && <Check size={11} className="shrink-0" />}
        <span className="truncate">{label}</span>
    </button>
);

// Compact tabular view of the same rows shown as cards — handy on desktop for
// scanning many items at once. The layout is fixed and column widths are
// proportional, so the table always fits its container on desktop; below the
// min-width it scrolls horizontally instead of squashing.
// Widths are in table-column order and are only a ratio — the browser scales them
// to the available width.
// The rolls table drops three columns the by-code table needs, because in it they
// all say the same thing on every row: the type drawing and the item name (every
// row is a roll, and the name is only its material restated — "NW BOPP" reads as
// "Non-Woven Roll"), and the location (the query is pinned to ROLLS GODOWN).
// Losing them, and printing the roll id as a serial and a date rather than one
// long string, is what lets the columns that do differ breathe.
const COL_WIDTHS = {
    code: ['40px', '15%', '11%', '14%', '6%', '12%', '10%', '13%', '6%', '108px'],
    id: ['170px', '15%', '14%', '7%', '10%', '13%', '12%', '5%', '104px']
};
// Below these the columns start wrapping, so the table scrolls instead. Both fit
// inside the desktop container (max-w-6xl, 1152px), so on desktop neither scrolls.
const MIN_TABLE_W = { code: 'min-w-[960px]', id: 'min-w-[860px]' };

const InventoryTable = ({ rows, tab, colFilters, options, onColToggle, onColClear, inStockOnly, onToggleInStock, onOpenTxns, onAdjust, onLabel, labelFor }) => {
    const isRolls = tab === 'id';
    // Text columns wrap so they can give width back; only figures stay on one line.
    const th = 'py-2 px-2.5 font-semibold align-top';
    const td = 'py-1.5 px-2.5';
    const tdNum = `${td} whitespace-nowrap tabular-nums`;
    // Heading labels wrap at some column widths and not others — "Colour / Model"
    // takes two lines in the narrower rolls table where "GSM" takes one. Giving
    // every label a two-line box puts all the filter dropdowns on one line,
    // whichever headings happen to wrap.
    const thLabel = 'block leading-tight min-h-[1.75rem]';
    const filter = (key) => (
        <ColFilter
            values={colFilters[key] || []}
            options={options[key] || []}
            onToggle={(v) => onColToggle(key, v)}
            onClear={() => onColClear(key)}
        />
    );
    // A heading cell: its label, and under it the column's filter where it has one.
    const head = (label, key, extra = '', control = null) => (
        <th className={`${th} ${extra}`}>
            <span className={thLabel}>{label}</span>
            {key && filter(key)}
            {control}
        </th>
    );
    return (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className={`w-full table-fixed text-sm ${MIN_TABLE_W[tab] || MIN_TABLE_W.code}`}>
                <colgroup>
                    {(isRolls ? COL_WIDTHS.id : COL_WIDTHS.code).map((w, i) => <col key={i} style={{ width: w }} />)}
                </colgroup>
                <thead>
                    <tr className="text-left text-[11px] uppercase tracking-wider text-slate-500 bg-slate-50 border-b border-slate-200">
                        {isRolls && head('Roll #')}
                        {!isRolls && head('')}
                        {!isRolls && head('Item', 'item')}
                        {head('Material', 'mat')}
                        {head('Colour / Model', 'col')}
                        {head('GSM', 'gsm', 'text-right')}
                        {!isRolls && head('Location', 'location')}
                        {head(isRolls ? 'Size' : <>Size&nbsp;(W×H)</>, 'size', 'text-right')}
                        {head('Available', null, 'text-right', (
                            <ToggleFilter
                                on={inStockOnly}
                                label="In stock"
                                title="Hide items with nothing left (zero or negative)"
                                onToggle={onToggleInStock}
                            />
                        ))}
                        {isRolls && head('Initial', null, 'text-right')}
                        {head('Txns', null, 'text-right')}
                        {head('Stock', null, 'text-center')}
                    </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                    {rows.map((r, idx) => {
                        const q = rowQty(r);
                        return (
                            <tr key={`${r.code_ref}-${r.iid ?? idx}`} className="hover:bg-slate-50">
                                {isRolls && <RollIdCell iid={r.iid} className={`${td} tabular-nums align-top`} />}
                                {!isRolls && (
                                    <td className="py-1 px-1.5">
                                        <div className="w-9"><ItemVisual colour={r.col} type={r.itype} name={r.name} size="sm" /></div>
                                    </td>
                                )}
                                {!isRolls && <td className={`${td} font-medium text-slate-800`}>{typeName(r.mat, r.itype, r.name)}</td>}
                                <td className={`${td} ${isRolls ? 'font-medium text-slate-800' : 'text-slate-600'}`}>{r.mat || '—'}</td>
                                <td className={`${td} text-slate-600`}><ColourCell col={r.col} asModel={isModelCode(r)} /></td>
                                <td className={`${tdNum} text-right text-slate-600`}>{r.gsm || '—'}</td>
                                {!isRolls && <td className={`${td} text-slate-600`}>{r.location || '—'}</td>}
                                <td className={`${tdNum} text-right text-slate-600`}>
                                    {sizeLabel(r)}
                                </td>
                                <td className={`${tdNum} text-right`}>
                                    <span className="font-bold text-teal-700 tabular-nums" title={q.derived ? 'Converted from count' : undefined}>
                                        {q.derived && <span className="font-normal text-slate-400">≈ </span>}
                                        {fmtKg(q.kg)}<span className="text-xs font-normal text-slate-400"> kg</span>
                                    </span>
                                    {!isRolls && q.hasCount && (
                                        <div className="text-[11px] text-slate-400 tabular-nums">{q.count} {q.countUnit}</div>
                                    )}
                                </td>
                                {isRolls && <td className={`${tdNum} text-right text-slate-500`}>{fmtKg(r.initial)} kg</td>}
                                <td className={`${tdNum} text-right`}>
                                    {num(r.cnt) > 0 ? (
                                        <button
                                            type="button"
                                            onClick={() => onOpenTxns(r)}
                                            title="View transaction history"
                                            className="font-semibold text-teal-700 underline decoration-dotted underline-offset-2 hover:text-teal-900 hover:decoration-solid"
                                        >
                                            {num(r.cnt)}
                                        </button>
                                    ) : <span className="text-slate-400">0</span>}
                                </td>
                                <td className="py-1.5 px-1.5">
                                    <div className="flex items-center justify-center gap-1">
                                        <button
                                            type="button"
                                            onClick={() => onAdjust(r, 'ADD')}
                                            title="Add stock"
                                            className="w-7 h-7 rounded-lg border border-emerald-200 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 flex items-center justify-center"
                                        >
                                            <Plus size={14} />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => onAdjust(r, 'LESS')}
                                            title="Reduce stock"
                                            className="w-7 h-7 rounded-lg border border-rose-200 text-rose-700 bg-rose-50 hover:bg-rose-100 flex items-center justify-center"
                                        >
                                            <Minus size={14} />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => onLabel(r)}
                                            title="Download this item's QR label"
                                            className="w-7 h-7 rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50 flex items-center justify-center"
                                        >
                                            {labelFor === (r.code_ref ?? r.item_ref)
                                                ? <Loader2 size={13} className="animate-spin" />
                                                : <QrCode size={14} />}
                                        </button>
                                    </div>
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
};

// /inventory?below=1 -- where the daily below-zero alert lands: the Rolls tab,
// showing only the rolls under zero.
const openedOnBelowZero = () => {
    try { return new URLSearchParams(window.location.search).get('below') === '1'; } catch { return false; }
};

const InventoryView = ({ onBack, getHeaders, getUrl, user }) => {
    const [tab, setTab] = useState(() => (openedOnBelowZero() ? 'id' : 'code'));
    // Rolls tab only: show just the rolls whose balance is under zero.
    const [belowOnly, setBelowOnly] = useState(openedOnBelowZero);
    const [rows, setRows] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [search, setSearch] = useState('');
    const [showSearch, setShowSearch] = useState(false);
    const [selectedForm, setSelectedForm] = useState('');
    const [view, setView] = useState(defaultView); // 'grid' (cards) | 'list' (table)
    // Per-column dropdown filters for the table view: { mat, col, gsm, location }.
    const [colFilters, setColFilters] = useState({});
    // The Available column's own filter: drop rows with nothing left on them.
    const [inStockOnly, setInStockOnly] = useState(false);
    // Row whose Inventory_Transactions history is open, or null.
    const [txnRow, setTxnRow] = useState(null);
    // Transactions the incharge has not signed off yet — they do not count towards
    // stock, so the queue is surfaced as an action button while any are waiting.
    const [pendingAck, setPendingAck] = useState(0);
    // Of those, the ADD and LESS this person booked: someone else has to sign them
    // off, so they are not counted as waiting on this person -- unless they own the
    // doc. Their own NEW STOCK they may acknowledge, so it counts.
    const [pendingOwn, setPendingOwn] = useState(0);
    const [ownerExempt, setOwnerExempt] = useState(false);
    const [ackOpen, setAckOpen] = useState(false);
    const teamId = num(user?.id);
    // Roll being booked in or out, with the direction: { row, mode }.
    const [adjusting, setAdjusting] = useState(null);
    // An item code covers many physical rolls; booking against one means saying
    // which. Holds { row, mode, options } while the operator picks.
    const [pickingRoll, setPickingRoll] = useState(null);
    const [scanning, setScanning] = useState(false);
    const [newStock, setNewStock] = useState(false);
    // The date-range delta view over roll transactions, opened from the rolls tab.
    const [movements, setMovements] = useState(false);
    // The whole godown's movements, one row per transaction, with balances.
    const [ledger, setLedger] = useState(false);
    const [labelFor, setLabelFor] = useState(null);
    const [label, setLabel] = useState(null);   // { iid, url, filename }
    const [bulk, setBulk] = useState(null);     // { done, total }
    const [scanError, setScanError] = useState(null);

    // The rows each tab last saw, so coming back to one is not another wait.
    //
    // A round trip to the proxy costs about two-thirds of a second before a single
    // row is read -- a bare SELECT 1 measures the same as a query returning one --
    // and this list is a quarter of a megabyte, which adds a second more. Switching
    // tabs paid all of that again to show figures the page had already had.
    //
    // Shown at once and refreshed underneath, never shown and left: this is a stock
    // list, and a figure that is quietly ten minutes old is worse than a wait. The
    // cached rows go up immediately, the request goes out anyway, and the screen
    // corrects itself when it lands.
    const cache = useRef({});
    // Which tab the operator is on now, so a reply that arrives after they have
    // moved on is dropped rather than painted over the tab they are looking at.
    const showing = useRef(tab);

    const fetchData = async (activeTab) => {
        showing.current = activeTab;
        const cached = cache.current[activeTab];
        if (cached) setRows(cached);
        setLoading(!cached);
        setError(null);
        try {
            const headers = await getHeaders();
            const url = getUrl(`/api/docs/${DOC_ID}/sql`);
            const sql = TABS.find((t) => t.key === activeTab).sql;
            const response = await fetch(url, {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({ sql, args: [] })
            });
            if (!response.ok) {
                const text = await response.text().catch(() => '');
                throw new Error(`Query failed: ${response.statusText}${text ? ` - ${text}` : ''}`);
            }
            const data = await response.json();
            const fresh = (data.records || []).map((r) => r.fields);
            cache.current[activeTab] = fresh;
            if (showing.current === activeTab) setRows(fresh);
        } catch (err) {
            const message = err.message || String(err) || 'Unknown error occurred';
            console.error('Inventory Error:', message);
            if (showing.current !== activeTab) return;
            setError(message);
            // Only clear the list if there was nothing to keep. A failed refresh
            // over figures already on screen leaves them there, flagged by the
            // error, rather than blanking a list the operator was reading.
            if (!cache.current[activeTab]) setRows([]);
        } finally {
            if (showing.current === activeTab) setLoading(false);
        }
    };

    // How many transactions are still waiting on the incharge. Cheap enough to
    // re-run whenever the list is refreshed or something is signed off.
    const fetchPendingAck = async () => {
        try {
            const headers = await getHeaders();
            const res = await fetch(getUrl(`/api/docs/${DOC_ID}/sql`), {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    sql: `SELECT count(*) AS n, COALESCE(SUM(Created_by = ? AND UPPER(TRIM(COALESCE(Transaction_Type, ''))) != 'NEW STOCK'), 0) AS own
                          FROM Inventory_Transactions
                          WHERE Incharge_Ack IS NULL OR Incharge_Ack = 0`,
                    // No Team id yet: match nothing rather than every blank creator.
                    args: [teamId || -1]
                })
            });
            if (!res.ok) return;
            const data = await res.json();
            const fields = (data.records || [])[0]?.fields;
            setPendingAck(num(fields?.n));
            setPendingOwn(num(fields?.own));
        } catch {
            // The queue button is an extra; the inventory list stands on its own.
        }
    };

    // `hard` throws the cache away first: booking stock in or out changes both
    // views of it, so after a write the tab you are not looking at is wrong too,
    // and switching to it should fetch rather than show the figure from before the
    // booking. A plain tab change is soft -- nothing has changed underneath.
    // The Team id arrives after the first load, and with it which entries are this
    // person's own; impersonating someone changes both answers.
    useEffect(() => {
        fetchPendingAck();
        fetchIsDocOwner(DOC_ID, getHeaders, getUrl).then(setOwnerExempt);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [teamId]);

    const refresh = (activeTab, hard = false) => {
        if (hard) cache.current = {};
        fetchData(activeTab);
        fetchPendingAck();
    };

    // A scanned label names a roll. Prefer the row already on screen -- it carries
    // the live available figure -- and fall back to Grist, so a roll that is out
    // of stock (and so absent from the list) can still be booked back in.
    // Every stock item, roll or not, is one row in Inventory_Items, so a scanned
    // label resolves the same way regardless of type. The rows already on screen
    // are preferred because they carry the live figures.
    const openScannedItem = async ({ raw, id }) => {
        setScanning(false);
        setScanError(null);
        const scanned = String(raw || '').trim();
        if (!scanned) {
            setScanError('Nothing was read from that code.');
            return;
        }
        const onScreen = rows.find((r) => {
            const iid = String(r.iid || '').toUpperCase();
            return iid && (iid === id || scanned.toUpperCase().includes(iid));
        });
        if (onScreen) { setAdjusting({ row: onScreen, mode: 'ADD', fromScan: true }); return; }
        try {
            const row = await lookupItem({ id, scanned });
            if (!row) {
                setScanError(`Scanned "${scanned}" — no stock item matches that.`);
                return;
            }
            setAdjusting({ row, mode: 'ADD', fromScan: true });
        } catch (err) {
            setScanError(`Scanned "${scanned}" — lookup failed: ${err.message || String(err)}`);
        }
    };

    // Find a physical item by its label, or by the item code behind a by-code row.
    // Location comes from wherever the item actually holds stock, falling back to
    // the godown its type belongs in.
    const lookupItem = async ({ id, scanned, codeRef, location }) => {
        const headers = await getHeaders();
        const byCode = codeRef != null;
        const numeric = !byCode && /^\d+$/.test(String(scanned || '')) ? Number(scanned) : 0;
        const res = await fetch(getUrl(`/api/docs/${DOC_ID}/sql`), {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                sql: `SELECT it.id AS item_ref, it.Item_ID AS iid,
                             ic.id AS code_ref, ic.Item_Code AS name, ic.Type AS itype,
                             ic.Material AS mat, ic.Colour AS col, ic.GSM AS gsm,
                             ic.Width_Inches_ AS w, ic.Height_Inches_ AS h,
                             s.Location AS location,
                             COALESCE(s.Available_Weight_Kg_, 0) AS avail,
                             -- Only the by-code summary carries a bundle count, so
                             -- the count comes from there for the same location.
                             COALESCE((
                                 SELECT c2.Available_Count_Bundles_
                                 FROM ${SUMMARY_BY_CODE_TABLE} c2
                                 WHERE c2.Item_Code = it.Item_Code
                                   AND c2.Location = s.Location
                                   AND c2.Incharge_Ack = 1
                                 LIMIT 1
                             ), 0) AS bundles
                      FROM Inventory_Items it
                      LEFT JOIN Inventory_Item_Codes ic ON ic.id = it.Item_Code
                      LEFT JOIN ${SUMMARY_BY_ID_TABLE} s
                             ON s.Item_ID = it.id AND s.Incharge_Ack = 1
                            ${byCode ? "AND s.Location = ?" : ''}
                      WHERE ${byCode
                          ? 'it.Item_Code = ?'
                          : `upper(it.Item_ID) = ?
                             OR instr(upper(?), upper(it.Item_ID)) > 0
                             OR (? > 0 AND it.id = ?)`}
                      ORDER BY COALESCE(s.Available_Weight_Kg_, 0) DESC
                      LIMIT 1`,
                args: byCode
                    ? [location, num(codeRef)]
                    : [id, String(scanned || '').toUpperCase(), numeric, numeric]
            })
        });
        if (!res.ok) throw new Error(`Lookup failed (${res.status})`);
        const [row] = ((await res.json()).records || []).map((r) => r.fields);
        if (!row) return null;
        return {
            ...row,
            location: row.location || location
                || (/ROLL/i.test(String(row.itype || '')) ? 'ROLLS GODOWN' : 'BAGS GODOWN')
        };
    };

    // Every physical roll under one item code, for the picker below.
    const rollsForCode = async (codeRef, location) => {
        const headers = await getHeaders();
        const res = await fetch(getUrl(`/api/docs/${DOC_ID}/sql`), {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                sql: `SELECT it.id AS item_ref, it.Item_ID AS iid,
                             ic.id AS code_ref, ic.Item_Code AS name, ic.Type AS itype,
                             ic.Material AS mat, ic.Colour AS col, ic.GSM AS gsm,
                             ic.Width_Inches_ AS w, ic.Height_Inches_ AS h,
                             ? AS location,
                             COALESCE(s.Available_Weight_Kg_, 0) AS avail,
                             0 AS bundles
                      FROM Inventory_Items it
                      LEFT JOIN Inventory_Item_Codes ic ON ic.id = it.Item_Code
                      LEFT JOIN ${SUMMARY_BY_ID_TABLE} s
                             ON s.Item_ID = it.id AND s.Incharge_Ack = 1 AND s.Location = ?
                      WHERE it.Item_Code = ?
                      ORDER BY it.Item_ID`,
                args: [location, location, num(codeRef)]
            })
        });
        if (!res.ok) throw new Error(`Lookup failed (${res.status})`);
        return ((await res.json()).records || []).map((r) => r.fields);
    };

    // A by-code row has no physical item on it, so resolve one before booking.
    // For rolls there is nothing to resolve: a code covers many individual rolls
    // and only the operator knows which one is in front of them, so they choose.
    const adjustRow = async (row, mode) => {
        setScanError(null);
        if (row.item_ref != null) { setAdjusting({ row, mode }); return; }
        try {
            if (/ROLL/i.test(String(row.itype || ''))) {
                const options = await rollsForCode(row.code_ref, row.location);
                if (options.length === 0) {
                    setScanError(`No rolls are registered under ${row.name || 'this item code'} yet.`);
                    return;
                }
                if (options.length === 1) {
                    setAdjusting({ row: options[0], mode });
                    return;
                }
                setPickingRoll({ row, mode, options });
                return;
            }
            const resolved = await lookupItem({ codeRef: row.code_ref, location: row.location });
            if (!resolved) {
                setScanError(`No physical item exists for ${row.name || 'this item code'} yet.`);
                return;
            }
            setAdjusting({ row: { ...resolved, avail: row.avail, bundles: row.bundles }, mode });
        } catch (err) {
            setScanError(err.message || String(err));
        }
    };

    // Labels for everything currently listed, as one zip. Rows are resolved to
    // physical items in a single query rather than one per row.
    const downloadAllLabels = async (listed) => {
        setScanError(null);
        if (listed.length === 0) return;
        setBulk({ done: 0, total: listed.length });
        try {
            const needCodes = [...new Set(listed.filter((r) => !r.iid).map((r) => num(r.code_ref)))].filter(Boolean);
            const resolved = new Map();
            if (needCodes.length > 0) {
                const headers = await getHeaders();
                const holes = needCodes.map(() => '?').join(',');
                const res = await fetch(getUrl(`/api/docs/${DOC_ID}/sql`), {
                    method: 'POST',
                    headers: { ...headers, 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        sql: `SELECT it.Item_Code AS code_ref, it.Item_ID AS iid, ic.Type AS itype,
                                     ic.Colour AS col, ic.GSM AS gsm,
                                     ic.Width_Inches_ AS w, ic.Height_Inches_ AS h
                              FROM Inventory_Items it
                              LEFT JOIN Inventory_Item_Codes ic ON ic.id = it.Item_Code
                              WHERE it.Item_Code IN (${holes})`,
                        args: needCodes
                    })
                });
                if (!res.ok) throw new Error(`Lookup failed (${res.status})`);
                for (const row of ((await res.json()).records || []).map((r) => r.fields)) {
                    resolved.set(num(row.code_ref), row);
                }
            }

            const items = listed.map((r) => {
                // Rows on the rolls tab already carry everything; by-code rows take
                // the item id from the resolved row and the rest from the row itself.
                const item = r.iid ? r : { ...r, ...(resolved.get(num(r.code_ref)) || {}) };
                if (!item?.iid) return null;
                return { iid: item.iid, lines: itemLabelLines(item) };
            }).filter(Boolean);

            if (items.length === 0) {
                setScanError('None of these items has a physical item id to label yet.');
                return;
            }

            const zip = await makeLabelsZip(items, (done, total) => setBulk({ done, total }));
            const url = URL.createObjectURL(zip.blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = zip.filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
            if (items.length < listed.length) {
                setScanError(`${listed.length - items.length} of ${listed.length} items had no physical item id and were skipped.`);
            }
        } catch (err) {
            setScanError(`Could not build the labels: ${err.message || String(err)}`);
        } finally {
            setBulk(null);
        }
    };

    const closeLabel = () => {
        setLabel((prev) => {
            if (prev?.url) URL.revokeObjectURL(prev.url);
            return null;
        });
    };

    // The item's printable label, on demand rather than only at intake.
    const downloadLabel = async (row) => {
        setScanError(null);
        setLabelFor(row.code_ref ?? row.item_ref ?? null);
        try {
            let item = row;
            if (!item.iid) {
                item = (await lookupItem({ codeRef: row.code_ref, location: row.location })) || row;
            }
            if (!item.iid) {
                setScanError('That item has no physical item id to put on a label yet.');
                return;
            }
            const iid = item.iid;
            const built = await makeItemLabelPng(iid, itemLabelLines(item));
            // Hand it to the browser and put it on screen: the download is what the
            // operator asked for, the preview is how they check it before printing.
            const a = document.createElement('a');
            a.href = built.url;
            a.download = built.filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setLabel({ iid, ...built });
        } catch (err) {
            setScanError(`Could not build the label: ${err.message || String(err)}`);
        } finally {
            setLabelFor(null);
        }
    };

    useEffect(() => {
        refresh(tab);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tab]);

    const term = search.trim().toLowerCase();
    // Rank every row by its lead denomination, kg (derived from count where the line
    // was booked only as a count).
    const sortVal = (r) => rowQty(r).kg;
    // Column filters apply in the table view only (that's where the controls live).
    // Each column holds a list of selected values (OR within a column, AND across).
    const activeColFilters = view === 'list'
        ? Object.entries(colFilters).filter(([, v]) => Array.isArray(v) && v.length)
        : [];
    const colValue = (r, k) => (DERIVED_COL[k] ? DERIVED_COL[k](r) : String(r[k] ?? ''));
    const matchForm = (r) => !selectedForm || itemForm(r.itype, r.name) === selectedForm;
    const matchTerm = (r) => !term
        || (r.name || '').toLowerCase().includes(term)
        || (r.iid || '').toLowerCase().includes(term)
        || (r.location || '').toLowerCase().includes(term)
        || (r.mat || '').toLowerCase().includes(term)
        || (r.col || '').toLowerCase().includes(term);
    // A row passes the current search/form and every active column filter — except,
    // optionally, one column (so that column's own dropdown can still offer all of
    // its values consistent with the *other* filters).
    const stockOnly = view === 'list' && inStockOnly;
    const belowFilter = tab === 'id' && belowOnly;
    const passes = (r, exceptKey) => matchForm(r) && matchTerm(r)
        && (!stockOnly || rowQty(r).kg > 0)
        && (!belowFilter || num(r.avail) < -ROLL_EPS)
        && activeColFilters.every(([k, vals]) => k === exceptKey || vals.includes(colValue(r, k)));

    const filtered = rows
        .filter((r) => passes(r, null))
        // Primary: weight (or bundles for piece items), descending. When weight
        // ties — notably at 0 — fall back to bundle count, descending.
        .sort((a, b) => (sortVal(b) - sortVal(a)) || (num(b.bundles) - num(a.bundles)));

    // Distinct forms present in the current dataset (for the type filter chips).
    const FORM_ORDER = ['roll', 'sheet', 'modelsheet', 'bottompattysheet', 'dcut', 'ucut', 'wcut',
        'handlebag', 'pressingboxbag', 'sidepatty', 'bottompatty', 'manualhandle', 'readymadehandle',
        'pressinghandle', 'box'];
    const presentForms = FORM_ORDER.filter((f) => rows.some((r) => itemForm(r.itype, r.name) === f));

    // Each column's options are the values present in rows passing the OTHER active
    // filters — so dropdowns only ever offer selections that yield results.
    const distinctVals = (key) => [...new Set(
        rows.filter((r) => passes(r, key)).map((r) => colValue(r, key)).filter((v) => v !== '' && v !== '—')
    )].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const colOptions = {
        item: distinctVals('item'), mat: distinctVals('mat'), col: distinctVals('col'),
        gsm: distinctVals('gsm'), location: distinctVals('location'), size: distinctVals('size')
    };
    // Toggle a value in a column's selection; clear empties the whole column.
    const toggleColFilter = (key, val) => setColFilters((f) => {
        const cur = f[key] || [];
        return { ...f, [key]: cur.includes(val) ? cur.filter((x) => x !== val) : [...cur, val] };
    });
    const clearColFilter = (key) => setColFilters((f) => ({ ...f, [key]: [] }));

    const totalAvailable = filtered.reduce((sum, r) => sum + rowQty(r).kg, 0);
    // Rolls booked out more than they held. The totals count them as 0, so they
    // are called out here rather than left to make two totals disagree.
    const belowZero = tab === 'id' ? rollsBelowZero(rows) : [];
    const belowZeroKg = belowZero.reduce((s, r) => s + num(r.avail), 0);
    // Piece totals shown next to the kg total, one per unit (sheets, bundles).
    // A unit is marked derived when any contributing line's count came from kg.
    const countTotals = filtered.reduce((acc, r) => {
        const c = rowCount(r);
        if (!c) return acc;
        const t = acc[c.unit] || (acc[c.unit] = { count: 0, derived: false });
        t.count += c.count;
        if (c.derived) t.derived = true;
        return acc;
    }, {});

    // List/table view benefits from extra width on desktop.
    const wrap = view === 'list' ? 'max-w-6xl' : 'max-w-3xl';

    const actionableAck = ownerExempt ? pendingAck : pendingAck - pendingOwn;

    return (
        <div className="min-h-screen bg-slate-50 flex flex-col">
            <header className="bg-white border-b border-slate-200 sticky top-0 z-10 px-3 py-2.5">
                <div className={`${wrap} mx-auto flex flex-col gap-2.5`}>
                    {/* Wraps rather than overflows. Every control is shrink-0, so
                        without this the row is as wide as its buttons and a narrow
                        screen scrolls the whole page sideways -- not just the
                        header. Wrapping only takes effect when it would otherwise
                        not fit, so nothing changes on a wider screen. */}
                    <div className="flex flex-wrap items-center gap-2">
                        <Button variant="ghost" onClick={onBack} className="!px-2 shrink-0">
                            <ArrowLeft size={20} />
                        </Button>
                        <div className="w-8 h-8 bg-teal-600 rounded-lg flex items-center justify-center text-white shrink-0">
                            <Warehouse size={18} />
                        </div>
                        <div className="min-w-0 flex-1">
                            <h1 className="font-bold text-slate-800 leading-tight truncate">Inventory</h1>
                            <p className="text-xs text-slate-500 truncate">Current stock from transactions</p>
                        </div>
                        {/* Card / table view toggle */}
                        <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden shrink-0">
                            <button
                                onClick={() => setView('grid')}
                                title="Card view"
                                className={`px-2.5 py-1.5 transition-colors ${view === 'grid' ? 'bg-teal-50 text-teal-700' : 'text-slate-500 hover:bg-slate-50'}`}
                            >
                                <LayoutGrid size={18} />
                            </button>
                            <button
                                onClick={() => setView('list')}
                                title="Table view"
                                className={`px-2.5 py-1.5 border-l border-slate-200 transition-colors ${view === 'list' ? 'bg-teal-50 text-teal-700' : 'text-slate-500 hover:bg-slate-50'}`}
                            >
                                <List size={18} />
                            </button>
                        </div>
                        <Button variant="secondary" onClick={() => setShowSearch((s) => !s)} className="!px-2.5 shrink-0">
                            <Search size={18} />
                        </Button>
                        {/* By-item-code tab only. The rolls tab already carries its
                            own movements view and a new-stock action, and an eighth
                            control pushed the header wider than a phone -- which
                            scrolls the whole page sideways, not just the header. The
                            two views pair naturally anyway: rolls have roll
                            movements, the godown at large has its ledger. */}
                        {tab === 'code' && (
                            <Button
                                variant="secondary"
                                onClick={() => setLedger(true)}
                                className="!px-2.5 shrink-0"
                                title="Every movement in the godown, in the order it happened"
                            >
                                <ScrollText size={18} />
                            </Button>
                        )}
                        {tab === 'id' && (
                            <Button
                                variant="secondary"
                                onClick={() => setMovements(true)}
                                className="!px-2.5 shrink-0"
                                title="What moved between two dates"
                            >
                                <CalendarRange size={18} />
                            </Button>
                        )}
                        {tab === 'id' && (
                            <Button
                                variant="primary"
                                onClick={() => setNewStock(true)}
                                className="!px-2.5 shrink-0 bg-sky-600 hover:bg-sky-700"
                                title="Book a new roll into the godown"
                            >
                                <PackagePlus size={18} />
                            </Button>
                        )}
                        {(
                            <Button
                                variant="primary"
                                onClick={() => { setScanError(null); setScanning(true); }}
                                className="!px-2.5 shrink-0 bg-teal-600 hover:bg-teal-700"
                                title="Scan a roll label"
                            >
                                <ScanLine size={18} />
                            </Button>
                        )}
                        <Button variant="secondary" onClick={() => refresh(tab, true)} disabled={loading} className="!px-2.5 shrink-0">
                            <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
                        </Button>
                    </div>

                    {showSearch && (
                        <div className="relative">
                            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                            <input
                                type="text"
                                placeholder="Search item, material, colour..."
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                className="w-full pl-9 pr-9 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-teal-500 focus:border-teal-500 outline-none text-sm"
                                autoFocus
                            />
                            {search && (
                                <button onClick={() => setSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
                                    <X size={16} />
                                </button>
                            )}
                        </div>
                    )}

                    {/* Tabs */}
                    <div className="flex gap-2">
                        {TABS.map((t) => (
                            <button
                                key={t.key}
                                onClick={() => { setTab(t.key); setSelectedForm(''); setColFilters({}); }}
                                className={`flex-1 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${tab === t.key
                                    ? 'bg-teal-50 text-teal-700 ring-1 ring-teal-200'
                                    : 'text-slate-600 hover:bg-slate-50'
                                    }`}
                            >
                                {t.label}
                            </button>
                        ))}
                    </div>
                </div>
            </header>

            <main className="flex-1 p-3 overflow-auto">
                <div className={`${wrap} mx-auto`}>
                    {scanError && (
                        <div className="mb-3 p-3 bg-amber-50 text-amber-800 rounded-lg border border-amber-200 flex gap-2 items-start">
                            <AlertCircle size={18} className="mt-0.5 shrink-0" />
                            <div className="flex-1 min-w-0">
                                <p className="text-sm break-words">{scanError}</p>
                            </div>
                            <button onClick={() => setScanError(null)} className="text-amber-500 hover:text-amber-800 shrink-0">
                                <X size={16} />
                            </button>
                        </div>
                    )}

                    {error && (
                        <div className="mb-3 p-3 bg-red-50 text-red-700 rounded-lg border border-red-100 flex gap-2 items-start">
                            <AlertCircle size={18} className="mt-0.5 shrink-0" />
                            <div>
                                <p className="font-medium">Error</p>
                                <p className="text-sm break-words">{error}</p>
                            </div>
                        </div>
                    )}

                    {!loading && rows.length > 0 && presentForms.length > 1 && (
                        <div className="-mx-3 px-3 mb-3 overflow-x-auto no-scrollbar">
                            <div className="flex gap-2 w-max">
                                <FormChip label="All Types" active={selectedForm === ''} onClick={() => setSelectedForm('')} />
                                {presentForms.map((f) => (
                                    <FormChip key={f} label={FORM_LABEL[f]} form={f} active={selectedForm === f} onClick={() => setSelectedForm(f)} />
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Active column-filter chips — always visible in table view so a
                        zero-result filter combo can still be cleared. */}
                    {!loading && (activeColFilters.length > 0 || stockOnly) && (
                        <div className="flex flex-wrap items-center gap-1.5 mb-3">
                            {stockOnly && (
                                <button
                                    onClick={() => setInStockOnly(false)}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium bg-teal-50 text-teal-700 border border-teal-200 hover:bg-teal-100"
                                >
                                    In stock only <X size={11} />
                                </button>
                            )}
                            {activeColFilters.flatMap(([k, vals]) => vals.map((v) => (
                                <button
                                    key={`${k}:${v}`}
                                    onClick={() => toggleColFilter(k, v)}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium bg-teal-50 text-teal-700 border border-teal-200 hover:bg-teal-100"
                                >
                                    {v} <X size={11} />
                                </button>
                            )))}
                            <button onClick={() => { setColFilters({}); setInStockOnly(false); }} className="text-[11px] text-slate-500 hover:text-slate-700 underline px-1">
                                Clear all
                            </button>
                        </div>
                    )}

                    {!loading && (belowZero.length > 0 || belowOnly) && tab === 'id' && (
                        <div className="mb-3 px-3 py-2.5 rounded-xl border border-red-200 bg-red-50 text-red-800 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                            <AlertTriangle size={16} className="shrink-0" />
                            <p className="text-sm flex-1 min-w-[12rem]">
                                {belowZero.length === 0
                                    ? 'No rolls are below zero now.'
                                    : (
                                        <>
                                            <span className="font-semibold">{belowZero.length} roll{belowZero.length !== 1 ? 's are' : ' is'} below zero</span>
                                            {' '}({fmtKg(belowZeroKg)} kg) — booked out more than {belowZero.length !== 1 ? 'they' : 'it'} held,
                                            usually the same reduce entered twice. The total counts {belowZero.length !== 1 ? 'them' : 'it'} as 0.
                                        </>
                                    )}
                            </p>
                            <button
                                type="button"
                                onClick={() => setBelowOnly((v) => !v)}
                                className="text-xs font-semibold px-2.5 py-1 rounded-full bg-white border border-red-200 hover:bg-red-100"
                            >
                                {belowOnly ? 'Show all rolls' : 'Show them'}
                            </button>
                        </div>
                    )}

                    {loading ? (
                        <div className="flex flex-col items-center justify-center h-64 text-slate-400">
                            <Loader2 size={36} className="animate-spin mb-3 text-teal-600" />
                            <p>Loading inventory...</p>
                        </div>
                    ) : filtered.length === 0 ? (
                        <div className="text-center py-16 text-slate-500 bg-white rounded-xl border border-dashed border-slate-300">
                            <Package size={44} className="mx-auto mb-3 text-slate-300" />
                            <p className="text-base font-medium mb-1">No inventory</p>
                            <p className="text-sm">{(term || selectedForm) ? 'No items match your filters.' : 'No stock recorded yet.'}</p>
                        </div>
                    ) : (
                        <>
                            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 mb-2 px-1">
                                <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                                    {filtered.length} item{filtered.length !== 1 ? 's' : ''}
                                    <button
                                        type="button"
                                        onClick={() => downloadAllLabels(filtered)}
                                        disabled={Boolean(bulk)}
                                        title="Download a zip of QR labels for every item listed"
                                        className="ml-2 inline-flex items-center gap-1 normal-case tracking-normal font-medium text-teal-700 hover:text-teal-900 disabled:opacity-50"
                                    >
                                        {bulk
                                            ? <><Loader2 size={12} className="animate-spin" /> {bulk.done}/{bulk.total} labels…</>
                                            : <><Download size={12} /> QR labels (zip)</>}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => downloadRowsCsv(tab, filtered)}
                                        title="Download the listed items as a CSV, filters and all"
                                        className="ml-3 inline-flex items-center gap-1 normal-case tracking-normal font-medium text-teal-700 hover:text-teal-900"
                                    >
                                        <Download size={12} /> CSV
                                    </button>
                                </p>
                                <p className="text-xs text-slate-500">
                                    Total available: <span className="font-semibold text-slate-700">{fmtKg(totalAvailable)} kg</span>
                                    {['bags', 'sheets', 'bundles'].map((u) => countTotals[u] && (
                                        <span key={u}>
                                            {' · '}
                                            <span
                                                className="font-semibold text-slate-700"
                                                title={countTotals[u].derived ? 'Includes counts converted from weight' : undefined}
                                            >
                                                {countTotals[u].derived && <span className="font-normal text-slate-400">≈ </span>}
                                                {fmtCount(countTotals[u].count)} {u}
                                            </span>
                                        </span>
                                    ))}
                                </p>
                            </div>

                            {view === 'list' ? (
                                <InventoryTable
                                    rows={filtered} tab={tab}
                                    colFilters={colFilters} options={colOptions}
                                    onColToggle={toggleColFilter} onColClear={clearColFilter}
                                    inStockOnly={inStockOnly} onToggleInStock={() => setInStockOnly((v) => !v)}
                                    onOpenTxns={setTxnRow}
                                    onAdjust={adjustRow}
                                    onLabel={downloadLabel}
                                    labelFor={labelFor}
                                />
                            ) : tab === 'code' ? (
                                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                                    {filtered.map((r, idx) => {
                                        const q = rowQty(r);
                                        return (
                                            <Card key={`${r.code_ref}-${idx}`} className="p-3 flex flex-col">
                                                <ItemVisual colour={r.col} type={r.itype} name={r.name} />

                                                <p className="text-center text-sm font-semibold text-slate-800 mt-1 leading-tight">
                                                    {typeName(r.mat, r.itype, r.name)}
                                                </p>

                                                <div className="flex items-center justify-center gap-1.5 mt-1 text-[11px] text-slate-500">
                                                    <ColourCell col={r.col} asModel={isModelCode(r)} />
                                                </div>

                                                <div className="flex flex-wrap justify-center gap-1 mt-1.5">
                                                    {r.mat && <Chip>{r.mat}</Chip>}
                                                    {r.gsm && <Chip>{r.gsm} GSM</Chip>}
                                                </div>

                                                <div className="flex flex-wrap justify-center gap-1.5 mt-2">
                                                    {r.location && <Dim>{r.location}</Dim>}
                                                    {r.w && <Dim>W {r.w}″</Dim>}
                                                    {r.h && <Dim>H {r.h}″</Dim>}
                                                </div>

                                                <div className="mt-3 pt-2 border-t border-slate-100 text-center">
                                                    <span className="text-xl font-bold text-teal-700" title={q.derived ? 'Converted from count' : undefined}>
                                                        {q.derived && <span className="text-base font-normal text-slate-400">≈ </span>}
                                                        {fmtKg(q.kg)}
                                                    </span>
                                                    <span className="text-xs text-slate-400"> kg available</span>
                                                    <p className="text-[11px] text-slate-400 mt-0.5">
                                                        {q.hasCount ? `${q.count} ${q.countUnit} · ` : ''}
                                                        <TxnLink count={num(r.cnt)} onClick={() => setTxnRow(r)} />
                                                    </p>
                                                </div>

                                                <div className="mt-2 grid grid-cols-3 gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => adjustRow(r, 'ADD')}
                                                        className="inline-flex items-center justify-center gap-1 py-1.5 rounded-lg border border-emerald-200 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 text-xs font-semibold"
                                                    >
                                                        <Plus size={14} /> Add
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => adjustRow(r, 'LESS')}
                                                        className="inline-flex items-center justify-center gap-1 py-1.5 rounded-lg border border-rose-200 text-rose-700 bg-rose-50 hover:bg-rose-100 text-xs font-semibold"
                                                    >
                                                        <Minus size={14} /> Less
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => downloadLabel(r)}
                                                        title="Download this item's QR label"
                                                        className="inline-flex items-center justify-center gap-1 py-1.5 rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50 text-xs font-semibold"
                                                    >
                                                        {labelFor === (r.code_ref ?? r.item_ref)
                                                            ? <Loader2 size={14} className="animate-spin" />
                                                            : <><QrCode size={14} /> QR</>}
                                                    </button>
                                                </div>
                                            </Card>
                                        );
                                    })}
                                </div>
                            ) : (
                                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                                    {filtered.map((r, idx) => (
                                        <Card key={`${r.code_ref}-${r.iid ?? idx}`} className="p-3 flex flex-col">
                                            {/* Roll Item ID highlighted */}
                                            <div className="flex justify-center mb-1.5">
                                                <CopyId
                                                    value={r.iid}
                                                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-sm font-extrabold text-teal-800 bg-teal-100 ring-1 ring-teal-300 hover:bg-teal-200"
                                                >
                                                    <span className="truncate">Roll #{r.iid || '—'}</span>
                                                </CopyId>
                                            </div>

                                            <ItemVisual colour={r.col} type={r.itype} name={r.name} />

                                            <p className="text-center text-sm font-semibold text-slate-800 mt-1 leading-tight">
                                                {typeName(r.mat, r.itype, r.name)}
                                            </p>

                                            <div className="flex items-center justify-center gap-1.5 mt-1 text-[11px] text-slate-500">
                                                <span className="w-3 h-3 rounded-full border border-slate-300 shrink-0" style={{ background: colourToCss(r.col) }} />
                                                <span className="truncate">{r.col || '—'}</span>
                                            </div>

                                            <div className="flex flex-wrap justify-center gap-1 mt-1.5">
                                                {r.gsm && <Chip>{r.gsm} GSM</Chip>}
                                            </div>

                                            <div className="flex flex-wrap justify-center gap-1.5 mt-2">
                                                {r.location && <Dim>{r.location}</Dim>}
                                                {r.w && <Dim>W {r.w}″</Dim>}
                                                {r.h && <Dim>H {r.h}″</Dim>}
                                            </div>

                                            <div className="mt-3 pt-2 border-t border-slate-100 text-center">
                                                <span className="text-xl font-bold text-teal-700">{fmtKg(r.avail)}</span>
                                                <span className="text-xs text-slate-400"> kg available</span>
                                                <p className="text-[11px] text-slate-400 mt-0.5">
                                                    Initial {fmtKg(r.initial)} kg · <TxnLink count={num(r.cnt)} onClick={() => setTxnRow(r)} />
                                                </p>
                                            </div>

                                            {/* Same booking actions as the table's Stock column. */}
                                            <div className="mt-2 grid grid-cols-3 gap-2">
                                                <button
                                                    type="button"
                                                    onClick={() => adjustRow(r, 'ADD')}
                                                    className="inline-flex items-center justify-center gap-1 py-1.5 rounded-lg border border-emerald-200 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 text-xs font-semibold"
                                                >
                                                    <Plus size={14} /> Add
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => adjustRow(r, 'LESS')}
                                                    className="inline-flex items-center justify-center gap-1 py-1.5 rounded-lg border border-rose-200 text-rose-700 bg-rose-50 hover:bg-rose-100 text-xs font-semibold"
                                                >
                                                    <Minus size={14} /> Less
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => downloadLabel(r)}
                                                    title="Download this item's QR label"
                                                    className="inline-flex items-center justify-center gap-1 py-1.5 rounded-lg border border-slate-200 text-slate-600 bg-white hover:bg-slate-50 text-xs font-semibold"
                                                >
                                                    {labelFor === (r.code_ref ?? r.item_ref)
                                                        ? <Loader2 size={14} className="animate-spin" />
                                                        : <><QrCode size={14} /> QR</>}
                                                </button>
                                            </div>
                                        </Card>
                                    ))}
                                </div>
                            )}
                        </>
                    )}
                </div>
            </main>

            {/* Urgent action: stock booked but not yet counted. Hidden entirely when
                the queue is empty — there is nothing to open. */}
            {pendingAck > 0 && !ackOpen && (actionableAck > 0 ? (
                <button
                    onClick={() => setAckOpen(true)}
                    title={`${pendingAck} transaction(s) awaiting acknowledgement`}
                    className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 pl-3 pr-4 py-3 rounded-full bg-amber-500 text-white font-semibold shadow-lg shadow-amber-500/30 hover:bg-amber-600 active:scale-95 transition"
                >
                    <span className="relative flex items-center justify-center">
                        <span className="absolute inline-flex w-full h-full rounded-full bg-white/40 animate-ping" />
                        <ShieldAlert size={20} className="relative" />
                    </span>
                    <span className="text-sm">{actionableAck} to acknowledge</span>
                </button>
            ) : (
                // Everything waiting is this person's own: nothing for them to do,
                // so no alarm -- but they can still see what is held up.
                <button
                    onClick={() => setAckOpen(true)}
                    title="Entries you booked, waiting for someone else to acknowledge"
                    className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 pl-3 pr-4 py-3 rounded-full bg-white text-slate-700 ring-1 ring-slate-300 font-semibold shadow-lg hover:bg-slate-50 active:scale-95 transition"
                >
                    <ShieldAlert size={20} className="text-slate-400" />
                    <span className="text-sm">{pendingOwn} waiting on others</span>
                </button>
            ))}

            {ackOpen && (
                <PendingAckModal
                    onClose={() => setAckOpen(false)}
                    onAcknowledged={() => refresh(tab, true)}
                    getHeaders={getHeaders}
                    getUrl={getUrl}
                    teamId={teamId}
                    ownerExempt={ownerExempt}
                />
            )}

            {label && <ItemLabelModal label={label} onClose={closeLabel} />}

            {scanning && (
                <QrScanModal onClose={() => setScanning(false)} onScan={openScannedItem} />
            )}

            {newStock && (
                <NewRollStockModal
                    onClose={() => setNewStock(false)}
                    onSaved={() => refresh(tab, true)}
                    getHeaders={getHeaders}
                    getUrl={getUrl}
                />
            )}

            {ledger && (
                <GodownLedgerModal
                    onClose={() => setLedger(false)}
                    getHeaders={getHeaders}
                    getUrl={getUrl}
                />
            )}

            {movements && (
                <RollMovementsModal
                    onClose={() => setMovements(false)}
                    getHeaders={getHeaders}
                    getUrl={getUrl}
                />
            )}

            {pickingRoll && (
                <RollPickerModal
                    code={pickingRoll.row}
                    mode={pickingRoll.mode}
                    options={pickingRoll.options}
                    onClose={() => setPickingRoll(null)}
                    onPick={(roll) => {
                        setPickingRoll(null);
                        setAdjusting({ row: roll, mode: pickingRoll.mode });
                    }}
                />
            )}

            {adjusting && (
                <StockAdjustModal
                    row={adjusting.row}
                    mode={adjusting.mode}
                    allowModeSwitch={Boolean(adjusting.fromScan)}
                    fromScan={Boolean(adjusting.fromScan)}
                    available={rowQty(adjusting.row).kg}
                    availableCount={rowQty(adjusting.row).count}
                    availableDerived={rowQty(adjusting.row).derived}
                    onClose={() => setAdjusting(null)}
                    onSaved={() => { setAdjusting(null); refresh(tab, true); }}
                    getHeaders={getHeaders}
                    getUrl={getUrl}
                />
            )}

            {txnRow && (
                <InventoryTxnModal
                    row={txnRow}
                    qty={rowQty(txnRow)}
                    onClose={() => setTxnRow(null)}
                    getHeaders={getHeaders}
                    getUrl={getUrl}
                />
            )}
        </div>
    );
};

export default InventoryView;
