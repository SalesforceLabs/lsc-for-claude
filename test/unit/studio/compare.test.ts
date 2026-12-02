import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  compareSides,
  maskIds,
  type Comparable,
  type SideRead,
} from "../../../src/studio/compare/diff.js";
import {
  isNamespaced,
  normalizeFiles,
  permissionEntries,
} from "../../../src/studio/compare/normalize.js";
import { parseXml } from "../../../src/studio/metadata/xml.js";
import {
  keepAfterRead,
  lowerVersion,
  selectMembers,
  type References,
} from "../../../src/studio/compare/collect.js";
import { memberOfPath, profileDisplayName } from "../../../src/studio/compare/metadata-types.js";
import { configReferences, orgFactItems } from "../../../src/studio/compare/facts.js";
import {
  startCompare,
  compareStatus,
  sectionDefs,
  type CompareDeps,
} from "../../../src/studio/compare/job.js";
import type { FileProperties } from "../../../src/salesforce/direct-metadata.js";
import type { CompareItem, CompareResult } from "../../../src/studio/compare/types.js";
import {
  DEFAULT_FILTER,
  askPrompt,
  filterItems,
  groupBySection,
  rowSummary,
  statusCounts,
  summaryText,
  toMarkdown,
} from "../../../src-renderer/components/studio/compare-logic.js";
import {
  dropMissingReferences,
  existsOn,
  leftOutNote,
  sideKnowledge,
} from "../../../src/studio/compare/references.js";
import {
  entriesFor,
  groupSummary,
  groupTitle,
} from "../../../src-renderer/components/studio/compare-logic.js";

const ROOT = path.resolve(__dirname, "../../..");
const xml = (body: string, root = "CustomObject") =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<${root} xmlns="http://soap.sforce.com/2006/04/metadata">${body}</${root}>`;
const files = (entries: Record<string, string>) =>
  new Map(Object.entries(entries).map(([k, v]) => [k, Buffer.from(v)]));
const norefs = (): References => ({
  profiles: new Set(),
  permissionSets: new Set(),
  objects: new Set(),
});

const item = (over: Partial<Comparable> & { key: string }): Comparable => ({
  group: "config",
  section: "config:settings",
  type: "Setting",
  name: over.key,
  featureId: null,
  ...over,
});

describe("compare types", () => {
  it("keeps the renderer's copy equal to the server's", () => {
    const body = (f: string) => {
      const s = readFileSync(path.join(ROOT, f), "utf8");
      return s.slice(s.indexOf("*/") + 2);
    };
    expect(body("src-renderer/components/studio/compare-types.ts")).toBe(
      body("src/studio/compare/types.ts")
    );
  });
});

describe("compareSides", () => {
  const defs = [
    { id: "config:settings", title: "Settings", group: "config" as const },
    { id: "md:Layout", title: "Layouts", group: "metadata" as const },
  ];

  it("keeps only differences and counts the same", () => {
    const a: SideRead = {
      items: [
        item({ key: "x", values: { On: "true" } }),
        item({ key: "same", values: { On: "true" } }),
        item({ key: "onlyA", values: {} }),
      ],
      errors: {},
    };
    const b: SideRead = {
      items: [
        item({ key: "x", values: { On: "false" } }),
        item({ key: "same", values: { On: "true" } }),
        item({ key: "onlyB", values: {} }),
      ],
      errors: {},
    };
    const r = compareSides(defs, a, b);
    expect(r.counts).toEqual({ onlyA: 1, onlyB: 1, differs: 1, same: 1 });
    const x = r.items.find((i) => i.key === "x")!;
    expect(x.status).toBe("differs");
    expect(x.fields).toEqual([{ name: "On", a: "true", b: "false" }]);
    expect(r.items.map((i) => i.key).sort()).toEqual(["onlyA", "onlyB", "x"]);
  });

  it("never calls an item missing or the same when its section couldn't be read", () => {
    const a: SideRead = {
      items: [item({ key: "l", section: "md:Layout", group: "metadata", text: "a" })],
      errors: {},
    };
    const b: SideRead = { items: [], errors: { "md:Layout": "Retrieve failed" } };
    const r = compareSides(defs, a, b);
    expect(r.items[0].status).toBe("notCompared");
    const section = r.sections.find((s) => s.id === "md:Layout")!;
    expect(section.error).toContain("Retrieve failed");
  });

  it("marks differences that are only record Ids", () => {
    expect(maskIds("owner 0051x000004AbCdAAK, count 123456789012345")).toBe(
      "owner <id>, count 123456789012345"
    );
    const a: SideRead = {
      items: [item({ key: "q", values: { Queue: "00G1x000002AbCd" } })],
      errors: {},
    };
    const b: SideRead = {
      items: [item({ key: "q", values: { Queue: "00G5g000009ZyXw" } })],
      errors: {},
    };
    const r = compareSides(defs, a, b);
    expect(r.items[0].idsOnly).toBe(true);
  });

  it("compares text as a line diff, active and assignments", () => {
    const a: SideRead = {
      items: [
        item({
          key: "t",
          text: "one\ntwo\n",
          active: true,
          assignments: ["Profile: Rep", "Profile: Mgr"],
        }),
      ],
      errors: {},
    };
    const b: SideRead = {
      items: [
        item({ key: "t", text: "one\nthree\n", active: false, assignments: ["Profile: Rep"] }),
      ],
      errors: {},
    };
    const t = compareSides(defs, a, b).items[0];
    expect(t.lines).toContain("- two");
    expect(t.lines).toContain("+ three");
    expect(t.active).toEqual({ a: true, b: false });
    expect(t.assignments).toEqual({ onlyA: ["Profile: Mgr"], onlyB: [] });
  });
});

describe("normalizeFiles", () => {
  const listing = new Map<string, FileProperties>();

  it("splits an object into its fields, rules and record types, sorted", () => {
    const out = normalizeFiles({
      files: files({
        "objects/Visit.object": xml(
          `<sharingModel>Private</sharingModel><fields><fullName>B__c</fullName><type>Text</type></fields>` +
            `<fields><fullName>A__c</fullName><label>A</label><type>Text</type></fields>` +
            `<validationRules><fullName>Need_A</fullName><active>true</active></validationRules>`
        ),
      }),
      listing,
    });
    expect(out.map((i) => i.key)).toEqual([
      "md:CustomObject:visit",
      "md:CustomField:visit.b__c",
      "md:CustomField:visit.a__c",
      "md:ValidationRule:visit.need_a",
    ]);
    expect(out[0].text).toContain("sharingModel");
    expect(out[0].text).not.toContain("B__c");
    expect(out.find((i) => i.type === "ValidationRule")!.active).toBe(true);
    expect(out.every((i) => i.object === "Visit")).toBe(true);
  });

  it("ignores the order an org writes a set in", () => {
    const one = normalizeFiles({
      files: files({ "tabs/T.tab": xml("<label>T</label><motif>A</motif>", "CustomTab") }),
      listing,
    });
    const two = normalizeFiles({
      files: files({ "tabs/T.tab": xml("<motif>A</motif><label>T</label>", "CustomTab") }),
      listing,
    });
    expect(one[0].text).toBe(two[0].text);
  });

  it("keeps the order of a layout", () => {
    const one = normalizeFiles({
      files: files({ "layouts/Visit-V.layout": xml("<a>1</a><b>2</b>", "Layout") }),
      listing,
    });
    const two = normalizeFiles({
      files: files({ "layouts/Visit-V.layout": xml("<b>2</b><a>1</a>", "Layout") }),
      listing,
    });
    expect(one[0].text).not.toBe(two[0].text);
    expect(one[0].object).toBe("Visit");
  });

  it("compares a profile entry by entry under its display name", () => {
    const out = normalizeFiles({
      files: files({
        "profiles/Admin.profile": xml(
          `<objectPermissions><allowRead>true</allowRead><object>Visit</object></objectPermissions>` +
            `<layoutAssignments><layout>Visit-V</layout><recordType>Visit.R</recordType></layoutAssignments>` +
            `<custom>false</custom>`,
          "Profile"
        ),
      }),
      listing,
    });
    expect(out[0].name).toBe("System Administrator");
    expect(out[0].values).toEqual({
      "objectPermissions Visit": "allowRead: true",
      "layoutAssignments Visit-V · Visit.R": "(set)",
      custom: "false",
    });
  });

  it("turns a file that doesn't parse into an unread item", () => {
    const out = normalizeFiles({ files: files({ "tabs/T.tab": "<CustomTab><oops" }), listing });
    expect(out[0].unread).toBeTruthy();
  });

  it("reads Apex triggers as text with their object", () => {
    const out = normalizeFiles({
      files: files({
        "triggers/VisitT.trigger": "trigger VisitT on Visit (before insert) {}",
        "triggers/VisitT.trigger-meta.xml": "<x/>",
      }),
      listing,
    });
    expect(out).toHaveLength(1);
    expect(out[0].object).toBe("Visit");
  });
});

describe("metadata helpers", () => {
  it("names members from retrieve paths", () => {
    expect(memberOfPath("objects/Account.object")?.fullName).toBe("Account");
    expect(memberOfPath("lwc/myCmp/myCmp.js")?.fullName).toBe("myCmp");
    expect(memberOfPath("classes/A.cls-meta.xml")).toBeNull();
    expect(memberOfPath("package.xml")).toBeNull();
  });

  it("maps standard profile names and decodes the rest", () => {
    expect(profileDisplayName("Admin")).toBe("System Administrator");
    expect(profileDisplayName("LS%20Field%20Rep")).toBe("LS Field Rep");
  });

  it("tells packaged names from custom ones", () => {
    expect(isNamespaced("lsc4ce__Thing__c")).toBe(true);
    expect(isNamespaced("lsc4ce__Thing")).toBe(true);
    expect(isNamespaced("My_Field__c")).toBe(false);
    expect(isNamespaced("Account")).toBe(false);
  });

  it("reads permission entries", () => {
    const root = parseXml(
      xml("<tabSettings><tab>T</tab><visibility>DefaultOn</visibility></tabSettings>", "Profile")
    );
    expect(permissionEntries(root)).toEqual({ "tabSettings T": "visibility: DefaultOn" });
  });

  it("picks the lower API version", () => {
    expect(lowerVersion("66.0", "67.0")).toBe("66.0");
    expect(lowerVersion(undefined, "67.0")).toBe("67.0");
  });
});

describe("selectMembers", () => {
  const p = (type: string, fullName: string, manageableState = "unmanaged"): FileProperties =>
    ({ type, fullName, manageableState }) as FileProperties;

  it("keeps LSC objects and assigned profiles, from both sides, once", () => {
    const refs = norefs();
    refs.profiles.add("system administrator");
    const r = selectMembers(
      "lsc",
      [
        [
          p("CustomObject", "Visit"),
          p("CustomObject", "Unrelated__c"),
          p("Profile", "Admin"),
          p("Profile", "Other"),
        ],
        [
          p("CustomObject", "Visit"),
          p("Layout", "Visit-Visit Layout"),
          p("Layout", "Unrelated__c-L"),
        ],
      ],
      refs
    );
    expect(r.core).toEqual([
      { type: "CustomObject", fullName: "Visit" },
      { type: "Layout", fullName: "Visit-Visit Layout" },
      { type: "Profile", fullName: "Admin" },
    ]);
  });

  it("leaves out packaged code and adds custom objects in Broad", () => {
    const r = selectMembers(
      "broad",
      [
        [
          p("ApexClass", "ns__A", "installed"),
          p("ApexClass", "Mine"),
          p("CustomObject", "Unrelated__c"),
        ],
      ],
      norefs()
    );
    expect([...r.core, ...r.rest].map((m) => m.fullName).sort()).toEqual(["Mine", "Unrelated__c"]);
  });

  it("keeps flows and triggers only on LSC objects", () => {
    expect(keepAfterRead("lsc", "Flow", ["Visit"], norefs())).toBe(true);
    expect(keepAfterRead("lsc", "Flow", [null], norefs())).toBe(false);
    expect(keepAfterRead("lsc", "FlexiPage", [null], norefs())).toBe(true);
    expect(keepAfterRead("broad", "Flow", [null], norefs())).toBe(true);
  });
});

describe("facts", () => {
  it("compares settings, packages and the territory model", () => {
    const items = orgFactItems({
      org: {
        DefaultLocaleSidKey: "en_US",
        LanguageLocaleKey: "en_US",
        TimeZoneSidKey: "America/New_York",
      },
      packages: [
        {
          SubscriberPackage: { Name: "LSC", NamespacePrefix: "lsc4ce" },
          SubscriberPackageVersion: { MajorVersion: 1, MinorVersion: 2, PatchVersion: 0 },
        },
      ],
      territoryModels: [],
    });
    expect(items.find((i) => i.key === "pkg:lsc4ce")!.values).toEqual({
      Version: "1.2.0",
      Namespace: "lsc4ce",
    });
    expect(items.find((i) => i.key === "territory:active")!.values).toEqual({ Model: "(none)" });
  });

  it("collects the profiles, permission sets and objects the Admin Console names", () => {
    const refs = configReferences({
      exportedAt: "",
      sourceOrg: "x",
      version: 1,
      adminSettings: [
        {
          category: "DbSchema",
          developerName: "Visit_Sync",
          isActive: true,
          isOrgLevel: false,
          fields: { SObject: "Visit" },
          assignments: [{ level: "Profile", name: "LS Rep" }],
        },
      ],
    } as never);
    expect([...refs.objects]).toEqual(["visit"]);
    expect([...refs.profiles]).toEqual(["ls rep"]);
  });
});

describe("compare job", () => {
  const ok = <T>(data: T) => Promise.resolve({ success: true, data });
  const deps = (tz: Record<string, string>): CompareDeps => ({
    soql: (q, org) =>
      ok({
        records: q.includes("FROM Organization")
          ? [{ Id: `00D${org}`, Name: org, TimeZoneSidKey: tz[org], IsSandbox: true }]
          : [],
        totalSize: 0,
        done: true,
      }) as never,
    tooling: () => ok({ records: [], totalSize: 0, done: true }) as never,
    config: (org) => Promise.resolve({ exportedAt: "", sourceOrg: org, version: 1 } as never),
    apiInfo: () => Promise.resolve({ instanceUrl: null, version: "66.0" }),
    list: () => ok([]) as never,
    retrieve: () => ok(new Map()) as never,
  });

  it("refuses to compare an org with itself", () => {
    expect(() => startCompare("a", "A", "config", deps({}))).toThrow();
  });

  it("runs both sides and reports what differs", async () => {
    const job = startCompare(
      "orgA",
      "orgB",
      "lsc",
      deps({ orgA: "America/New_York", orgB: "Europe/Paris" })
    );
    let s = compareStatus(job.jobId);
    for (let i = 0; i < 50 && s.state === "running"; i++) {
      await new Promise((r) => setTimeout(r, 5));
      s = compareStatus(job.jobId);
    }
    expect(s.state).toBe("done");
    expect(s.steps.every((x) => x.state === "done")).toBe(true);
    const locale = s.result!.items.find((i) => i.key === "org:locale")!;
    expect(locale.fields).toEqual([
      { name: "Time zone", a: "America/New_York", b: "Europe/Paris" },
    ]);
  });

  it("has a section for each metadata type in scope", () => {
    expect(sectionDefs("config").some((d) => d.group === "metadata")).toBe(false);
    expect(sectionDefs("lsc").map((d) => d.id)).toContain("md:CustomField");
    expect(sectionDefs("broad").map((d) => d.id)).toContain("md:CustomLabel");
  });
});

describe("compare page logic", () => {
  const result: CompareResult = {
    a: { org: "dev", label: "Dev" },
    b: { org: "uat", label: "UAT" },
    scope: "lsc",
    generatedAt: "2026-12-02T10:00:00.000Z",
    sections: [
      {
        id: "config:settings",
        title: "Settings",
        group: "config",
        total: 3,
        counts: { onlyA: 1, onlyB: 0, differs: 1, same: 1 },
      },
      {
        id: "md:Layout",
        title: "Layouts",
        group: "metadata",
        total: 1,
        counts: { onlyA: 0, onlyB: 0, differs: 1, same: 0 },
      },
    ],
    items: [
      {
        key: "s1",
        group: "config",
        section: "config:settings",
        type: "Setting",
        name: "Visit",
        featureId: null,
        featureTitle: "Visit",
        status: "differs",
        ipad: true,
        fields: [{ name: "On", a: "true", b: "false" }],
      },
      {
        key: "s2",
        group: "config",
        section: "config:settings",
        type: "Setting",
        name: "Queue",
        featureId: null,
        featureTitle: null,
        status: "onlyA",
        idsOnly: true,
      },
      {
        key: "l1",
        group: "metadata",
        section: "md:Layout",
        type: "Layout",
        name: "Visit-V",
        featureId: null,
        featureTitle: null,
        status: "differs",
        lines: ["- a", "+ b"],
      },
    ],
    counts: { onlyA: 1, onlyB: 0, differs: 2, same: 1 },
    notes: [],
  };

  it("filters and groups", () => {
    const items = filterItems(result.items, DEFAULT_FILTER);
    expect(items.map((i) => i.key)).toEqual(["s1", "l1"]);
    expect(groupBySection(result, items).map((g) => g.section.id)).toEqual([
      "config:settings",
      "md:Layout",
    ]);
    expect(filterItems(result.items, { ...DEFAULT_FILTER, ipad: true }).map((i) => i.key)).toEqual([
      "s1",
    ]);
    expect(
      filterItems(result.items, { ...DEFAULT_FILTER, search: "visit-v" }).map((i) => i.key)
    ).toEqual(["l1"]);
    expect(statusCounts(result.items, DEFAULT_FILTER)).toEqual({
      all: 2,
      onlyA: 0,
      onlyB: 0,
      differs: 2,
    });
  });

  it("says on the row what differs", () => {
    const d = (over: Partial<CompareItem>): CompareItem => ({
      ...result.items[0],
      fields: undefined,
      ...over,
    });
    expect(rowSummary(d({ fields: [{ name: "Licenses", a: "10", b: "25" }] }))).toBe(
      "Licenses 10 → 25"
    );
    expect(
      rowSummary(
        d({
          fields: [
            { name: "Version", a: "1.2.0", b: "1.3.0" },
            { name: "Namespace", a: "x" },
            { name: "Other", a: "1", b: "2" },
          ],
          fieldsCut: 2,
        })
      )
    ).toBe("Version 1.2.0 → 1.3.0 · Namespace x → not set · 3 more");
    expect(rowSummary(d({ active: { a: true, b: false } }))).toBe("Active in A, inactive in B");
    expect(rowSummary(d({ lines: ["  same", "- a", "+ b", "+ c"] }))).toBe("3 lines differ");
    expect(rowSummary(d({ assignments: { onlyA: ["P1"], onlyB: ["P2", "P3"] } }))).toBe(
      "Assigned differently (3 assignments)"
    );
    expect(rowSummary(result.items[1])).toBe("");
  });

  it("writes the summary, the report and the question for Roz", () => {
    expect(summaryText(result)).toBe(
      "3 differences in 4 items compared: 2 different, 1 only in Dev, 0 only in UAT."
    );
    const md = toMarkdown(result);
    expect(md).toContain("# Dev compared with UAT");
    expect(md).toContain("  - On: true → false");
    expect(md).toContain("  - a");
    const ask = askPrompt(result.items[0], result);
    expect(ask).toContain("Don't change anything yet.");
    expect(ask).toContain("make UAT match Dev");
  });
});

describe("entries about things only one org has", () => {
  const profile = (values: Record<string, string>) =>
    item({
      key: "md:Profile:admin",
      type: "Profile",
      group: "metadata",
      section: "md:Profile",
      values,
    });
  const fp = (type: string, ...names: string[]) => names.map((fullName) => ({ type, fullName }));
  const know = (
    listed: { type: string; fullName: string }[],
    types: string[],
    read: string[] = []
  ) => sideKnowledge(listed, types, read);

  it("drops an app entry when the other org lists apps and lacks it", () => {
    const a = profile({
      "applicationVisibilities Foo__c": "visible: true",
      "applicationVisibilities Both": "visible: true",
    });
    const b = profile({ "applicationVisibilities Both": "visible: true" });
    const ka = know(fp("CustomApplication", "Foo__c", "Both"), ["CustomApplication"]);
    const kb = know(fp("CustomApplication", "Both"), ["CustomApplication"]);
    const r = dropMissingReferences([a], [b], ka, kb);
    expect(r.a[0].values).toEqual({ "applicationVisibilities Both": "visible: true" });
    expect(r.left).toEqual({ Profile: 1 });
  });

  it("keeps the entry when that type wasn't listed on the other side", () => {
    const a = profile({ "applicationVisibilities Foo__c": "visible: true" });
    const b = profile({});
    const ka = know(fp("CustomApplication", "Foo__c"), ["CustomApplication"]);
    const kb = know([], []);
    const r = dropMissingReferences([a], [b], ka, kb);
    expect(r.a[0].values).toEqual(a.values);
    expect(r.left).toEqual({});
  });

  it("keeps entries that differ in value for a thing both orgs have", () => {
    const a = profile({ "classAccesses Foo": "enabled: true" });
    const b = profile({ "classAccesses Foo": "enabled: false" });
    const k = know(fp("ApexClass", "Foo"), ["ApexClass"]);
    expect(dropMissingReferences([a], [b], k, k).left).toEqual({});
  });

  it("knows custom fields and record types from the objects that were read", () => {
    const read = ["md:CustomObject:account", "md:CustomField:account.have__c"];
    const k = know([], [], read);
    expect(existsOn(k, "fieldPermissions", "Account.have__c")).toBe(true);
    expect(existsOn(k, "fieldPermissions", "Account.gone__c")).toBe(false);
    expect(existsOn(k, "fieldPermissions", "Account.Name")).toBeUndefined();
    expect(existsOn(k, "fieldPermissions", "Contact.x__c")).toBeUndefined();
    expect(existsOn(k, "recordTypeVisibilities", "Account.Nope")).toBe(false);
  });

  it("treats fields of a custom object missing from the list as missing", () => {
    const k = know(fp("CustomObject", "Other__c"), ["CustomObject"]);
    expect(existsOn(k, "fieldPermissions", "Gone__c.F__c")).toBe(false);
    expect(existsOn(k, "objectPermissions", "Gone__c")).toBe(false);
    expect(existsOn(k, "objectPermissions", "Account")).toBeUndefined();
    expect(existsOn(k, "tabVisibilities", "standard-Account")).toBeUndefined();
  });

  it("matches layouts by their decoded name", () => {
    const k = know(fp("Layout", "Account-Account (Marketing) Layout"), ["Layout"]);
    expect(existsOn(k, "layoutAssignments", "Account-Account %28Marketing%29 Layout")).toBe(true);
  });

  it("says how many were left out", () => {
    expect(leftOutNote(14)).toBe(
      "Left out 14 entries about apps, tabs, objects, fields and other things that exist in only one org."
    );
    expect(leftOutNote(1)).toContain("1 entry");
  });
});

describe("grouping a section by object", () => {
  const section = {
    id: "md:CustomField",
    title: "Fields",
    group: "metadata" as const,
    total: 0,
    counts: { onlyA: 0, onlyB: 0, differs: 0, same: 0 },
  };
  const mk = (
    name: string,
    object: string | undefined,
    status: CompareItem["status"]
  ): CompareItem => ({
    key: name,
    group: "metadata",
    section: section.id,
    type: "CustomField",
    name,
    featureId: null,
    featureTitle: null,
    status,
    ...(object ? { object } : {}),
  });
  const items = [
    mk("Visit.A", "Visit", "differs"),
    mk("Visit.B", "Visit", "onlyA"),
    mk("Account.X", "Account", "onlyB"),
    mk("Visit.C", "Visit", "onlyA"),
    mk("Loose", undefined, "differs"),
  ];

  it("folds an object's items into one entry and leaves singles plain", () => {
    const entries = entriesFor(section, items);
    expect(entries.map((e) => e.kind)).toEqual(["object", "item", "item"]);
    const g = entries[0];
    if (g.kind !== "object") throw new Error("expected a group");
    expect(g.items.map((i) => i.name)).toEqual(["Visit.A", "Visit.B", "Visit.C"]);
    expect(g.counts).toEqual({ differs: 1, onlyA: 2, onlyB: 0 });
    expect(groupTitle(g)).toBe("Visit · 3 differences");
    expect(groupSummary(g.counts, "Dev", "UAT")).toBe("1 different · 2 only in Dev");
  });

  it("never groups configuration sections", () => {
    const entries = entriesFor({ ...section, group: "config" }, items);
    expect(entries.every((e) => e.kind === "item")).toBe(true);
  });

  it("carries the object from the compared item", () => {
    const side = (o: Comparable): SideRead => ({ items: [o], errors: {} });
    const c = item({
      key: "k",
      group: "metadata",
      section: "md:CustomField",
      object: "Visit",
      text: "x",
    });
    const r = compareSides(
      [{ id: "md:CustomField", title: "Fields", group: "metadata" }],
      side(c),
      { items: [], errors: {} }
    );
    expect(r.items[0].object).toBe("Visit");
  });
});
