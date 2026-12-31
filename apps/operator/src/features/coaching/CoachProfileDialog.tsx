/**
 * A coach's profile from the court desk's Coaches tab (0462): who they are,
 * what their profile still lacks, the lessons and hours at this branch and
 * their students. Read-only for the desk; a manager also gets the pay card and
 * Edit, which opens the coach under Courts › Coaches.
 */
import type { ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { formatNumber, isolateLtr } from '@touch/i18n';
import { pickName, useLocale } from '../../lib/i18n';
import { Button, Modal } from '../../components/ui';
import { StatusBadge } from '../../components/kit';
import { CoachPhoto } from '../admin/coaches/CoachEditor';
import { coachStatusKey } from './lessonLogic';
import {
  CoachHoursList,
  CoachMissingNotice,
  CoachPayCard,
  CoachStudentsList,
  useCoachLabel,
} from './CoachProfileParts';
import type { DirectoryCoach } from './lessonPayloads';
import { useCoachingCaps } from './useCoaching';

const C = 'ws.coaching.coachProfile';

export function CoachProfileDialog({ coach: c, onClose }: { coach: DirectoryCoach; onClose: () => void }) {
  const { tr, locale } = useLocale();
  const navigate = useNavigate();
  const caps = useCoachingCaps();
  const label = useCoachLabel();
  const name = label(c, c.email);
  const statusKey = coachStatusKey(c.status);
  const bio = locale === 'ar' ? c.bio_ar || c.bio_en : c.bio_en || c.bio_ar;
  const comma = locale === 'ar' ? '، ' : ', ';
  return (
    <Modal
      title={name}
      size="lg"
      onClose={onClose}
      titleAfter={
        <StatusBadge
          size="sm"
          tone={c.status === 'active' ? 'success' : 'warn'}
          label={statusKey ? tr(statusKey) : c.status}
        />
      }
      footer={
        <>
          <Button onClick={onClose}>{tr(`${C}.close`)}</Button>
          {caps.manageCoaches && (
            <Button
              kind="primary"
              icon="note"
              onClick={() => void navigate({ to: '/admin/coaches', search: { coach: c.coach_id } as never })}
            >
              {tr(`${C}.edit`)}
            </Button>
          )}
        </>
      }
    >
      <div data-testid="coach-profile" style={{ display: 'grid', gap: 'var(--tp-sp-4)' }}>
        <div style={{ display: 'flex', gap: 'var(--tp-sp-3)', alignItems: 'center' }}>
          <CoachPhoto path={c.photo_path} name={name} size="4rem" />
          <span style={{ display: 'grid', gap: 'var(--tp-sp-0)' }}>
            <bdi style={{ fontWeight: 700, fontSize: 'var(--tp-fs-lg)' }}>{name}</bdi>
            {c.levels.length > 0 && (
              <span style={{ color: 'var(--tp-muted-fg)', fontSize: 'var(--tp-fs-sm)' }}>
                {c.levels
                  .filter((l) => l === 'beginner' || l === 'intermediate' || l === 'advanced')
                  .map((l) => tr(`ws.coaching.coachesAdmin.editor.level.${l}` as const))
                  .join(comma)}
              </span>
            )}
          </span>
        </div>
        <CoachMissingNotice missing={c.missing} />
        {bio && (
          <p dir="auto" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
            {bio}
          </p>
        )}
        {caps.settleCoaches && (
          <ProfileSection title={tr(`${C}.pay`)}>
            <CoachPayCard coachId={c.coach_id} />
          </ProfileSection>
        )}
        <ProfileSection title={tr(`${C}.lessons`)}>
          <span>
            {c.lesson_types.map((t) => pickName(locale, t)).join(comma) || tr(`${C}.noLessons`)}
          </span>
        </ProfileSection>
        <ProfileSection title={tr(`${C}.hours`)}>
          <CoachHoursList hours={c.hours} />
        </ProfileSection>
        <ProfileSection
          title={tr(`${C}.studentsCount`, { count: isolateLtr(formatNumber(c.students, locale)) })}
        >
          <CoachStudentsList coachId={c.coach_id} />
        </ProfileSection>
      </div>
    </Modal>
  );
}

function ProfileSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section
      aria-label={title}
      style={{
        display: 'grid',
        gap: 'var(--tp-sp-2)',
        paddingBlockStart: 'var(--tp-sp-3)',
        borderBlockStart: '1px solid var(--tp-border)',
      }}
    >
      <h3 style={{ margin: 0, fontSize: 'var(--tp-fs-sm)', fontWeight: 700 }}>{title}</h3>
      {children}
    </section>
  );
}
