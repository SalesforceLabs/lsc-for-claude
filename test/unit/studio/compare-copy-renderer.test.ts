import { describe, it, expect } from "vitest";
import {
  MAX_COPY_ITEMS,
  changeDetail,
  copyKeys,
  isCopyable,
  isMetadataRow,
  queuedText,
  confirmTitle,
  toPending,
  type CopyResult,
} from "../../../src-renderer/components/studio/compare-copy-logic";
import type { CompareItem } from "../../../src-renderer/components/studio/compare-types";

const item = (over: Partial<CompareItem>): CompareItem => ({
  key: "config:record:x",
  group: "config",
  section: "config:DbSchema",
  type: "DbSchema",
  name: "X",
  featureId: null,
  featureTitle: null,
  status: "differs",
  ...over,
});

describe("which rows can be copied", () => {
  it("offers config rows that differ or only A has", () => {
    expect(isCopyable(item({}))).toBe(true);
    expect(isCopyable(item({ status: "onlyA" }))).toBe(true);
    expect(isCopyable(item({ status: "onlyB" }))).toBe(false);
    expect(isCopyable(item({ status: "same" }))).toBe(false);
    expect(isCopyable(item({ group: "metadata", key: "metadata:Layout:x" }))).toBe(false);
    expect(isCopyable(item({ group: "org", key: "org:limits" }))).toBe(false);
  });

  it("marks differing metadata rows for the hint", () => {
    expect(isMetadataRow(item({ group: "metadata", key: "metadata:Layout:x" }))).toBe(true);
    expect(isMetadataRow(item({}))).toBe(false);
  });

  it("takes the picked copyable rows in list order, capped", () => {
    const rows = Array.from({ length: MAX_COPY_ITEMS + 5 }, (_, i) =>
      item({ key: `config:record:r${i}` })
    );
    rows.splice(1, 0, item({ key: "metadata:Layout:x", group: "metadata" }));
    const all = new Set(rows.map((r) => r.key));
    const keys = copyKeys(rows, all);
    expect(keys).toHaveLength(MAX_COPY_ITEMS);
    expect(keys[0]).toBe("config:record:r0");
    expect(keys).not.toContain("metadata:Layout:x");
    expect(copyKeys(rows, new Set(["config:record:r3"]))).toEqual(["config:record:r3"]);
  });
});

describe("the plan in B's tray", () => {
  const plan: CopyResult = {
    changes: [
      {
        key: "config:record:x",
        fix: {
          kind: "setActive",
          label: "Activate X",
          record: { type: "triggerHandler", developerName: "X", label: "X" },
          from: false,
          to: true,
        },
        affects: ["LS Rep"],
      },
      {
        key: "config:record:y",
        fix: {
          kind: "setConfigField",
          label: "Set F on Y",
          category: "DbSchema",
          developerName: "Y",
          recordLabel: "Y",
          field: "F",
          from: "",
          to: "a",
        },
      },
    ],
    skipped: [],
    notes: [],
    target: "b",
    generatedAt: "",
  };

  it("keeps each fix and its affects, dropping the item key", () => {
    const pending = toPending(plan);
    expect(pending).toHaveLength(2);
    expect(pending[0]).toEqual({ fix: plan.changes[0].fix, affects: ["LS Rep"] });
    expect(pending[1]).toEqual({ fix: plan.changes[1].fix });
  });

  it("words the result and each change", () => {
    expect(queuedText(1, "uat")).toBe("Queued 1 change in uat's tray.");
    expect(queuedText(3, "uat")).toBe("Queued 3 changes in uat's tray.");
    expect(confirmTitle(1, "uat")).toBe("Copy 1 row to uat");
    expect(confirmTitle(2, "uat")).toBe("Copy 2 rows to uat");
    expect(changeDetail(plan.changes[0].fix)).toBe("Off → On");
    expect(changeDetail(plan.changes[1].fix)).toBe("(empty) → a");
  });
});
