import { useState } from 'react';
import type { ControllerInjection, InjectionResult, JunctionView } from '../api/types';
import { DIR_SHORT } from '../lib/labels';
import { useConsole } from '../state/ConsoleProvider';
import { isBusy } from '../state/store';
import { Panel } from './Panel';

/** Drives the simulated PLC: inject responses to commands and change its behaviour. */
export function ControllerPanel({ junction: j }: { junction: JunctionView }) {
  const { state, actions } = useConsole();
  const device = state.devices[j.id];
  const [delay, setDelay] = useState('6000');
  const [latency, setLatency] = useState<string | null>(null);
  const [last, setLast] = useState<InjectionResult | null>(null);

  const delayMs = Number(delay);
  const delayOk = Number.isInteger(delayMs) && delayMs >= 0 && delayMs <= 30_000;
  const latencyText = latency ?? String(device?.latency_ms ?? '');
  const latencyMs = Number(latencyText);
  const latencyOk = latencyText !== '' && Number.isInteger(latencyMs) && latencyMs >= 0 && latencyMs <= 10_000;

  const inject = async (status: ControllerInjection['status'], delayed = false) => {
    const result = await actions.inject({ junction_id: j.id, status, ...(delayed ? { delay_ms: delayMs } : {}) });
    if (result) setLast(result);
  };

  const button = (status: ControllerInjection['status'], label: string, className = 'btn') => {
    const busy = isBusy(state, `plc:${status}`);
    return (
      <button type="button" className={className} disabled={busy} aria-busy={busy} onClick={() => void inject(status)}>
        {busy ? 'Sending…' : label}
      </button>
    );
  };

  const delayedBusy = isBusy(state, 'plc:ACK:delayed');
  const configBusy = isBusy(state, 'plc:config');
  const awaiting = device?.awaiting_command;

  return (
    <Panel title="Controller (simulated PLC)" meta="POST /api/controller/ack">
      <table className="kv">
        <tbody>
          <tr>
            <th scope="row">Device</th>
            <td>
              {device ? (
                <span className={`tag ${device.online ? 'sev-normal' : 'sev-alarm'}`}>{device.online ? 'ONLINE' : 'OFFLINE'}</span>
              ) : (
                <span className="muted">loading…</span>
              )}
            </td>
          </tr>
          <tr>
            <th scope="row">Lamps showing</th>
            <td className="mono">
              {device?.shown_signals
                ? j.directions.map((d) => `${DIR_SHORT[d]} ${device.shown_signals?.[d] ?? '?'}`).join(' · ')
                : 'nothing commanded yet'}
            </td>
          </tr>
          <tr>
            <th scope="row">Awaiting answer</th>
            <td className="mono">
              {awaiting ? `${awaiting.command_id} → ${awaiting.target.aspect}${awaiting.target.phase ? `(${awaiting.target.phase})` : ''}` : 'none'}
            </td>
          </tr>
          <tr>
            <th scope="row">Scripted reply</th>
            <td className="mono">
              {device?.scripted_response
                ? `${device.scripted_response.status}${device.scripted_response.delay_ms ? ` after ${device.scripted_response.delay_ms} ms` : ''} to the next command`
                : 'none'}
            </td>
          </tr>
        </tbody>
      </table>

      <div className="section-label">Answer the command in flight (or the next one)</div>
      <div className="row">
        {button('ACK', 'ACK')}
        {button('NACK', 'NACK')}
        {button('OFFLINE', 'Go OFFLINE', 'btn btn-danger')}
      </div>
      <div className="row row-gap">
        <label className="field">
          <span>Delay (ms)</span>
          <input
            className="mono input-short"
            type="number"
            min={0}
            max={30000}
            step={500}
            value={delay}
            onChange={(e) => setDelay(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="btn"
          disabled={delayedBusy || !delayOk}
          aria-busy={delayedBusy}
          onClick={() => void inject('ACK', true)}
        >
          {delayedBusy ? 'Sending…' : 'Delayed ACK'}
        </button>
        <span className="hint">ACK timeout is {j.timings.ack_timeout_ms} ms</span>
      </div>
      {last && (
        <p className="result-line mono">
          {last.delivery}: {last.detail}
        </p>
      )}

      <div className="section-label">Behaviour</div>
      <div className="row">
        <label className="check">
          <input
            type="checkbox"
            checked={device?.auto_ack ?? true}
            disabled={!device || configBusy}
            onChange={(e) => void actions.configureController(j.id, { auto_ack: e.target.checked })}
          />
          Auto-ACK every command
        </label>
      </div>
      <div className="row row-gap">
        <label className="field">
          <span>Latency (ms)</span>
          <input
            className="mono input-short"
            type="number"
            min={0}
            max={10000}
            value={latencyText}
            onChange={(e) => setLatency(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="btn"
          disabled={!device || configBusy || !latencyOk || latencyMs === device.latency_ms}
          onClick={() => void actions.configureController(j.id, { latency_ms: latencyMs }).then(() => setLatency(null))}
        >
          Apply
        </button>
      </div>
      <p className="hint">
        With auto-ACK off, every command waits for an ACK from here; after the timeout the junction degrades. OFFLINE
        drops the junction to FAIL SAFE; an ACK brings the device back online.
      </p>
    </Panel>
  );
}
