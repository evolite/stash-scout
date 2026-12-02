import { Router } from "express";
import type { AppConfig } from "../config.js";
import { isWhisparrConfigured } from "../config.js";
import type { WhisparrClient } from "../whisparrClient.js";
import { db } from "../db.js";
import { logDecision } from "../decisionLog.js";

/** `modelId` names the scorer model behind a score the card sent, for the decision log. */
export function whisparrRouter(cfg: AppConfig, whisparr: WhisparrClient, modelId: () => string | null) {
  const router = Router();

  router.post("/whisparr/scenes/:stashId", async (req, res) => {
    if (!isWhisparrConfigured(cfg)) return void res.status(400).json({ error: "Whisparr not configured" });
    try {
      const movie = await whisparr.addScene(req.params.stashId);
      db.prepare("DELETE FROM skip_log WHERE stash_id = ?").run(req.params.stashId);
      logDecision(db, { stashId: req.params.stashId, decision: "add", score: req.body?.score, model: modelId() });
      res.json(movie);
    } catch (err) {
      res.status(502).json({ error: (err as Error).message });
    }
  });

  router.post("/whisparr/scenes/:movieId/monitor", async (req, res) => {
    if (!isWhisparrConfigured(cfg)) return void res.status(400).json({ error: "Whisparr not configured" });
    try {
      const monitored = !!req.body.monitored;
      const movie = await whisparr.setMonitored(Number(req.params.movieId), monitored);
      const stashId = movie.stashId ?? movie.foreignId;
      if (stashId) logDecision(db, { stashId, decision: monitored ? "add" : "remove", score: req.body.score, model: modelId() });
      res.json(movie);
    } catch (err) {
      res.status(502).json({ error: (err as Error).message });
    }
  });

  router.get("/whisparr/options", async (_req, res) => {
    if (!isWhisparrConfigured(cfg)) return void res.status(400).json({ error: "Whisparr not configured" });
    try {
      const [rootFolders, qualityProfiles] = await Promise.all([
        whisparr.getRootFolders(),
        whisparr.getQualityProfiles(),
      ]);
      res.json({ rootFolders, qualityProfiles });
    } catch (err) {
      res.status(502).json({ error: (err as Error).message });
    }
  });

  return router;
}
