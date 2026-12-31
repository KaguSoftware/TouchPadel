/**
 * Setup › Coaches at `/admin/coaches` (docs/design/coaching/operator.md
 * §5.13): coaches, lesson types, hours and the lesson rules at the rail's
 * branch, bound to `?tab=` (route search `{tab, coach, type}`,
 * routes/admin/coaches.tsx). The tabs are the family's (lib/workspaces.ts
 * COACHES_TABS), printed by PageHeader; the lesson rules were a panel inside
 * Venue settings before the management rebuild (2026-10-17).
 *
 * One read, app.coaches_admin (`QK.coaching.admin(branch)`, 60 s while open).
 * A server without coaching (RPC_MISSING) shows the §5.5 empty state; with
 * coaching switched off at the branch an info line says guests see nothing
 * yet, and everything can still be set up. Every write is a direct
 * `appRpc('<name>', …)` at its call site, disabled offline (CD-6).
 *
 * `?coach=` opens that coach's editor (Coaches) or picks the coach (Hours);
 * `?type=` opens that lesson type. A coach is made here with Add coach, an
 * email and a password (0460); Make a coach again is for a retired one.
 */
import { useState } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { can, useAuth } from '../../../lib/auth';
import { useLocale } from '../../../lib/i18n';
import { useVenue } from '../../../lib/venue';
import { useStationReach } from '../../../lib/stationReach';
import { Button, Skeleton } from '../../../components/ui';
import { EmptyState, MessagePresenter, PageHeader } from '../../../components/kit';
import { LessonReadNotice } from '../../coaching/LessonReadNotice';
import type { AdminCoach } from '../../coaching/lessonPayloads';
import { useCoachDirectory, useCoachesAdmin, useCoachingCaps, useLessonRead } from '../../coaching/useCoaching';
import type { CoachesSearch, CoachesTab as TabId } from '../../../routes/admin/coaches';
import { AddCoachDialog } from './AddCoachDialog';
import { CoachesTab } from './CoachesTab';
import type { TypesRefusal } from './CoachEditor';
import { CoachHoursTab } from './CoachHoursTab';
import { LessonTypesTab } from './LessonTypesTab';
import { PromoteCoachDialog } from './PromoteCoachDialog';
import { newLessonTypeDraft, type LessonTypeDraft } from './lessonTypeLogic';
import { CoachingSettingsPanel } from '../settings/CoachingSettingsPanel';

const K = 'ws.coaching.coachesAdmin';

export function CoachesAdmin() {
  const { tr } = useLocale();
  const { staff } = useAuth();
  const { branchId } = useVenue();
  const navigate = useNavigate();
  const search = ((useSearch({ strict: false }) as CoachesSearch | undefined) ??
    {}) as CoachesSearch;
  const tab: TabId = search.tab ?? 'coaches';
  const caps = useCoachingCaps();
  const { reachable } = useStationReach();
  const q = useCoachesAdmin(branchId, { live: true });
  const status = useLessonRead(q);
  const directoryQ = useCoachDirectory(branchId, tab === 'coaches');

  const [adding, setAdding] = useState(false);
  /** "Make a coach again" on a retired coach. */
  const [reviving, setReviving] = useState<AdminCoach | null>(null);
  /** A new lesson type (blank, or "Make a new lesson type…" prefilled). */
  const [newType, setNewType] = useState<LessonTypeDraft | null>(null);
  /** A promote whose lesson types were refused: the editor opens on the coach with the refusal. */
  const [typesRefusal, setTypesRefusal] = useState<TypesRefusal | null>(null);

  function go(next: CoachesSearch) {
    const clean: CoachesSearch = {};
    if (next.tab && next.tab !== 'coaches') clean.tab = next.tab;
    if (next.coach) clean.coach = next.coach;
    if (next.type) clean.type = next.type;
    void navigate({ to: '/admin/coaches', search: clean as never, replace: true });
  }

  const data = status.kind === 'ready' ? status.data : null;

  const headerAction =
    !caps.manageCoaches || !data ? null : tab === 'coaches' ? (
      <Button
        kind="primary"
        icon="plus"
        onClick={() => setAdding(true)}
      >
        {tr(`${K}.addCoach`)}
      </Button>
    ) : tab === 'types' ? (
      <Button
        kind="primary"
        icon="plus"
        onClick={() => {
          setNewType(newLessonTypeDraft());
          go({ tab: 'types' });
        }}
      >
        {tr('ws.coaching.lessonTypes.newType')}
      </Button>
    ) : null;

  return (
    <div>
      <PageHeader title={tr(`${K}.title`)} subtitle={tr(`${K}.lead`)} actions={headerAction} />
      {tab === 'rules' ? (
        // The lesson rules (coaching operator.md §5.12): their own read, draft and Save.
        <div style={{ maxInlineSize: 'var(--tp-measure-wide)' }}>
          <CoachingSettingsPanel canEdit={can(staff, 'editVenueDetails')} />
        </div>
      ) : status.kind === 'absent' ? (
        <EmptyState icon="whistle" title={tr('ws.coaching.offline.serverMissing')} />
      ) : (
        <>
          <div style={{ display: 'grid', gap: 'var(--tp-sp-3)' }}>
            {status.kind === 'loading' && <Skeleton lines={6} />}
            <LessonReadNotice status={status} onRetry={() => void q.refetch()} />
            {data && !data.coaching_enabled && (
              <MessagePresenter tone="info" icon="whistle" message={tr(`${K}.coachingOff`)} />
            )}
            {data && tab === 'coaches' && (
              <CoachesTab
                data={data}
                directory={directoryQ.data ?? null}
                selectedId={search.coach ?? null}
                reachable={reachable}
                typesRefusal={typesRefusal}
                onSelect={(id) => {
                  if (id !== typesRefusal?.coachId) setTypesRefusal(null);
                  go({ tab: 'coaches', coach: id ?? undefined });
                }}
                onAdd={() => setAdding(true)}
                onMakeAgain={setReviving}
              />
            )}
            {data && tab === 'types' && (
              <LessonTypesTab
                data={data}
                selectedId={search.type ?? null}
                newDraft={newType}
                reachable={reachable}
                onSelect={(id) => {
                  setNewType(null);
                  go({ tab: 'types', type: id ?? undefined });
                }}
                onNewDraft={(draft) => {
                  setNewType(draft);
                  go({ tab: 'types' });
                }}
                onCreated={(id) => {
                  setNewType(null);
                  go({ tab: 'types', type: id ?? undefined });
                }}
              />
            )}
            {data && tab === 'hours' && (
              <CoachHoursTab
                data={data}
                coachId={search.coach ?? null}
                reachable={reachable}
                onPickCoach={(id) => go({ tab: 'hours', coach: id })}
              />
            )}
          </div>
        </>
      )}

      {adding && caps.manageCoaches && (
        <AddCoachDialog
          reachable={reachable}
          onClose={() => setAdding(false)}
          onAdded={(coachId) => {
            setAdding(false);
            go({ tab: 'coaches', coach: coachId ?? undefined });
          }}
          onOpenCoach={(coachId) => {
            setAdding(false);
            go({ tab: 'coaches', coach: coachId });
          }}
        />
      )}
      {reviving && data && caps.manageCoaches && (
        <PromoteCoachDialog
          from={reviving}
          data={data}
          reachable={reachable}
          onClose={() => setReviving(null)}
          onOpenCoach={(coachId) => {
            setReviving(null);
            go({ tab: 'coaches', coach: coachId });
          }}
          onMade={(coachId, refusal) => {
            setReviving(null);
            setTypesRefusal(refusal);
            go({ tab: 'coaches', coach: coachId ?? undefined });
          }}
        />
      )}
    </div>
  );
}
