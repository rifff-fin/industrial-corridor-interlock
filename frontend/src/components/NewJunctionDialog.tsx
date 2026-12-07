import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { ApiError } from '../api/client';
import { DIRECTIONS, type Direction } from '../api/types';
import { DEFAULT_FORM, nameFromId, suggestId, validateJunctionForm, type FormErrors, type JunctionFormValues } from '../lib/junctionForm';
import { useConsole } from '../state/ConsoleProvider';
import { isBusy } from '../state/store';

export function NewJunctionDialog({ onClose }: { onClose(): void }) {
  const { state, actions } = useConsole();
  const ref = useRef<HTMLDialogElement>(null);
  const [values, setValues] = useState<JunctionFormValues>(() => ({ id: suggestId(state.order), name: '', ...DEFAULT_FORM }));
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<ApiError | null>(null);
  const busy = isBusy(state, 'create');

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const { body, errors } = validateJunctionForm(values, state.order);
  const show: FormErrors = touched ? errors : {};

  const set = <K extends keyof JunctionFormValues>(key: K, value: JunctionFormValues[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    setServerError(null);
  };

  const toggle = (d: Direction, on: boolean) =>
    set('directions', on ? [...values.directions, d] : values.directions.filter((x) => x !== d));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!body) return;
    const error = await actions.createJunction(body);
    if (error) setServerError(error);
    else onClose();
  };

  return (
    <dialog ref={ref} className="dialog" onClose={onClose} aria-labelledby="new-junction-title">
      <form onSubmit={(e) => void submit(e)} noValidate>
        <header className="panel-head">
          <h2 id="new-junction-title">New junction</h2>
          <span className="panel-meta">POST /api/junctions</span>
        </header>

        <div className="dialog-body">
          <div className="form-grid">
            <Field label="Junction id" error={show.id}>
              <input className="mono" value={values.id} onChange={(e) => set('id', e.target.value)} autoFocus maxLength={48} />
            </Field>
            <Field label="Display name" error={show.name}>
              <input value={values.name} placeholder={nameFromId(values.id.trim()) || 'Junction B'} onChange={(e) => set('name', e.target.value)} maxLength={80} />
            </Field>
          </div>

          <fieldset className="approaches">
            <legend>Approaches</legend>
            {DIRECTIONS.map((d) => (
              <label key={d} className="check">
                <input type="checkbox" checked={values.directions.includes(d)} onChange={(e) => toggle(d, e.target.checked)} />
                {d}
              </label>
            ))}
            {show.directions && <span className="field-error">{show.directions}</span>}
          </fieldset>

          <div className="section-label">Timings (yellow 5 s and all-red 2 s are fixed safety values)</div>
          <div className="form-grid form-grid-3">
            <Field label="Min green (s)" error={show.minGreenS}>
              <input className="mono" type="number" value={values.minGreenS} onChange={(e) => set('minGreenS', e.target.value)} />
            </Field>
            <Field label="Max green (s)" error={show.maxGreenS}>
              <input className="mono" type="number" value={values.maxGreenS} onChange={(e) => set('maxGreenS', e.target.value)} />
            </Field>
            <Field label="Starvation after (s)" error={show.starvationS}>
              <input className="mono" type="number" value={values.starvationS} onChange={(e) => set('starvationS', e.target.value)} />
            </Field>
            <Field label="ACK timeout (ms)" error={show.ackTimeoutMs}>
              <input className="mono" type="number" value={values.ackTimeoutMs} onChange={(e) => set('ackTimeoutMs', e.target.value)} />
            </Field>
            <Field label="Default manual hold (s)" error={show.manualHoldS}>
              <input className="mono" type="number" value={values.manualHoldS} onChange={(e) => set('manualHoldS', e.target.value)} />
            </Field>
          </div>

          {serverError && (
            <div className="banner banner-warn form-banner" role="alert">
              <strong className="banner-title">Rejected by the server</strong>
              <span className="banner-text">
                {serverError.status || 'no response'} {serverError.code}: {serverError.message}
                {serverError.details.length > 0 && ` (${serverError.details.map((d) => `${d.path}: ${d.message}`).join('; ')})`}
              </span>
            </div>
          )}
        </div>

        <footer className="dialog-foot">
          <button type="button" className="btn" onClick={() => ref.current?.close()}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || (touched && !body)} aria-busy={busy}>
            {busy ? 'Creating…' : 'Create junction'}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

function Field({ label, error, children }: { label: string; error?: string; children: ReactNode }) {
  return (
    <label className={`field${error ? ' has-error' : ''}`}>
      <span>{label}</span>
      {children}
      {error && <em className="field-error">{error}</em>}
    </label>
  );
}
