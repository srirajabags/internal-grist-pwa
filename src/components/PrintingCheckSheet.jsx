import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, CheckCircle2, Clock, Loader2, Pencil, Save } from 'lucide-react';
import RowCard from './PrintingRowCard';
import { printingSheet } from '../domain/printing/printingSheet';
import { checkFields, checkProblems, checkFromFigures, enteredFigures, isRowSaved } from '../domain/printing/printingEntry';

// The checking area's screen for an ink job (user, 26 Dec 2026): each printed
// shop's misprint and wastage, saved shop by shop and once. A shop not printed
// yet is shown waiting. Shops still to check come first.
const PrintingCheckSheet = ({ machine, job, canCorrect, savingRow, onClose, onSave }) => {
    const sheet = useMemo(() => printingSheet(machine, job.outputs.flatMap((o) => o.subOrders.slice(0, 1))), [machine, job]);
    const rowBySo = new Map(sheet.rows.map((r) => [r.subOrderId, r]));
    const [rows, setRows] = useState({});
    const [tried, setTried] = useState(() => new Set());
    const rank = (out) => (out.checked ? 2 : isRowSaved(machine, out) ? 0 : 1);
    const outputs = [...job.outputs].sort((a, b) => rank(a) - rank(b));
    const drop = (id) => setRows((prev) => { const next = { ...prev }; delete next[id]; return next; });
    const save = async (out) => {
        setTried((prev) => new Set(prev).add(out.id));
        if (checkProblems(machine, out.subOrders[0], rows[out.id]).length) return;
        if (await onSave(out, rows[out.id])) {
            drop(out.id);
            setTried((prev) => { const next = new Set(prev); next.delete(out.id); return next; });
        }
    };

    return createPortal(
        <div className="fixed inset-0 z-50 bg-slate-50 flex flex-col">
            <div className="bg-white border-b border-slate-200 px-3 py-2 flex items-center gap-2">
                <button onClick={onClose} aria-label="Close" className="p-2 -ml-1 rounded-lg hover:bg-slate-100"><X size={22} /></button>
                <div className="min-w-0 flex-1">
                    <div className="font-semibold text-slate-900 truncate">Checking · {job.colours}</div>
                    <div className="text-xs text-slate-500 truncate">{machine} · {outputs.filter((o) => o.checked).length} of {outputs.length} shops checked</div>
                </div>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-3 max-w-xl w-full mx-auto">
                {outputs.map((out) => {
                    const so = out.subOrders[0];
                    const printed = isRowSaved(machine, out);
                    const editing = printed && (!out.checked || (canCorrect && Boolean(rows[out.id])));
                    const saving = savingRow === out.id;
                    const problems = tried.has(out.id) ? checkProblems(machine, so, rows[out.id]) : [];
                    return (
                        <RowCard key={out.id} row={rowBySo.get(so?.id) || { no: '', shop: out.shop, city: out.city }} done={out.checked && !editing}>
                            {!printed ? (
                                <p className="flex items-center gap-2 rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-600"><Clock size={16} className="shrink-0" /> Not printed yet</p>
                            ) : (
                                <div className="rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700 tabular-nums">
                                    {enteredFigures(machine, editing ? { ...out, checked: false, figures: { ...out.figures, Misprint_Bags: 0, Misprint_Weight_Kg_: 0, Wastage_Weight_Kg_: 0 } } : out)
                                        .map((f, i) => <span key={f.label}>{i > 0 && ' · '}{f.label} <b>{f.value}</b></span>)}
                                </div>
                            )}
                            {editing && (
                                <>
                                    <div className="grid grid-cols-2 gap-2 pt-1">
                                        {checkFields(machine, so).map((f) => (
                                            <label key={f.key} className="text-xs font-medium text-slate-600">
                                                {f.label}
                                                <input
                                                    inputMode={f.kind === 'count' ? 'numeric' : 'decimal'} disabled={saving}
                                                    value={rows[out.id]?.[f.key] ?? ''}
                                                    onChange={(e) => setRows((prev) => ({ ...prev, [out.id]: { ...prev[out.id], [f.key]: e.target.value } }))}
                                                    className="mt-1 w-full border border-slate-300 rounded-lg px-3 py-3 text-lg text-slate-900 tabular-nums focus:border-indigo-500 focus:outline-none"
                                                />
                                            </label>
                                        ))}
                                    </div>
                                    {problems.map((p) => <p key={p} className="text-xs text-rose-600 first-letter:uppercase">{p}</p>)}
                                    <div className="flex gap-2">
                                        {out.checked && (
                                            <button type="button" disabled={saving} onClick={() => drop(out.id)} className="px-4 py-3 rounded-lg border border-slate-300 text-slate-700 text-sm font-semibold">Cancel</button>
                                        )}
                                        <button type="button" disabled={Boolean(savingRow)} onClick={() => save(out)}
                                            className="flex-1 flex items-center justify-center gap-2 py-3 rounded-lg bg-indigo-600 text-white text-sm font-semibold disabled:opacity-60">
                                            {saving ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />} {saving ? 'Saving…' : 'Save this shop'}
                                        </button>
                                    </div>
                                </>
                            )}
                            {out.checked && !editing && (
                                <div className="flex items-center gap-2 text-sm text-emerald-800">
                                    <CheckCircle2 size={16} className="shrink-0" /> <b className="flex-1">Checked</b>
                                    {canCorrect && (
                                        <button type="button" onClick={() => setRows((prev) => ({ ...prev, [out.id]: checkFromFigures(machine, out) }))}
                                            className="flex items-center gap-1 px-2 py-2 text-xs font-semibold text-slate-700"><Pencil size={14} /> Edit</button>
                                    )}
                                </div>
                            )}
                        </RowCard>
                    );
                })}
            </div>
        </div>,
        document.body
    );
};

export default PrintingCheckSheet;
