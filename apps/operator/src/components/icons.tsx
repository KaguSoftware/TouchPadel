/**
 * Inline SVG icon set (24×24, 1.75px stroke, Lucide-style). One consistent
 * family for the whole operator app — no emoji as icons. Each glyph is a path
 * string so a new icon is one line. Icons are decorative by default
 * (`aria-hidden`); pass `label` when an icon stands alone.
 */
import type { CSSProperties } from 'react';
import type { ThemeMode } from '@touch/ui';

const PATHS = {
  calendar: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2',
  today: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  user: 'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  userPlus: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM19 8v6M22 11h-6',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z',
  receipt: 'M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1zM8 7h8M8 11h8M8 15h5',
  card: 'M2 5h20a0 0 0 0 1 0 0v14a0 0 0 0 1 0 0H2a0 0 0 0 1 0 0V5a0 0 0 0 1 0 0zM2 10h20M6 15h4',
  banknote: 'M2 6h20v12H2zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 12h.01M18 12h.01',
  drawer: 'M21 8v13H3V8M1 3h22v5H1zM10 12h4',
  flame: 'M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.06 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.4-2.3 1-3.3.5 1.1 1.5 2.3 2.5 2.3z',
  dashboard: 'M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z',
  box: 'M21 8l-9-5-9 5v8l9 5 9-5V8zM3.3 8.3L12 13l8.7-4.7M12 22V13',
  chart: 'M3 3v18h18M7 16v-5M12 16V8M17 16v-3',
  trendUp: 'M22 7l-8.5 8.5-5-5L2 17M16 7h6v6',
  trendDown: 'M22 17l-8.5-8.5-5 5L2 7M16 17h6v-6',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
  // The mobile app's settings glyph, same path (apps/mobile/src/components/
  // icons.tsx SlidersIcon), so the one thing both apps call "settings" is the
  // one thing both apps draw. Both sets are 24x24 Lucide-style strokes, so it
  // ports as-is.
  sliders: 'M4 6.5h16M4 12h16M4 17.5h16M15.5 4.5v4M8.5 10v4M13 15.5v4',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  // The incident kinds' cards (features/incidents): a first-aid cross, a raised
  // fist (Lucide's hand-fist), a shattered pane of glass.
  medical: 'M7 3h10a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4zM12 8v8M8 12h8',
  fist: 'M12.035 17.012a3 3 0 0 0-3-3l-.311-.002a.72.72 0 0 1-.505-1.229l1.195-1.195A2 2 0 0 1 10.828 11H12a2 2 0 0 0 0-4H9.243a3 3 0 0 0-2.122.879l-2.707 2.707A4.83 4.83 0 0 0 3 14a8 8 0 0 0 8 8h2a8 8 0 0 0 8-8V7a2 2 0 1 0-4 0v2a2 2 0 1 0 4 0M13.888 9.662A2 2 0 0 0 17 8V5a2 2 0 1 0-4 0M9 5a2 2 0 1 0-4 0v5M9 7V4a2 2 0 1 1 4 0v3.268',
  glassBroken: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM11 9l2.5.3.5 2.3-1.8 1.4-2.2-1.2zM11 9l-1-3-1-3M13.5 9.3l1.5-2.8L17 3M14 11.6l3.5.4L21 13M12.2 13l.8 4 1 4M10 11.8l-3.5 1.2L3 15M17.5 12 13 17',
  logOut: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  globe: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z',
  lock: 'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM7 11V7a5 5 0 0 1 10 0v4',
  alert: 'M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01',
  check: 'M20 6L9 17l-5-5',
  checkCircle: 'M22 11.1V12a10 10 0 1 1-5.9-9.1M22 4L12 14.01l-3-3',
  x: 'M18 6L6 18M6 6l12 12',
  chevronStart: 'M15 18l-6-6 6-6',
  chevronEnd: 'M9 18l6-6-6-6',
  chevronDown: 'M6 9l6 6 6-6',
  chevronUp: 'M18 15l-6-6-6 6',
  // A side panel with an arrow into it (close) or out of it (open): the
  // desktop convention for folding a sidebar, so it never reads as a dropdown.
  // Drawn for a start-side panel; RTL mirrors it (MIRRORED below).
  panelClose: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 3v18M16 15l-3-3 3-3',
  panelOpen: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 3v18M13 9l3 3-3 3',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  repeat: 'M17 1l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3',
  ban: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM4.9 4.9l14.2 14.2',
  trash: 'M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6',
  tag: 'M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8zM7 7h.01',
  fileText: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M16 13H8M16 17H8M10 9H8',
  folder: 'M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z',
  upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  table: 'M3 3h18v18H3zM3 9h18M3 15h18M9 3v18',
  // The house with a doorway (Sait, 2026-10-21), from the crash-panel mockup.
  home: 'M3 10l9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  power: 'M18.36 6.64a9 9 0 1 1-12.73 0M12 2v10',
  refresh: 'M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15',
  printer: 'M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6z',
  wifiOff: 'M1 1l22 22M16.7 11.2a10 10 0 0 1 2.9 2M5 12.6a10 10 0 0 1 5.2-2.5M10.7 5a16 16 0 0 1 11.3 4.5M1.4 8.5A16 16 0 0 1 8 4.7M8.5 16.4a6 6 0 0 1 7 0M12 20h.01',
  bell: 'M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0',
  arrowUpRight: 'M7 17L17 7M7 7h10v10',
  // Back and on, drawn for a left-to-right page; RTL mirrors both (MIRRORED below).
  arrowStart: 'M19 12H5M12 19l-7-7 7-7',
  arrowEnd: 'M5 12h14M12 5l7 7-7 7',
  // The keyboard's delete key: a tag pointing back with an × in it (the amount pad's ⌫). RTL mirrors it.
  backspace: 'M20 5H9l-7 7 7 7h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zM18 9l-6 6M12 9l6 6',
  more: 'M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM19 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM5 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
  moreVertical: 'M12 12a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM12 19a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM12 5a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
  split: 'M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5',
  merge: 'M8 6a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 21V8M18 6a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 8a6 6 0 0 1-6 6h-1a6 6 0 0 0-5 3',
  undo: 'M3 7v6h6M21 17a9 9 0 0 0-15-6.7L3 13',
  phone: 'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z',
  mail: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM22 6l-10 7L2 6',
  note: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  star: 'M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z',
  cake: 'M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8M4 16h16M2 21h20M7 8v3M12 8v3M17 8v3M7 4h.01M12 4h.01M17 4h.01',
  layers: 'M12 2l10 5-10 5L2 7zM2 17l10 5 10-5M2 12l10 5 10-5',
  package: 'M16.5 9.4L7.5 4.2M21 16V8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7l7 4a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-1.7zM3.3 7L12 12l8.7-5M12 22V12',
  scale: 'M16 16l3-8 3 8c-.9.7-1.9 1-3 1s-2.1-.3-3-1zM2 16l3-8 3 8c-.9.7-1.9 1-3 1s-2.1-.3-3-1zM7 21h10M12 3v18M3 7h18',
  hourglass: 'M5 22h14M5 2h14M17 22v-4.2a2 2 0 0 0-.6-1.4L12 12l-4.4 4.4a2 2 0 0 0-.6 1.4V22M7 2v4.2a2 2 0 0 0 .6 1.4L12 12l4.4-4.4a2 2 0 0 0 .6-1.4V2',
  qr: 'M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM15 15h2v2h-2zM19 15h2v2h-2zM15 19h2v2h-2zM19 19h2v2h-2z',
  court: 'M3 4h18v16H3zM12 4v16M3 10h4M17 10h4M3 14h4M17 14h4',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4',
  /** The appearance switch into blue mode; `sun` is the way back. */
  moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
  play: 'M5 3l14 9-14 9V3z',
  keyboard: 'M2 6h20a0 0 0 0 1 0 0v12a0 0 0 0 1 0 0H2a0 0 0 0 1 0 0V6a0 0 0 0 1 0 0zM6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8',
  eye: 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  zoomIn: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35M11 8v6M8 11h6',
  /** Three even lines: the stepped wizards' Review row. */
  list: 'M5 6.5h14M5 12h14M5 17.5h14',
  zoomOut: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35M8 11h6',
  eyeOff: 'M17.9 17.9A10 10 0 0 1 12 20c-7 0-11-8-11-8a18 18 0 0 1 5.1-6M9.9 4.2A9 9 0 0 1 12 4c7 0 11 8 11 8a18 18 0 0 1-2.2 3.2M14.1 14.1a3 3 0 1 1-4.2-4.2M1 1l22 22',
  spark: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM5 19l.7 1.8L7.5 21.5l-1.8.7L5 24l-.7-1.8-1.8-.7 1.8-.7z',
  // Diagonal pair, outward/inward — the live floor's own full-view toggle.
  expand: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  collapse: 'M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7',
  // Four arrows pointing inward — the OS convention for leaving full screen.
  shrink: 'M8 3v5H3M21 8h-5V3M3 16h5v5M16 21v-5h5',
  /**
   * A square frame with its four corners drawn — the picture of the screen
   * itself, which is what the live floor's full-view toggle means. Reads at
   * 16px where the diagonal-arrow pair (expand/collapse) turns to mush, and
   * it is symmetric, so it does not need mirroring under RTL.
   */
  frame: 'M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3',
  /**
   * Two columns of dots — the one shape that says "take hold of this" without
   * a word. Drawn as zero-length segments, which strokeLinecap="round" renders
   * as dots, so it stays one path like every other glyph here.
   */
  grip: 'M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01',
  /** The same frame with the corners turned in: the way back out. */
  frameExit: 'M8 3v2a3 3 0 0 1-3 3H3M16 3v2a3 3 0 0 0 3 3h2M21 16h-2a3 3 0 0 0-3 3v2M8 21v-2a3 3 0 0 0-3-3H3',
  /** A photograph: how many pictures a row carries (wave 5, /incidents). */
  pin: 'M12 22s7-6.1 7-12a7 7 0 0 0-14 0c0 5.9 7 12 7 12zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  image: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM21 15l-3.1-3.1a2 2 0 0 0-2.8 0L6 21',
  /** Two chain links: an open match's invite link (Copy invite link, operator.md §5.12). */
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  /** A ticket with its tear line: open-match tickets on the record and a seat's ticket chip. */
  ticket: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3a2 2 0 0 0 0 4v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 0 0-4zM14 5v2M14 11v2M14 17v2',
  /** An open book: the workspace guide (rail footer row and the kitchen legend's pill). */
  bookOpen: 'M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2zM22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z',
  /** A coach's whistle: coaches, the lesson badge and the Coaches / Coach pay rows (coaching operator.md §5.3.3). */
  whistle: 'M3 14a5 5 0 1 0 10 0a5 5 0 1 0-10 0M8 9h12a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1h-7.4M8 14h.01M4.5 10.5 2.5 8.5',
  /** A cup: the Tournaments row and a tournament's calendar block (tournaments build contracts §1.11). */
  trophy:
    'M6 9H4.5a2.5 2.5 0 0 1 0-5H6M18 9h1.5a2.5 2.5 0 0 0 0-5H18M4 22h16M10 14.7V17c0 .6-.5 1-1 1.2C7.9 18.8 7 20.2 7 22M14 14.7V17c0 .6.5 1 1 1.2 1.1.6 2 2 2 3.8M18 2H6v7a6 6 0 0 0 12 0z',
  /** A wrapped present: the owner's Rewards row and its form (staff rewards, 0332). */
  gift: 'M4 8h16a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7M7.5 8a2.5 2.5 0 0 1 0-5C9.5 3 11.2 5 12 8c.8-3 2.5-5 4.5-5a2.5 2.5 0 0 1 0 5',
  /**
   * The owner's thumbs on an assistant answer (0422): Lucide's thumbs-up and
   * thumbs-down (ISC). The `Filled` pair is the chosen state, the same body
   * without the cuff line, drawn solid (FILLED below), as the phone draws it
   * (apps/mobile ThumbUpIcon / ThumbDownIcon), so colour is never the only
   * signal. Never mirrored: a thumb is not a direction.
   */
  thumbsUp: 'M7 10v12M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z',
  thumbsDown: 'M17 14V2M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z',
  thumbsUpFilled: 'M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z',
  thumbsDownFilled: 'M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z',
} as const;

export type IconName = keyof typeof PATHS;

/**
 * Glyphs that point at a side of the layout, so they mirror under RTL wherever
 * they are drawn — including a Button's `icon`, which cannot pass `dataChevron`.
 */
const MIRRORED: ReadonlySet<IconName> = new Set<IconName>(['panelClose', 'panelOpen', 'arrowStart', 'arrowEnd', 'backspace']);

/** Glyphs drawn solid (`fill="currentColor"`) rather than as an outline: a chosen state's shape. */
const FILLED: ReadonlySet<IconName> = new Set<IconName>(['thumbsUpFilled', 'thumbsDownFilled']);

export function Icon({
  name,
  size = 18,
  label,
  style,
  strokeWidth = 1.75,
  dataChevron,
}: {
  name: IconName;
  size?: number | string;
  /** Accessible name when the icon is the only content of a control. */
  label?: string;
  style?: CSSProperties;
  strokeWidth?: number;
  /** Marks a directional glyph so RTL mirrors it. See ChevronForward. */
  dataChevron?: boolean;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill={FILLED.has(name) ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={label ? undefined : true}
      role={label ? 'img' : undefined}
      aria-label={label}
      focusable="false"
      data-chevron={dataChevron || MIRRORED.has(name) ? '' : undefined}
      style={{ display: 'inline-block', flexShrink: 0, verticalAlign: 'middle', ...style }}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/**
 * The appearance switch's glyph, which MORPHS between the two modes rather
 * than being replaced (owner call, 2026-09-21).
 *
 * Swapping `name` on <Icon> unmounts one <svg> and mounts another, so the sun
 * simply blinked into a moon — a state change with no motion to say which way
 * it went. Both glyphs are rendered here at once, one layer each, and only
 * opacity and transform change: the incoming one turns in and scales up while
 * the outgoing one turns out and shrinks. Nothing is remounted, so the
 * transition runs on the compositor and survives being pressed mid-flight.
 *
 * The two turn the SAME way (sun clockwise to leave, moon clockwise to
 * arrive), so the pair reads as one object rotating rather than two glyphs
 * trading places. The rays are the busy half, so the sun also carries the
 * scale — it shrinks as it leaves, which keeps the 16px box from looking
 * crowded halfway through.
 *
 * The rotation is NOT mirrored in RTL: this is a thing turning, not a
 * direction being pointed, so `data-chevron` and its scaleX(-1) stay off.
 *
 * --tp-dur-base and --tp-ease-settle are the rail's own accordion values, and
 * the blanket prefers-reduced-motion rule in GlobalStyles cuts both layers to
 * 0.01ms, which lands on the plain swap this replaced.
 */
export function ThemeModeIcon({ mode, size = 16 }: { mode: ThemeMode; size?: number }) {
  const blue = mode === 'blue';
  return (
    <span
      aria-hidden="true"
      style={{
        display: 'inline-grid',
        flexShrink: 0,
        inlineSize: size,
        blockSize: size,
        verticalAlign: 'middle',
      }}
    >
      {/* Both layers occupy the one grid cell, so the row's height never
          shifts as they cross over. Which one is SHOWN names the destination,
          matching the label beside it: in light mode the moon stands for "go
          to blue", and in blue mode the sun stands for "come back to light".
          That polarity is the one this replaced — do not read it as the
          current state. */}
      <ThemeGlyph name="sun" size={size} shown={blue} turn={-90} scale={0.5} />
      <ThemeGlyph name="moon" size={size} shown={!blue} turn={90} scale={0.7} />
    </span>
  );
}

/** One layer of ThemeModeIcon: parked at `turn`/`scale` until it is shown. */
function ThemeGlyph({
  name,
  size,
  shown,
  turn,
  scale,
}: {
  name: IconName;
  size: number;
  shown: boolean;
  turn: number;
  scale: number;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      style={{
        gridArea: '1 / 1',
        opacity: shown ? 1 : 0,
        transform: shown ? 'rotate(0deg) scale(1)' : `rotate(${turn}deg) scale(${scale})`,
        transition:
          'opacity var(--tp-dur-base) var(--tp-ease-settle), transform var(--tp-dur-base) var(--tp-ease-settle)',
        // The hidden layer must never eat the press meant for the row.
        pointerEvents: 'none',
      }}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/**
 * Direction-aware chevrons. These were straight aliases that flipped nothing,
 * so every "open" and "next" affordance in the app pointed backwards in
 * Arabic. `data-chevron` is the hook for the single `[dir='rtl'] scaleX(-1)`
 * rule in GlobalStyles — one mechanism, not a mirrored icon set.
 */
export function ChevronForward(props: { size?: number; style?: CSSProperties }) {
  return <Icon name="chevronEnd" dataChevron {...props} />;
}
export function ChevronBack(props: { size?: number; style?: CSSProperties }) {
  return <Icon name="chevronStart" dataChevron {...props} />;
}

/**
 * The court-line motif from the 2026 brand deck: diagonal green lines over the
 * blue ground. TWO call sites only — the navigation rail header and the lock
 * overlay. The sign-in panel carries the swoosh instead (components/brand.tsx);
 * court lines and swoosh on one navy panel read as mush. Never a page
 * decoration, and never on a data surface.
 */
export function CourtLines({ opacity = 0.18, style }: { opacity?: number; style?: CSSProperties }) {
  return (
    <svg
      viewBox="0 0 320 120"
      // `none` stretched a 320x120 box into a ~570x768 panel — a 3.6x aspect
      // distortion that sheared the 45-degree court diagonals into vertical
      // streaks. `slice` keeps the angle and lets the parent's overflow clip.
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      focusable="false"
      style={{ display: 'block', inlineSize: '100%', blockSize: '100%', ...style }}
    >
      <g stroke="var(--tp-court-line)" strokeWidth="3" strokeLinecap="round" opacity={opacity}>
        <path d="M-20 110 L140 -10" />
        <path d="M40 130 L220 -10" />
        <path d="M120 130 L300 -10" />
        <path d="M-10 40 L330 95" strokeWidth="2" />
        <path d="M-10 70 L330 20" strokeWidth="2" />
      </g>
    </svg>
  );
}
