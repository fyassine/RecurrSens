/** Tabs-like filter with counts. */
export default function SegmentFilter<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string; count: number }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label="Patienten filtern" className="flex flex-wrap gap-x-1">
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className={`flex min-h-9 cursor-pointer items-center gap-1.5 border-0 border-b-2 border-solid bg-transparent px-2 ${
              active
                ? 'border-[var(--app-primary)] font-semibold text-[var(--app-primary)]'
                : 'border-transparent text-[var(--app-text-secondary)] hover:text-[var(--app-text)]'
            }`}
            // Inline: the unlayered global button font beats Tailwind's layered utilities.
            style={{ fontSize: 13 }}
          >
            {o.label}
            <span className="tabular-nums text-[var(--app-text)]">{o.count}</span>
          </button>
        );
      })}
    </div>
  );
}
