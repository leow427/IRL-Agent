import type { ServiceContext } from "../context";
import { checkCapacity } from "./bookings";
import { createHeartbeat, recordRestartGap, type Heartbeat } from "./heartbeat";
import { maintenanceNow } from "./machine";
import { createModelMonitor, type ModelMonitor, type Probe, type Wake } from "./model-monitor";
import { createPauseLedger, type PauseLedger } from "./pause";
import { deleteQueueEntry } from "./queue";
import { recoverAfterRestart } from "./recovery";
import { createScheduler, type Scheduler } from "./scheduler";
import { withSettingConstraints } from "./setting-constraints";
import { createStreamHub, type StreamHub } from "./stream-hub";
import { createTurnEngine } from "./turns";

export interface Sharing {
  scheduler: Scheduler;
  ledger: PauseLedger;
  heartbeat: Heartbeat;
  model: ModelMonitor;
  hub: StreamHub;
  /**
   * Run on each heartbeat: for each open turn with replies in flight, records now as its last reply end, so a crash
   * during a reply restarts the quiet clock from the crash, not from the request (PA-24). Changes no running timer:
   * quiet time does not run while replies are in flight, and the drain writes the real end.
   */
  recordRepliesInFlight(): void;
  start(): void;
  stop(opts?: { graceful?: boolean }): void;
}

/**
 * Installs the sharing rules on ctx: a turn engine driven by the scheduler replaces Phase 1's, and settings refuse
 * meaningless combinations and reconcile on change. Run after installTurns, whose disable hook follows ctx.turns.
 * `background` starts the heartbeat and the model monitor; tests leave it off. `wake` reloads a stopped model (F-1),
 * except during maintenance, when an admin may be working on the engine.
 */
export function installSharing(ctx: ServiceContext, opts: { probe: Probe; wake?: Wake; background: boolean }): Sharing {
  const ledger = createPauseLedger(ctx.db, ctx.clock);
  const heartbeat = createHeartbeat(ctx.db, ctx.clock, ledger);
  const scheduler = createScheduler({ ctx, ledger, checkGap: heartbeat.checkGap });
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
  ctx.settings = withSettingConstraints(ctx.settings, reconcileChanged, (capacity) => checkCapacity(ctx, capacity));
  const engine = createTurnEngine({ db: ctx.db, clock: ctx.clock, rules: scheduler.rules(), beforeAdmit: scheduler.reconcile });
  scheduler.attach(engine);
  ctx.turns = engine;
  // Section 5.7: runs after endTurnOnDisable inside disableUser's transaction, which has already ended the turn and
  // aborts its replies with no grace. Rows only: the engine's state changes after the commit, so the reconcile waits too.
  ctx.hooks.userDisabled.push((userId) => {
    // PA-452: never before the time its turn started, even when the clock was set back meanwhile.
    ctx.db.run(
      "UPDATE bookings SET state = 'cancelled', ended_at = MAX(MIN(?, end_at), COALESCE(started_at, 0)), end_reason = 'account_disabled', cancelled_by_user_id = NULL WHERE owner_user_id = ? AND state IN ('scheduled', 'active')",
      ctx.clock.now(),
      userId,
    );
    deleteQueueEntry(ctx.db, userId);
    ctx.db.afterCommit(() => reconcile({ changed: true }));
  });
  const model = createModelMonitor({
    clock: ctx.clock,
    ledger,
    probe: opts.probe,
    log: ctx.log,
    onChange: reconcileChanged,
    wake: opts.wake,
    canWake: () => !maintenanceNow(scheduler.view()),
  });
  const hub = createStreamHub(ctx, scheduler);
  const sharing: Sharing = {
    scheduler,
    ledger,
    heartbeat,
    model,
    hub,
    recordRepliesInFlight() {
      for (const turn of scheduler.lab().turns) if (turn.inflight > 0) ctx.db.run("UPDATE turns SET last_reply_end_at = ? WHERE id = ?", ctx.clock.now(), turn.id);
    },
    start() {
      recordRestartGap(ctx.db, ctx.clock, ledger);
      recoverAfterRestart(ctx, engine);
      scheduler.reconcile();
      if (opts.background) {
        // Every heartbeat also reconciles, so a pass that failed is retried: its wake timer is not re-armed.
        heartbeat.start(() => {
          // The hub logs its own errors, so the reconcile below always runs.
          hub.tick();
          try {
            sharing.recordRepliesInFlight();
          } catch (e) {
            ctx.log.error("scheduler.reply_record_failed", { error_name: e instanceof Error ? e.name : typeof e });
          }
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
      const graceful = stopOpts?.graceful ?? false;
      try {
        // Before the final beat, so a clean restart during a reply loses no reply time.
        if (graceful) sharing.recordRepliesInFlight();
      } finally {
        heartbeat.stop({ graceful });
      }
    },
  };
  ctx.sharing = sharing;
  return sharing;
}
