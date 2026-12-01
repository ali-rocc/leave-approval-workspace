import type {
  DoctorScheduleSetting,
  ScheduledDoctorShift,
} from "@/lib/domain/calendar";

const dayMilliseconds = 86_400_000;
const fridayWeekday = 5;

export interface DoctorNameCandidate {
  aliases: readonly string[];
  code: string;
  displayName: string;
}

interface DoctorNameFingerprint {
  compact: string;
  firstToken: string;
  lastToken: string;
  tokenCount: number;
}

const doctorTokenGroups = [
  ["alpha", "alfa"],
  ["charlie", "charly"],
  ["echo", "eko"],
  ["foxtrot", "foxrot"],
] as const;

const doctorTokenAliases = new Map<string, string>();
for (const [canonical, ...aliases] of doctorTokenGroups) {
  doctorTokenAliases.set(canonical, canonical);
  for (const alias of aliases) doctorTokenAliases.set(alias, canonical);
}

export function normalizeDoctorName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/^\s*(?:(?:dr|doctor)(?:[.\s:,-]+))/u, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function doctorNameFingerprint(value: string): DoctorNameFingerprint {
  const tokens = normalizeDoctorName(value)
    .split(" ")
    .filter(Boolean)
    .flatMap((originalToken, index) => {
      let token = originalToken;

      if (index > 0 && ["al", "el", "bin", "bint", "ibn"].includes(token)) {
        return [];
      }
      if (index > 0 && /^(?:al|el)[a-z]{3,}$/u.test(token)) {
        token = token.slice(2);
      }

      return [doctorTokenAliases.get(token) ?? token];
    });

  return {
    compact: tokens.join(""),
    firstToken: tokens[0] ?? "",
    lastToken: tokens.at(-1) ?? "",
    tokenCount: tokens.length,
  };
}

function addMatch(
  matches: Map<string, Set<string>>,
  key: string,
  doctorCode: string,
): void {
  if (!key) return;
  const doctorCodes = matches.get(key) ?? new Set<string>();
  doctorCodes.add(doctorCode);
  matches.set(key, doctorCodes);
}

function uniqueMatch(matches: Set<string> | undefined): string | null {
  if (!matches || matches.size !== 1) return null;
  return matches.values().next().value ?? null;
}

function editDistance(left: string, right: string): number {
  if (left === right) return 0;
  if (left.length === 0) return right.length;
  if (right.length === 0) return left.length;

  const rows = Array.from({ length: left.length + 1 }, () =>
    Array<number>(right.length + 1).fill(0),
  );
  for (let row = 0; row <= left.length; row += 1) rows[row]![0] = row;
  for (let column = 0; column <= right.length; column += 1) {
    rows[0]![column] = column;
  }

  for (let row = 1; row <= left.length; row += 1) {
    for (let column = 1; column <= right.length; column += 1) {
      const substitutionCost = left[row - 1] === right[column - 1] ? 0 : 1;
      rows[row]![column] = Math.min(
        rows[row - 1]![column]! + 1,
        rows[row]![column - 1]! + 1,
        rows[row - 1]![column - 1]! + substitutionCost,
      );

      if (
        row > 1 &&
        column > 1 &&
        left[row - 1] === right[column - 2] &&
        left[row - 2] === right[column - 1]
      ) {
        rows[row]![column] = Math.min(
          rows[row]![column]!,
          rows[row - 2]![column - 2]! + substitutionCost,
        );
      }
    }
  }

  return rows[left.length]![right.length]!;
}

function allowedFullNameDistance(length: number): number {
  if (length <= 8) return 1;
  if (length <= 13) return 2;
  if (length <= 20) return 3;
  return 4;
}

/**
 * Resolves a submitted doctor name against the whole active roster.
 *
 * Matching is deliberately conservative: exact normalized aliases and common
 * transliteration fingerprints win first. Typo tolerance is only used for a
 * full, multi-token name when one candidate is clearly better than every other
 * doctor. A first name is accepted only when it identifies exactly one active
 * roster doctor; shared first names remain unmatched.
 */
export function matchDoctorName(
  value: string,
  candidates: readonly DoctorNameCandidate[],
): string | null {
  const normalizedInput = normalizeDoctorName(value);
  const input = doctorNameFingerprint(value);
  if (!normalizedInput || !input.compact) return null;

  const normalizedMatches = new Map<string, Set<string>>();
  const fingerprintMatches = new Map<string, Set<string>>();
  const firstTokenMatches = new Map<string, Set<string>>();
  const fingerprintsByDoctor = new Map<
    string,
    Map<string, DoctorNameFingerprint>
  >();

  for (const candidate of candidates) {
    const names = [candidate.displayName, ...candidate.aliases];
    const fingerprints = new Map<string, DoctorNameFingerprint>();
    for (const name of names) {
      const normalized = normalizeDoctorName(name);
      const fingerprint = doctorNameFingerprint(name);
      addMatch(normalizedMatches, normalized, candidate.code);
      addMatch(fingerprintMatches, fingerprint.compact, candidate.code);
      addMatch(firstTokenMatches, fingerprint.firstToken, candidate.code);
      if (fingerprint.compact)
        fingerprints.set(fingerprint.compact, fingerprint);
    }
    fingerprintsByDoctor.set(candidate.code, fingerprints);
  }

  const normalizedResult = uniqueMatch(normalizedMatches.get(normalizedInput));
  if (normalizedResult) return normalizedResult;
  if (normalizedMatches.get(normalizedInput)?.size) return null;

  const fingerprintResult = uniqueMatch(fingerprintMatches.get(input.compact));
  if (fingerprintResult) return fingerprintResult;
  if (fingerprintMatches.get(input.compact)?.size) return null;

  if (input.tokenCount === 1) {
    return uniqueMatch(firstTokenMatches.get(input.firstToken));
  }

  if (input.tokenCount < 2 || input.compact.length < 7) return null;

  const ranked = candidates
    .map((candidate) => {
      let bestDistance = Number.POSITIVE_INFINITY;
      let bestRatio = Number.POSITIVE_INFINITY;

      for (const fingerprint of (
        fingerprintsByDoctor.get(candidate.code) ?? new Map()
      ).values()) {
        if (fingerprint.tokenCount < 2) continue;
        const firstTokenDistance = editDistance(
          input.firstToken,
          fingerprint.firstToken,
        );
        if (firstTokenDistance > 1) continue;

        const lastTokenDistance = editDistance(
          input.lastToken,
          fingerprint.lastToken,
        );
        if (lastTokenDistance > 2) continue;

        const distance = editDistance(input.compact, fingerprint.compact);
        const ratio =
          distance / Math.max(input.compact.length, fingerprint.compact.length);
        if (
          ratio < bestRatio ||
          (ratio === bestRatio && distance < bestDistance)
        ) {
          bestDistance = distance;
          bestRatio = ratio;
        }
      }

      return { code: candidate.code, distance: bestDistance, ratio: bestRatio };
    })
    .filter(({ distance }) => Number.isFinite(distance))
    .sort(
      (left, right) =>
        left.ratio - right.ratio || left.distance - right.distance,
    );

  const best = ranked[0];
  if (!best) return null;
  if (
    best.distance > allowedFullNameDistance(input.compact.length) ||
    best.ratio > 0.2
  ) {
    return null;
  }

  const second = ranked[1];
  if (
    second &&
    (second.distance === best.distance || second.ratio - best.ratio < 0.08)
  ) {
    return null;
  }

  return best.code;
}

function startOfSundayWeek(isoDate: string): number {
  const date = new Date(`${isoDate}T00:00:00Z`);
  return date.valueOf() - date.getUTCDay() * dayMilliseconds;
}

function isAlternatingAttendanceWeek(
  date: string,
  anchor: string | null,
): boolean {
  if (anchor === null) return false;
  const weekDifference =
    (startOfSundayWeek(date) - startOfSundayWeek(anchor)) /
    (7 * dayMilliseconds);
  return ((weekDifference % 2) + 2) % 2 === 0;
}

export function projectDoctorShifts(
  startDate: string,
  endDate: string,
  doctor: DoctorScheduleSetting,
): ScheduledDoctorShift[] {
  const entriesByWeekday = new Map(
    doctor.entries.map((entry) => [entry.weekday, entry]),
  );
  const shifts: ScheduledDoctorShift[] = [];
  const cursor = new Date(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);

  while (cursor.valueOf() <= end) {
    const date = cursor.toISOString().slice(0, 10);
    const weekday = cursor.getUTCDay();
    const entry = entriesByWeekday.get(weekday);
    if (
      weekday !== fridayWeekday &&
      entry &&
      (entry.recurrence === "weekly" ||
        isAlternatingAttendanceWeek(date, doctor.alternatingWeekAnchor))
    ) {
      shifts.push({
        clinics: entry.clinics,
        date,
        recurrence: entry.recurrence,
        timeLabel: entry.timeLabel,
      });
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return shifts;
}
