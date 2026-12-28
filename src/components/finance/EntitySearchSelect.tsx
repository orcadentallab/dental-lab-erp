import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronsUpDown, Search } from 'lucide-react';
import clsx from 'clsx';

export interface EntitySearchItem {
    id: string;
    name: string;
    code?: string;
}

interface EntitySearchSelectProps {
    items: EntitySearchItem[];
    value: string;
    onChange: (id: string) => void;
    placeholder?: string;
    searchPlaceholder?: string;
    emptyLabel?: string;
    ariaLabel?: string;
    required?: boolean;
}

export function EntitySearchSelect({
    items,
    value,
    onChange,
    placeholder = 'اختر من القائمة...',
    searchPlaceholder,
    emptyLabel = 'لا توجد نتائج مطابقة',
    ariaLabel,
    required = false,
}: EntitySearchSelectProps) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const containerRef = useRef<HTMLDivElement>(null);

    const hasCodes = useMemo(() => items.some(item => Boolean(item.code)), [items]);

    const selected = useMemo(
        () => items.find(item => item.id === value) || null,
        [items, value]
    );

    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return items;
        return items.filter(item =>
            item.name.toLowerCase().includes(q) ||
            (item.code && item.code.toLowerCase().includes(q))
        );
    }, [items, query]);

    useEffect(() => {
        if (!open) return;
        const onMouseDown = (event: MouseEvent) => {
            if (containerRef.current && event.target instanceof Node && !containerRef.current.contains(event.target)) {
                setOpen(false);
            }
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setOpen(false);
        };
        document.addEventListener('mousedown', onMouseDown);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('mousedown', onMouseDown);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [open]);

    const handleSelect = (id: string) => {
        onChange(id);
        setOpen(false);
        setQuery('');
    };

    return (
        <div className="relative" ref={containerRef}>
            <button
                type="button"
                aria-label={ariaLabel}
                aria-expanded={open}
                onClick={() => setOpen(prev => !prev)}
                className={clsx(
                    'min-h-10 w-full flex items-center justify-between gap-2 rounded-xl border border-[#dce1e6] bg-white px-3 py-2 text-sm text-right transition-colors',
                    'hover:border-[#2a70ab] focus:outline-none focus:ring-2 focus:ring-[#2a70ab]/20 focus:border-[#2a70ab]',
                    !selected ? 'text-[#42565a]' : 'text-[#1f2e3c] font-semibold'
                )}
            >
                <span className="truncate">
                    {selected
                        ? `${selected.name}${selected.code ? ` (${selected.code})` : ''}`
                        : placeholder}
                </span>
                <ChevronsUpDown size={15} className="shrink-0 text-[#42565a]" aria-hidden="true" />
            </button>

            {required && (
                <input
                    tabIndex={-1}
                    aria-hidden="true"
                    className="sr-only"
                    required
                    value={value}
                    onChange={() => {}}
                />
            )}

            {open && (
                <div className="absolute z-40 mt-1.5 w-full overflow-hidden rounded-xl border border-[#dce1e6] bg-white shadow-lg">
                    <div className="border-b border-[#eef3f7] p-2">
                        <div className="relative">
                            <Search size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#42565a]" aria-hidden="true" />
                            <input
                                type="search"
                                autoFocus
                                value={query}
                                onChange={e => setQuery(e.target.value)}
                                placeholder={searchPlaceholder ?? (hasCodes ? 'ابحث بالاسم أو الكود...' : 'ابحث بالاسم...')}
                                className="h-9 w-full rounded-lg border border-[#dce1e6] bg-[#eef3f7]/60 pr-8 pl-2.5 text-xs text-[#1f2e3c] placeholder:text-[#42565a]/60 focus:bg-white focus:border-[#2a70ab] focus:outline-none"
                            />
                        </div>
                    </div>
                    <div className="max-h-56 overflow-y-auto p-1">
                        {filtered.length === 0 ? (
                            <div className="py-4 text-center text-xs text-[#42565a]">{emptyLabel}</div>
                        ) : (
                            filtered.map(item => {
                                const isSelected = item.id === value;
                                return (
                                    <button
                                        key={item.id}
                                        type="button"
                                        onClick={() => handleSelect(item.id)}
                                        className={clsx(
                                            'w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-right text-sm transition-colors',
                                            isSelected
                                                ? 'bg-[#f0f6fb] text-[#2a70ab] font-bold'
                                                : 'text-[#1f2e3c] hover:bg-[#eef3f7]'
                                        )}
                                    >
                                        <span className="truncate">
                                            {item.name}
                                            {item.code && (
                                                <span className="ms-1.5 text-xs font-normal tabular-nums text-[#42565a]">
                                                    ({item.code})
                                                </span>
                                            )}
                                        </span>
                                        {isSelected && <Check size={14} className="shrink-0 text-[#2a70ab]" aria-hidden="true" />}
                                    </button>
                                );
                            })
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
