import type { StartupDiagnostic } from './startup-diagnostic.js';
import type { EngineEvent, EngineFactory, EngineFile } from './engine.js';
import type { AutomaticVenaryoHlsPlayback } from './venaryo-hls.js';

export interface PreparedOpeningBudget {
  sourceId: string;
  until: number;
}

/** Adopt one existing preparation. Never reopen it or run an extra source race. */
export function playPreparedVenaryo(
  inner: EngineFactory,
  lease: AutomaticVenaryoHlsPlayback,
  onStartupFailure: (opening?: PreparedOpeningBudget) => void,
  onNativeRetry: (
    startMs: number,
    paused: boolean,
    recovery?: import('./recovery-preferences.js').RecoveryPreferences,
    manualRetry?: true
  ) => void,
  stoppedError: string
): EngineFactory {
  return (emit, options) => {
    let generation = 0;
    let held = false;
    let started = false;
    let dropping = false;
    let opening: PreparedOpeningBudget | undefined;
    const openingFor = (file: EngineFile): PreparedOpeningBudget | undefined =>
      file.openingUntilMs !== undefined && Number.isFinite(file.openingUntilMs)
        ? { sourceId: lease.sourceId, until: file.openingUntilMs }
        : undefined;
    const abandon = () => {
      if (!held) return;
      held = false;
      lease.lost.removeEventListener('abort', lost);
      void lease.close();
    };
    function reportStartFailure(
      diagnostic?: StartupDiagnostic,
      event?: Extract<EngineEvent, { type: 'failed' | 'unplayable' }>
    ) {
      if (!held) return;
      abandon();
      dropping = true;
      engine.close();
      dropping = false;
      if (!started) {
        if (diagnostic) emit({ type: 'startup-fallback', diagnostic });
        onStartupFailure(opening);
      } else
        emit(
          event?.type === 'failed'
            ? event
            : { type: 'failed', error: stoppedError }
        );
    }
    const lost = () =>
      reportStartFailure({ reason: 'hls-lease-renewal-failed' });
    const engine = inner((event) => {
      if (dropping) return;
      if (held) {
        if (event.type === 'state' && event.state.started) {
          started = true;
          opening = undefined;
        }
        if (event.type === 'failed' || event.type === 'unplayable')
          return reportStartFailure(event.diagnostic, event);
      }
      emit(event);
    }, options);

    return {
      ...engine,
      load(file) {
        const at = ++generation;
        abandon();
        void Promise.resolve().then(() => {
          if (at !== generation) return;
          if (file.source.Id !== lease.sourceId) {
            onStartupFailure();
            return;
          }
          // A deliberate retry of the retired package must re-resolve the
          // exact source, even if this grant never delivered its first frame.
          if (file.manualRetry) {
            onNativeRetry(file.startMs, !!file.paused, file.recovery, true);
            return;
          }
          if (lease.claim()) {
            opening = openingFor(file);
            held = true;
            started = false;
            lease.lost.addEventListener('abort', lost, { once: true });
            engine.load({
              ...file,
              url: lease.url,
              headers: undefined,
              progressiveVodHls: true,
              source: { ...file.source, Container: 'ts' },
            });
          } else if (started)
            onNativeRetry(file.startMs, !!file.paused, file.recovery);
          else onStartupFailure(openingFor(file));
        });
      },
      close() {
        generation++;
        abandon();
        engine.close();
      },
    };
  };
}
