import { describe, it, expect } from "vitest";
import { matchNames, planCopy, type CopyContext } from "../../../src/studio/compare/copy.js";
import type { ConfigRecord, ConfigSnapshot } from "../../../src/config/types.js";

const snap = (parts: Partial<ConfigSnapshot>): ConfigSnapshot => ({
  exportedAt: "",
  sourceOrg: "x",
  version: "1.1",
  ...parts,
});

const db = (
  name: string,
  fields: Record<string, unknown>,
  extra: Partial<ConfigRecord> = {}
): ConfigRecord => ({
  category: "DbSchema",
  developerName: name,
  label: name,
  isActive: true,
  isOrgLevel: false,
  fields,
  fieldTypes: Object.fromEntries(Object.keys(fields).map((k) => [k, "TEXT"])),
  assignments: [],
  ...extra,
});

const ctx: CopyContext = {
  bProfiles: ["LS Rep", "Admin"],
  bPermissionSets: ["LSC_Rep"],
};

const key = (n: string) => `config:record:${n.toLowerCase()}`;

describe("matchNames", () => {
  it("matches case-insensitively in B's spelling and lists the rest", () => {
    expect(matchNames(["ls rep", "Manager", "ls rep"], ["LS Rep"])).toEqual({
      found: ["LS Rep"],
      missing: ["Manager"],
    });
  });
});

describe("planCopy: both orgs have the record", () => {
  it("sets differing fields with B's live value as from, in B's category", () => {
    const a = snap({ dbSchema: [db("DbSchema_X", { WhereSoql: "A", Keep: "same" })] });
    const b = snap({ dbSchema: [db("DbSchema_X", { WhereSoql: "B", Keep: "same" })] });
    const plan = planCopy(a, b, [key("DbSchema_X")], ctx);
    expect(plan.changes).toHaveLength(1);
    expect(plan.changes[0].fix).toMatchObject({
      kind: "setConfigField",
      category: "DbSchema",
      developerName: "DbSchema_X",
      field: "WhereSoql",
      from: "B",
      to: "A",
    });
    expect(plan.skipped).toEqual([]);
  });

  it("doesn't clear a value, add one B lacks, or copy system fields", () => {
    const a = snap({ dbSchema: [db("D", { Empty: "", New: "x", Status: "VALID", Errors: "e" })] });
    const b = snap({ dbSchema: [db("D", { Empty: "keep", Status: "INVALID" })] });
    const plan = planCopy(a, b, [key("D")], ctx);
    expect(plan.changes).toEqual([]);
    expect(plan.skipped.map((s) => s.why)).toEqual([
      expect.stringContaining("Empty is empty in A"),
      expect.stringContaining("B has no New value"),
    ]);
  });

  it("switches active, deactivating or activating to match A", () => {
    const a = snap({ dbSchema: [db("D", {}, { isActive: false })] });
    const b = snap({ dbSchema: [db("D", {}, { isActive: true })] });
    const [c] = planCopy(a, b, [key("D")], ctx).changes;
    expect(c.fix).toMatchObject({
      kind: "setActive",
      from: true,
      to: false,
      record: { type: "config", category: "DbSchema", developerName: "D" },
    });
  });

  it("switches a trigger handler", () => {
    const a = snap({ triggerHandlers: [{ developerName: "H", isActive: true }] });
    const b = snap({ triggerHandlers: [{ developerName: "H", isActive: false }] });
    const plan = planCopy(a, b, ["config:th:h"], ctx);
    expect(plan.changes[0].fix).toMatchObject({
      kind: "setActive",
      record: { type: "triggerHandler", developerName: "H" },
      from: false,
      to: true,
    });
  });

  it("adds profiles B has, never removes, and names the ones B lacks", () => {
    const a = snap({
      dbSchema: [
        db(
          "D",
          {},
          {
            assignments: [
              { name: "ls rep", level: "Profile" },
              { name: "Admin", level: "Profile" },
              { name: "Manager", level: "Profile" },
              { name: "LSC_Rep", level: "PermissionSet" },
            ],
          }
        ),
      ],
    });
    const b = snap({
      dbSchema: [
        db(
          "D",
          {},
          {
            assignments: [
              { name: "Admin", level: "Profile" },
              { name: "Other", level: "Profile" },
            ],
          }
        ),
      ],
    });
    const plan = planCopy(a, b, [key("D")], ctx);
    expect(plan.changes).toHaveLength(1);
    expect(plan.changes[0].fix).toMatchObject({
      kind: "setProfileAssignments",
      from: ["Admin", "Other"],
      to: ["Admin", "Other", "LS Rep"],
    });
    expect(plan.changes[0].affects).toEqual(["Admin", "Other", "LS Rep"]);
    const why = plan.skipped.map((s) => s.why).join("\n");
    expect(why).toContain("Manager");
    expect(why).toContain("Permission set assignments aren't copied");
  });

  it("copies the Profiles field of an action keeping only B's profiles", () => {
    const act = (p: string): ConfigRecord => ({
      ...db("Act", { Profiles: p }),
      category: "QuickAction",
    });
    const plan = planCopy(
      snap({ actions: [act("LS Rep;Manager")] }),
      snap({ actions: [act("Admin")] }),
      [key("Act")],
      ctx
    );
    expect(plan.changes[0].fix).toMatchObject({ field: "Profiles", from: "Admin", to: "LS Rep" });
    expect(plan.notes[0].text).toContain("Manager");
    const none = planCopy(
      snap({ actions: [act("Manager")] }),
      snap({ actions: [act("Admin")] }),
      [key("Act")],
      ctx
    );
    expect(none.changes).toEqual([]);
    expect(none.skipped[0].why).toContain("every profile");
  });

  it("says when B already matches", () => {
    const a = snap({ dbSchema: [db("D", { X: "1" })] });
    const plan = planCopy(a, a, [key("D")], ctx);
    expect(plan.changes).toEqual([]);
    expect(plan.skipped[0].why).toContain("already matches");
  });
});

describe("planCopy: only one side has it", () => {
  it("never deletes what only B has", () => {
    const plan = planCopy(snap({}), snap({ dbSchema: [db("D", {})] }), [key("D")], ctx);
    expect(plan.changes).toEqual([]);
    expect(plan.skipped[0].why).toContain("never deletes");
  });

  it("names the orgs in its reasons when it's told them", () => {
    const named = { ...ctx, aLabel: "dev", bLabel: "uat" };
    const plan = planCopy(snap({}), snap({ dbSchema: [db("D", {})] }), [key("D")], named);
    expect(plan.skipped[0].why).toBe("Only uat has it. Copying never deletes what only uat has.");
  });

  it("creates a record only A has, with A's fields, types and matched profiles", () => {
    const a = snap({
      dbSchema: [
        db(
          "D",
          { SObject: "Account", WhereSoql: "x", Status: "VALID", Blank: "" },
          {
            assignments: [
              { name: "LS Rep", level: "Profile" },
              { name: "Manager", level: "Profile" },
              { name: "LSC_Rep", level: "PermissionSet" },
              { name: "Gone", level: "PermissionSet" },
            ],
          }
        ),
      ],
    });
    const plan = planCopy(a, snap({}), [key("D")], {
      ...ctx,
      bObjects: new Set(["account"]),
    });
    const fix = plan.changes[0].fix;
    expect(fix).toMatchObject({
      kind: "createConfigRecord",
      category: "DbSchema",
      developerName: "D",
      profiles: ["LS Rep"],
      permissionSets: ["LSC_Rep"],
      active: true,
    });
    if (fix.kind !== "createConfigRecord") throw new Error("not a create");
    expect(fix.fields.map((f) => f.name)).toEqual(["SObject", "WhereSoql"]);
    expect(fix.fields[0].dataType).toBe("TEXT");
    expect(plan.changes[0].affects).toEqual(["LS Rep"]);
    expect(plan.notes.map((n) => n.text).join("\n")).toMatch(/Manager[\s\S]*Gone/);
  });

  it("creates it switched off when none of its profiles are in B", () => {
    const a = snap({
      dbSchema: [
        db("D", { SObject: "Account" }, { assignments: [{ name: "Manager", level: "Profile" }] }),
      ],
    });
    const plan = planCopy(a, snap({}), [key("D")], ctx);
    expect(plan.changes[0].fix).toMatchObject({ kind: "createConfigRecord", active: false });
    expect(plan.notes.map((n) => n.text).join("\n")).toContain("switched off");
  });

  it("skips a DB Schema record for an object B doesn't have", () => {
    const a = snap({ dbSchema: [db("D", { SObject: "Foo__c" })] });
    const plan = planCopy(a, snap({}), [key("D")], { ...ctx, bObjects: new Set() });
    expect(plan.changes).toEqual([]);
    expect(plan.skipped[0].why).toContain("Foo__c");
  });

  it("can't create a trigger handler", () => {
    const plan = planCopy(
      snap({ triggerHandlers: [{ developerName: "H", isActive: true }] }),
      snap({}),
      ["config:th:h"],
      ctx
    );
    expect(plan.skipped[0].why).toContain("can't be created");
  });
});

describe("planCopy: other items", () => {
  it("refuses metadata and unknown keys", () => {
    const plan = planCopy(
      snap({}),
      snap({}),
      ["metadata:Layout:Account-Layout", "config:record:gone"],
      ctx
    );
    expect(plan.changes).toEqual([]);
    expect(plan.skipped.map((s) => s.why)).toEqual([
      expect.stringContaining("Metadata isn't supported yet"),
      expect.stringContaining("isn't in either org"),
    ]);
  });
});
