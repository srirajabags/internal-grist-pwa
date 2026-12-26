import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Loader2 } from 'lucide-react';
import { printingSheet } from '../domain/printing/printingSheet';
import useDesignShots from '../hooks/useDesignShots';
import RowCard from './PrintingRowCard';

const fmt = (n) => (n == null ? '' : Number(n).toLocaleString('en-IN'));

const cell = (row, key) => {
    const v = row[key];
    if (key === 'shop') return null;
    if (key === 'orderId') return <>{row.orderId}<div className="text-slate-500">({row.subOrderId})</div></>;
    if (key === 'bags' && v != null) return `${row.bagsApprox ? '~' : ''}${v.toLocaleString('en-IN')}`;
    if (key === 'sheets' && v != null) return v === row.sheetsTotal ? v.toLocaleString('en-IN') : `${v.toLocaleString('en-IN')} + ${v.toLocaleString('en-IN')}`;
    if (key === 'kgs' && v != null) return v;
    if (v == null) return '';
    return String(v);
};

// The printing list of one press, read on the phone or the computer. Nothing is
// printed on paper: the operator enters the figures in the app (user, 23 Dec 2026).
// `title` names it (the batch, or the plan it will become); `subOrders` are its
// orders in any order -- the sheet sorts them.
const PrintingListSheet = ({ machine, title, subOrders, runSql, getHeaders, getUrl, onClose }) => {
    const sheet = useMemo(() => printingSheet(machine, subOrders), [machine, subOrders]);
    const ids = useMemo(() => sheet.rows.map((r) => r.subOrderId), [sheet]);
    const { shots, loading } = useDesignShots(ids, runSql, getHeaders, getUrl);
    const given = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    const [big, setBig] = useState(null);

    return createPortal(
        <div className="printing-list-root fixed inset-0 z-50 bg-white overflow-auto">
            <div className="sticky top-0 bg-white border-b border-slate-200 px-3 py-2 flex items-center gap-2">
                <button onClick={onClose} className="p-2 rounded-lg hover:bg-slate-100"><X size={20} /></button>
                <div className="flex-1 min-w-0 text-sm font-semibold text-slate-800 truncate">{title}</div>
                {loading && <span className="text-xs text-slate-500 flex items-center gap-1"><Loader2 size={14} className="animate-spin" /> pictures</span>}
            </div>

            <div className="p-3 text-slate-900">
                <div className="flex flex-wrap items-end justify-between gap-2 border-b-2 border-slate-800 pb-1 mb-1">
                    <div>
                        <div className="text-lg font-bold">{machine} — printing list</div>
                        <div className="text-xs">Factory dates {sheet.from}{sheet.to && sheet.to !== sheet.from ? ` to ${sheet.to}` : ''} · {title}</div>
                    </div>
                    <div className="text-xs text-right">
                        <div>Given date: <b>{given}</b></div>
                    </div>
                </div>
                {sheet.approxBags && (
                    <p className="text-[10px] text-slate-600 mb-1">~ bags worked out from the cloth weight, not from the office pieces-per-kg chart.</p>
                )}
                <div className="list-cards md:hidden space-y-2">
                    {sheet.rows.map((row) => <RowCard key={row.subOrderId} row={row} pics={shots.get(row.subOrderId)} />)}
                    <div className="text-sm font-bold text-right px-1">
                        Total {[sheet.totals.sheets ? `${fmt(sheet.totals.sheets)} sheets` : null, sheet.totals.bags ? `${fmt(sheet.totals.bags)} bags` : null, sheet.totals.kgs ? `${sheet.totals.kgs} kg` : null].filter(Boolean).join(' · ')}
                    </div>
                </div>
                <table className="list-table hidden md:table w-full border-collapse text-[11px] leading-tight">
                    <thead>
                        <tr>
                            {sheet.columns.map((c) => <th key={c.key} className="border border-slate-700 px-1 py-0.5 text-left align-bottom">{c.label}</th>)}
                        </tr>
                    </thead>
                    <tbody>
                        {sheet.rows.map((row) => (
                            <tr key={row.subOrderId}>
                                {sheet.columns.map((c) => {
                                    if (c.key === 'design') {
                                        const pics = shots.get(row.subOrderId) || [];
                                        return (
                                            <td key={c.key} className="border border-slate-700 p-0.5 w-[42mm]">
                                                <div className="flex gap-0.5">
                                                    {pics.map((src) => (
                                                        <button key={src} type="button" onClick={() => setBig(src)} style={{ maxWidth: `${Math.floor(40 / pics.length)}mm` }}>
                                                            <img src={src} alt="Design OK" className="max-h-[30mm] max-w-full object-contain" />
                                                        </button>
                                                    ))}
                                                </div>
                                            </td>
                                        );
                                    }
                                    if (c.key === 'shop') {
                                        return (
                                            <td key={c.key} className="border border-slate-700 px-1 py-0.5 max-w-[46mm]">
                                                <div className="font-semibold">{row.shop}</div>
                                                <div>{row.city}{row.urgent && <b className="ml-1">URGENT</b>}</div>
                                            </td>
                                        );
                                    }
                                    return <td key={c.key} className={`border border-slate-700 px-1 py-0.5 ${['bags', 'kgs', 'sheets', 'plates', 'gsm', 'no'].includes(c.key) ? 'text-right tabular-nums' : ''}`}>{cell(row, c.key)}</td>;
                                })}
                            </tr>
                        ))}
                        <tr className="font-bold">
                            {sheet.columns.map((c, i) => (
                                <td key={c.key} className="border border-slate-700 px-1 py-0.5 text-right tabular-nums">
                                    {i === 2 ? 'Total' : c.key === 'bags' ? sheet.totals.bags.toLocaleString('en-IN')
                                        : c.key === 'kgs' ? sheet.totals.kgs
                                            : c.key === 'sheets' ? sheet.totals.sheets.toLocaleString('en-IN') : ''}
                                </td>
                            ))}
                        </tr>
                    </tbody>
                </table>
            </div>
            {big && (
                <button type="button" onClick={() => setBig(null)} className="fixed inset-0 z-[60] bg-black/90 flex items-center justify-center p-2">
                    <img src={big} alt="Design OK" className="max-w-full max-h-full object-contain" />
                </button>
            )}
        </div>,
        document.body
    );
};

export default PrintingListSheet;
