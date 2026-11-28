import { timezoneOptions } from '@soma/validators';
import { AdminOverview } from '@/components/admin-overview';
import { Forbidden } from '@/components/forbidden';
import { Card } from '@/components/ui/card';
import { check, getRequestContext } from '@/server/context';
import { SettingsForm } from './settings-form';

export default async function SettingsPage() {
  const ctx = await getRequestContext();
  const d = check(ctx, 'admin.tenant.manage');
  if (!d.allowed) return <Forbidden reason={d.reason} />;
  return (
    <div className="space-y-6">
      <AdminOverview
        title="Department settings"
        what="Your department's name, time zone, the words it uses (for example Platoon instead of Shift) and which modules are turned on. Everything else is set up section by section."
        facts={[
          { label: 'Time zone', value: ctx.tenant.timezone },
          { label: 'Modules on', value: String(ctx.tenant.enabledModules.filter((m) => m !== 'admin').length) },
        ]}
        next={[
          { href: '/admin/setup', label: 'Guided department setup', primary: true },
          { href: '/admin', label: 'See what is set up' },
        ]}
      />
      <Card>
        <SettingsForm
          name={ctx.tenant.name}
          timezone={ctx.tenant.timezone}
          timezones={timezoneOptions()}
          terminology={ctx.tenant.terminology}
          enabledModules={ctx.tenant.enabledModules}
        />
      </Card>
    </div>
  );
}
