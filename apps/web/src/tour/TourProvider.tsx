import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { Tour, type TourCloseReason } from "@astrolabe/ui";
import { getDesktopBridge } from "../desktop/bridge";
import { stepsFor } from "./steps";
import { readTourState, tourStorage, writeTourState } from "./tour-state";

/** The first launch waits a moment, so the page behind the dimming has appeared. */
const AUTO_START_DELAY_MS = 900;

interface TourControl {
  /** Starts the tour from the first step, on top of whatever page is open. */
  readonly start: () => void;
  readonly active: boolean;
}

const TourContext = createContext<TourControl>({ start: () => undefined, active: false });

export function useTour(): TourControl {
  return useContext(TourContext);
}

/**
 * Owns the app tour: it starts by itself the first time the desktop app opens, remembers the
 * step and how it ended, can be started again, and puts the player back on the page they came
 * from when it ends.
 */
export function TourProvider({ children }: { children: ReactNode }) {
  const inDesktop = getDesktopBridge() !== undefined;
  const steps = useMemo(() => stepsFor(inDesktop), [inDesktop]);
  const [step, setStep] = useState<number | undefined>(undefined);
  const origin = useRef<string | undefined>(undefined);
  const active = step !== undefined;

  const begin = useCallback((at: number) => {
    origin.current = window.location.hash;
    setStep(at);
  }, []);

  // First launch of the desktop app: start unless the tour was seen. A tour left running (the
  // window closed in between) comes back at the step it was on.
  useEffect(() => {
    if (!inDesktop) return;
    const saved = readTourState(tourStorage());
    if (saved !== undefined && saved.status !== "running") return;
    const at = saved === undefined ? 0 : Math.min(saved.step, steps.length - 1);
    const timer = window.setTimeout(() => begin(at), AUTO_START_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [inDesktop, steps.length, begin]);

  // The page behind the dimming follows the step.
  const hash = step === undefined ? undefined : steps[step]?.hash;
  useEffect(() => {
    if (hash !== undefined && window.location.hash !== hash) window.location.hash = hash;
  }, [hash]);

  const change = useCallback((next: number) => {
    setStep(next);
    writeTourState(tourStorage(), { status: "running", step: next });
  }, []);

  const close = useCallback((reason: TourCloseReason) => {
    writeTourState(tourStorage(), { status: reason, at: new Date().toISOString() });
    setStep(undefined);
    const back = origin.current;
    origin.current = undefined;
    if (back !== undefined && window.location.hash !== back) window.location.hash = back;
  }, []);

  const control = useMemo<TourControl>(() => ({ start: () => begin(0), active }), [begin, active]);

  return (
    <TourContext.Provider value={control}>
      {children}
      {step !== undefined && steps.length > 0 ? (
        <Tour steps={steps} index={step} onIndexChange={change} onClose={close} />
      ) : null}
    </TourContext.Provider>
  );
}
