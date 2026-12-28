import React from 'react';
import { factoryDays } from '../domain/printing/machinePlan';

const text = (day, year) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const CHIP = 'inline-block rounded-md bg-amber-100 text-amber-900 ring-1 ring-amber-300 px-1.5 py-0.5 text-[11px] font-bold whitespace-nowrap';

// The factory date, marked so it stands out: it is the date the office and the
// floor speak of (user, 28 Dec 2026). `value` is a Grist date.
export const FactoryDate = ({ value }) => (Number(value) > 0
    ? <span className={CHIP}>Factory {text(new Date(Number(value) * 1000).toISOString().slice(0, 10))}</span> : null);

// The factory dates in a batch, with how many orders each has.
export const FactoryDays = ({ orders, most }) => {
    const { days, others } = factoryDays(orders, most);
    if (!days.length) return null;
    return (
        <span className="flex flex-wrap items-center gap-1">
            <span className="text-[11px] font-semibold text-amber-900">Factory dates</span>
            {days.map(({ day, orders: n }) => <span key={day} className={CHIP}>{text(day)} · {n}</span>)}
            {others > 0 && <span className="text-[11px] text-slate-500">other dates · {others}</span>}
        </span>
    );
};
