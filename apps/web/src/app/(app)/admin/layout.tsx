import { AdminNav } from '@/components/admin-nav';
import { getRequestContext } from '@/server/context';
import { visibleAdminSectionsFor } from '@/server/nav';

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const ctx = await getRequestContext();
  const sections = visibleAdminSectionsFor(ctx);
  return (
    <div className="grid gap-6 md:grid-cols-[14rem_1fr]">
      <AdminNav sections={sections} />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
