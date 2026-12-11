import type { ServiceContext } from "../context";
import { createHeartbeat, recordRestartGap, type Heartbeat } from "./heartbeat";
import { createModelMonitor, type ModelMonitor, type Probe } from "./model-monitor";
import { createPauseLedger, type PauseLedger } from "./pause";
import { deleteQueueEntry } from "./queue";
import { createScheduler, type Scheduler } from "./scheduler";
import { withSettingConstraints } from "./setting-constraints";
import { createStreamHub, type StreamHub } from "./stream-hub";
import { createTurnEngine } from "./turns";
import { singleHolderWalkUp } from "./walk-up";

export interface Sharing {
  scheduler: Scheduler;
  ledger: PauseLedger;
  heartbeat: Heartbeat;
  model: ModelMonitor;
  hub: StreamHub;
  start(): void;
  stop(opts?: { graceful?: boolean }): void;
}

/**
 * Installs the sharing rules on ctx: a turn engine driven by the scheduler replaces Phase 1's, and settings refuse
 * meaningless combinations and reconcile on change. Run after installTurns, whose disable hook follows ctx.turns.
 * `background` starts the heartbeat and the model monitor; tests leave it off.
 */
export function installSharing(ctx: ServiceContext, opts: { probe: Probe; background: boolean }): Sharing {
  const ledger = createPauseLedger(ctx.db, ctx.clock);
  const scheduler = createScheduler({ ctx, ledger });
  // For callbacks whose caller cannot handle a throw: logged here.
  const reconcile = (o?: { changed?: boolean }) => {
    try {
      scheduler.reconcile(o);
    } catch (e) {
      ctx.log.error("scheduler.reconcile_failed", { error_name: e instanceof Error ? e.name : typeof e });
    }
  };
  // A model or setting change is announced with `changed`.
  const reconcileChanged = () => reconcile({ changed: true });
  // A change is stored and audited before this runs, so a failing pass is logged rather than failing the request.
  ctx.settings = withSettingConstraints(ctx.settings, reconcileChanged);
  const engine = createTurnEngine({ db: ctx.db, clock: ctx.clock, rules: [...scheduler.rules(), singleHolderWalkUp], beforeAdmit: scheduler.reconcile });
  scheduler.attach(engine);
  ctx.turns = engine;
  // Section 5.7: runs after endTurnOnDisable inside disableUser's transaction, which has already ended the turn and
  // aborts its replies with no grace. Rows only: the engine's state changes after the commit, so the reconcile waits too.
  ctx.hooks.userDisabled.push((userId) => {
    ctx.db.run(
      "UPDATE bookings SET state = 'cancelled', ended_at = ?, end_reason = 'account_disabled', cancelled_by_user_id = NULL WHERE owner_user_id = ? AND state IN ('scheduled', 'active')",
      ctx.clock.now(),
      userId,
    );
    deleteQueueEntry(ctx.db, userId);
    ctx.db.afterCommit(() => reconcile({ changed: true }));
  });
  const heartbeat = createHeartbeat(ctx.db, ctx.clock);
  const model = createModelMonitor({ clock: ctx.clock, ledger, probe: opts.probe, log: ctx.log, onChange: reconcileChanged });
  const hub = createStreamHub(ctx, scheduler);
  const sharing: Sharing = {
    scheduler,
    ledger,
    heartbeat,
    model,
    hub,
    start() {
      recordRestartGap(ctx.db, ctx.clock, ledger);
      scheduler.reconcile();
      if (opts.background) {
        // Every heartbeat also reconciles, so a pass that failed is retried: its wake timer is not re-armed.
        heartbeat.start(() => {
          // The hub logs its own errors, so the reconcile below always runs.
          hub.tick();
          reconcile();
        });
        model.start();
      }
    },
    stop(stopOpts) {
      // First, so closing streams writes no contact and runs no reconcile.
      hub.closeAll();
      scheduler.stop();
      model.stop();
      heartbeat.stop({ graceful: stopOpts?.graceful ?? false });
    },
  };
  ctx.sharing = sharing;
  return sharing;
}
