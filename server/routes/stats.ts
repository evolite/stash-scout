import { Router } from "express";
import type { AppConfig } from "../config.js";
import { isWhisparrConfigured } from "../config.js";
import type { WhisparrClient, WhisparrScene, WhisparrQueueItem } from "../whisparrClient.js";
import { db } from "../db.js";
import { getSkippedIds } from "../skips.js";
import type { StatsSummary } from "../../shared/types.js";

const TIMELINE_DAYS = 30;

function classifyMovies(movies: WhisparrScene[], queue: WhisparrQueueItem[]) {
  const queuedMovieIds = new Set(queue.map((q) => q.movieId));
  let downloaded = 0;
  let downloading = 0;
  let wanted = 0;
  let unmonitored = 0;
  let monitoredTotal = 0;
  for (const m of movies) {
    if (m.monitored) monitoredTotal++;
    if (m.hasFile) downloaded++;
    else if (queuedMovieIds.has(m.id)) downloading++;
    else if (m.monitored) wanted++;
    else unmonitored++;
  }
  return { totalInWhisparr: movies.length, downloaded, downloading, wanted, unmonitored, monitoredTotal };
}

function aggregateDownloadProgress(queue: WhisparrQueueItem[]): number | null {
  let totalSize = 0;
  let totalRemaining = 0;
  for (const q of queue) {
    if (!q.size) continue;
    totalSize += q.size;
    totalRemaining += q.sizeleft ?? 0;
  }
  if (totalSize === 0) return null;
  return Math.round(((totalSize - totalRemaining) / totalSize) * 100);
}

function buildTimeline(movies: WhisparrScene[]): StatsSummary["timeline"] {
  const countsByDay = new Map<string, number>();
  for (const m of movies) {
    if (!m.added) continue;
    const day = m.added.slice(0, 10);
    countsByDay.set(day, (countsByDay.get(day) ?? 0) + 1);
  }
  const timeline: StatsSummary["timeline"] = [];
  const today = new Date();
  for (let i = TIMELINE_DAYS - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setUTCDate(d.getUTCDate() - i);
    const day = d.toISOString().slice(0, 10);
    timeline.push({ date: day, count: countsByDay.get(day) ?? 0 });
  }
  return timeline;
}

export function statsRouter(cfg: AppConfig, whisparr: WhisparrClient) {
  const router = Router();

  router.get("/stats", async (_req, res) => {
    try {
      let counts = { totalInWhisparr: 0, downloaded: 0, downloading: 0, wanted: 0, unmonitored: 0, monitoredTotal: 0 };
      let timeline: StatsSummary["timeline"] = [];
      let downloadProgress: number | null = null;

      if (isWhisparrConfigured(cfg)) {
        const { movies, queue } = await whisparr.getBulkStatusSource();
        counts = classifyMovies(movies, queue);
        timeline = buildTimeline(movies);
        downloadProgress = aggregateDownloadProgress(queue);
      }

      const { total, subscribed } = db
        .prepare("SELECT COUNT(*) AS total, SUM(watched) AS subscribed FROM filters")
        .get() as { total: number; subscribed: number | null };
      const ignoredCount = (await getSkippedIds(db, cfg, whisparr)).size;

      const summary: StatsSummary = {
        ...counts,
        downloadProgress,
        ignoredCount,
        savedFiltersCount: total,
        subscribedFiltersCount: subscribed ?? 0,
        timeline,
      };
      res.json(summary);
    } catch (err) {
      res.status(502).json({ error: (err as Error).message });
    }
  });

  return router;
}
