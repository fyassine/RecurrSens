import { useState } from 'react';
import { collapse } from '../../../lib/weekPlan';
import ToggleButton from './ToggleButton';

export default function CollapsibleList<T>({
  items,
  max,
  name,
  moreText,
  className = '',
  toggleClassName = '',
  children,
}: {
  items: T[];
  max: number;
  /** The column, for the button's accessible name. */
  name: string;
  moreText: (hidden: number) => string;
  className?: string;
  toggleClassName?: string;
  /** Renders one keyed `li`. */
  children: (item: T) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { shown, hidden } = collapse(items, max);
  const text = open ? 'Weniger' : moreText(hidden);

  return (
    <>
      <ul className={`m-0 list-none p-0 ${className}`}>{(open ? items : shown).map(children)}</ul>
      {hidden > 0 && (
        <div className={`w-full ${toggleClassName}`}>
          <ToggleButton open={open} onToggle={() => setOpen((v) => !v)} label={`${text} (${name})`}>
            {text}
          </ToggleButton>
        </div>
      )}
    </>
  );
}
