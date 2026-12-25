import express, { Router, type RequestHandler } from "express";
import { z } from "zod";
import { IdParams, line, PageQuery } from "../../lib/params.js";
import { assertSafeUrl, HttpError } from "../../lib/safe-http.js";
import type { SettingsRepository } from "../settings/repository.js";
import type { AlertRepository } from "./repository.js";

const ListQuery = z.object({
  status: z.enum(["open", "resolved"]).default("open"),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  before: z.coerce.number().int().positive().optional(),
});
const WatchBody = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("port"),
    portCode: z.string().regex(/^[A-Z]{5}$/),
    thresholdHours: z.number().positive().max(720),
    label: line(80),
  }),
  z.object({
    kind: z.literal("vessel"),
    mmsi: z.number().int().min(100_000_000).max(999_999_999),
    thresholdHours: z.number().positive().max(720),
    label: line(80),
  }),
]);
const Webhook = z.object({ webhookUrl: z.url().max(2000).nullable() });

export function alertRoutes(deps: {
  repo: AlertRepository;
  settings: SettingsRepository;
  authenticate: RequestHandler;
  limit: RequestHandler;
  idempotent: RequestHandler;
  allowPrivate: boolean;
}): Router {
  const { repo, settings, authenticate } = deps;
  const router = Router();
  const json = express.json({ limit: "10kb" });

  router.get("/v1/watches", authenticate, async (req, res) => {
    const q = PageQuery.parse(req.query);
    res.json({ watches: await repo.listWatches(res.locals.apiKeyId!, q.limit, q.offset) });
  });
  router.post("/v1/watches", authenticate, deps.limit, json, deps.idempotent, async (req, res) => {
    const created = await repo.createWatch(res.locals.apiKeyId!, WatchBody.parse(req.body));
    if (created === "no_port") return void res.status(422).json({ error: "Unknown port code" });
    if (created === "duplicate") return void res.status(409).json({ error: "You already watch this port or ship" });
    res.status(201).json(created);
  });
  router.delete("/v1/watches/:id", authenticate, async (req, res) => {
    if (!(await repo.deleteWatch(res.locals.apiKeyId!, IdParams.parse(req.params).id)))
      return void res.status(404).json({ error: "Watch not found" });
    res.status(204).end();
  });
  router.get("/v1/alerts", authenticate, async (req, res) => {
    const q = ListQuery.parse(req.query);
    const alerts = await repo.listAlerts(res.locals.apiKeyId!, { open: q.status === "open", limit: q.limit, before: q.before });
    res.json({ alerts, next: alerts.length === q.limit ? alerts.at(-1)!.id : null });
  });

  router.get("/v1/settings", authenticate, async (_req, res) => void res.json(await settings.get(res.locals.apiKeyId!)));
  router.put("/v1/settings", authenticate, deps.limit, json, async (req, res) => {
    const { webhookUrl } = Webhook.parse(req.body);
    if (webhookUrl !== null)
      try {
        await assertSafeUrl(webhookUrl, deps.allowPrivate);
      } catch (err) {
        if (err instanceof HttpError) return void res.status(400).json({ error: `The webhook URL ${err.message}` });
        throw err;
      }
    // The signing secret is shown once, here.
    res.json(await settings.setWebhook(res.locals.apiKeyId!, webhookUrl));
  });
  return router;
}
