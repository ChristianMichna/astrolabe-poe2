import { describe, expect, it } from "vitest";
import {
  ALTERNATIVES_BROWSE_DEFAULT_LIMIT,
  AlternativesBrowseEntry,
  AlternativesBrowseQuery,
} from "../src/guide/alternatives-browse.js";

const card = { kind: "characterClass", name: "Alpha" } as const;
const match = {
  ref: { kind: "uniqueItem", id: "u-b" },
  name: "Beta",
  score: 0.4,
  card,
  sameBase: false,
};

describe("AlternativesBrowseQuery", () => {
  it("reads numbers from the query string and fills defaults", () => {
    expect(AlternativesBrowseQuery.parse({})).toEqual({
      limit: ALTERNATIVES_BROWSE_DEFAULT_LIMIT,
      offset: 0,
    });
    expect(AlternativesBrowseQuery.parse({ limit: "5", offset: "10" })).toEqual({
      limit: 5,
      offset: 10,
    });
    expect(AlternativesBrowseQuery.safeParse({ limit: "0" }).success).toBe(false);
  });
});

describe("AlternativesBrowseEntry", () => {
  it("holds the subject, the matches with their evidence and the linked cards", () => {
    const entry = AlternativesBrowseEntry.parse({
      dataReleaseId: "poe2-0.0+r1",
      subject: { ref: { kind: "uniqueItem", id: "u-a" }, name: "Alpha", card },
      mechanics: "used",
      matches: [match],
    });
    expect(entry.matches[0]).toMatchObject({
      sharedLines: [],
      sharedTags: [],
      sharedProperties: [],
      sharedMechanics: 0,
    });
    expect(entry.linked).toEqual({});
  });

  it("rejects a subject of a kind without alternatives and a score above 1", () => {
    const base = {
      dataReleaseId: "poe2-0.0+r1",
      subject: { ref: { kind: "uniqueItem", id: "u-a" }, name: "Alpha", card },
      mechanics: "used",
      matches: [],
    };
    expect(
      AlternativesBrowseEntry.safeParse({
        ...base,
        subject: { ...base.subject, ref: { kind: "passiveNode", id: "n" } },
      }).success,
    ).toBe(false);
    expect(
      AlternativesBrowseEntry.safeParse({ ...base, matches: [{ ...match, score: 1.5 }] }).success,
    ).toBe(false);
  });
});
