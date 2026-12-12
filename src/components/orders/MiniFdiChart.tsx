import type { OrderItem } from '../../services/db';

const Q1 = ['18', '17', '16', '15', '14', '13', '12', '11'];
const Q2 = ['21', '22', '23', '24', '25', '26', '27', '28'];
const Q4 = ['48', '47', '46', '45', '44', '43', '42', '41'];
const Q3 = ['31', '32', '33', '34', '35', '36', '37', '38'];

export function MiniFdiChart({ items }: { items: OrderItem[] }) {
    const selected = new Set<string>();
    for (const item of items || []) {
        for (const raw of item.teethNumbers || []) {
            const t = String(raw).trim();
            if (t === 'Upper') {
                [...Q1, ...Q2].forEach(x => selected.add(x));
            } else if (t === 'Lower') {
                [...Q4, ...Q3].forEach(x => selected.add(x));
            } else {
                selected.add(t);
            }
        }
    }

    const renderTooth = (t: string) => {
        const active = selected.has(t);
        return (
            <span
                key={t}
                className={`w-5 h-5 rounded text-[9.5px] font-mono tabular-nums flex items-center justify-center ${
                    active
                        ? 'bg-[#2a70ab] text-white font-bold shadow-xs'
                        : 'bg-white text-slate-400 border border-[#dce1e6]/70'
                }`}
            >
                {t}
            </span>
        );
    };

    return (
        <div dir="ltr" className="p-2.5 rounded-xl bg-[#f8fafc] border border-[#dce1e6] overflow-x-auto scrollbar-hide">
            <div className="min-w-[340px] space-y-1">
                <div className="flex items-center justify-center gap-0.5">
                    <div className="flex gap-0.5">{Q1.map(renderTooth)}</div>
                    <div className="w-px h-5 bg-slate-300 mx-1" />
                    <div className="flex gap-0.5">{Q2.map(renderTooth)}</div>
                </div>
                <div className="h-px bg-slate-300 w-full" />
                <div className="flex items-center justify-center gap-0.5">
                    <div className="flex gap-0.5">{Q4.map(renderTooth)}</div>
                    <div className="w-px h-5 bg-slate-300 mx-1" />
                    <div className="flex gap-0.5">{Q3.map(renderTooth)}</div>
                </div>
            </div>
        </div>
    );
}
