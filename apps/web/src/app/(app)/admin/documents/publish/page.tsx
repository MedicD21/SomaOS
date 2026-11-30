import { localDateOf } from '@soma/schedule-engine';
import { Forbidden } from '@/components/forbidden';
import { audienceToStep } from '@/lib/audience';
import { check, getRequestContext, t, withCtxDb } from '@/server/context';
import { loadAudienceChoices, loadDocumentsForPublish, loadFolderTree } from '@/server/documents/admin';
import { loadDocumentPolicy } from '@/server/module-policies';
import { loadWizardProgress } from '@/server/wizard-progress';
import { PublishWizard, type PublishContext } from './publish-wizard';

/** The publish wizard: upload, folder and details, version and effective date, readers, review. */
export default async function PublishDocumentPage() {
  const ctx = await getRequestContext();
  if (!ctx.tenant.enabledModules.includes('documents')) return <Forbidden reason="documents is not enabled for this department" />;
  for (const p of ['documents.manage', 'documents.publish'] as const) {
    const d = check(ctx, p);
    if (!d.allowed) return <Forbidden reason={d.reason} />;
  }
  const can = { assign: check(ctx, 'sog.assign').allowed, backdate: check(ctx, 'documents.backdate').allowed };

  const data = await withCtxDb(ctx, async (tx) => ({
    folders: await loadFolderTree(tx),
    documents: await loadDocumentsForPublish(tx),
    choices: can.assign ? await loadAudienceChoices(tx) : { units: [], roles: [], ranks: [], shifts: [] },
    policy: (await loadDocumentPolicy(tx)).policy,
  }));
  const ack = data.policy.ack;
  const context: PublishContext = {
    folders: data.folders.map((f) => ({ value: f.id, label: f.path })),
    documents: data.documents,
    usedNumbers: data.documents.map((d) => d.number).filter((n): n is string => !!n),
    numbering: data.policy.numbering,
    choices: data.choices,
    terms: { station: t(ctx, 'station', 'Station'), shift: t(ctx, 'shift', 'Shift') },
    ackDefaults: { ...audienceToStep(ack.audience), dueDays: ack.dueDays, requireTypedName: ack.requireTypedName },
    can,
    today: localDateOf(new Date(), ctx.tenant.timezone),
  };
  const saved = await loadWizardProgress(ctx, 'publish-document');
  return <PublishWizard context={context} saved={saved} />;
}
