'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { activeAdminHref, type AdminSection } from '@/lib/admin-registry';

/**
 * Grouped admin sidebar. Each group is a disclosure button (aria-expanded) over its links; the group
 * holding the current page starts open and the current link has aria-current="page". On small
 * screens the whole menu folds behind one "Admin menu" button. Plain links and buttons, so it works
 * with the keyboard and screen readers without extra key handling.
 */
export function AdminNav({ sections }: { sections: AdminSection[] }) {
  const pathname = usePathname() ?? '';
  const active = activeAdminHref(pathname, sections.flatMap((s) => s.items.map((i) => i.href)));
  const activeGroup = sections.find((s) => s.items.some((i) => i.href === active))?.key ?? null;
  const [open, setOpen] = useState<Set<string>>(() => new Set(activeGroup ? [activeGroup] : []));
  const [menuOpen, setMenuOpen] = useState(false);

  // Navigating to another group's page opens that group (others keep their state) and folds the phone menu.
  useEffect(() => {
    if (activeGroup) setOpen((prev) => (prev.has(activeGroup) ? prev : new Set(prev).add(activeGroup)));
    setMenuOpen(false);
  }, [activeGroup, pathname]);

  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <nav aria-label="Admin" className="text-sm">
      <button
        type="button"
        className="mb-2 inline-flex min-h-11 w-full items-center justify-between rounded-md border border-line bg-surface px-3 font-semibold md:hidden"
        aria-expanded={menuOpen}
        aria-controls="admin-nav-groups"
        onClick={() => setMenuOpen((v) => !v)}
      >
        Admin menu <span aria-hidden>{menuOpen ? '−' : '+'}</span>
      </button>
      <div id="admin-nav-groups" className={`${menuOpen ? 'block' : 'hidden'} md:block`}>
        <Link
          href="/admin"
          aria-current={pathname === '/admin' ? 'page' : undefined}
          className={`mb-2 flex min-h-11 items-center rounded px-2 font-semibold hover:bg-surface ${pathname === '/admin' ? 'bg-surface ring-1 ring-line' : ''}`}
        >
          Setup overview
        </Link>
        <ul className="space-y-1">
          {sections.map((s) => {
            const expanded = open.has(s.key);
            const listId = `admin-nav-${s.key}`;
            return (
              <li key={s.key}>
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={listId}
                  onClick={() => toggle(s.key)}
                  className="flex min-h-11 w-full items-center justify-between rounded px-2 text-left font-semibold hover:bg-surface"
                >
                  <span>{s.label}</span>
                  <span aria-hidden className="text-muted">{expanded ? '▾' : '▸'}</span>
                </button>
                <ul id={listId} hidden={!expanded} className="ml-2 space-y-1 border-l border-line pl-2">
                  {s.items.map((i) => {
                    const current = i.href === active;
                    return (
                      <li key={i.href}>
                        <Link
                          href={i.href}
                          aria-current={current ? 'page' : undefined}
                          className={`flex min-h-11 items-center rounded px-2 hover:bg-surface ${current ? 'bg-surface font-semibold ring-1 ring-line' : ''}`}
                        >
                          {i.label}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );
}
