import { it, expect, vi } from "vitest";
import { ReviewWave } from "../src/main/reviewWave";

it("bounds stragglers without extending the deadline for each new push", async () => {
  vi.useFakeTimers();
  const wave = new ReviewWave("old", 1);
  try {
    wave.superseded();
    vi.advanceTimersByTime(59_000);
    expect(wave.specialists.signal.aborted).toBe(false);
    wave.superseded();
    vi.advanceTimersByTime(1000);
    expect(wave.specialists.signal.aborted).toBe(true);
    expect(wave.parent.signal.aborted).toBe(false);
    vi.advanceTimersByTime(30_000);
    expect(wave.parent.signal.aborted).toBe(true);
  } finally {
    await wave.finish();
    vi.useRealTimers();
  }
});

it("releases a cancelled reviewer without waiting for the shared patch fetch", async () => {
  const wave = new ReviewWave("old", 1);
  const load = vi.fn(() => new Promise<never>(() => {}));
  const snapshot = wave.pinnedSnapshot(wave.specialists.signal, load);
  wave.specialists.abort();
  await expect(snapshot).rejects.toThrow();
  await expect(wave.pinnedSnapshot(wave.specialists.signal, load)).rejects.toThrow();
  expect(load).toHaveBeenCalledTimes(1);
  await wave.finish();
});
