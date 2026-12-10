import { describe, expect, it } from "vitest";
import { readReconClock } from "./clock.js";

describe("Recon clock configuration", () => {
  it("parses an offset-bearing simulated clock and defaults the timezone only when unset", () => {
    const clock = readReconClock({ RECON_NOW: "2026-12-11T16:00:00+05:30" });
    expect(clock.now.toISOString()).toBe("2026-12-11T10:30:00.000Z");
    expect(clock.timeZone).toBe("Asia/Kolkata");
    expect(clock.simulated).toBe(true);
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
