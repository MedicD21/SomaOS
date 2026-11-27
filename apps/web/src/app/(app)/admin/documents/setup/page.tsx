import { PERMISSIONS } from '@soma/auth';
import { Forbidden } from '@/components/forbidden';
import { audienceToStep } from '@/lib/audience';
import { check, getRequestContext, t, withCtxDb } from '@/server/context';
import { loadAudienceChoices, loadFolderTree } from '@/server/documents/admin';
import { loadDocumentPolicy } from '@/server/module-policies';
import { loadWizardProgress } from '@/server/wizard-progress';
import { LibrarySetupWizard, type LibrarySetupContext } from './library-setup-wizard';

/** Permissions most often used to limit a folder, listed first. */
const COMMON = ['admin.members.manage', 'pay.manage', 'admin.tenant.manage', 'documents.manage'];

/** The document library setup wizard: folders, folder access, SOG numbering and acknowledgement rules. */
export default async function DocumentLibrarySetupPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('documents')) return <Forbidden reason="documents is not enabled for this department" />;
  const d = check(ctx, 'documents.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;

  const data = await withCtxDb(ctx, async (tx) => ({
    folders: await loadFolderTree(tx),
    choices: await loadAudienceChoices(tx),
    policy: (await loadDocumentPolicy(tx)).policy,
  }));
  const codes = [...COMMON, ...Object.keys(PERMISSIONS).filter((k) => !COMMON.includes(k)).sort()];
  const context: LibrarySetupContext = {
    folders: data.folders,
    viewOptions: codes.map((k) => ({ value: k, label: `Only people who can: ${PERMISSIONS[k as keyof typeof PERMISSIONS].label.toLowerCase()}` })),
    choices: data.choices,
    terms: { station: t(ctx, 'station', 'Station'), shift: t(ctx, 'shift', 'Shift') },
    defaults: {
      numbering: { ...data.policy.numbering },
      ack: {
        ...audienceToStep(data.policy.ack.audience),
        dueDays: String(data.policy.ack.dueDays),
        remindBeforeDays: String(data.policy.ack.remindBeforeDays),
        overdueEveryDays: String(data.policy.ack.overdueEveryDays),
        requireTypedName: data.policy.ack.requireTypedName,
        statement: data.policy.ack.statement,
      },
    },
  };
  const saved = await loadWizardProgress(ctx, 'document-library-setup');
  return <LibrarySetupWizard context={context} saved={saved} />;
}
