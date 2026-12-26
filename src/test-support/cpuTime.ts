// Test-only helper (never imported by app code): time a check by the CPU time of this thread (tidsproever-belastning-01).
//
// A wall clock also counts the time this thread waits while other processes use the processor, so a busy PC failed
// fixed time limits with unchanged code. The CPU time of this thread only grows while this thread runs. Use it for a
// synchronous block on the test's own thread: work in other threads or awaited I/O is not counted.
// On Windows it advances in steps of about 15.6 ms, so it suits limits of 50 ms and more.
// Where it can be done, prefer a check that does not hold a fixed time at all: `expectWorkGrowth` (./workCount)
// counts the work, and `expectGrowth` (./growth) compares two sizes.
import { growthClock } from './growth';

/** CPU time this thread has used so far, in ms. The difference of two readings is the CPU time spent between them. */
export const cpuNow = (): number => growthClock().now();
