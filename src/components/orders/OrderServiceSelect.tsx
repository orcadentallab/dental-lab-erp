import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Layers } from 'lucide-react';
import clsx from 'clsx';
import type { Service } from '../../services/db';
import { useAnchoredPopover, useDismissOnOutside } from '../ui/usePopover';

export type OrderServiceGroup = {
    id: string;
    name: string;
    services: Pick<Service, 'id' | 'name'>[];
};

export default function OrderServiceSelect({ groups, value, inactive, onChange }: {
    groups: OrderServiceGroup[];
    value: string;
    inactive: boolean;
    onChange: (value: string) => void;
}) {
    const [open, setOpen] = useState(false);
    const [highlightedId, setHighlightedId] = useState('');
    const triggerRef = useRef<HTMLButtonElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const typeahead = useRef({ query: '', time: 0 });
    const listId = useId();
    const options = useMemo(() => groups.flatMap(group => group.services), [groups]);
    const selectedIndex = options.findIndex(service => service.name === value);
    const highlightedIndex = options.findIndex(service => service.id === highlightedId);
    const style = useAnchoredPopover(open, triggerRef, { minWidth: 300, maxHeight: 340 });

    const close = useCallback(() => {
        setOpen(false);
        setHighlightedId('');
        typeahead.current = { query: '', time: 0 };
    }, []);
    useDismissOnOutside(open, close, [triggerRef, listRef]);

    useEffect(() => {
        if (open && highlightedId) {
            document.getElementById(`${listId}-${highlightedId}`)?.scrollIntoView({ block: 'nearest' });
        }
    }, [highlightedId, listId, open]);

    function openAt(index: number) {
        if (!options.length) return;
        setHighlightedId(options[index]?.id ?? '');
        setOpen(true);
    }

    function choose(name: string) {
        if (name !== value) onChange(name);
        close();
        triggerRef.current?.focus();
    }

    function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
        const key = event.key;
        if (key === 'ArrowDown' || key === 'ArrowUp') {
            event.preventDefault();
            const step = key === 'ArrowDown' ? 1 : -1;
            const first = selectedIndex >= 0 ? selectedIndex : step === 1 ? 0 : options.length - 1;
            openAt(open ? Math.max(0, Math.min(highlightedIndex + step, options.length - 1)) : first);
            return;
        }
        if (key === 'Home' || key === 'End') {
            event.preventDefault();
            openAt(key === 'Home' ? 0 : options.length - 1);
            return;
        }
        if ((key === 'Enter' || key === ' ') && open) {
            event.preventDefault();
            const service = options[highlightedIndex];
            if (service) choose(service.name);
            return;
        }
        if (key.length !== 1 || key === ' ' || event.ctrlKey || event.metaKey || event.altKey) return;

        const now = Date.now();
        const previousQuery = now - typeahead.current.time < 650 ? typeahead.current.query : '';
        const query = previousQuery + key.toLowerCase();
        typeahead.current = { query, time: now };
        const index = options.findIndex(service => service.name.toLowerCase().startsWith(query));
        if (index >= 0) {
            event.preventDefault();
            openAt(index);
        }
    }

    return (
        <>
            <button
                ref={triggerRef}
                type="button"
                role="combobox"
                aria-label="Select Service Type"
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-controls={open ? listId : undefined}
                aria-activedescendant={open && highlightedIndex >= 0 ? `${listId}-${highlightedId}` : undefined}
                disabled={!options.length}
                onClick={() => open ? close() : openAt(Math.max(0, selectedIndex))}
                onBlur={event => { if (!listRef.current?.contains(event.relatedTarget)) close(); }}
                onKeyDown={handleKeyDown}
                className={clsx(
                    'flex min-h-10 w-full items-center justify-between gap-2 rounded-lg border bg-white px-2.5 text-sm font-semibold shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-cyan-600 disabled:cursor-default',
                    open ? 'border-cyan-500' : 'border-slate-300 enabled:hover:border-slate-400',
                    value ? 'text-slate-800' : 'text-slate-500',
                )}
            >
                <span dir="auto" className="truncate">{value ? value + (inactive ? ' (غير فعالة)' : '') : 'اختر الخدمة'}</span>
                <ChevronDown aria-hidden="true" size={16} className={clsx('shrink-0 text-slate-500', open && 'rotate-180')} />
            </button>
            {open && createPortal(
                <div
                    ref={listRef}
                    id={listId}
                    role="listbox"
                    aria-label="الخدمات"
                    dir="ltr"
                    tabIndex={-1}
                    style={style}
                    className="overflow-y-auto overscroll-contain rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl shadow-slate-900/15"
                >
                    {groups.map(group => (
                        <div key={group.id} role="group" aria-labelledby={`${listId}-group-${group.id}`} className="pb-1.5 last:pb-0">
                            <div
                                id={`${listId}-group-${group.id}`}
                                className="sticky top-0 z-10 flex items-center gap-2 rounded-md border border-slate-200 bg-slate-100 px-2.5 py-1.5 text-xs font-bold uppercase tracking-wide text-slate-600"
                            >
                                <Layers size={14} aria-hidden="true" className="shrink-0 text-cyan-700" />
                                <bdi>{group.name}</bdi>
                            </div>
                            <div className="space-y-0.5 pt-0.5">
                                {group.services.map(service => {
                                    const selected = service.name === value;
                                    const highlighted = service.id === highlightedId;
                                    return (
                                        <div
                                            key={service.id}
                                            id={`${listId}-${service.id}`}
                                            role="option"
                                            aria-selected={selected}
                                            onMouseDown={event => event.preventDefault()}
                                            onClick={() => choose(service.name)}
                                            className={clsx(
                                                'flex min-h-9 scroll-mt-8 cursor-pointer items-center justify-between gap-2 rounded-md py-1.5 pl-8 pr-2.5 text-sm',
                                                selected ? 'bg-cyan-100 font-semibold text-cyan-950' : 'text-slate-800 hover:bg-slate-50',
                                                highlighted && (selected ? 'ring-1 ring-inset ring-cyan-400' : 'bg-slate-100'),
                                            )}
                                        >
                                            <bdi>{service.name}</bdi>
                                            {selected && <Check size={16} aria-hidden="true" className="shrink-0 text-cyan-700" />}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    ))}
                </div>,
                document.body,
            )}
        </>
    );
}
