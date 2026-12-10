import { describe, expect, it } from "vitest";
import { readReconClock } from "./clock.js";

describe("Recon clock configuration", () => {
  it("uses one fixed configured timestamp without consulting the live clock", () => {
    let calls = 0;
    const clock = readReconClock(
      { RECON_NOW: "2026-12-11T16:00:00+05:30" },
      () => {
        calls += 1;
        return new Date("2027-01-01T00:00:00Z");
      }
    );

    expect(clock.now().toISOString()).toBe("2026-12-11T10:30:00.000Z");
    expect(clock.now().toISOString()).toBe("2026-12-11T10:30:00.000Z");
    expect(calls).toBe(0);
    expect(clock.timeZone).toBe("Asia/Kolkata");
    expect(clock.simulated).toBe(true);
  });

  it("uses the injected live clock on each request when RECON_NOW is unset", () => {
    const instants = ["2026-12-10T12:00:00Z", "2026-12-11T12:00:00Z"];
    const clock = readReconClock({}, () => new Date(instants.shift() ?? "2026-12-12T12:00:00Z"));

    expect(clock.now().toISOString()).toBe("2026-12-10T12:00:00.000Z");
    expect(clock.now().toISOString()).toBe("2026-12-11T12:00:00.000Z");
    expect(clock.simulated).toBe(false);
  });

  it("rejects RECON_NOW without an explicit UTC offset", () => {
    expect(() => readReconClock({ RECON_NOW: "2026-12-11T16:00:00" })).toThrow(/RECON_NOW/i);
  });

  it("rejects an invalid RECON_NOW instead of using the real clock", () => {
    expect(() => readReconClock({ RECON_NOW: "not-a-date" })).toThrow(/RECON_NOW/i);
  });

  it("rejects an invalid RECON_TZ instead of using the default timezone", () => {
    expect(() => readReconClock({ RECON_NOW: "2026-12-11T16:00:00+05:30", RECON_TZ: "Mars/Olympus" })).toThrow(/RECON_TZ/i);
  });

  it("rejects an explicitly empty RECON_TZ", () => {
    expect(() => readReconClock({ RECON_TZ: "" })).toThrow(/RECON_TZ/i);
  });
});
