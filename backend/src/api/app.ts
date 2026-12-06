import cors from 'cors';
import express from 'express';
import swaggerUi from 'swagger-ui-express';
import type { OperatorCommand } from '../domain/index.js';
import type { Runtime } from '../runtime.js';
import { errorHandler, notFound, outcomeStatus } from './errors.js';
import { openApiDocument } from './openapi.js';
import {
  CommandBody,
  ControllerAckBody,
  ControllerSettingsBody,
  CreateJunctionBody,
  HistoryQuery,
  TelemetryBody,
} from './schemas.js';
import { auditView, deviceView, injectionView, junctionView, outcomeView } from './views.js';

export interface AppOptions {
  corsOrigins?: string[];
  log?: (err: unknown) => void;
}

export function createApp(rt: Runtime, options: AppOptions = {}) {
  const { engine, plc, hub, history, clock } = rt;
  const startedAt = clock.now();
  const log = options.log ?? ((err) => console.error(err));

  // engine.get() throws JUNCTION_NOT_FOUND (-> 404), so every lookup doubles as the existence check
  const view = (id: string) => {
    const actor = engine.get(id);
    return junctionView(actor.config, actor.state, clock.now());
  };

  const app = express();
  app.disable('x-powered-by');
  app.use(cors({ origin: options.corsOrigins?.length ? options.corsOrigins : true }));
  app.use(express.json({ limit: '32kb' }));

  const api = express.Router();

  api.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      store: rt.storeKind,
      junctions: engine.list().length,
      live_clients: hub.clientCount(),
      uptime_s: Math.round((clock.now() - startedAt) / 1000),
      server_time: new Date(clock.now()).toISOString(),
    });
  });

  // ---------------------------------------------------------------- telemetry

  api.post('/telemetry/events', async (req, res) => {
    const body = TelemetryBody.parse(req.body);
    const outcome = await engine.ingest({
      eventId: body.event_id,
      type: body.event_type,
      junctionId: body.junction_id,
      vehicleId: body.vehicle_id,
      vehicleType: body.vehicle_type,
      direction: body.direction,
      sequenceNo: body.sequence_no,
      timestamp: body.timestamp,
    });
    res.status(outcomeStatus(outcome)).json(outcomeView(outcome, view(body.junction_id)));
  });

  // ---------------------------------------------------------------- junctions

  api.get('/junctions', (_req, res) => {
    res.json({ junctions: engine.list().map((a) => junctionView(a.config, a.state, clock.now())) });
  });

  api.post('/junctions', async (req, res) => {
    const body = CreateJunctionBody.parse(req.body);
    const actor = await engine.createJunction({
      id: body.id,
      name: body.name,
      directions: body.directions,
      minGreenMs: body.min_green_ms,
      maxGreenMs: body.max_green_ms,
      starvationMs: body.starvation_ms,
      ackTimeoutMs: body.ack_timeout_ms,
      manualOverrideMs: body.manual_override_ms,
      maxManualOverrideMs: body.max_manual_override_ms,
    });
    res.status(201).location(`/api/junctions/${actor.config.id}`).json(view(actor.config.id));
  });

  api.get('/junctions/:id', (req, res) => {
    res.json(view(req.params.id));
  });

  api.post('/junctions/:id/commands', async (req, res) => {
    const body = CommandBody.parse(req.body);
    const command: OperatorCommand =
      body.command === 'MANUAL_GREEN_REQUEST'
        ? {
            type: body.command,
            operatorId: body.operator_id,
            direction: body.direction,
            durationMs: body.duration_seconds === undefined ? undefined : body.duration_seconds * 1000,
          }
        : { type: body.command, operatorId: body.operator_id };
    const outcome = await engine.command(req.params.id, command);
    res.status(outcomeStatus(outcome)).json(outcomeView(outcome, view(req.params.id)));
  });

  api.get('/junctions/:id/history', async (req, res) => {
    const id = req.params.id;
    engine.get(id);
    const q = HistoryQuery.parse(req.query);
    const limit = q.limit ?? 100;
    const records = await history.history(id, {
      types: q.type,
      mode: q.mode,
      direction: q.direction,
      phase: q.phase,
      since: q.since,
      until: q.until,
      beforeId: q.before_id,
      limit,
    });
    const last = records.at(-1);
    res.json({
      junction_id: id,
      count: records.length,
      next_before_id: records.length === limit && last ? last.id : null,
      records: records.map(auditView),
    });
  });

  api.get('/junctions/:id/stream', (req, res) => {
    const initial = view(req.params.id); // 404 before any SSE headers go out
    hub.open(req.params.id, req, res, [{ event: 'snapshot', data: initial }]);
  });

  // ---------------------------------------------------------------- controller simulation

  api.post('/controller/ack', (req, res) => {
    const body = ControllerAckBody.parse(req.body);
    engine.get(body.junction_id);
    const result = plc.inject(body.junction_id, {
      status: body.status,
      delayMs: body.delay_ms,
      commandId: body.command_id,
      reportedSignals: body.reported_signals,
    });
    res.status(202).json(injectionView(result, plc.status(body.junction_id)));
  });

  api.get('/controller/:id', (req, res) => {
    engine.get(req.params.id);
    res.json(deviceView(plc.status(req.params.id)));
  });

  api.patch('/controller/:id', (req, res) => {
    const body = ControllerSettingsBody.parse(req.body);
    engine.get(req.params.id);
    res.json(deviceView(plc.configure(req.params.id, { autoAck: body.auto_ack, latencyMs: body.latency_ms })));
  });

  // ---------------------------------------------------------------- docs

  api.get('/openapi.json', (_req, res) => {
    res.json(openApiDocument);
  });

  app.use('/api', api);
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiDocument, { customSiteTitle: 'Interlock API' }));
  app.get('/', (_req, res) => res.redirect('/api/docs'));
  app.use(notFound);
  app.use(errorHandler(log));
  return app;
}
