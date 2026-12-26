import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, CheckCircle2, Clock, Loader2, Pencil, Save } from 'lucide-react';
import RowCard from './PrintingRowCard';
import PrintingDutyBar from './PrintingDutyBar';
import useDesignShots from '../hooks/useDesignShots';
import { printingSheet } from '../domain/printing/printingSheet';
import { entryFields, autoFigures, rowPlates, rowProblems, isRowSaved, rowFromFigures, enteredFigures, unsavedRows, canFinish, canEnter, shopsInWorkOrder } from '../domain/printing/printingEntry';
import { plateLabel } from '../domain/printing/plateSets';

// The operator's screen for an ink job (user, 22 Dec 2026): the rows of the
// printing list, each with the boxes their press records, on a phone. Each shop
// is saved on its own when it is done (user, 23 Dec 2026), and the ink is
// finished once all are. What they type is kept on the phone until saved, so closing the screen or a
// dropped signal does not lose a shift's figures.
const draftKey = (job) => `printing-entry-${job.id}`;
const readDraft = (job) => {
    try { return JSON.parse(localStorage.getItem(draftKey(job)) || 'null'); } catch { return null; }
};
const writeDraft = (job, value) => {
    try { localStorage.setItem(draftKey(job), JSON.stringify(value)); } catch { /* not kept */ }
};
const clearDraft = (job) => {
    try { localStorage.removeItem(draftKey(job)); } catch { /* nothing */ }
};

const PrintingEntrySheet = ({ machine, job, progress, canCorrect, plates, busy, savingRow, onClose, onSaveRow, onFinish, runSql, getHeaders, getUrl }) => {
    // Rows in the list's order; an output from before 22 Dec can hold more
    // than one order, and shows its first.
    const sheet = useMemo(() => printingSheet(machine, job.outputs.flatMap((o) => o.subOrders.slice(0, 1))), [machine, job]);
    const rowBySo = new Map(sheet.rows.map((r) => [r.subOrderId, r]));
    const outputs = shopsInWorkOrder(machine, [...job.outputs].sort((a, b) => (rowBySo.get(a.subOrders[0]?.id)?.no || 999) - (rowBySo.get(b.subOrders[0]?.id)?.no || 999)));
    const { shots } = useDesignShots(sheet.rows.map((r) => r.subOrderId), runSql, getHeaders, getUrl);

    const draft = readDraft(job);
    // Only what is typed and not yet saved, by output; a saved row has an entry
    // here only while it is being corrected.
    const [rows, setRows] = useState(() => draft?.rows || {});
    const [damaged, setDamaged] = useState(() => new Set(draft?.damaged || job.damagedPlates || []));
    const [tried, setTried] = useState(() => new Set());
    const key = job.id;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => { writeDraft(job, { rows, damaged: [...damaged] }); }, [key, rows, damaged]);

    const left = unsavedRows(machine, job).length;
    const correcting = canCorrect ? outputs.filter((o) => isRowSaved(machine, o) && rows[o.id]).length : 0;
    const ready = canFinish(machine, job) && correcting === 0;

    const set = (id, field) => (e) => setRows((prev) => ({ ...prev, [id]: { ...prev[id], [field]: e.target.value } }));
    // Cancelling a correction puts its plates back to what was saved.
    const cancelRow = (out, own) => {
        const saved = new Set(job.damagedPlates || []);
        setDamaged((prev) => {
            const next = new Set(prev);
            for (const p of own) { if (saved.has(p.id)) next.add(p.id); else next.delete(p.id); }
            return next;
        });
        dropRow(out.id);
    };
    const dropRow = (id) => setRows((prev) => { const next = { ...prev }; delete next[id]; return next; });
    const saveRow = async (out) => {
        const row = rows[out.id];
        setTried((prev) => new Set(prev).add(out.id));
        if (rowProblems(machine, out.subOrders[0], row).length) return;
        if (await onSaveRow(out, row, [...damaged])) {
            dropRow(out.id);
            setTried((prev) => { const next = new Set(prev); next.delete(out.id); return next; });
        }
    };
    const toggle = (id) => setDamaged((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });

    return createPortal(
        <div className="fixed inset-0 z-50 bg-slate-50 flex flex-col">
            <div className="bg-white border-b border-slate-200 px-3 py-2 flex items-center gap-2">
                <button onClick={onClose} className="p-2 -ml-1 rounded-lg hover:bg-slate-100"><X size={22} /></button>
                <div className="min-w-0 flex-1">
                    <div className="font-semibold text-slate-900 truncate">{job.colours}</div>
                    <div className="text-xs text-slate-500 truncate">{machine} · {outputs.length - left} of {outputs.length} shops saved</div>
                </div>
            </div>

            <div className="bg-white border-b border-slate-200 px-3 pb-2">
                <div className="max-w-xl mx-auto"><PrintingDutyBar progress={progress} /></div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-3 max-w-xl w-full mx-auto">
                {outputs.map((out) => {
                    const row = rowBySo.get(out.subOrders[0]?.id) || { no: '', shop: out.shop, city: out.city };
                    const so = out.subOrders[0];
                    const fields = entryFields(machine, so);
                    const isSaved = isRowSaved(machine, out);
                    const editing = !isSaved || (canCorrect && Boolean(rows[out.id]));
                    const mine = tried.has(out.id) ? rowProblems(machine, so, rows[out.id]) : [];
                    const own = rowPlates(job, out, plates);
                    const auto = autoFigures(machine, so, rows[out.id]);
                    const savingThis = savingRow === out.id;
                    return (
                        <RowCard key={out.id} row={row} pics={shots.get(row.subOrderId)} done={!editing}>
                            {out.subOrders.length > 1 && (
                                <p className="text-[11px] text-amber-700">This row holds {out.subOrders.length} orders of this shop — enter them together.</p>
                            )}
                            {!canEnter(machine, out) ? (
                                <p className="flex items-center gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800"><Clock size={16} className="shrink-0" /> Waiting for {so?.model === 'STITCHING' ? 'sheets' : 'bags'} to be kept at the printing area</p>
                            ) : editing ? (
                                <>
                                    <div className="grid grid-cols-2 gap-2 pt-1">
                                        {fields.map((f) => (
                                            <label key={f.key} className="text-xs font-medium text-slate-600">
                                                {f.label}
                                                <input
                                                    inputMode={f.kind === 'count' ? 'numeric' : 'decimal'}
                                                    disabled={savingThis}
                                                    value={rows[out.id]?.[f.key] ?? ''}
                                                    onChange={set(out.id, f.key)}
                                                    className="mt-1 w-full border border-slate-300 rounded-lg px-3 py-3 text-lg text-slate-900 tabular-nums focus:border-fuchsia-500 focus:outline-none"
                                                />
                                            </label>
                                        ))}
                                    </div>
                                    {auto.map((f) => (
                                        <div key={f.label} className="flex items-baseline justify-between rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-600">
                                            <span>{f.label} (auto)</span>
                                            <b className="text-lg text-slate-900 tabular-nums">{f.value == null ? '–' : `${f.approx ? '~' : ''}${f.value.toLocaleString('en-IN')}`}</b>
                                        </div>
                                    ))}
                                    {own.map((p) => (
                                        <div key={p.id} role="group" aria-label={`Plate status ${plateLabel(p)}`}>
                                            <div className="text-xs font-medium text-slate-600">Plate status after printing · {plateLabel(p)}</div>
                                            <div className="mt-1 grid grid-cols-2 gap-2">
                                                {[[false, 'Good', 'bg-emerald-600 border-emerald-600'], [true, 'Damaged', 'bg-rose-600 border-rose-600']].map(([bad, label, on]) => (
                                                    <button key={label} type="button" disabled={savingThis} aria-pressed={damaged.has(p.id) === bad}
                                                        onClick={() => { if (damaged.has(p.id) !== bad) toggle(p.id); }}
                                                        className={`py-2.5 rounded-lg border text-sm font-semibold ${damaged.has(p.id) === bad ? `${on} text-white` : 'bg-white border-slate-300 text-slate-600'}`}>
                                                        {label}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    ))}
                                    {mine.map((p) => <p key={p} className="text-xs text-rose-600 first-letter:uppercase">{p}</p>)}
                                    <div className="flex gap-2">
                                        {isSaved && (
                                            <button type="button" disabled={savingThis} onClick={() => cancelRow(out, own)}
                                                className="px-4 py-3 rounded-lg border border-slate-300 text-slate-700 text-sm font-semibold">
                                                Cancel
                                            </button>
                                        )}
                                        <button type="button" disabled={Boolean(savingRow) || busy} onClick={() => saveRow(out)}
                                            className="flex-1 flex items-center justify-center gap-2 py-3 rounded-lg bg-fuchsia-600 text-white text-sm font-semibold disabled:opacity-60">
                                            {savingThis ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
                                            {savingThis ? 'Saving…' : 'Save this shop'}
                                        </button>
                                    </div>
                                </>
                            ) : (
                                <div className="flex items-center gap-2 rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2">
                                    <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />
                                    <div className="flex-1 min-w-0 text-sm text-emerald-900 tabular-nums">
                                        <b>Saved</b>{enteredFigures(machine, out).map((f) => <span key={f.label}> · {f.label} <b>{f.value}</b></span>)}
                                        {own.filter((p) => damaged.has(p.id)).map((p) => <span key={p.id}> · Plate {plateLabel(p)} <b>damaged</b></span>)}
                                    </div>
                                    {canCorrect && (
                                        <button type="button" onClick={() => setRows((prev) => ({ ...prev, [out.id]: rowFromFigures(machine, out) }))}
                                            className="shrink-0 flex items-center gap-1 px-2 py-2 text-xs font-semibold text-slate-700">
                                            <Pencil size={14} /> Edit
                                        </button>
                                    )}
                                </div>
                            )}
                        </RowCard>
                    );
                })}
            </div>

            <div className="bg-white border-t border-slate-200 p-3">
                <div className="max-w-xl mx-auto">
                    {!ready && (
                        <p className="text-xs text-slate-600 mb-2 text-center">
                            {left ? `${left} shop${left === 1 ? '' : 's'} still to save` : 'Save or cancel the shop you are correcting'}, then finish {job.colours}.
                        </p>
                    )}
                    <button
                        disabled={busy || Boolean(savingRow) || !ready}
                        onClick={async () => { if (await onFinish([...damaged])) clearDraft(job); }}
                        className="w-full flex items-center justify-center gap-2 py-3.5 rounded-xl bg-emerald-600 text-white text-base font-semibold disabled:bg-slate-300">
                        {busy ? <Loader2 size={20} className="animate-spin" /> : <CheckCircle2 size={20} />}
                        Finish {job.colours}
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
};

export default PrintingEntrySheet;
