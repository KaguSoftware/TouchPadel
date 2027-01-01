/**
 * Today's pages as groups (owner, 2026-10-01, design option A): Today shows
 * one tile per group, and a tile opens its rows in a sheet (app/staff-group.tsx).
 * Both screens read the rows, their labels and the waiting counts from here,
 * so a tile's count and its sheet's rows never disagree.
 */
import type { ComponentType } from 'react';
import { View } from 'react-native';
import type { SFSymbol } from 'expo-symbols';
import { useQuery } from '@tanstack/react-query';
import { MenuRow } from '../../components/booking';
import { space, useTheme } from '../../theme';
import { MicroLabel } from '../../components/ui';
import { ListCard } from './protocols/parts';
import { rolesOf } from '@touch/core';
import { formatNumber, type MessageKey } from '@touch/i18n';
import { useLocale } from '../../i18n/LocaleProvider';
import {
  BellIcon,
  CalendarIcon,
  CardIcon,
  CheckIcon,
  ClipboardIcon,
  ClockIcon,
  DeductionIcon,
  EnvelopeIcon,
  GlobeIcon,
  ImageIcon,
  LockIcon,
  PencilIcon,
  PeopleIcon,
  PhoneIcon,
  PinIcon,
  PlusSquareIcon,
  ReceiptIcon,
  RoofIcon,
  SearchIcon,
  SlidersIcon,
  StopwatchIcon,
  SunIcon,
  SwapIcon,
  TableIcon,
  TagIcon,
  ToqueIcon,
  TruckIcon,
  WarningIcon,
  type IconProps,
} from '../../components/icons';
import { useStaffStatus } from './StaffStatusProvider';
import { staffKeys } from './keys';
import { quietRow, todayRows, visibleTodayRows, type StaffRowDef, type TodaySignals } from './rows';
import { fetchRuns } from './protocols/api';
import { fetchNoteItems } from './notes/api';
import { CALL_ROLES } from './calls/logic';
import { useOpenCallCount } from './calls/useOpenCallCount';
import { reviewsIncidents } from './incidents/logic';
import { useToReviewCount } from './incidents/useToReviewCount';
import { useContentRowCount } from './content/useContentRowCount';

/**
 * The icon of each row; a page lane adds its row's icon with the row. No two
 * rows one role sees share an icon, and none is the Settings sliders.
 */
export const ROW_ICONS: Record<string, ComponentType<IconProps>> = {
  protocols: ClockIcon,
  start: PencilIcon,
  production: StopwatchIcon,
  shopping: TagIcon,
  run: TagIcon,
  purchases: CardIcon,
  marketing: GlobeIcon,
  requests: EnvelopeIcon,
  notes: CalendarIcon,
  ideas: SunIcon,
  teachings: CheckIcon,
  recipes: SearchIcon,
  'recipe-changes': LockIcon,
  stock: RoofIcon,
  suggestions: BellIcon,
  'ask-marketing': GlobeIcon,
  'marketing-inbox': CheckIcon,
  // Wave 5, lane R: a guest's call comes from the phone at the table.
  calls: PhoneIcon,
  // Wave 5, lane P: people records.
  deductions: DeductionIcon,
  incidents: WarningIcon,
  content: ImageIcon,
  // Wave 5, lane S: the two stores.
  'stock-log': PlusSquareIcon,
  'stock-move': SwapIcon,
  'stock-count': ClipboardIcon,
  // Place an order (0251); Phase 2 Milestone 4b: the receipt camera page.
  order: TableIcon,
  receipt: ReceiptIcon,
  deliveries: PinIcon,
  'driver-cash': DeductionIcon,
};

/** The SF Symbol of each row on iOS (same rows as ROW_ICONS; Android keeps the drawn icons). */
export const ROW_SYMBOLS: Record<string, SFSymbol> = {
  protocols: 'clock.fill',
  start: 'pencil',
  production: 'stopwatch.fill',
  shopping: 'tag.fill',
  run: 'tag.fill',
  purchases: 'creditcard.fill',
  marketing: 'globe',
  requests: 'envelope.fill',
  notes: 'calendar',
  ideas: 'sun.max.fill',
  teachings: 'checkmark.circle.fill',
  recipes: 'magnifyingglass',
  'recipe-changes': 'lock.fill',
  stock: 'shippingbox.fill',
  suggestions: 'bell.fill',
  'ask-marketing': 'globe',
  'marketing-inbox': 'checkmark.circle.fill',
  calls: 'phone.fill',
  deductions: 'minus.circle.fill',
  incidents: 'exclamationmark.triangle.fill',
  content: 'photo.fill',
  'stock-log': 'plus.circle.fill',
  'stock-move': 'arrow.left.arrow.right',
  'stock-count': 'list.clipboard.fill',
  order: 'square.grid.2x2.fill',
  receipt: 'receipt',
  deliveries: 'mappin.circle.fill',
  'driver-cash': 'banknote.fill',
};

/** The SF Symbol of each group's tile on Today (iOS). */
export const GROUP_SYMBOLS: Record<string, SFSymbol> = {
  delivery: 'mappin.circle.fill',
  floor: 'square.grid.2x2.fill',
  protocols: 'list.clipboard.fill',
  supplies: 'basket.fill',
  recipes: 'fork.knife',
  daily: 'calendar',
  people: 'person.2.fill',
  team: 'envelope.fill',
};

export const rowSymbol = (id: string): SFSymbol => ROW_SYMBOLS[id] ?? 'slider.horizontal.3';

export const rowIcon = (id: string): ComponentType<IconProps> => ROW_ICONS[id] ?? SlidersIcon;

/**
 * Today's pages in short lists rather than one of up to twenty rows: the floor,
 * the protocols and what feeds them, stock and supplies, recipes, the rest of
 * the day's work, and what the person asks of others. A row this table does
 * not name (a page lane's new row) joins the day's work, so it is never lost.
 * Order inside a group is rows.ts's.
 */
export const ROW_GROUPS = [
  // The driver's own work (0478, 0479).
  {
    key: 'delivery',
    titleKey: 'staff.driver.group',
    infoKey: 'staff.driver.groupInfo',
    icon: PinIcon,
    ids: ['deliveries', 'driver-cash'],
  },
  // Wave 5, lane R (§2.1.8): a waiter's guest calls come first: the
  // `waiter_call_new` push lands on Today. Placing an order (0251) is floor
  // work too.
  {
    key: 'floor',
    titleKey: 'staff.calls.group',
    infoKey: 'staff.shell.today.groupInfo.floor',
    icon: TableIcon,
    ids: ['calls', 'order'],
  },
  {
    key: 'protocols',
    titleKey: 'staff.shell.today.groups.protocols',
    infoKey: 'staff.shell.today.groupInfo.protocols',
    icon: ClipboardIcon,
    ids: ['protocols', 'start', 'ideas', 'notes'],
  },
  // Buying, making and counting the stock: the long tail of a head's day.
  {
    key: 'supplies',
    titleKey: 'staff.shell.today.groups.supplies',
    infoKey: 'staff.shell.today.groupInfo.supplies',
    icon: TruckIcon,
    ids: [
      'production',
      'shopping',
      'run',
      'purchases',
      'receipt',
      'stock',
      'stock-log',
      'stock-move',
      'stock-count',
    ],
  },
  {
    key: 'recipes',
    titleKey: 'staff.shell.today.groups.recipes',
    infoKey: 'staff.shell.today.groupInfo.recipes',
    icon: ToqueIcon,
    ids: ['recipes', 'recipe-changes', 'teachings'],
  },
  {
    key: 'daily',
    titleKey: 'staff.shell.today.groups.daily',
    infoKey: 'staff.shell.today.groupInfo.daily',
    icon: CalendarIcon,
    ids: null,
  },
  // Heads and management: a deduction is proposed about someone (§5.3), so it
  // sits with the team, not with the person's own requests (Sait, 2026-10-17).
  {
    key: 'people',
    titleKey: 'staff.shell.today.groups.people',
    infoKey: 'staff.shell.today.groupInfo.people',
    icon: PeopleIcon,
    ids: ['deductions'],
  },
  // The person's own asks. Ask marketing is daily work now (Sait, 2026-10-17).
  {
    key: 'team',
    titleKey: 'staff.shell.today.groups.team',
    infoKey: 'staff.shell.today.groupInfo.team',
    icon: EnvelopeIcon,
    ids: ['requests', 'suggestions'],
  },
] as const satisfies readonly {
  key: string;
  titleKey: MessageKey;
  infoKey: MessageKey;
  icon: ComponentType<IconProps>;
  ids: readonly string[] | null;
}[];

export type GroupKey = (typeof ROW_GROUPS)[number]['key'];

export interface TodayGroup {
  key: GroupKey;
  titleKey: MessageKey;
  infoKey: MessageKey;
  icon: ComponentType<IconProps>;
  rows: StaffRowDef[];
}

/**
 * The rows that make something new rather than open a list: they lead their
 * group, under their own label in the sheet (Sait, 2026-10-17).
 */
export const CREATE_ROW_IDS: ReadonlySet<string> = new Set(['start', 'order', 'receipt', 'stock-log']);

const isCreateRow = (row: StaffRowDef): boolean => CREATE_ROW_IDS.has(row.id);

/**
 * The groups that have at least one of `rows`, in ROW_GROUPS order; inside a
 * group the create rows come first, each part in rows.ts's order.
 */
export function groupRows(rows: readonly StaffRowDef[]): TodayGroup[] {
  const named = new Set<string>(ROW_GROUPS.flatMap((g) => (g.ids ? [...g.ids] : [])));
  return ROW_GROUPS.map((g) => {
    const mine = rows.filter((r) =>
      g.ids ? (g.ids as readonly string[]).includes(r.id) : !named.has(r.id),
    );
    return {
      key: g.key,
      titleKey: g.titleKey,
      infoKey: g.infoKey,
      icon: g.icon,
      rows: [...mine.filter(isCreateRow), ...mine.filter((r) => !isCreateRow(r))],
    };
  }).filter((g) => g.rows.length > 0);
}

/**
 * The person's groups, each row's label (with its waiting count where it has
 * one) and whether a group holds anything waiting on them. Empty for a
 * non-staff status; RequireStaff keeps those off both screens anyway.
 */
export function useTodayGroups(): {
  groups: TodayGroup[];
  label: (row: StaffRowDef) => string;
  waiting: (group: TodayGroup) => boolean;
} {
  const { t, locale } = useLocale();
  const { status, venueId } = useStaffStatus();
  const staffRole = status.kind === 'staff' ? status.staff.role : null;
  const who = status.kind === 'staff' ? status.staff : null;
  // Wave 5, lane R (§2.1.8): the open-call count on the waiter's calls row,
  // a second job's too (0345: its row shows, and ack_waiter_call counts it).
  const openCalls = useOpenCallCount(venueId, who !== null && rolesOf(who).some((r) => CALL_ROLES.includes(r)));
  // Wave 5, lane P (§5.3): management's reports to review, and the content
  // waiting on the owner or sent back to marketing.
  const toReview = useToReviewCount(venueId, staffRole !== null && reviewsIncidents(staffRole));
  const content = useContentRowCount(venueId, who);
  // Two rows say "nothing now" when empty (rows.ts quietRow): Protocols with
  // no run in progress that involves the person (management always has it),
  // and Notes on new items with none at its feedback stage. The same cache
  // entries as the runs page's "In progress" and the notes page.
  const involvedRuns = useQuery({
    queryKey: staffKeys.runs(venueId ?? '', 'active'),
    queryFn: () => fetchRuns(venueId ?? '', 'active'),
    enabled: !!venueId && staffRole !== null && staffRole !== 'manager' && staffRole !== 'owner',
  });
  const noteItems = useQuery({
    queryKey: staffKeys.notes(venueId ?? ''),
    queryFn: () => fetchNoteItems(venueId ?? ''),
    enabled: !!venueId && staffRole !== null,
  });

  const signals: TodaySignals = {
    runs: involvedRuns.data ? involvedRuns.data.total : null,
    notes: noteItems.data ? noteItems.data.length : null,
  };
  const groups =
    status.kind !== 'staff'
      ? []
      : groupRows(
          visibleTodayRows(
            todayRows(
              status.staff.role,
              // 0345: a second job's rows too (an owner's list is ignored).
              status.staff.role !== 'owner' ? (status.staff.extraRoles ?? []) : [],
            ),
            status.staff,
          ),
        );

  const count = (id: string): number =>
    id === 'calls'
      ? openCalls
      : id === 'incidents'
        ? toReview
        : id === 'content'
          ? content.count
          : 0;

  const label = (row: StaffRowDef): string => {
    const n = count(row.id);
    if (staffRole && quietRow(row.id, staffRole, signals)) {
      return t('staff.shell.today.nothingNow', { page: t(row.labelKey) });
    }
    if (n === 0) return t(row.labelKey);
    const value = { count: formatNumber(n, locale) };
    if (row.id === 'calls') return t('staff.calls.rowCount', value);
    if (row.id === 'incidents') return t('staff.incidents.rowCount', value);
    return t(content.changes ? 'staff.content.rowChanges' : 'staff.content.rowCount', value);
  };

  return { groups, label, waiting: (group) => group.rows.some((r) => count(r.id) > 0) };
}

/**
 * A group's pages as cards of rows: the body of the group sheet on both
 * platforms (app/staff-group.tsx on iOS, the modal on Today on Android). A
 * group with both kinds splits them: "Add new" first, then "Open" (Sait,
 * 2026-10-17); a group of one kind is one card with no label.
 */
export function GroupRows({
  group,
  label,
  onOpen,
}: {
  group: TodayGroup;
  label: (row: StaffRowDef) => string;
  onOpen: (row: StaffRowDef) => void;
}) {
  const { t } = useLocale();
  const { colors } = useTheme();
  const create = group.rows.filter(isCreateRow);
  const open = group.rows.filter((r) => !isCreateRow(r));
  const card = (rows: StaffRowDef[]) => (
    <ListCard>
      {rows.map((row, i) => {
        const Icon = rowIcon(row.id);
        return (
          <MenuRow
            key={row.id}
            testID={row.testID}
            icon={<Icon size={15} color={colors.gstrong} />}
            symbol={rowSymbol(row.id)}
            label={label(row)}
            onPress={() => onOpen(row)}
            last={i === rows.length - 1}
          />
        );
      })}
    </ListCard>
  );
  if (create.length === 0 || open.length === 0) return card(group.rows);
  return (
    <View style={{ gap: space.xs }}>
      <MicroLabel style={{ paddingStart: 4 }}>{t('staff.shell.today.sections.create')}</MicroLabel>
      {card(create)}
      <MicroLabel style={{ paddingStart: 4, marginTop: space.sm }}>
        {t('staff.shell.today.sections.open')}
      </MicroLabel>
      {card(open)}
    </View>
  );
}
