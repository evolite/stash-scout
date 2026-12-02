import { Router, type Request, type Response } from "express";
import type { StashDBClient } from "../stashdbClient.js";
import { parseStashFilter, parsePerformerFilter } from "../filterUtils.js";
import type { AppConfig } from "../config.js";
import type { LocalStashClient } from "../localStashClient.js";
import type { WhisparrClient } from "../whisparrClient.js";
import { getGlobalExcludeIds, mergeExcludeIds, getSubscribedFeed } from "../subscribedFeed.js";
import { getSkippedIds } from "../skips.js";
import { db } from "../db.js";
import type { PreferenceScorer } from "../preferenceScorer.js";
import { fetchFilteredPage, parseHide, type RankOption } from "../statusFilter.js";

/**
 * How far the Subscribed feed is read before it's ordered by score. Each raw page of the merged feed
 * asks StashDB once per subscribed source (30 requests a minute), and month and year are reshuffled
 * on every visit, so those stop sooner: 120 takes ~10s on "year", 300 took over a minute.
 */
const FEED_RANK_LIMIT: Record<string, number> = { week: 300, month: 120, year: 120 };
/** The most a list asks to have ordered by score (Trending asks for 100). */
const MAX_RANK_LIMIT = 300;

/** An upstream (StashDB, Whisparr, local Stash) failed: log it, so a 502 the page showed leaves a trace. */
function upstreamError(req: Request, res: Response, err: unknown): void {
  const message = (err as Error).message;
  console.warn(`${req.method} ${req.path} failed:`, message);
  res.status(502).json({ error: message });
}

export function scenesRouter(stashdb: StashDBClient, cfg: AppConfig, localStash: LocalStashClient, whisparr: WhisparrClient, scorer: PreferenceScorer) {
  const router = Router();
  /** Whole-list ordering by score, only when the page asks (Best first) and the scorer is running. */
  const rankBy = (q: Record<string, unknown>, limit: number): RankOption | undefined =>
    cfg.preferenceScoring && q.rank === "1" ? { limit, order: (scenes) => scorer.rankAll(scenes) } : undefined;

  router.get("/scenes", async (req, res) => {
    try {
      const q = req.query as Record<string, unknown>;
      const { input, excludeTagIds } = parseStashFilter(q);
      const page = q.page ? Number(q.page) : 1;
      const perPage = q.per_page ? Number(q.per_page) : 25;
      input.page = page;
      input.per_page = perPage;
      const refresh = q.refresh === "1" || q.refresh === "true";
      if (refresh) await whisparr.refreshMovies();
      const allExcludes = mergeExcludeIds(excludeTagIds, getGlobalExcludeIds());

      const unadded = q.unadded === "1";
      const maxDuration = q.max_duration ? Number(q.max_duration) : undefined;
      const hide = parseHide(q.hide);
      const ignoredIds = await getSkippedIds(db, cfg, whisparr);
      // A list with a known end (Trending: the top 100) can be ordered by score as a whole.
      const limit = q.limit ? Math.min(MAX_RANK_LIMIT, Math.max(1, Number(q.limit) || 0)) : undefined;
      const rank = limit ? rankBy(q, limit) : undefined;
      if (unadded || maxDuration || hide.length > 0 || ignoredIds.size > 0 || rank) {
        let bypass = refresh;
        const cacheKey = JSON.stringify({ route: "scenes", ...input, page: undefined, per_page: undefined, allExcludes, unadded, maxDuration, hide, rank: rank?.limit });
        const result = await fetchFilteredPage(
          cfg,
          { localStash, whisparr },
          (rawPage, pp) => {
            const b = bypass;
            bypass = false;
            return allExcludes.length > 0
              ? stashdb.queryScenesExcluding({ ...input, page: rawPage, per_page: pp }, allExcludes, b)
              : stashdb.queryScenes({ ...input, page: rawPage, per_page: pp }, b);
          },
          page,
          perPage,
          cacheKey,
          { requireUnadded: unadded, maxDurationSeconds: maxDuration, excludeIds: ignoredIds, hide, bypassCache: refresh, rank },
        );
        res.json(await scorer.annotate(result));
        return;
      }

      const result = allExcludes.length > 0
        ? await stashdb.queryScenesExcluding(input, allExcludes, refresh)
        : await stashdb.queryScenes(input, refresh);
      res.json(await scorer.annotate(result));
    } catch (err) {
      upstreamError(req, res, err);
    }
  });

  router.get("/scenes/random", async (req, res) => {
    try {
      const q = req.query as Record<string, unknown>;
      const { input, excludeTagIds } = parseStashFilter(q);
      const page = q.page ? Number(q.page) : 1;
      const perPage = q.per_page ? Number(q.per_page) : 25;
      const refresh = q.refresh === "1" || q.refresh === "true";
      if (refresh) await whisparr.refreshMovies();
      const allExcludes = mergeExcludeIds(excludeTagIds, getGlobalExcludeIds());
      const unadded = q.unadded === "1";
      const hide = parseHide(q.hide);
      const ignoredIds = await getSkippedIds(db, cfg, whisparr);

      let bypass = refresh;
      const cacheKey = JSON.stringify({ route: "random", ...input, page: undefined, per_page: undefined, allExcludes, unadded, hide });
      const result = await fetchFilteredPage(
        cfg,
        { localStash, whisparr },
        (rawPage, pp) => {
          const b = bypass;
          bypass = false;
          return stashdb.queryScenesRandomWindow({ ...input, page: rawPage, per_page: pp }, allExcludes, { reset: b, bypassCache: b });
        },
        page,
        perPage,
        cacheKey,
        { requireUnadded: unadded, excludeIds: ignoredIds, hide, bypassCache: refresh },
      );
      res.json(await scorer.annotate(result));
    } catch (err) {
      upstreamError(req, res, err);
    }
  });

  router.get("/tags/search", async (req, res) => {
    try {
      const term = String(req.query.term ?? "");
      res.json(await stashdb.findTags(term));
    } catch (err) {
      upstreamError(req, res, err);
    }
  });

  router.get("/tags/byIds", async (req, res) => {
    try {
      const ids = String(req.query.ids ?? "").split(",").filter(Boolean);
      res.json(await stashdb.findTagsByIds(ids));
    } catch (err) {
      upstreamError(req, res, err);
    }
  });

  router.get("/performers", async (req, res) => {
    try {
      const q = req.query as Record<string, unknown>;
      const { input, criteria } = parsePerformerFilter(q);
      const refresh = q.refresh === "1" || q.refresh === "true";
      res.json(await stashdb.queryPerformers(input, criteria, refresh));
    } catch (err) {
      upstreamError(req, res, err);
    }
  });

  router.get("/performers/search", async (req, res) => {
    try {
      const term = String(req.query.term ?? "");
      res.json(await stashdb.findPerformers(term));
    } catch (err) {
      upstreamError(req, res, err);
    }
  });

  router.get("/performers/byIds", async (req, res) => {
    try {
      const ids = String(req.query.ids ?? "").split(",").filter(Boolean);
      res.json(await stashdb.findPerformersByIds(ids));
    } catch (err) {
      upstreamError(req, res, err);
    }
  });

  router.get("/performers/:id/details", async (req, res) => {
    try {
      const details = await stashdb.findPerformerDetails(String(req.params.id));
      if (!details) return res.status(404).json({ error: "not found" });
      res.json(details);
    } catch (err) {
      upstreamError(req, res, err);
    }
  });

  router.get("/studios/:id/details", async (req, res) => {
    try {
      const details = await stashdb.findStudioDetails(String(req.params.id));
      if (!details) return res.status(404).json({ error: "not found" });
      res.json(details);
    } catch (err) {
      upstreamError(req, res, err);
    }
  });

  router.get("/studios/search", async (req, res) => {
    try {
      const term = String(req.query.term ?? "");
      res.json(await stashdb.findStudios(term));
    } catch (err) {
      upstreamError(req, res, err);
    }
  });

  router.get("/studios/byIds", async (req, res) => {
    try {
      const ids = String(req.query.ids ?? "").split(",").filter(Boolean);
      res.json(await stashdb.findStudiosByIds(ids));
    } catch (err) {
      upstreamError(req, res, err);
    }
  });

  router.get("/subscribed-feed", async (req, res) => {
    try {
      const q = req.query as Record<string, unknown>;
      const page = q.page ? Number(q.page) : 1;
      const perPage = q.per_page ? Number(q.per_page) : 25;
      const window = typeof q.window === "string" ? q.window : "week";
      const refresh = q.refresh === "1" || q.refresh === "true";
      if (refresh) await whisparr.refreshMovies();
      const source = typeof q.source === "string" ? q.source : undefined;
      const unadded = q.unadded !== "0";
      const hide = parseHide(q.hide);
      const result = await getSubscribedFeed({ stashdb, cfg, localStash, whisparr }, { window, page, perPage, refresh, source, unadded, hide, rank: rankBy(q, FEED_RANK_LIMIT[window] ?? FEED_RANK_LIMIT.week) });
      res.json(await scorer.annotate(result));
    } catch (err) {
      upstreamError(req, res, err);
    }
  });

  return router;
}
