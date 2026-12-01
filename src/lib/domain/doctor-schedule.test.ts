import { describe, expect, it } from "vitest";

import {
  matchDoctorName,
  normalizeDoctorName,
  type DoctorNameCandidate,
} from "./doctor-schedule";

describe("doctor name matching", () => {
  it("normalizes English doctor titles and separators", () => {
    expect(normalizeDoctorName("  Dr.Sample-Alpha ")).toBe("sample alpha");
    expect(normalizeDoctorName("Doctor: Sample Bravo")).toBe("sample bravo");
  });

  it("matches a unique alias but never guesses a shared placeholder token", () => {
    const candidates: DoctorNameCandidate[] = [
      {
        aliases: ["Doctor Alpha", "Sample Alfa"],
        code: "sample_alpha",
        displayName: "Dr. Sample Alpha",
      },
      {
        aliases: ["Doctor Bravo"],
        code: "sample_bravo",
        displayName: "Dr. Sample Bravo",
      },
      {
        aliases: ["Doctor Charlie"],
        code: "sample_charlie",
        displayName: "Dr. Sample Charlie",
      },
    ];

    expect(matchDoctorName("Dr Alfa", candidates)).toBe("sample_alpha");
    expect(matchDoctorName("Alpha", candidates)).toBe("sample_alpha");
    expect(matchDoctorName("Sample", candidates)).toBeNull();
    expect(matchDoctorName("Doctor Unknown", candidates)).toBeNull();
  });

  it("returns unmatched when normalized aliases collide", () => {
    const candidates: DoctorNameCandidate[] = [
      {
        aliases: ["Sample Duplicate"],
        code: "sample_one",
        displayName: "Dr. Sample One",
      },
      {
        aliases: ["sample-duplicate"],
        code: "sample_two",
        displayName: "Dr. Sample Two",
      },
    ];

    expect(matchDoctorName("Sample Duplicate", candidates)).toBeNull();
  });

  it("accepts a small typo only when the full-name result is unique", () => {
    const candidates: DoctorNameCandidate[] = [
      {
        aliases: [],
        code: "sample_alpha",
        displayName: "Dr. Sample Alpha",
      },
      {
        aliases: [],
        code: "sample_bravo",
        displayName: "Dr. Sample Bravo",
      },
    ];

    expect(matchDoctorName("Sample Alfa", candidates)).toBe("sample_alpha");
    expect(matchDoctorName("Sample Omega", candidates)).toBeNull();
  });
});
