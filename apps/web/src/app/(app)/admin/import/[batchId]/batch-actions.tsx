'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { discardImportDraft, undoImport } from '../actions';

/** Re-renders the page every few seconds while an import or undo runs. */
export function Refresher({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => router.refresh(), 2500);
    return () => clearInterval(id);
  }, [active, router]);
  return null;
}

export function BatchActions({ batchId, status, mine }: { batchId: string; status: string; mine: boolean }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (fn: () => Promise<{ ok: boolean; message: string }>) => {
    setBusy(true);
    const r = await fn();
    setBusy(false);
    setConfirming(false);
    setMsg({ ok: r.ok, text: r.message });
    router.refresh();
  };
  return (
    <div className="space-y-2">
      {(status === 'committed' || status === 'failed') && !confirming && (
        <Button type="button" variant="danger" onClick={() => setConfirming(true)}>Undo this import</Button>
      )}
      {confirming && (
        <div role="group" aria-label="Confirm undo" className="space-y-2 rounded-md border border-danger p-3 text-sm">
          <p>
            Records this import added are archived (members are marked separated, credentials revoked; nothing is deleted).
            Changes it made are reversed, unless the record has changed again since. Continue?
          </p>
          <div className="flex gap-2">
            <Button type="button" variant="danger" disabled={busy} onClick={() => run(() => undoImport(batchId))}>Yes, undo it</Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
          </div>
        </div>
      )}
      {status === 'draft' && mine && (
        <Button type="button" variant="secondary" disabled={busy} onClick={() => run(() => discardImportDraft(batchId))}>Discard this upload</Button>
      )}
      <div aria-live="polite">{msg && <p className={msg.ok ? 'text-sm' : 'text-sm text-danger'}>{msg.text}</p>}</div>
    </div>
  );
}
