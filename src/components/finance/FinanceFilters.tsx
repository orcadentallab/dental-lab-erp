/* eslint-disable react-refresh/only-export-components */
import React from 'react';
import clsx from 'clsx';


export type FilterType = 'day' | 'week' | 'last7' | 'last30' | 'month' | 'year' | 'all';

interface DateFilterProps {
    activeFilter: FilterType;
    onFilterChange: (filter: FilterType) => void;
    rollingPeriods?: boolean;
}

export const DateFilter: React.FC<DateFilterProps> = ({ activeFilter, onFilterChange, rollingPeriods = false }) => {
    const currentMonthName = new Intl.DateTimeFormat('ar-EG', { month: 'long' }).format(new Date());
    const filters: { id: FilterType; label: string }[] = [
        { id: rollingPeriods ? 'last7' : 'day', label: rollingPeriods ? 'آخر 7 أيام' : 'يوم' },
        { id: rollingPeriods ? 'last30' : 'week', label: rollingPeriods ? 'آخر 30 يوم' : 'أسبوع' },
        { id: 'month', label: currentMonthName },
        { id: 'all', label: 'الكل' },
    ];

    return (
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-[#dce1e6] bg-[#eef3f7] p-0.5 w-fit">
            {filters.map(f => (
                <button
                    key={f.id}
                    type="button"
                    onClick={() => onFilterChange(f.id)}
                    className={clsx(
                        'px-2.5 py-1 text-xs rounded-md transition-colors',
                        activeFilter === f.id
                            ? 'bg-white text-[#2a70ab] font-bold border border-[#dce1e6]'
                            : 'text-[#42565a] font-semibold hover:text-[#1f2e3c]'
                    )}
                >
                    {f.label}
                </button>
            ))}
        </div>
    );
};

export function filterEntries<T extends { date: string }>(entries: T[], filter: FilterType): T[] {
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

    // Calculate start of week (Saturday as start of week in Egypt/Middle East?)
    // Or Sunday? Standard ISO is Monday. Let's stick to standard 7 days ago for "Week" or simple "Current Week"? 
    // Usually "Week" means "Last 7 Days" or "Current Week". 
    // "Month" means "Current Month".
    // Let's implement "Current X".

    return entries.filter(entry => {
        const entryDate = new Date(entry.date);
        const entryTime = entryDate.getTime();

        switch (filter) {
            case 'last7':
            case 'last30': {
                const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
                start.setDate(start.getDate() - (filter === 'last7' ? 6 : 29));
                const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
                return entryTime >= start.getTime() && entryTime < end.getTime();
            }
            case 'day': {
                const entryStartOfDay = new Date(entryDate.getFullYear(), entryDate.getMonth(), entryDate.getDate()).getTime();
                return entryStartOfDay === startOfDay;
            }
            case 'week': {
                const weekAgo = new Date(now);
                weekAgo.setDate(now.getDate() - 7);
                return entryTime >= weekAgo.getTime();
            }
            case 'month':
                return entryDate.getMonth() === now.getMonth() && entryDate.getFullYear() === now.getFullYear();
            case 'year':
                return entryDate.getFullYear() === now.getFullYear();
            case 'all':
            default:
                return true;
        }
    });
}

export function calculateTotal(entries: { amount: number }[]): number {
    return entries.reduce((sum, entry) => sum + entry.amount, 0);
}
