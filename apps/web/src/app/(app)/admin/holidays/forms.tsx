'use client';
import { ActionForm } from '@/components/action-form';
import { setHolidayArchived } from './actions';

export function ArchiveHolidayForm({ id, label, archived }: { id: string; label: string; archived: boolean }) {
  return (
    <ActionForm action={setHolidayArchived.bind(null, id, !archived)} label={`${archived ? 'Restore' : 'Archive'} ${label}`}
      submitLabel={`${archived ? 'Restore' : 'Archive'} ${label}`} submitVariant="secondary" className="mt-2 space-y-2" />
  );
}
