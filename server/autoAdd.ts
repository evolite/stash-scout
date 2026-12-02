import type { AppConfig } from "./config.js";
import { isWhisparrConfigured } from "./config.js";
import type { StashDBClient } from "./stashdbClient.js";
import type { LocalStashClient } from "./localStashClient.js";
import type { WhisparrClient } from "./whisparrClient.js";
import type { PreferenceScorer } from "./preferenceScorer.js";
import type { Scene } from "../shared/types.js";
import { getSubscribedFeed } from "./subscribedFeed.js";
import { db } from "./db.js";
import { logDecision } from "./decisionLog.js";

const TICK_INTERVAL_MS = 60 * 60_000;
const FIRST_TICK_DELAY_MS = 60_000;
const MAX_FAILURES = 3;
const PER_TICK_LIMIT = 25;
/** With the gate on, look further down the feed so held scenes don't starve the per-tick limit. */
const GATED_CANDIDATES = 100;

export interface AutoAddDeps {
  stashdb: StashDBClient;
  localStash: LocalStashClient;
  whisparr: WhisparrClient;
  scorer: PreferenceScorer;
}

export interface AutoAddCandidate {
  scene: Scene;
  score: number | null;
}

export interface AutoAddSelection {
  gate: "active" | "inactive";
  /** Why the gate isn't active; auto-add then adds every match, as before the gate existed. */
  reason?: string;
  minScore?: number;
  add: AutoAddCandidate[];
  held: AutoAddCandidate[];
}

/** What the next auto-add run would add. Shared by the hourly tick and the Settings preview. */
export async function selectAutoAdds(cfg: AppConfig, deps: AutoAddDeps): Promise<AutoAddSelection> {
  const reason = (await deps.scorer.gateUnavailableReason()) ?? undefined;
  const gated = reason === undefined;
  const { scenes } = await getSubscribedFeed(
    { stashdb: deps.stashdb, cfg, localStash: deps.localStash, whisparr: deps.whisparr },
    { window: "week", page: 1, perPage: gated ? GATED_CANDIDATES : PER_TICK_LIMIT, unadded: true, autoAddOnly: true },
  );
  if (!gated) {
    return { gate: "inactive", reason, add: scenes.slice(0, PER_TICK_LIMIT).map((scene) => ({ scene, score: null })), held: [] };
  }
  const minScore = cfg.autoAddMinScore!;
  const scored = await Promise.all(scenes.map(async (scene) => ({ scene, score: (await deps.scorer.score(scene))?.score ?? null })));
  // A scene with no known studio, performers or tags can't be vouched for, so it waits for the user.
  const passing = scored.filter((c) => c.score !== null && c.score >= minScore).sort((a, b) => b.score! - a.score!);
  const held = scored.filter((c) => c.score === null || c.score < minScore);
  return { gate: "active", minScore, add: passing.slice(0, PER_TICK_LIMIT), held };
}

export function startAutoAdd(cfg: AppConfig, deps: AutoAddDeps): void {
  let running = false;
  const failures = new Map<string, number>();
  const tick = async () => {
    if (running) return;
    if (!isWhisparrConfigured(cfg) || !cfg.whisparrRootFolderPath || typeof cfg.whisparrQualityProfileId !== "number") return;
    running = true;
    try {
      const selection = await selectAutoAdds(cfg, deps);
      if (selection.gate === "inactive" && cfg.autoAddMinScore != null) {
        console.log(`auto-monitor: score gate inactive (${selection.reason}), adding every match`);
      }
      for (const { scene, score } of selection.held) {
        console.log(`auto-monitor: held "${scene.title ?? scene.id}" (score ${score ?? "none"} < ${selection.minScore})`);
      }
      for (const { scene, score } of selection.add) {
        if ((failures.get(scene.id) ?? 0) >= MAX_FAILURES) continue;
        try {
          await deps.whisparr.addScene(scene.id, { auto: true }); // NOSONAR
          logDecision(db, { stashId: scene.id, decision: "auto-add", score, model: deps.scorer.modelId() });
          const scored = score === null ? "" : ` (score ${score})`;
          console.log(`auto-monitor: "${scene.title ?? scene.id}"${scored} → Whisparr`);
        } catch (err) {
          failures.set(scene.id, (failures.get(scene.id) ?? 0) + 1);
          console.warn(`auto-monitor: failed to add ${scene.id}:`, (err as Error).message);
        }
      }
    } catch (err) {
      console.warn("auto-monitor tick failed:", (err as Error).message);
    } finally {
      running = false;
    }
  };
  setInterval(() => void tick(), TICK_INTERVAL_MS).unref();
  setTimeout(() => void tick(), FIRST_TICK_DELAY_MS).unref();
}
