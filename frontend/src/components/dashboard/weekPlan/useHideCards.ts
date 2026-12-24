import { useCallback, useEffect, useRef, useState } from 'react';
import { notifications } from '@mantine/notifications';
import { getActionError, hideFromTimeline } from '../../../api/client';
import type { PlanCard } from '../../../lib/weekPlan';

export const UNDO_MS = 6000;

const save = (card: PlanCard) =>
  hideFromTimeline(
    card.patient,
    card.kind === 'release' ? undefined : [card.entry, ...card.more.map((m) => m.entry)].map((e) => e.session_id),
  );

/**
 * Cards closed by the user. The server is told only once the undo time is over,
 * or when the timeline goes away before that.
 */
export function useHideCards() {
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const timers = useRef(new Map<string, { card: PlanCard; timer: number }>());

  const without = (set: ReadonlySet<string>, key: string) => new Set([...set].filter((k) => k !== key));

  const commit = useCallback((card: PlanCard) => {
    timers.current.delete(card.key);
    setGone((set) => new Set(set).add(card.key));
    setPending((set) => without(set, card.key));
    save(card).catch((err) => {
      setGone((set) => without(set, card.key));
      notifications.show({
        color: 'red',
        message: getActionError(err, `${card.patientId} konnte nicht ausgeblendet werden.`),
      });
    });
  }, []);

  const hide = (card: PlanCard) => {
    timers.current.set(card.key, { card, timer: window.setTimeout(() => commit(card), UNDO_MS) });
    setPending((set) => new Set(set).add(card.key));
  };

  const undo = (card: PlanCard) => {
    window.clearTimeout(timers.current.get(card.key)?.timer);
    timers.current.delete(card.key);
    setPending((set) => without(set, card.key));
  };

  useEffect(() => {
    const waiting = timers.current;
    return () => {
      waiting.forEach(({ card, timer }) => {
        window.clearTimeout(timer);
        void save(card).catch(() => {}); // It shows up again if this fails.
      });
      waiting.clear();
    };
  }, []);

  return { pending, gone, hide, undo };
}

export type HideCards = ReturnType<typeof useHideCards>;
