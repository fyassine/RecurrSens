import { ChevronDown, ChevronRight } from 'lucide-react';

export default function ToggleButton({
  open,
  onToggle,
  label,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  label?: string;
  children: React.ReactNode;
}) {
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      // Inline: the unlayered global button font beats Tailwind's layered utilities.
      style={{ fontSize: 12, lineHeight: 1.3 }}
      aria-expanded={open}
      aria-label={label}
      onClick={onToggle}
      className="flex min-h-8 w-full cursor-pointer items-center gap-1 border-0 bg-transparent px-1 text-left text-xs text-[var(--app-primary)]"
    >
      <Icon size={14} className="shrink-0" aria-hidden />
      {children}
    </button>
  );
}
