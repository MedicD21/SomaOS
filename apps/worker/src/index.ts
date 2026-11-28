import postgres from 'postgres';
import { createClient } from '@supabase/supabase-js';
import { createSmtpMailer } from './mailer';
import { sendEmail } from './jobs/send-email';
import { inviteMember, type AuthAdmin } from './jobs/invite-member';
import { credentialExpiryScan, ensureScanJob, nextScanTime } from './jobs/credential-expiry-scan';
import { ensureAccrualJob, runAccruals } from './jobs/leave-accrual';
import { ensureReadingReminderJob, sendReadingReminders } from './jobs/reading-reminders';
import { ensureTrainingReminderJob, sendTrainingReminders } from './jobs/training-reminders';
import { ensureTimeSignoffReminderJob, sendTimeSignoffReminders } from './jobs/time-signoff-reminders';
import { CSV_IMPORT_KIND, CSV_IMPORT_UNDO_KIND, runCsvImport, runCsvImportUndo } from './jobs/csv-import';
import { runOnce, type Handlers } from './runner';

const env = (k: string): string => {
  const v = process.env[k];
  if (!v) throw new Error(`missing env ${k}`);
  return v;
};

const sql = postgres(env('SOMA_DB_URL'), { max: 2, onnotice: () => undefined });
const supabase = createClient(env('NEXT_PUBLIC_SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const auth: AuthAdmin = {
  async inviteUserByEmail(email, redirectTo) {
    const { data, error } = await supabase.auth.admin.inviteUserByEmail(email, { redirectTo });
    return error || !data.user ? { error: error?.message ?? 'no user returned' } : { userId: data.user.id };
  },
};
const mailer = createSmtpMailer(env('SMTP_URL'));
const handlers: Handlers = {
  'send-email': (p) => sendEmail(p, mailer),
  'invite-member': (p) => inviteMember(p, { sql, auth, mailer, appUrl: process.env.APP_URL ?? 'http://localhost:3000' }),
  'credential-expiry-scan': async () => void (await credentialExpiryScan(sql, new Date())),
  'leave-accrual': async () => void (await runAccruals(sql, new Date())),
  'reading-reminders': async () => void (await sendReadingReminders(sql, new Date())),
  'training-reminders': async () => void (await sendTrainingReminders(sql, new Date())),
  'time-signoff-reminders': async () => void (await sendTimeSignoffReminders(sql, new Date())),
  [CSV_IMPORT_KIND]: (p) => runCsvImport(sql, p),
  [CSV_IMPORT_UNDO_KIND]: (p) => runCsvImportUndo(sql, p),
};

// Bootstrap the self-rescheduling daily scan (no-op when one is already pending).
await ensureScanJob(sql, nextScanTime(new Date()));
await ensureAccrualJob(sql, nextScanTime(new Date()));
await ensureReadingReminderJob(sql, nextScanTime(new Date()));
await ensureTrainingReminderJob(sql, nextScanTime(new Date()));
await ensureTimeSignoffReminderJob(sql, nextScanTime(new Date()));

if (process.argv.includes('--once')) {
  const n = await runOnce(sql, handlers);
  console.log(`processed ${n} job(s)`);
  await sql.end();
} else {
  console.log('SomaOS worker started');
  for (;;) {
    try {
      await runOnce(sql, handlers);
    } catch (e) {
      console.error('worker loop error', e);
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
}
