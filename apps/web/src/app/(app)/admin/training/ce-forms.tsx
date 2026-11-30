'use client';
import { useState } from 'react';
import { ActionForm } from '@/components/action-form';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/field';
import { addCeBucket, approveCeProfile, archiveCeBucket, archiveCeProfile, saveCeCourseCredit, saveCeProfileDraft } from './ce-actions';

type Opt = { id: string; label: string };
export type BucketOpt = { key: string; label: string };

export function AddBucketForm() {
  return (
    <ActionForm action={addCeBucket} label="Add credit bucket" submitLabel="Add bucket" resetOnSuccess>
      {(e) => (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="ceb-label" label="Name" hint="For example National, Local, Individual, or a topic such as Airway." error={e.label}>
            <Input id="ceb-label" name="label" required />
          </Field>
          <Field id="ceb-kind" label="Kind" hint="Components hold hours; topics are minimums inside a component." error={e.kind}>
            <Select id="ceb-kind" name="kind" defaultValue="component">
              <option value="component">Component</option>
              <option value="topic">Topic</option>
            </Select>
          </Field>
          <Field id="ceb-desc" label="Description" hint="Optional." error={e.description}><Input id="ceb-desc" name="description" /></Field>
        </div>
      )}
    </ActionForm>
  );
}

export function ArchiveReasonForm({ kind, id, label }: { kind: 'bucket' | 'profile'; id: string; label: string }) {
  const action = kind === 'bucket' ? archiveCeBucket.bind(null, id) : archiveCeProfile.bind(null, id);
  const fid = `arch-${kind}-${id.slice(0, 12)}`;
  return (
    <ActionForm action={action} label={`Archive ${label}`} submitLabel={`Archive ${label}`} submitVariant="secondary" className="mt-2 space-y-2">
      {(e) => <Field id={fid} label="Why?" error={e.reason}><Input id={fid} name="reason" required /></Field>}
    </ActionForm>
  );
}

// Profile editor ---------------------------------------------------------------------------------

type TopicRow = { key: string; hours: string };
type ComponentRow = { key: string; hours: string; topics: TopicRow[] };
type CapRow = { format: string; maxHours: string };
export type ProfileInitial = {
  key: string; label: string; credentialTypeId: string; notes: string;
  totalHours: string; components: ComponentRow[]; caps: CapRow[]; overflow: string;
};

const blankProfile = (components: BucketOpt[]): ProfileInitial => ({
  key: '', label: '', credentialTypeId: '', notes: '', totalHours: '', overflow: '', caps: [],
  components: components.slice(0, 1).map((c) => ({ key: c.key, hours: '', topics: [] })),
});

const toNumberOrNull = (s: string) => (s.trim() === '' ? null : Number(s));

/**
 * Renewal profile editor. Hour boxes may be left blank: a blank figure means "not yet verified" and the profile cannot
 * be approved until it is filled in. The editor posts its state as JSON in the `rules` field.
 */
export function ProfileEditor({ credentialTypes, components, topics, initial, idPrefix = 'cep' }: {
  credentialTypes: Opt[]; components: BucketOpt[]; topics: BucketOpt[]; initial?: ProfileInitial; idPrefix?: string;
}) {
  const [p, setP] = useState<ProfileInitial>(initial ?? blankProfile(components));
  const editing = Boolean(initial?.key);
  const rules = JSON.stringify({
    totalHours: toNumberOrNull(p.totalHours),
    components: p.components.map((c) => ({ key: c.key, hours: toNumberOrNull(c.hours), topics: c.topics.map((t) => ({ key: t.key, hours: toNumberOrNull(t.hours) })) })),
    caps: p.caps.map((c) => ({ format: c.format, maxHours: toNumberOrNull(c.maxHours) })),
    overflow: p.overflow || null,
  });
  const setComp = (i: number, patch: Partial<ComponentRow>) => setP({ ...p, components: p.components.map((c, n) => (n === i ? { ...c, ...patch } : c)) });
  const id = (s: string) => `${idPrefix}-${s}`;

  if (components.length === 0) return <p className="text-muted">Add at least one component bucket first.</p>;
  return (
    <ActionForm action={saveCeProfileDraft} label={editing ? `Edit draft of ${p.label}` : 'Add renewal profile'} submitLabel="Save draft">
      {(e) => (
        <div className="space-y-4">
          <input type="hidden" name="rules" value={rules} />
          {editing && <input type="hidden" name="key" value={p.key} />}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id={id('label')} label="Profile name" hint="For example: Registry Paramedic renewal." error={e.label}>
              <Input id={id('label')} name="label" required value={p.label} onChange={(ev) => setP({ ...p, label: ev.target.value })} />
            </Field>
            <Field id={id('type')} label="Credential it renews" error={e.credentialTypeId}>
              <Select id={id('type')} name="credentialTypeId" required value={p.credentialTypeId} disabled={editing}
                onChange={(ev) => setP({ ...p, credentialTypeId: ev.target.value })}>
                <option value="">Choose…</option>
                {credentialTypes.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </Select>
            </Field>
            {editing && <input type="hidden" name="credentialTypeId" value={p.credentialTypeId} />}
            <Field id={id('total')} label="Total hours" hint="Leave blank until verified." error={e['rules.totalHours']}>
              <Input id={id('total')} type="number" min={0} step="0.25" value={p.totalHours} onChange={(ev) => setP({ ...p, totalHours: ev.target.value })} />
            </Field>
            <Field id={id('overflow')} label="Extra hours spill into" hint="Hours beyond a component's minimum count here." error={e['rules.overflow']}>
              <Select id={id('overflow')} value={p.overflow} onChange={(ev) => setP({ ...p, overflow: ev.target.value })}>
                <option value="">Nowhere (they still count toward the total)</option>
                {p.components.map((c) => <option key={c.key} value={c.key}>{components.find((b) => b.key === c.key)?.label ?? c.key}</option>)}
              </Select>
            </Field>
          </div>

          <fieldset className="space-y-3 rounded-md border border-line p-3">
            <legend className="px-1 font-semibold">Components</legend>
            {e['rules.components'] && <p className="text-sm text-danger">{e['rules.components']}</p>}
            {p.components.map((c, i) => (
              <div key={i} className="space-y-2 rounded-md border border-line p-3">
                <div className="grid gap-3 sm:grid-cols-[1fr_10rem_auto] sm:items-end">
                  <Field id={id(`c${i}`)} label={`Component ${i + 1}`} error={e[`rules.components.${i}.key`]}>
                    <Select id={id(`c${i}`)} value={c.key} onChange={(ev) => setComp(i, { key: ev.target.value })}>
                      {components.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
                    </Select>
                  </Field>
                  <Field id={id(`c${i}h`)} label="Hours" error={e[`rules.components.${i}.hours`]}>
                    <Input id={id(`c${i}h`)} type="number" min={0} step="0.25" value={c.hours} onChange={(ev) => setComp(i, { hours: ev.target.value })} />
                  </Field>
                  <Button type="button" variant="secondary" onClick={() => setP({ ...p, components: p.components.filter((_, n) => n !== i) })}>Remove component {i + 1}</Button>
                </div>
                {c.topics.map((t, j) => (
                  <div key={j} className="grid gap-3 pl-4 sm:grid-cols-[1fr_10rem_auto] sm:items-end">
                    <Field id={id(`c${i}t${j}`)} label={`Topic ${j + 1} in component ${i + 1}`}>
                      <Select id={id(`c${i}t${j}`)} value={t.key} onChange={(ev) => setComp(i, { topics: c.topics.map((x, n) => (n === j ? { ...x, key: ev.target.value } : x)) })}>
                        {topics.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
                      </Select>
                    </Field>
                    <Field id={id(`c${i}t${j}h`)} label="Minimum hours" error={e[`rules.components.${i}.topics.${j}.hours`]}>
                      <Input id={id(`c${i}t${j}h`)} type="number" min={0} step="0.25" value={t.hours}
                        onChange={(ev) => setComp(i, { topics: c.topics.map((x, n) => (n === j ? { ...x, hours: ev.target.value } : x)) })} />
                    </Field>
                    <Button type="button" variant="secondary" onClick={() => setComp(i, { topics: c.topics.filter((_, n) => n !== j) })}>Remove topic {j + 1}</Button>
                  </div>
                ))}
                {topics.length > 0 && (
                  <Button type="button" variant="secondary" onClick={() => setComp(i, { topics: [...c.topics, { key: topics[0]!.key, hours: '' }] })}>Add a topic minimum to component {i + 1}</Button>
                )}
              </div>
            ))}
            <Button type="button" variant="secondary" onClick={() => setP({ ...p, components: [...p.components, { key: components[0]!.key, hours: '', topics: [] }] })}>Add a component</Button>
          </fieldset>

          <fieldset className="space-y-3 rounded-md border border-line p-3">
            <legend className="px-1 font-semibold">Limits by delivery format (optional)</legend>
            <p className="text-sm text-muted">For example, at most N hours of self-paced online CE. Use the same format codes as your courses.</p>
            {p.caps.map((c, i) => (
              <div key={i} className="grid gap-3 sm:grid-cols-[1fr_10rem_auto] sm:items-end">
                <Field id={id(`cap${i}`)} label={`Format code ${i + 1}`} error={e[`rules.caps.${i}.format`]}>
                  <Input id={id(`cap${i}`)} value={c.format} onChange={(ev) => setP({ ...p, caps: p.caps.map((x, n) => (n === i ? { ...x, format: ev.target.value } : x)) })} />
                </Field>
                <Field id={id(`cap${i}h`)} label="At most (hours)" error={e[`rules.caps.${i}.maxHours`]}>
                  <Input id={id(`cap${i}h`)} type="number" min={0} step="0.25" value={c.maxHours} onChange={(ev) => setP({ ...p, caps: p.caps.map((x, n) => (n === i ? { ...x, maxHours: ev.target.value } : x)) })} />
                </Field>
                <Button type="button" variant="secondary" onClick={() => setP({ ...p, caps: p.caps.filter((_, n) => n !== i) })}>Remove limit {i + 1}</Button>
              </div>
            ))}
            <Button type="button" variant="secondary" onClick={() => setP({ ...p, caps: [...p.caps, { format: '', maxHours: '' }] })}>Add a limit</Button>
          </fieldset>

          <Field id={id('notes')} label="Notes" hint="Optional: what this covers, where the figures come from." error={e.notes}>
            <Input id={id('notes')} name="notes" value={p.notes} onChange={(ev) => setP({ ...p, notes: ev.target.value })} />
          </Field>
          {e.rules && <p className="text-sm text-danger">{e.rules}</p>}
        </div>
      )}
    </ActionForm>
  );
}

export function ApproveProfileForm({ profileId, label, today }: { profileId: string; label: string; today: string }) {
  const fid = `apr-${profileId.slice(0, 12)}`;
  return (
    <ActionForm action={approveCeProfile.bind(null, profileId)} label={`Approve ${label}`} submitLabel={`Approve ${label}`} className="mt-2 space-y-2">
      {(e) => (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id={`${fid}-from`} label="Takes effect" error={e.effectiveFrom}><Input id={`${fid}-from`} name="effectiveFrom" type="date" defaultValue={today} required /></Field>
          <Field id={`${fid}-src`} label="Source of these figures" hint="Document, page or link you checked them against." error={e.source}>
            <Input id={`${fid}-src`} name="source" required />
          </Field>
        </div>
      )}
    </ActionForm>
  );
}

// Course credit ----------------------------------------------------------------------------------

type LineRow = { profileKey: string; component: string; topic: string; hours: string };
export type CourseCreditInitial = { courseId: string; courseLabel: string; courseNumber: string; deliveryFormat: string; lines: LineRow[] };

/**
 * How a course counts toward renewals. Completing a class applies these lines to every matching renewal of every
 * attendee automatically. Blank hours = all the hours the member attended.
 */
export function CourseCreditForm({ courses, profiles, components, topics, idPrefix = 'ccr' }: {
  courses: CourseCreditInitial[]; profiles: BucketOpt[]; components: BucketOpt[]; topics: BucketOpt[]; idPrefix?: string;
}) {
  const [courseId, setCourseId] = useState(courses[0]?.courseId ?? '');
  const current = courses.find((c) => c.courseId === courseId);
  const [lines, setLines] = useState<LineRow[]>(current?.lines ?? []);
  const [number, setNumber] = useState(current?.courseNumber ?? '');
  const [format, setFormat] = useState(current?.deliveryFormat ?? '');
  const id = (s: string) => `${idPrefix}-${s}`;
  if (courses.length === 0) return <p className="text-muted">Add a course first.</p>;
  if (components.length === 0) return <p className="text-muted">Add a component bucket first.</p>;
  const pick = (cid: string) => {
    const c = courses.find((x) => x.courseId === cid);
    setCourseId(cid);
    setLines(c?.lines ?? []);
    setNumber(c?.courseNumber ?? '');
    setFormat(c?.deliveryFormat ?? '');
  };
  const set = (i: number, patch: Partial<LineRow>) => setLines(lines.map((l, n) => (n === i ? { ...l, ...patch } : l)));
  const json = JSON.stringify(lines.map((l) => ({ profileKey: l.profileKey || null, component: l.component, topic: l.topic || null, hours: l.hours.trim() === '' ? null : Number(l.hours) })));

  return (
    <ActionForm action={saveCeCourseCredit} label="Course CE credit" submitLabel="Save course credit">
      {(e) => (
        <div className="space-y-4">
          <input type="hidden" name="lines" value={json} />
          <div className="grid gap-3 sm:grid-cols-3">
            <Field id={id('course')} label="Course" error={e.courseId}>
              <Select id={id('course')} name="courseId" value={courseId} onChange={(ev) => pick(ev.target.value)}>
                {courses.map((c) => <option key={c.courseId} value={c.courseId}>{c.courseLabel}</option>)}
              </Select>
            </Field>
            <Field id={id('num')} label="Course number" hint="Optional, e.g. an accreditation number." error={e.courseNumber}>
              <Input id={id('num')} name="courseNumber" value={number} onChange={(ev) => setNumber(ev.target.value)} />
            </Field>
            <Field id={id('fmt')} label="Delivery format code" hint="Optional, e.g. F1 or ONLINE; used by format limits." error={e.deliveryFormat}>
              <Input id={id('fmt')} name="deliveryFormat" value={format} onChange={(ev) => setFormat(ev.target.value)} />
            </Field>
          </div>
          {lines.length === 0 && <p className="text-sm text-muted">No credit lines: this course does not count toward any renewal.</p>}
          {lines.map((l, i) => (
            <div key={`${courseId}-${i}`} className="grid gap-3 rounded-md border border-line p-3 sm:grid-cols-5 sm:items-end">
              <Field id={id(`p${i}`)} label={`Line ${i + 1}: profile`}>
                <Select id={id(`p${i}`)} value={l.profileKey} onChange={(ev) => set(i, { profileKey: ev.target.value })}>
                  <option value="">Every profile</option>
                  {profiles.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
                </Select>
              </Field>
              <Field id={id(`c${i}`)} label="Component" error={e[`lines.${i}.component`]}>
                <Select id={id(`c${i}`)} value={l.component} onChange={(ev) => set(i, { component: ev.target.value })}>
                  {components.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
                </Select>
              </Field>
              <Field id={id(`t${i}`)} label="Topic">
                <Select id={id(`t${i}`)} value={l.topic} onChange={(ev) => set(i, { topic: ev.target.value })}>
                  <option value="">None</option>
                  {topics.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
                </Select>
              </Field>
              <Field id={id(`h${i}`)} label="Hours" error={e[`lines.${i}.hours`]}>
                <Input id={id(`h${i}`)} type="number" min={0.25} step="0.25" placeholder="All attended" value={l.hours} onChange={(ev) => set(i, { hours: ev.target.value })} />
              </Field>
              <Button type="button" variant="secondary" onClick={() => setLines(lines.filter((_, n) => n !== i))}>Remove line {i + 1}</Button>
            </div>
          ))}
          <Button type="button" variant="secondary" onClick={() => setLines([...lines, { profileKey: '', component: components[0]!.key, topic: '', hours: '' }])}>Add a credit line</Button>
          {e.lines && <p className="text-sm text-danger">{e.lines}</p>}
        </div>
      )}
    </ActionForm>
  );
}
