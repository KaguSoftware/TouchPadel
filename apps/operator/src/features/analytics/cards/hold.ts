/**
 * Cards held on their skeletons (2026-12-08, as day close): while a tab's
 * reads are on their first load, every card in it (CardShell and the charts
 * on it, Kpi, FigureLine, MixCard) shows its skeleton and every zone holds its
 * one-line answer, so the tab arrives whole rather than card by card. The tab
 * provides the value; a card outside any tab is never held.
 */
import { createContext, useContext, useEffect, useState } from 'react';

export const CardsHeld = createContext(false);

export function useCardsHeld(): boolean {
  return useContext(CardsHeld);
}

/**
 * The tab's first appearance (DESIGN.md "Motion", the third exception,
 * 2026-12-08): the moment the skeletons first release, the charts draw in
 * once (Recharts' own animation, CSS for the rest); a date or filter change
 * afterwards swaps them still, since a click caused it. True from the first
 * render after the first load until ENTRANCE_MS later, then never again for
 * this mount of the tab.
 */
export const ChartsEntering = createContext(false);

export function useChartsEntering(): boolean {
  return useContext(ChartsEntering);
}

/** Long enough for the slowest draw-in (Recharts' 700ms plus its start). */
const ENTRANCE_MS = 1200;

export function useFirstEntrance(held: boolean): boolean {
  const [phase, setPhase] = useState<'waiting' | 'entering' | 'done'>('waiting');
  useEffect(() => {
    if (held || phase !== 'waiting') return;
    setPhase('entering');
  }, [held, phase]);
  useEffect(() => {
    if (phase !== 'entering') return;
    const t = setTimeout(() => setPhase('done'), ENTRANCE_MS);
    return () => clearTimeout(t);
  }, [phase]);
  // Synchronous on the release render itself, so a chart mounting on it
  // mounts with its animation on.
  return !held && phase !== 'done';
}

/**
 * Recharts' animation props for a series: on ('auto', which Recharts 3 turns
 * off under prefers-reduced-motion) only during the entrance, off otherwise.
 */
export function useSeriesAnimation() {
  const entering = useChartsEntering();
  return {
    isAnimationActive: entering ? ('auto' as const) : false,
    animationDuration: 700,
    animationEasing: 'ease-out' as const,
  };
}
