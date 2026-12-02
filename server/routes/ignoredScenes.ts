import { Router } from "express";
import { db } from "../db.js";
import type { AppConfig } from "../config.js";
import type { WhisparrClient } from "../whisparrClient.js";
import { skipScene, undoLatestSkip } from "../skips.js";
import { logDecision } from "../decisionLog.js";

/** `modelId` names the scorer model behind a score the card sent, for the decision log. */
export function ignoredScenesRouter(cfg: AppConfig, whisparr: WhisparrClient, modelId: () => string | null) {
  const router = Router();

  router.post("/ignored-scenes", async (req, res) => {
    if (!cfg.whisparrBaseUrl || !cfg.whisparrApiKey) return void res.status(400).json({ error: "Skipping needs Whisparr — set it up in Settings." });
    try {
      const stashId = String(req.body.id);
      await skipScene(db, whisparr, stashId);
      logDecision(db, { stashId, decision: "skip", score: req.body.score, model: modelId() });
      res.status(204).end();
    } catch (err) {
      res.status(502).json({ error: (err as Error).message });
    }
  });

  router.delete("/ignored-scenes/latest", async (_req, res) => {
    try {
      const id = await undoLatestSkip(db, whisparr);
      if (id) logDecision(db, { stashId: id, decision: "undo-skip" });
      res.json({ id });
    } catch (err) {
      res.status(502).json({ error: (err as Error).message });
    }
  });

  return router;
}
