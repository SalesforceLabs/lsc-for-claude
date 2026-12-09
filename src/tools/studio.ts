import { loadConsent } from "../studio/screens/consent/consent.js";
import { loadSurveyForm, loadSurveys } from "../studio/screens/surveys/surveys.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { refreshSharedReads, withSharedReads } from "../config/read-cache.js";
import { z } from "zod";
import { validateOrgConnection } from "../salesforce/auth.js";
import { ORG_READ_MAX_BYTES, ORG_READ_PATHS, orgRead, parseReadPath } from "../studio/org-read.js";
import { getFeature, listFeatures } from "../studio/features.js";
import { collectFeatureMap, collectItemDetail, collectProfileOptions } from "../studio/collect.js";
import { findProfileApp, readLiveApp } from "../studio/metadata/live-app.js";
import {
  flexiPageReach,
  readLiveCompactLayout,
  readLiveFlexiPage,
  readLiveLayout,
  readLiveListView,
} from "../studio/metadata/live.js";
import { resolveSetupLinks, type SetupRef } from "../studio/setup-links.js";
import { collectCatalog } from "../studio/component-catalog.js";
import { collectComponentProps } from "../studio/component-props.js";
import { accessOptions, userAccess } from "../studio/access.js";
import { collectReadiness } from "../studio/readiness/index.js";
import { collectSetupOverview } from "../studio/overview.js";
import { traceUser } from "../studio/user-trace.js";
import { diagnosePayload } from "./diagnose-shared.js";
import { drift } from "../studio/drift.js";
import { applyFix, previewFix } from "../studio/fixes.js";
import { fixesForToolCall } from "../studio/fix-for-tool.js";
import { publishStatus, startPublish } from "../studio/publish.js";
import { loadIpadReports, loadPublishedIpad, searchProfileUsers } from "../studio/published.js";
import { runReport } from "../studio/screens/report-data.js";
import { loadContentPlayer } from "../studio/screens/content-player.js";
import {
  checkDraft,
  deleteDraft,
  draftFiles,
  draftPlayer,
  writeDraft,
} from "../studio/content/drafts.js";
import { loadKamPlan } from "../studio/screens/kam/plan.js";
import { loadMyTeamWeek } from "../studio/screens/manager/myTeam.js";
import { loadDashboardDetail } from "../studio/screens/manager/dashboards.js";
import { loadProgress } from "../studio/published-progress.js";
import { mapProgress, mapKey, readinessKey } from "../studio/map-progress.js";
import { collectUnpublished } from "../studio/unpublished.js";
import {
  cacheContents,
  cacheFile,
  cacheLog,
  collectMetadataCache,
} from "../studio/metadata-cache.js";
import { checkObjectSync, collectObjectSync } from "../studio/object-sync.js";
import { fixProgress, startFixChange } from "../studio/fix-progress.js";
import { compileInlineLwc } from "../studio/lwc/compile.js";
import { lwcRequest } from "../studio/lwc/request.js";
import { apiVersionInfo, setApiVersion } from "../studio/api-version.js";
import { lscScope } from "../studio/scope.js";
import type { StudioFix } from "../studio/types.js";
import { collectScriptDetail, collectScriptLibrary } from "../studio/scripts/library.js";
import {
  loadDetail as loadContentDetail,
  loadNewOptions as loadNewContentOptions,
  pageThumbnails as contentPageThumbnails,
  loadLibrary as loadContentLibrary,
} from "../studio/content/read.js";
import {
  activePerfRun,
  cancelPerfRun,
  checkPerfPlan,
  perfRunStatus,
  perfTerritories,
  searchPerfUsers,
  startPerfRun,
} from "../studio/perf.js";
import {
  activeCompare,
  cancelCompare,
  compareStatus,
  startCompare,
} from "../studio/compare/job.js";
import { compareFixes } from "../studio/compare/copy-read.js";
import { nfrProfileSchema, parseNfrProfile } from "../perf/nfr.js";
import { renderAssessment, type AssessmentResult } from "../perf/assessment.js";
import {
  activeSimulation,
  cancelSimulation,
  simulationStatus,
  startSimulation,
} from "../studio/simulate.js";
import { renderSimulation } from "./perf-simulate.js";
import { MAX_SIM_RUNS, renderRunsSection, type SimRunsSummary } from "../studio/sim-runs.js";
import type { SimulationResult } from "../perf/simulate.js";
import { syncOverview, syncOverviewInput } from "../studio/sync-overview.js";
import { syncUserDetail, syncUserInput, syncUserProgress } from "../studio/sync-user.js";
import { syncImpact, syncImpactInput } from "../studio/sync-impact.js";
import { renderSignoffReport, signoffReportInput } from "../studio/signoff-report.js";
import { exportSource, SOURCE_TYPES } from "../studio/source-export.js";
import { checkApp } from "../studio/apps/check.js";
import { describeForApp, MAX_DESCRIBE_OBJECTS } from "../studio/apps/describe.js";
import { sampleRecords } from "../studio/apps/sample.js";
import type { RunAs } from "../studio/apps/run-as.js";
import { appSource, listOrgApps } from "../studio/apps/org-apps.js";
import { listStarters, starterSource } from "../studio/apps/starters.js";
import { deployApp } from "../studio/apps/deploy.js";
import { planDeploy } from "../studio/apps/plan.js";
import { tabOptions } from "../studio/apps/tab-options.js";
import { APP_BUILDER_GUIDE } from "../studio/apps/guide.js";
import { MAX_FILES, MAX_FILE_BYTES } from "../studio/apps/lint.js";
// --- custom scripts: runner ---
import {
  createOrgReader,
  listScriptTestRecords,
  runScriptTest,
} from "../studio/scripts/runner/index.js";

/**
 * LSC Studio data tools. These return raw JSON for the Electron app's visual
 * Studio mode (the app hides `studio_*` tools from the chat model). The map and
 * detail tools are read-only and safe for any MCP client to call.
 *
 * The fix and publish tools write to the org, so they're only registered when
 * the Electron app starts the server (`LSC_STUDIO_FIXES=1`) — there, a change
 * is applied only from a user's click on a previewed change, never by the model.
 */

const id = z.string().regex(/^[a-zA-Z0-9]{15,18}$/);
// --- custom scripts: server ---
const scriptTypeSchema = z.enum(["Validation", "Checklist", "VisitActionValidation"]);
const scriptEventSchema = z.enum(["OnCreate", "OnUpdate", "OnDelete"]);
const scriptRoleSchema = z.enum(["validation", "checklist"]);
/** An LWC folder name: lower-case start, letters/digits/underscores, no double or trailing underscore. */
const lwcNameSchema = z
  .string()
  .regex(/^[a-z][A-Za-z0-9_]{0,79}$/)
  .refine((n) => !n.includes("__") && !n.endsWith("_"), "No double or trailing underscore");
const scriptFieldsSchema = z.object({
  name: z.string().min(1).max(80),
  componentName: lwcNameSchema,
  type: scriptTypeSchema,
  objectName: z.string().max(80).nullable(),
  operationEventType: scriptEventSchema.nullable(),
});
// --- end custom scripts: server ---

const accessSchema = z.object({
  type: z.enum(["permissionSet", "permissionSetGroup", "territory"]),
  id,
  label: z.string(),
});
const sectionRef = z.object({ label: z.string(), nth: z.number().int().min(0) });
const fieldSlot = z.object({
  section: sectionRef,
  column: z.number().int().min(0),
  before: z.string().nullable(),
  at: z.number().int().min(0).optional(),
});
const behavior = z.enum(["Edit", "Required", "Readonly"]);
const layoutOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("moveField"), field: z.string(), to: fieldSlot }),
  z.object({ op: z.literal("removeField"), field: z.string() }),
  z.object({
    op: z.literal("addField"),
    field: z.string(),
    behavior,
    to: fieldSlot,
    xml: z.string().optional(),
    relatedObject: z.boolean().optional(),
  }),
  z.object({ op: z.literal("setFieldBehavior"), field: z.string(), from: behavior, to: behavior }),
  z.object({ op: z.literal("moveSection"), section: sectionRef, before: sectionRef.nullable() }),
  z.object({ op: z.literal("removeSection"), section: sectionRef }),
  z.object({ op: z.literal("addSection"), xml: z.string(), before: sectionRef.nullable() }),
  z.object({
    op: z.literal("setSectionHeading"),
    section: sectionRef,
    from: z.boolean(),
    to: z.boolean(),
  }),
  z.object({
    op: z.literal("moveRelatedList"),
    relatedList: z.string(),
    before: z.string().nullable(),
  }),
  z.object({ op: z.literal("removeRelatedList"), relatedList: z.string() }),
  z.object({
    op: z.literal("addAction"),
    action: z.string().max(255),
    before: z.string().max(255).nullable(),
    actionType: z.string().max(60).optional(),
  }),
  z.object({
    op: z.literal("removeAction"),
    action: z.string().max(255),
    dropList: z.boolean().optional(),
  }),
  z.object({
    op: z.literal("addRelatedList"),
    relatedList: z.string(),
    before: z.string().nullable(),
    xml: z.string().optional(),
    object: z.string().optional(),
    nameField: z.string().optional(),
  }),
]);
const flexiItemRef = z.object({
  component: z.string().max(255),
  identifier: z.string().max(255).nullable(),
  index: z.number().int().min(0),
});
const flexiComponentRef = z.object({ region: z.string().max(255), item: flexiItemRef });
const flexiPageOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("moveComponent"),
    component: flexiComponentRef,
    before: flexiItemRef.nullable(),
  }),
  z.object({ op: z.literal("removeComponent"), component: flexiComponentRef }),
  z.object({
    op: z.literal("addComponent"),
    region: z.string().max(255),
    before: flexiItemRef.nullable(),
    component: z.string().max(255),
    identifier: z.string().max(255).nullable(),
    properties: z
      .array(z.object({ name: z.string().max(255), value: z.string().max(4000) }))
      .max(50)
      .optional(),
    xml: z.string().max(1_000_000).optional(),
    facets: z
      .array(z.object({ xml: z.string().max(1_000_000), at: z.number().int().min(0) }))
      .max(100)
      .optional(),
  }),
  z.object({
    op: z.literal("setComponentProperty"),
    component: flexiComponentRef,
    property: z.string().regex(/^\w+$/).max(80),
    from: z.string().max(1000).nullable(),
    to: z.string().max(1000).nullable(),
  }),
]);
const flexiPageName = z.string().regex(/^\w+$/).max(255);

const appName = z
  .string()
  .regex(/^[\w]+$/)
  .max(255);
const appOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("moveAppTab"),
    tab: z.string().max(255),
    before: z.string().max(255).nullable(),
  }),
  z.object({ op: z.literal("removeAppTab"), tab: z.string().max(255) }),
  z.object({
    op: z.literal("addAppTab"),
    tab: z.string().max(255),
    before: z.string().max(255).nullable(),
  }),
]);

const compactOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("moveCompactField"), field: z.string(), before: z.string().nullable() }),
  z.object({ op: z.literal("removeCompactField"), field: z.string() }),
  z.object({ op: z.literal("addCompactField"), field: z.string(), before: z.string().nullable() }),
]);
const listViewFilterSchema = z.object({
  field: z.string().max(255),
  operation: z.string().max(40),
  value: z.string().max(1000),
});
const listViewOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("moveListColumn"), column: z.string(), before: z.string().nullable() }),
  z.object({ op: z.literal("removeListColumn"), column: z.string() }),
  z.object({ op: z.literal("addListColumn"), column: z.string(), before: z.string().nullable() }),
  z.object({ op: z.literal("setListFilterScope"), from: z.string().nullable(), to: z.string() }),
  z.object({
    op: z.literal("setListFilters"),
    from: z.array(listViewFilterSchema).max(50),
    to: z.array(listViewFilterSchema).max(50),
    fromLogic: z.string().max(255).nullable(),
    toLogic: z.string().max(255).nullable(),
  }),
]);
const layoutName = z
  .string()
  .regex(/^[^\r\n:]+-[^\r\n]+$/)
  .max(255);
const compactLayoutName = z
  .string()
  .regex(/^\w+\.\w+$/)
  .max(255);
const listViewName = compactLayoutName;

const named = z.object({ id, name: z.string().max(255) });
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable();
const draftSchemaWith = (pageId: z.ZodType<string>) =>
  z.object({
    fields: z.object({
      name: z.string().max(255),
      status: z.string().max(40),
      activationDate: isoDate,
      deactivationDate: isoDate,
      gesture: z.string().max(40).nullable(),
      pinchZoom: z.boolean(),
      doubleTapZoom: z.boolean(),
      canEmail: z.boolean(),
      locked: z.boolean(),
    }),
    pages: z
      .array(
        z.object({
          pageId,
          name: z.string().max(255),
          mandatory: z.boolean(),
          products: z.array(named).max(200),
        })
      )
      .max(500),
    topics: z.array(named).max(200),
    shares: z
      .array(
        z.object({
          groupId: id,
          territoryId: id,
          name: z.string().max(255),
          subordinates: z.boolean(),
        })
      )
      .max(2000),
  });
const presentationDraftSchema = draftSchemaWith(id);
const draftId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const newPageId = z.string().regex(/^new:[a-z0-9][a-z0-9-]{0,39}$/);
const createPresentationSchema = z.object({
  kind: z.literal("createPresentation"),
  label: z.string(),
  key: z.string().regex(/^[a-z0-9-]{1,40}$/),
  draft: draftSchemaWith(id.or(newPageId)),
  newPages: z.array(z.object({ pageId: newPageId, draftId, name: z.string().max(255) })).max(20),
});

const fixSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("assignPsl"),
    label: z.string(),
    userId: id,
    userName: z.string(),
    pslId: id,
    pslLabel: z.string(),
  }),
  z.object({
    kind: z.literal("removePsl"),
    label: z.string(),
    assignmentId: id,
    userId: id,
    userName: z.string(),
    pslId: id,
    pslLabel: z.string(),
  }),
  z.object({
    kind: z.literal("setConfigField"),
    label: z.string(),
    category: z.string(),
    developerName: z.string(),
    recordLabel: z.string(),
    field: z.string(),
    from: z.union([z.string(), z.number(), z.boolean(), z.null()]),
    to: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  }),
  z.object({
    kind: z.literal("setActive"),
    label: z.string(),
    record: z.discriminatedUnion("type", [
      z.object({
        type: z.literal("config"),
        category: z.string(),
        developerName: z.string(),
        label: z.string(),
      }),
      z.object({ type: z.literal("triggerHandler"), developerName: z.string(), label: z.string() }),
      z.object({ type: z.literal("validationRule"), id, label: z.string() }),
    ]),
    from: z.boolean(),
    to: z.boolean(),
  }),
  z.object({
    kind: z.literal("setProfileAssignments"),
    label: z.string(),
    category: z.string(),
    developerName: z.string(),
    recordLabel: z.string(),
    from: z.array(z.string()),
    to: z.array(z.string()),
  }),
  z.object({
    kind: z.literal("createConfigRecord"),
    label: z.string(),
    category: z.string(),
    developerName: z.string(),
    recordLabel: z.string(),
    copyFrom: z.string().optional(),
    fields: z.array(
      z.object({
        name: z.string(),
        value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
        dataType: z.string().optional(),
      })
    ),
    profiles: z.array(z.string()),
    permissionSets: z.array(z.string()).optional(),
    active: z.boolean(),
  }),
  z.object({
    kind: z.literal("deleteConfigRecord"),
    label: z.string(),
    category: z.string(),
    developerName: z.string(),
    recordLabel: z.string(),
  }),
  z.object({
    kind: z.literal("assignAccess"),
    label: z.string(),
    userId: id,
    userName: z.string(),
    access: accessSchema,
  }),
  z.object({
    kind: z.literal("removeAccess"),
    label: z.string(),
    userId: id,
    userName: z.string(),
    access: accessSchema,
    assignmentId: id,
  }),
  // --- custom scripts: server ---
  z.object({
    kind: z.literal("createCustomScript"),
    label: z.string(),
    name: z.string().min(1).max(80),
    componentName: lwcNameSchema,
    type: scriptTypeSchema,
    objectName: z.string().max(80).nullable(),
    operationEventType: scriptEventSchema.nullable(),
    code: z.string().max(131072),
    assign: z
      .array(z.object({ stageObjectId: id, role: scriptRoleSchema }))
      .max(20)
      .optional(),
    adoptBundle: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("saveCustomScript"),
    label: z.string(),
    scriptId: id,
    scriptName: z.string(),
    from: z.object({ code: z.string().max(131072), fields: scriptFieldsSchema }),
    to: z.object({
      code: z.string().max(131072).optional(),
      fields: scriptFieldsSchema.partial().optional(),
    }),
  }),
  z.object({
    kind: z.literal("deleteCustomScript"),
    label: z.string(),
    scriptId: id,
    scriptName: z.string(),
    deleteBundle: z.boolean(),
  }),
  z.object({
    kind: z.literal("assignCustomScript"),
    label: z.string(),
    stageObjectId: id,
    stageObjectName: z.string(),
    role: scriptRoleSchema,
    from: id.nullable(),
    to: id.nullable(),
  }),
  // --- end custom scripts: server ---
  z.object({
    kind: z.literal("editPresentation"),
    label: z.string(),
    presentationId: id,
    presentationName: z.string(),
    from: presentationDraftSchema,
    to: presentationDraftSchema,
  }),
  createPresentationSchema,
  z.object({
    kind: z.literal("deletePresentation"),
    label: z.string(),
    presentationId: id,
    presentationName: z.string(),
    created: z.object({ pageIds: z.array(id).max(20), contentDocumentIds: z.array(id).max(20) }),
    before: presentationDraftSchema.shape.pages,
    recreate: createPresentationSchema,
  }),
  z.object({
    kind: z.literal("setCustomScriptCode"),
    label: z.string(),
    scriptId: id,
    scriptName: z.string(),
    from: z.string(),
    to: z.string(),
  }),
  z.object({
    kind: z.literal("setLayoutRelatedList"),
    label: z.string(),
    layoutName: z.string(),
    layoutLabel: z.string(),
    objectName: z.string(),
    relationshipName: z.string(),
    add: z.boolean(),
  }),
  z.object({
    kind: z.literal("editMetadata"),
    label: z.string(),
    // Ops are checked against the document's type when the edit is previewed.
    doc: z.discriminatedUnion("type", [
      z.object({ type: z.literal("Layout"), fullName: layoutName, label: z.string() }),
      z.object({
        type: z.literal("CompactLayout"),
        fullName: compactLayoutName,
        label: z.string(),
      }),
      z.object({ type: z.literal("FlexiPage"), fullName: flexiPageName, label: z.string() }),
      z.object({ type: z.literal("ListView"), fullName: listViewName, label: z.string() }),
      z.object({ type: z.literal("CustomApplication"), fullName: appName, label: z.string() }),
    ]),
    ops: z
      .array(
        z.union([layoutOpSchema, compactOpSchema, flexiPageOpSchema, listViewOpSchema, appOpSchema])
      )
      .max(200),
  }),
  z.object({
    kind: z.literal("copyForProfile"),
    label: z.string(),
    doc: z.discriminatedUnion("type", [
      z.object({ type: z.literal("Layout"), fullName: layoutName, label: z.string() }),
      z.object({ type: z.literal("FlexiPage"), fullName: flexiPageName, label: z.string() }),
    ]),
    copy: z.object({
      fullName: z
        .string()
        .regex(/^[^\r\n:\\/]+$/)
        .max(255),
      label: z.string().max(255),
    }),
    profile: z.string().max(255),
    ops: z
      .array(z.union([layoutOpSchema, flexiPageOpSchema]))
      .max(200)
      .optional(),
    revert: z
      .object({
        moves: z
          .array(
            z.object({
              recordType: z.string().nullable().optional(),
              app: z.string().optional(),
              added: z.boolean().optional(),
            })
          )
          .max(200),
      })
      .optional(),
  }),
]);

function json(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data) }] };
}

function jsonError(error: string) {
  return { content: [{ type: "text" as const, text: JSON.stringify({ error }) }], isError: true };
}

export function register(server: McpServer) {
  server.tool(
    "studio_list_features",
    "LSC Studio (GUI data): list the features Studio can map. Returns JSON.",
    {},
    async () => json(listFeatures())
  );

  server.tool(
    "studio_feature_map",
    "LSC Studio (GUI data): collect every configuration surface for one LSC feature (objects, record types, layouts, custom scripts, validation rules, Apex triggers, flows, trigger handlers, DB Schema, actions, Admin Console settings, compliance) with health findings. Read-only. Returns JSON.",
    {
      featureId: z.string().describe("Feature id from studio_list_features, e.g. 'visit'"),
      refresh: z
        .boolean()
        .optional()
        .describe("Read the org again instead of reusing reads shared in the last minute"),
    },
    async ({ featureId, refresh }) => {
      const feature = getFeature(featureId);
      if (!feature) return jsonError(`Unknown feature: ${featureId}`);
      if (!feature.available) return jsonError(`${feature.title} isn't available in Studio yet.`);

      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      const org = connection.targetOrg;
      if (refresh) refreshSharedReads(org);
      return json(await withSharedReads(() => collectFeatureMap(feature, org)));
    }
  );

  server.tool(
    "studio_feature_map_progress",
    'LSC Studio (GUI data): which surface a running studio_feature_map (or, with `readiness`, studio_readiness) load for a feature is on — steps waiting / running / done / failed, with start and finish times and counts like "12 layouts" — or null when none has run. Read-only; makes no org calls. Returns JSON.',
    { featureId: z.string().min(1).max(80), readiness: z.boolean().optional() },
    async ({ featureId, readiness }) =>
      json({
        progress: mapProgress(readiness ? readinessKey(featureId) : mapKey(featureId)),
        now: Date.now(),
      })
  );

  server.tool(
    "studio_readiness",
    "LSC Studio (GUI data): is one LSC feature ready for the field? Runs the feature's validation rules and Studio's checks (switched on, access, data, settings, iPad), each pass/fail/unknown with how to fix it. Read-only. Returns JSON.",
    {
      featureId: z.string().describe("Feature id from studio_list_features, e.g. 'visit'"),
      profile: z
        .string()
        .min(1)
        .max(255)
        .optional()
        .describe(
          "Check for this profile (its name) only; checks that can't tell profiles apart are marked everyProfile"
        ),
      refresh: z
        .boolean()
        .optional()
        .describe("Read the org again instead of reusing reads shared in the last minute"),
    },
    async ({ featureId, profile, refresh }) => {
      const feature = getFeature(featureId);
      if (!feature) return jsonError(`Unknown feature: ${featureId}`);
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      const org = connection.targetOrg;
      if (refresh) refreshSharedReads(org);
      return json(await withSharedReads(() => collectReadiness(feature, org, profile)));
    }
  );

  server.tool(
    "studio_setup_overview",
    "LSC Studio (GUI data): org-wide setup signals no single feature owns — license capacity, metadata cache freshness, changes not yet published to the iPad, territory model. Read-only. Returns JSON.",
    {
      profile: z
        .string()
        .min(1)
        .max(255)
        .optional()
        .describe(
          "Check for this profile (its name) only; checks that can't tell profiles apart are marked everyProfile"
        ),
      refresh: z
        .boolean()
        .optional()
        .describe("Read the org again instead of reusing reads shared in the last minute"),
    },
    async ({ profile, refresh }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        const org = connection.targetOrg;
        if (refresh) refreshSharedReads(org);
        return json(await withSharedReads(() => collectSetupOverview(org, profile)));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_diagnose",
    "LSC Studio (GUI data): match a pasted error or symptom against known causes and validation rules and, with `checkOrg`, run their checks against the connected org — the data behind diagnose_lsc_issue. Read-only. Returns JSON { items, checkedOrg, orgNote? }.",
    {
      text: z.string().min(1).max(20_000).describe("The error message or symptom"),
      checkOrg: z
        .boolean()
        .optional()
        .describe("Run the matched checks against the connected org (default true)"),
    },
    async ({ text, checkOrg }) => {
      try {
        return json(await diagnosePayload(text, checkOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_user_trace",
    "LSC Studio (GUI data): check one user's setup end to end — licenses, permission sets, territory, what syncs to their iPad, metadata cache, last sync — optionally for one feature, and point at the first broken link. Read-only. Returns JSON.",
    {
      userId: id,
      featureId: z
        .string()
        .optional()
        .describe("Feature id to narrow the check to, e.g. 'samples'"),
      refresh: z
        .boolean()
        .optional()
        .describe("Read the org again instead of reusing reads shared in the last minute"),
    },
    async ({ userId, featureId, refresh }) => {
      if (featureId && !getFeature(featureId)) return jsonError(`Unknown feature: ${featureId}`);
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        const org = connection.targetOrg;
        if (refresh) refreshSharedReads(org);
        return json(await withSharedReads(() => traceUser(userId, featureId ?? null, org)));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_drift",
    'LSC Studio (GUI data): configuration snapshots for "What changed" — list saved snapshots, save one of the org now, diff the org now against one, or delete one. Reads the org; writes only local snapshot files. Returns JSON.',
    {
      action: z.enum(["list", "save", "diff", "delete"]),
      id: z.string().optional().describe("Snapshot id, for diff and delete"),
      label: z.string().optional().describe("Label for a new snapshot"),
      days: z
        .number()
        .int()
        .min(1)
        .max(365)
        .optional()
        .describe("For list: how many days of recent changes (default 14)"),
      refresh: z
        .boolean()
        .optional()
        .describe("Read the org again instead of reusing reads shared in the last minute"),
    },
    async ({ action, id: snapshotId, label, days, refresh }) => {
      if ((action === "diff" || action === "delete") && !snapshotId)
        return jsonError(`${action} needs a snapshot id`);
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      const input =
        action === "list"
          ? { action, days }
          : action === "save"
            ? { action, label }
            : { action, id: snapshotId! };
      try {
        const org = connection.targetOrg;
        if (refresh) refreshSharedReads(org);
        // Only the list reads recent changes where a minute-old answer is fine; save and diff see the org as it is.
        return json(
          await (input.action === "list"
            ? withSharedReads(() => drift(input, org))
            : drift(input, org))
        );
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_item_detail",
    "LSC Studio (GUI data): fetch detail (validation rule formula, Apex trigger body, custom script code, Visit layout sidebar, flow outline and health checks) for one item. Read-only. Returns JSON.",
    {
      kind: z.enum(["customScript", "validationRule", "apexTrigger", "layout", "flow"]),
      id: z.string().describe("Salesforce record Id (for flows, the FlowDefinitionView DurableId)"),
    },
    async ({ kind, id }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        const org = connection.targetOrg;
        return json(await withSharedReads(() => collectItemDetail(kind, id, org)));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_metadata_doc",
    "LSC Studio (GUI data): a page layout, compact layout, Lightning page or list view as it is in the org now — a layout's sections, fields, related lists and the profiles using it; a compact layout's fields, the fields it could take and the record types using it; a Lightning page's regions, facets and components, the profiles and apps it's assigned in and whether it's managed; a list view's columns, filters, filter scope, who it's shared with and the object's fields; a Lightning app's tab bar (the tabs that can be arranged, the package's fixed ones, the tabs it could take and the profiles that open it) — and whether the org is production, for editing it in the iPad preview. Read-only. Returns JSON.",
    {
      type: z.enum(["Layout", "CompactLayout", "FlexiPage", "ListView", "CustomApplication"]),
      fullName: z.string().max(255),
    },
    async ({ type, fullName }) => {
      const name = (
        type === "Layout"
          ? layoutName
          : type === "CompactLayout"
            ? compactLayoutName
            : type === "ListView"
              ? listViewName
              : type === "CustomApplication"
                ? appName
                : flexiPageName
      ).safeParse(fullName);
      if (!name.success) return jsonError(`Invalid ${type} name: ${fullName}`);
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        const org = connection.targetOrg;
        return json(
          type === "Layout"
            ? await readLiveLayout(fullName, org)
            : type === "CompactLayout"
              ? await readLiveCompactLayout(fullName, org)
              : type === "ListView"
                ? await readLiveListView(fullName, org)
                : type === "CustomApplication"
                  ? await readLiveApp(fullName, org)
                  : await readLiveFlexiPage(fullName, org)
        );
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_app_nav",
    "LSC Studio (GUI data): which Lightning app a profile's published iPad tab bar comes from, found by lining the tabs the profile's last publish knew of up with the tabs of the apps the profile can open. Returns JSON: `{ app: { fullName, label, installed } }`, or `{ app: null, reason }` when it can't be told (nothing fits, or two fit equally). Read-only.",
    { profile: z.string().max(255), tabs: z.array(z.string().max(255)).max(500) },
    async ({ profile, tabs }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await findProfileApp(profile, tabs, connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_page_reach",
    "LSC Studio (GUI data): the profiles a Lightning page is assigned to and the apps it's the default page of, for when `studio_metadata_doc` answered before that was worked out (`reachPending`). Read-only. Returns JSON (null fields when it couldn't be read).",
    { fullName: z.string().max(255) },
    async ({ fullName }) => {
      if (!flexiPageName.safeParse(fullName).success)
        return jsonError(`Invalid FlexiPage name: ${fullName}`);
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      const reach = await flexiPageReach(fullName, connection.targetOrg);
      return json({ profiles: reach?.profiles ?? null, appDefaults: reach?.appDefaults ?? null });
    }
  );

  server.tool(
    "studio_component_catalog",
    'LSC Studio (GUI data): the components "Insert component…" offers for a Home or record Lightning page in the iPad preview — Recent items, the org\'s inline LWCs, related lists of synced child objects, and greyed-out ones that need Lightning App Builder. Read-only. Returns JSON.',
    {
      pageType: z.enum(["HomePage", "RecordPage"]),
      sobject: z.string().regex(/^\w+$/).max(80).nullable().optional(),
    },
    async ({ pageType, sobject }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await collectCatalog(pageType, sobject ?? null, connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_component_props",
    "LSC Studio (GUI data): the properties of a Home or record Lightning page component for the iPad preview's properties sheet — a custom LWC's from its js-meta.xml targetConfigs, standard and LSC components from a curated table — each with type, range, options, default and whether the iPad reads it. Read-only. Returns JSON.",
    {
      component: z
        .string()
        .regex(/^\w+(:\w+)?$/)
        .max(160),
      pageType: z.enum(["HomePage", "RecordPage"]).optional(),
    },
    async ({ component, pageType }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await collectComponentProps(component, pageType, connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_list_profiles",
    'LSC Studio (GUI data): list profiles with active users, for Studio\'s "View as" lens. Read-only. Returns JSON.',
    {},
    async () => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await collectProfileOptions(connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_setup_links",
    "LSC Studio (GUI data): the deepest Salesforce Setup page for each reference (page layout, field, compact layout, Lightning page, list view, record type, validation rule, Apex trigger, flow, user, profile, permission set, territory, record), as org-relative paths for `sf org open --path`; `exact` is false when the item's Id couldn't be found and the path is its list page. Read-only, cached per org. Returns JSON.",
    {
      refs: z
        .array(
          z.discriminatedUnion("type", [
            z.object({
              type: z.literal("layout"),
              object: z.string().max(80),
              name: z.string().max(255),
            }),
            z.object({
              type: z.literal("field"),
              object: z.string().max(80),
              field: z.string().max(80),
            }),
            z.object({
              type: z.literal("compactLayout"),
              object: z.string().max(80),
              name: z.string().max(255),
            }),
            z.object({ type: z.literal("flexiPage"), name: z.string().max(255) }),
            z.object({
              type: z.literal("listView"),
              object: z.string().max(80),
              name: z.string().max(255),
            }),
            z.object({
              type: z.literal("recordType"),
              object: z.string().max(80),
              name: z.string().max(255),
            }),
            z.object({
              type: z.literal("validationRule"),
              object: z.string().max(80),
              id: z.string().max(18),
            }),
            z.object({ type: z.literal("apexTrigger"), id: z.string().max(18) }),
            z.object({ type: z.literal("flow"), id: z.string().max(18) }),
            z.object({ type: z.literal("user"), id: z.string().max(18) }),
            z.object({ type: z.literal("profile"), id: z.string().max(18) }),
            z.object({ type: z.literal("permissionSet"), id: z.string().max(18) }),
            z.object({ type: z.literal("territory"), id: z.string().max(18) }),
            z.object({
              type: z.literal("record"),
              sobject: z.string().max(80),
              id: z.string().max(18),
            }),
          ])
        )
        .max(10),
    },
    async ({ refs }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json({ links: await resolveSetupLinks(refs as SetupRef[], connection.targetOrg) });
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_user_access",
    "LSC Studio (GUI data): a user's permission set licenses, permission sets, permission set groups, and territories. Read-only. Returns JSON.",
    { userId: id },
    async ({ userId }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        const org = connection.targetOrg;
        return json(await withSharedReads(() => userAccess(userId, org)));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_ipad_published",
    "LSC Studio (GUI data): what the iPad actually renders for one user of a profile — tabs, Home page components, record layouts, and list views — read from the profile's published mobile metadata cache with the user's permission sets merged in (the profile's most typical user unless userId is given). Read-only. Returns JSON.",
    {
      profile: z.string().min(1).max(255),
      userId: z
        .string()
        .regex(/^[a-zA-Z0-9]{15,18}$/)
        .optional(),
      mobileLogins: z
        .array(
          z.object({
            instanceUrl: z.string().url().max(255),
            accessToken: z.string().min(1).max(4096),
            username: z.string().min(1).max(255),
            orgId: z.string().max(18).optional(),
            userId: z.string().max(18).optional(),
          })
        )
        .max(25)
        .optional()
        .describe(
          "Logins Studio made through the LSC mobile app's connected app. When one belongs to the previewed rep, the live screens and records are read with it (their own sharing and field-level security, rows limited to their sync filter); otherwise the sf CLI connection reads and approximates. Tokens are used for this load only and never returned."
        ),
      language: z
        .string()
        .regex(/^[A-Za-z]{2,3}(_[A-Za-z0-9]{2,4})*$/)
        .optional()
        .describe(
          "Draw the iPad in this language (a translation file in the cache, like de or pt_BR) instead of the user's own; one the cache lacks falls back to en_US as the app does."
        ),
    },
    async ({ profile, userId, mobileLogins, language }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(
          await loadPublishedIpad(
            profile,
            connection.targetOrg,
            userId,
            mobileLogins ?? [],
            language
          )
        );
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_unpublished",
    "LSC Studio (GUI data): what changed in the org after a profile's live metadata cache was generated, so the iPad preview can say what iPads don't have yet. Layouts, compact layouts, Lightning pages, record types, tabs and Admin Console records (DB Schema, tabs, actions, settings) that reach the profile, each with who changed it and when; list views are marked live (the iPad reads them from the org). `known` limits document changes to the ones the profile's snapshot references. Kinds that couldn't be read come back in `errors`, never as \"no changes\". Read-only. Returns JSON.",
    {
      profile: z.string().min(1).max(255),
      known: z
        .object({
          layouts: z.array(z.string().max(255)).max(5000).optional(),
          compactLayouts: z.array(z.string().max(255)).max(5000).optional(),
          flexiPages: z.array(z.string().max(255)).max(5000).optional(),
          recordTypes: z.array(z.string().max(255)).max(5000).optional(),
          listViews: z.array(z.string().max(255)).max(5000).optional(),
          tabs: z.array(z.string().max(255)).max(5000).optional(),
        })
        .optional(),
    },
    async ({ profile, known }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await collectUnpublished(profile, connection.targetOrg, known));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_metadata_cache",
    "LSC Studio (GUI data): the Metadata cache page — every LSC profile's metadata cache (what its iPads download now, size, a newer failed or running attempt, how many Admin Console changes it is behind) and the newest generation jobs with each profile's record and the start of its ErrorLog. Read-only. Returns JSON.",
    {},
    async () => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await collectMetadataCache(connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_metadata_cache_log",
    "LSC Studio (GUI data): the full ErrorLog of one metadata cache record and, for a generation job, of each profile's record. Read-only. Returns JSON.",
    { recordId: id },
    async ({ recordId }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await cacheLog(recordId, connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_metadata_cache_contents",
    "LSC Studio (GUI data): the files inside one metadata cache record's ZIP (path, size, compressed size), downloading it to a temporary folder that keeps the last few. Read-only. Returns JSON.",
    { recordId: id },
    async ({ recordId }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await cacheContents(recordId, connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_metadata_cache_file",
    "LSC Studio (GUI data): one file from a metadata cache record's ZIP — text (files over 24 MB cut to their first 1 MB, marked truncated), an image as a data URL, or marked binary. Read-only. Returns JSON.",
    { recordId: id, path: z.string().min(1).max(1024) },
    async ({ recordId, path }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await cacheFile(recordId, path, connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_object_sync",
    "LSC Studio (GUI data): the Object sync page — every DB Schema record (Admin Console › Mobile › Object Metadata Cache Configuration) with its object, type, active switch, validation status, filter, profile and permission set assignments, every field value, the sync query and Studio's findings (errors, invalid, unassigned, duplicates per profile), plus the org's queryable objects. Read-only. Returns JSON.",
    {},
    async () => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await collectObjectSync(connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_object_sync_check",
    "LSC Studio (GUI data): check DB Schema records the way metadata cache generation would trip over them — the object exists and can be queried, the delta date field and synced fields are on it, and the filter runs as a one-row query with its tags filled with sample values. Read-only: it doesn't start the Admin Console's Validate job or change Status. Returns JSON.",
    { developerNames: z.array(z.string().min(1).max(80)).min(1).max(500) },
    async ({ developerNames }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await checkObjectSync(developerNames, connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_content_library",
    "LSC Studio (GUI data): the Intelligent Content builder's library — every presentation (not deleted) with status, dates, page count, topics, territories it's distributed to and a first-page image for the most recent. Read-only. Returns JSON.",
    {},
    async () => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await loadContentLibrary(connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_content_presentation",
    "LSC Studio (GUI data): one presentation for the Intelligent Content builder — its settings, pages in order (required, products), topics and territories as a draft, the pages, topics, products and territories that can be added, and which pages other presentations share. Never cached. Read-only. Returns JSON.",
    { id },
    async ({ id: presentationId }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await loadContentDetail(connection.targetOrg, presentationId));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_content_new",
    "LSC Studio (GUI data): what a new Intelligent Content presentation can be made from — the org's active HTML ZIP pages (a PDF presentation shows one PDF, so its pages can't be put together), topics, products and territories, plus the Status and gesture values the org takes and whether it's production. Read-only. Returns JSON.",
    {},
    async () => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await loadNewContentOptions(connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_content_page_images",
    "LSC Studio (GUI data): the first image of each Intelligent Content page by id (pages picked for a new presentation). Read-only. Returns JSON { images: { [pageId]: dataUrl } }.",
    { pageIds: z.array(id).max(60) },
    async ({ pageIds }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json({ images: await contentPageThumbnails(connection.targetOrg, pageIds) });
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_content_draft",
    "LSC Studio (GUI data): a page Roz drafts for Intelligent Content, kept on this computer in the engine's CLM folder (drafts/<draftId>), never in the org. `files` (with `replace`, all of them in place of the old ones) are written first; slides are .html files at the top (01_intro.html), other files at most one folder deep. Returns JSON { player, checks, files, thumbnails } — the draft laid out for the live player like an org page, the problems that keep it from being a page (errors) or that the iPad shows differently (warnings), its files, and the slide thumbnails the app still has to draw. `remove: true` deletes the draft instead. Nothing is sent to the org.",
    {
      draftId,
      name: z.string().max(255).optional(),
      files: z
        .array(
          z.object({
            path: z.string().max(200),
            content: z.string().max(3_000_000),
            base64: z.boolean().optional(),
          })
        )
        .max(60)
        .optional(),
      replace: z.boolean().optional(),
      remove: z.boolean().optional(),
    },
    async ({ draftId: d, name, files, replace, remove }) => {
      try {
        if (remove) {
          deleteDraft(d);
          return json({ removed: true });
        }
        if (files?.length || replace) writeDraft(d, files ?? [], !!replace);
        const player = draftPlayer(d, name || "Draft");
        return json({
          player,
          checks: checkDraft(d),
          files: draftFiles(d),
          thumbnails: player.slides.filter((sl) => !sl.thumbnail).map((sl) => sl.name),
        });
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  // --- custom scripts: server ---
  server.tool(
    "studio_custom_scripts",
    "LSC Studio (GUI data): the custom script library — every script with its type, object, status (will it run), LWC bundle, stage object assignments and static-check counts, plus the org's stage objects. Read-only. Returns JSON.",
    {},
    async () => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await collectScriptLibrary(connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_custom_script",
    "LSC Studio (GUI data): one custom script as the org holds it now — CodeText, the LWC bundle's code and other files, and whether they have drifted apart. Never cached. Read-only. Returns JSON.",
    { id },
    async ({ id: scriptId }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await collectScriptDetail(scriptId, connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );
  // --- end custom scripts: server ---

  server.tool(
    "studio_ipad_published_users",
    "LSC Studio (GUI data): active users of a profile whose name contains `search`, for the iPad preview's user picker when the profile has more users than it lists. Read-only. Returns JSON { users }.",
    { profile: z.string().min(1).max(255), search: z.string().min(1).max(80) },
    async ({ profile, search }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json({ users: await searchProfileUsers(profile, search, connection.targetOrg) });
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_ipad_published_progress",
    "LSC Studio (GUI data): which step a running studio_ipad_published load for a profile is on (steps waiting / running / done / failed, with start and finish times), or null when none has run. Read-only; makes no org calls. Returns JSON.",
    { profile: z.string().min(1).max(255) },
    async ({ profile }) => json({ progress: loadProgress(profile) })
  );

  server.tool(
    "studio_ipad_reports",
    "LSC Studio (GUI data): the Reports tab of the published iPad for one user — the tab's custom settings and, with ShowSalesforceReports, the folder and report tree the user can read (no report results). Read when the Reports tab is first opened rather than with studio_ipad_published. Read-only. Returns JSON { settings, reports?, dataNotes? }.",
    { userId: z.string().regex(/^[a-zA-Z0-9]{15,18}$/) },
    async ({ userId }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await loadIpadReports(userId, connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_content_player",
    "LSC Studio (GUI data): one Intelligent Content presentation laid out for the iPad preview's live player, as LSC Mobile keeps it: each active page's ZIP unpacked into its own folder with its slides rendered as Mustache templates and the player script added, or a PDF presentation's pages drawn as images; additional-content pages listed as assets. Files go to this user's private temp folder for the Electron app to serve to a sandboxed frame. Read-only against the org; never cached. Returns JSON { root, presentation, pages, slides, assets, notes }.",
    {
      presentationId: z.string().regex(/^[a-zA-Z0-9]{15,18}$/),
      userId: z
        .string()
        .regex(/^[a-zA-Z0-9]{15,18}$/)
        .optional(),
    },
    async ({ presentationId, userId }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await loadContentPlayer(connection.targetOrg, presentationId, userId ?? ""));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_kam_plan",
    "LSC Studio (GUI data): one Key Account Management plan the iPad preview's list didn't include (the preview reads the 25 most recently changed plans), with its objectives, action plans, tactics, stakeholders and participants, read as the connected account over the tables `sync` names (the viewer's sync filters can't be applied here). Read-only. Returns JSON { plan, mode, nomenclature, notes }; plan is null when the account can't read it.",
    {
      object: z.enum(["AccountPlan", "TerritoryBusinessPlan"]),
      planId: z.string().regex(/^[a-zA-Z0-9]{15,18}$/),
      sync: z.array(z.string().max(80)).max(20),
    },
    async ({ object, planId, sync }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await loadKamPlan(connection.targetOrg, object, planId, sync));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_report_data",
    "LSC Studio (GUI data): one report's result for the iPad preview's View Report sheet, run read-only as the connected account (Summary and Tabular only; first 150 rows), reused for six hours from memory. Read-only. Returns JSON { id, data } — data is null when the report couldn't be run here. `userId` is the previewed rep; it doesn't change the run.",
    {
      reportId: z.string().regex(/^00O[A-Za-z0-9]{12,15}$/),
      userId: z
        .string()
        .regex(/^[a-zA-Z0-9]{15,18}$/)
        .optional(),
    },
    async ({ reportId }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        const data = await runReport(reportId, connection.targetOrg);
        return json({ id: reportId, data: data ?? null });
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_manager_data",
    "LSC Studio (GUI data): on-demand reads for the iPad preview's manager screens, read-only. kind dashboardDetail: one dashboard's describe (and cached results when it runs as a specified user) as { detail }. kind myTeamWeek: one territory's activities for the week holding `date` (Connect API weekly-territory-activities), mapped like the device's My Team tab. Returns JSON { week } or { error }.",
    {
      kind: z.enum(["myTeamWeek", "dashboardDetail"]),
      dashboardId: z
        .string()
        .regex(/^01Z[A-Za-z0-9]{12,15}$/)
        .optional(),
      territoryId: z
        .string()
        .regex(/^[a-zA-Z0-9]{15,18}$/)
        .optional(),
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .default("1970-01-01"),
      firstDay: z.string().max(12).default("Monday"),
      timeZone: z.string().max(64).default("UTC"),
      locale: z.string().max(16).default("en-US"),
      colors: z
        .record(z.string().max(40), z.string().regex(/^#[0-9a-fA-F]{6}$/))
        .optional()
        .describe("Marker colour per activity type, from the snapshot's My Team screen"),
    },
    async ({ kind, dashboardId, territoryId, date, firstDay, timeZone, locale, colors }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        if (kind === "dashboardDetail") {
          if (!dashboardId) return jsonError("dashboardId is required.");
          return json({ detail: await loadDashboardDetail(connection.targetOrg, dashboardId) });
        }
        return json({
          week: await loadMyTeamWeek(connection.targetOrg, {
            territoryId,
            date,
            firstDay,
            timeZone,
            locale,
            colors,
          }),
        });
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_consent_data",
    "LSC Studio (GUI data): the Capture Consent sheet for one account, read-only: the org's consent settings, subscriptions with their channels and the account's contact points and active consents, laid out as the device's mapper does (module/OPT/Consent). Returns JSON { consent } or { error }.",
    { accountId: z.string().regex(/^[a-zA-Z0-9]{15,18}$/) },
    async ({ accountId }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json({ consent: await loadConsent(connection.targetOrg, accountId) });
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_survey_data",
    "LSC Studio (GUI data): the Surveys sheet for one account, read-only. Without developerName it lists the account's surveys (newest invitation per survey, Open / Completed status from the viewer's response); with developerName, cacheRecordId and optionally version it returns that survey's pages and questions from the flow in the profile's metadata cache, typed as the device's mapper does (SurveysQuestionViewModel). Returns JSON { surveys, notes } or { form } or { error }.",
    {
      accountId: z
        .string()
        .regex(/^[a-zA-Z0-9]{15,18}$/)
        .optional(),
      viewerUserId: z
        .string()
        .regex(/^[a-zA-Z0-9]{15,18}$/)
        .optional(),
      developerName: z
        .string()
        .regex(/^\w{1,80}$/)
        .optional(),
      version: z.number().int().nullable().optional(),
      cacheRecordId: z
        .string()
        .regex(/^[a-zA-Z0-9]{15,18}$/)
        .optional(),
    },
    async ({ accountId, viewerUserId, developerName, version, cacheRecordId }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        if (developerName) {
          if (!cacheRecordId)
            return jsonError("cacheRecordId is required for a survey's questions.");
          return json({
            form: await loadSurveyForm(
              connection.targetOrg,
              cacheRecordId,
              developerName,
              version ?? null
            ),
          });
        }
        if (!accountId) return jsonError("accountId is required.");
        return json(await loadSurveys(connection.targetOrg, accountId, viewerUserId));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_lwc_bundle",
    "LSC Studio (GUI data): one inline LWC (lscMobileInline_*) and the c/ components it uses, compiled with lightning-base-components and Studio's stand-ins for LDS and other platform modules into a script for the iPad preview's live frame, plus its offline check. Read-only. Returns JSON.",
    { name: z.string().regex(/^\w{1,80}$/) },
    async ({ name }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await compileInlineLwc(connection.targetOrg, name));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_lwc_request",
    "LSC Studio (GUI data): answers a request from a live-previewed inline LWC — UI API GETs and GraphQL queries only, as the connected user or, with mobileLogin, as the previewed rep; writes are refused. Returns JSON.",
    {
      method: z.enum(["GET", "POST"]),
      path: z.string().min(1).max(8000),
      body: z.unknown().optional(),
      mobileLogin: z
        .object({
          instanceUrl: z.string().url().max(255),
          accessToken: z.string().min(1).max(4096),
          username: z.string().min(1).max(255),
          orgId: z.string().max(18).optional(),
        })
        .optional()
        .describe(
          "The previewed rep's login, made by Studio through the LSC mobile app's connected app; answered as them instead of the sf CLI connection"
        ),
    },
    async ({ method, path, body, mobileLogin }) => {
      const connection = await validateOrgConnection();
      if (!mobileLogin && (!connection.valid || !connection.targetOrg)) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await lwcRequest(mobileLogin ?? connection.targetOrg!, { method, path, body }));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_access_options",
    "LSC Studio (GUI data): permission sets, permission set groups, and territories that can be given to a user (at most 2,000 of each; `truncated` gives totals — pass `search` to find others by name). Read-only. Returns JSON.",
    { search: z.string().max(80).optional() },
    async ({ search }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await accessOptions(connection.targetOrg, search));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  // --- custom scripts: runner ---
  server.tool(
    "studio_script_test_records",
    "LSC Studio (GUI data): recent records a custom script can be tested against (Visit Action Validation: ProviderVisit records with account, date, status and child counts; other types: records of `objectName`). Read-only. Returns JSON.",
    {
      type: z.enum(["Validation", "Checklist", "VisitActionValidation"]),
      objectName: z.string().max(255).nullable().optional(),
      search: z.string().max(100).optional(),
    },
    async ({ type, objectName, search }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(
          await listScriptTestRecords(
            { type, objectName, search },
            createOrgReader(connection.targetOrg)
          )
        );
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_script_test",
    "LSC Studio (GUI data): run a custom script in a sandbox against a real record, as the connected admin (a simulation, not the rep). Reads the org with read-only SOQL; setValue/save are recorded, never written. Returns JSON.",
    {
      code: z.string().max(200_000),
      type: z.enum(["Validation", "Checklist", "VisitActionValidation"]),
      recordId: z.string().max(18).optional(),
      objectName: z.string().max(255).nullable().optional(),
      operationEventType: z.string().max(50).nullable().optional(),
      platform: z.enum(["web", "ipad"]),
      env: z
        .object({
          actionName: z.string().max(255).optional(),
          fromStatus: z.string().max(255).optional(),
          toStatus: z.string().max(255).optional(),
          fieldName: z.string().max(255).optional(),
        })
        .optional(),
      userId: z.string().max(18).optional(),
    },
    async (request) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await runScriptTest(request, createOrgReader(connection.targetOrg)));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  registerPerfTools(server);
  registerSyncHealthTools(server);
  registerAppTools(server);
  if (process.env.LSC_STUDIO_FIXES === "1") {
    registerFixTools(server);
    registerOrgReadTool(server);
  }
}

/**
 * Only when the Electron app starts the server: it serves the app's guided
 * setup runner, not other MCP clients (they have the org tools).
 */
function registerOrgReadTool(server: McpServer) {
  server.tool(
    "studio_org_read",
    `LSC Studio (GUI only): one GET from the connected org's REST API at its API version, for a setup step no dedicated tool covers. \`path\` is relative to /services/data/v<version>/ (e.g. "headless/metadata?type=QuoteSettings&fullName=Quote", "setup/org/preferences/InventoryCountEnabled"), or a full /services/data/vNN.N/ path such as a query's nextRecordsUrl; \`params\` are added to the query string, encoded (use them for SOQL: path "query", params { q: "SELECT …" }). It reads only these paths: ${ORG_READ_PATHS.map((p) => p.join("/")).join(", ")}. Never changes the org. Returns JSON { ok: true, version, path, bytes, data } or { ok: false, version, path, error } with Salesforce's own error; answers over ${ORG_READ_MAX_BYTES / 1048576} MB or not JSON are refused.`,
    {
      path: z.string().min(1).max(16000),
      params: z.record(z.string().max(100), z.string().max(16000)).optional(),
    },
    async ({ path, params }) => {
      const parsed = parseReadPath(path, params);
      if (!parsed.ok) return jsonError(parsed.error);
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await orgRead(connection.targetOrg, parsed.path));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );
}

const appFileSchema = z.object({
  bundle: z.string().regex(/^\w{1,80}$/),
  path: z.string().max(200),
  source: z.string().max(MAX_FILE_BYTES),
});
const runAsLogin = z
  .object({
    instanceUrl: z.string().url().max(255),
    accessToken: z.string().min(1).max(4096),
    username: z.string().min(1).max(255),
    orgId: z.string().max(18).optional(),
    userId: z.string().max(18).optional(),
  })
  .optional()
  .describe(
    "A test user's login, made by Studio through the LSC mobile app's connected app; the read is answered as them (their sharing and field access), never as the sf CLI admin. The token is used for this call only and never returned"
  );

const appInputShape = {
  name: z.string().regex(/^\w{1,80}$/),
  target: z.enum(["home", "record", "action", "tab"]),
  objectApiName: z
    .string()
    .regex(/^\w{1,80}$/)
    .optional(),
  files: z.array(appFileSchema).max(MAX_FILES),
  tab: z
    .object({
      label: z.string().max(80).optional(),
      application: z
        .string()
        .regex(/^\w{1,80}$/)
        .optional(),
      profiles: z
        .array(z.string().regex(/^[^/\\]{1,120}$/))
        .max(50)
        .optional(),
    })
    .optional()
    .describe(
      "tab target only: label, the CustomApplication that gets the tab, and the profiles that see it"
    ),
};

/** The LSC App builder's tools (Studio → Build → LSC apps). Read-only; the deploy is in registerFixTools. */
function registerAppTools(server: McpServer) {
  server.tool(
    "studio_app_guide",
    "LSC Studio (GUI only): the LSC App builder's system prompt — the rules, offline data patterns, design guidance and workflow it follows. Read-only; no org needed. Returns JSON { guide }.",
    {},
    async () => json({ guide: APP_BUILDER_GUIDE })
  );

  server.tool(
    "studio_app_check",
    "LSC Studio (GUI only): check an LSC App's files — lint (meta file, targets, mobileHeight, naming), a real compile, the offline scan, and (when an org is connected) whether DB Schema syncs the objects it reads. Needs no org to compile. Read-only. Returns JSON { ok, issues, offline, script?, placeholders, mobileHeight?, objects? }.",
    {
      ...appInputShape,
      userId: z
        .string()
        .regex(/^005\w{12}(\w{3})?$/)
        .optional()
        .describe('Judge "synced" for this user\'s profile and permission sets'),
      profile: z
        .string()
        .regex(/^[^/\\]{1,120}$/)
        .optional()
        .describe('Judge "synced" for this profile (when no userId)'),
    },
    async ({ userId, profile, ...input }) => {
      try {
        const connection = await validateOrgConnection();
        return json(
          await checkApp(input, connection.valid ? connection.targetOrg : undefined, {
            userId,
            profile,
          })
        );
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_app_describe",
    `LSC Studio (GUI only): compact descriptions (real field API names, types, picklist values, whether DB Schema syncs it to the iPad, record count) of up to ${MAX_DESCRIBE_OBJECTS} objects, for the app builder. Read-only. Returns JSON { objects }.`,
    {
      objects: z
        .array(z.string().regex(/^\w{1,80}$/))
        .min(1)
        .max(MAX_DESCRIBE_OBJECTS),
      mobileLogin: runAsLogin,
    },
    async ({ objects, mobileLogin }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json({
          objects: await describeForApp(
            objects,
            connection.targetOrg,
            mobileLogin as RunAs | undefined
          ),
        });
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_app_sample",
    "LSC Studio (GUI only): up to 5 real records from a SELECT-only SOQL query (anything else is refused, LIMIT is forced to 5 or less), so the app builder sees real values. Read-only. Returns JSON { records, totalSize }.",
    { soql: z.string().min(1).max(2000), mobileLogin: runAsLogin },
    async ({ soql, mobileLogin }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(
          await sampleRecords(soql, connection.targetOrg, mobileLogin as RunAs | undefined)
        );
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_app_list",
    "LSC Studio (GUI only): the org's LSC apps (unmanaged lscMobileInline_* bundles) with target, objects and last change. Read-only. Returns JSON { apps }.",
    {},
    async () => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json({ apps: await listOrgApps(connection.targetOrg) });
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_app_source",
    "LSC Studio (GUI only): an LSC app's files from the org — the lscMobileInline_* bundle and the c/ components it uses. Read-only. Returns JSON { name, target, objectApiName?, files }.",
    { name: z.string().regex(/^\w{1,80}$/) },
    async ({ name }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await appSource(name, connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_app_starters",
    "LSC Studio (GUI only): starter LSC apps the builder can begin from — working apps from the afls-ideas GitHub account, copied at pinned commits — with label, description, target, objects read and follow-up prompts. Read-only; no org needed. Returns JSON { starters }.",
    {},
    async () => {
      try {
        return json({ starters: listStarters() });
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_app_starter_source",
    "LSC Studio (GUI only): one starter LSC app's files (the lscMobileInline_* bundle and the c/ components it uses) and where they came from. Read-only; no org needed. Returns JSON { name, target, objectApiName?, files, starter }.",
    { id: z.string().regex(/^[a-z0-9-]{1,60}$/) },
    async ({ id }) => {
      try {
        return json(starterSource(id));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_app_tab_options",
    "LSC Studio (GUI data): who can be given a nav tab app and which apps can hold it — profiles with active users (LSC permission set holders first; `name` is the metadata name `tab.profiles` takes) and the org's Lightning apps (`fullName` is what `tab.application` takes). Read-only. Returns JSON { profiles: { label, name, activeUsers, lscUsers }[], apps: { fullName, label }[] }.",
    {},
    async () => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await tabOptions(connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_app_deploy_plan",
    "LSC Studio (GUI data): what deploying an LSC App would write (components, e.g. LightningComponentBundle, QuickAction, FlexiPage, CustomTab, Profile), which of those already exist in the org and would be overwritten, whether the org is production (not a sandbox and not a trial), and warnings. Read-only. Returns JSON { components, existing, production, warnings }.",
    appInputShape,
    async (input) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await planDeploy(input, connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );
}

function registerPerfTools(server: McpServer) {
  server.tool(
    "studio_perf_users",
    "LSC Studio (GUI data): active users to test in a performance plan, filtered by name/username search and/or profile, most territories first, with each user's DeviceSyncSummary count over the last `days` days (default 30). Read-only. Returns JSON.",
    {
      search: z.string().max(100).optional(),
      profile: z.string().max(255).optional(),
      days: z.number().int().min(1).max(365).optional(),
    },
    async ({ search, profile, days }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await searchPerfUsers({ search, profile, days }, connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_perf_parse_plan",
    "LSC Studio (GUI data): validate an NFR profile YAML (the run_perf_assessment format) and return it as a JSON test plan. Doesn't touch the org. Returns JSON.",
    { yaml: z.string().max(200_000) },
    async ({ yaml }) => {
      try {
        return json(parseNfrProfile(yaml));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_perf_start",
    "LSC Studio (GUI data): start a performance assessment of a test plan (predicted sync volume + field telemetry per persona, evaluated against NFR thresholds) as a background job. Read-only against the org. Returns JSON status; poll with studio_perf_status.",
    {
      plan: nfrProfileSchema,
      mobileLogins: z
        .array(
          z.object({
            instanceUrl: z.string().url().max(255),
            accessToken: z.string().min(1).max(4096),
            username: z.string().min(1).max(255),
            orgId: z.string().max(18).optional(),
          })
        )
        .max(25)
        .optional()
        .describe(
          "Logins Studio made through the LSC mobile app's connected app. A persona user whose username matches one gets their exact table list from their own metadata download instead of the ObjectPermissions approximation; tokens are used for this job only and never returned."
        ),
    },
    async ({ plan, mobileLogins }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(startPerfRun(plan, connection.targetOrg, undefined, mobileLogins ?? []));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_perf_status",
    "LSC Studio (GUI data): progress of a performance run started by studio_perf_start, with the full result once done. Returns JSON.",
    { jobId: z.string().max(64) },
    async ({ jobId }) => {
      try {
        return json(perfRunStatus(jobId));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_connected_org",
    "LSC Studio (GUI data): the org alias or username the tools are connected to. Returns JSON { org }.",
    {},
    async () => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      return json({ org: connection.targetOrg });
    }
  );

  server.tool(
    "studio_fix_for_tool",
    "LSC Studio (chat write gate, read-only): the Studio changes a chat write tool call would make, built from the org as it is now, for the pending-changes tray. Returns JSON { changes: [{ fix, affects? }], note? } or { unsupported: reason } when Studio can't express the call exactly. Nothing is written.",
    {
      name: z.string().describe("The write tool's name, e.g. update_db_schema"),
      input: z.record(z.unknown()).describe("The arguments the model passed to it"),
    },
    async ({ name, input }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      const named = typeof input.targetOrg === "string" ? input.targetOrg.trim().toLowerCase() : "";
      if (named && named !== connection.targetOrg.toLowerCase()) {
        return json({
          unsupported: `The call names another org (${input.targetOrg}) than the session's.`,
        });
      }
      return json(await fixesForToolCall(name, input, connection.targetOrg));
    }
  );

  server.tool(
    "studio_api_version",
    "LSC Studio (GUI data): the Salesforce API version calls to the connected org use, the version pinned for it (null: the org's own), the org's own version and the versions it serves, newest first. Returns JSON { version, pinned, orgDefault, available }.",
    {},
    async () => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      return json(await apiVersionInfo(connection.targetOrg));
    }
  );

  server.tool(
    "studio_set_api_version",
    "LSC Studio (GUI): pin the Salesforce API version for the connected org, or (null) go back to the org's own version. Refuses a version the org doesn't serve. Returns the same JSON as studio_api_version.",
    { version: z.string().nullable().describe('e.g. "66.0", or null for the org\'s own version') },
    async ({ version }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await setApiVersion(connection.targetOrg, version));
      } catch (e) {
        return jsonError(e instanceof Error ? e.message : String(e));
      }
    }
  );

  server.tool(
    "studio_scope",
    'LSC Studio (GUI data): every profile with active users in the connected org, grouped as iPad users, web-only LSC users, admins and integration users, or not LSC, with why and user counts — the Overview\'s "Readiness for" picker lists the first two. Read-only. Returns JSON { profiles }.',
    {},
    async () => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        const org = connection.targetOrg;
        return json(await withSharedReads(() => lscScope(org)));
      } catch (e) {
        return jsonError(e instanceof Error ? e.message : String(e));
      }
    }
  );

  server.tool(
    "studio_perf_active",
    "LSC Studio (GUI data): the performance run in progress for the connected org, if any, so the GUI can reattach to it. Returns JSON { job } (null when nothing is running).",
    {},
    async () => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      return json({ job: activePerfRun(connection.targetOrg) });
    }
  );

  server.tool(
    "studio_perf_check",
    "LSC Studio (GUI data): pre-flight check of a test plan against the connected org — users that don't exist or are inactive, profile selections with no users, and territories none of a persona's users are in. Read-only. Returns JSON { org, issues, personas }.",
    { plan: nfrProfileSchema },
    async ({ plan }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await checkPerfPlan(plan, connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_perf_territories",
    "LSC Studio (GUI data): territories in the active model that a persona's users are in (listed users plus those a profile selection picks), with how many of them are in each. Read-only. Returns JSON { territories }.",
    {
      users: z.array(z.string().max(255)).max(50),
      select: z
        .object({
          profile: z.string().min(1).max(255),
          count: z.number().int().min(1).max(10).optional(),
        })
        .optional(),
    },
    async ({ users, select }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json({
          territories: await perfTerritories({ users, select }, connection.targetOrg),
        });
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_perf_report",
    "LSC Studio (GUI data): render a finished performance run (the result from studio_perf_status) as a shareable markdown report. Doesn't touch the org. Returns JSON { markdown }.",
    { result: z.object({}).passthrough(), days: z.number().int().positive().max(365).optional() },
    async ({ result, days }) => {
      if (!Array.isArray((result as { personas?: unknown }).personas)) {
        return jsonError("Not a performance run result (no personas).");
      }
      try {
        return json({
          markdown: renderAssessment(result as unknown as AssessmentResult, days ?? 30),
        });
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_perf_cancel",
    "LSC Studio (GUI data): stop a running performance run; queries already in flight finish, no new ones start. Returns JSON status.",
    { jobId: z.string().max(64) },
    async ({ jobId }) => {
      try {
        return json(cancelPerfRun(jobId));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_compare_start",
    "LSC Studio (GUI data): start comparing the connected org (A) with another sf CLI org (B) as a background job — org facts, LSC configuration (Admin Console, DB Schema, actions, trigger handlers) and, unless scope is config, metadata (lsc: the objects, layouts, pages, actions, tabs, apps, profiles, permission sets, triggers and flows LSC uses; broad: also custom objects, Apex, components, custom metadata, labels and more). Read-only against both orgs. Returns JSON status; poll with studio_compare_status.",
    {
      otherOrg: z
        .string()
        .min(1)
        .max(255)
        .regex(/^[\w.@+-]+$/, "An sf CLI alias or username")
        .describe("Alias or username of org B, logged in with the sf CLI"),
      scope: z.enum(["config", "lsc", "broad"]).default("lsc"),
    },
    async ({ otherOrg, scope }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(startCompare(connection.targetOrg, otherOrg, scope));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_compare_status",
    "LSC Studio (GUI data): progress of a compare started by studio_compare_start (steps per org), with the differences once done. Returns JSON.",
    { jobId: z.string().max(64) },
    async ({ jobId }) => {
      try {
        return json(compareStatus(jobId));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_compare_active",
    "LSC Studio (GUI data): the compare running for the connected org, if any, so the GUI can reattach to it. Returns JSON { job } (null when nothing is running).",
    {},
    async () => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      return json({ job: activeCompare(connection.targetOrg) });
    }
  );

  server.tool(
    "studio_compare_cancel",
    "LSC Studio (GUI data): stop a running compare; reads in flight finish, no new ones start. Returns JSON status.",
    { jobId: z.string().max(64) },
    async ({ jobId }) => {
      try {
        return json(cancelCompare(jobId));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_compare_fixes",
    "LSC Studio (GUI data, read-only): the Studio changes that make org B's Admin Console configuration match the connected org (A) for the given compare items (keys like config:record:<DeveloperName>, from a compare result's items). Reads both orgs now (B's current values become each change's `from`), writes nothing. Differing field values, the Active switch (trigger handlers too) and missing profile assignments become changes; a record only in A becomes a new inactive-then-activated record; what only B has is never deleted, and anything left out is listed in `skipped` with why (profiles B lacks, permission set assignments, fields B has no value for). Returns JSON { changes: [{ key, fix, affects? }], skipped: [{ key, name, why }], notes: [{ key, name, text }], target, generatedAt }; the app queues the changes into B's tray.",
    {
      otherOrg: z
        .string()
        .min(1)
        .max(255)
        .regex(/^[\w.@+-]+$/, "An sf CLI alias or username")
        .describe("Alias or username of org B, logged in with the sf CLI"),
      keys: z
        .array(z.string().min(1).max(300))
        .min(1)
        .max(200)
        .describe("Compare item keys to copy, e.g. config:record:DbSchema_Account"),
      aLabel: z
        .string()
        .max(120)
        .optional()
        .describe("Org A's name as the page shows it, for the reasons"),
      bLabel: z
        .string()
        .max(120)
        .optional()
        .describe("Org B's name as the page shows it, for the reasons"),
    },
    async ({ otherOrg, keys, aLabel, bLabel }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(
          await compareFixes(connection.targetOrg, otherOrg, keys, { a: aLabel, b: bLabel })
        );
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  const networkSchema = z
    .object({
      profile: z.enum(["none", "3g", "4g", "5g", "wifi", "custom"]),
      rttMs: z.number().min(0).max(5000).optional(),
      downMbps: z.number().min(0.05).max(10000).optional(),
      upMbps: z.number().min(0.05).max(10000).optional(),
    })
    .describe(
      "Network conditions added on top of this machine's connection: 3g, 4g (LTE), 5g, wifi (approximate presets), custom (needs rttMs, downMbps, upMbps) or none (default). Can only slow the real connection down."
    );

  const sobjects = z.array(z.string().min(1).max(80)).max(500).optional();

  server.tool(
    "studio_sim_start",
    "LSC Studio (GUI data): start a first-sync simulation (the network part of an iOS initial sync: user-info, metadata archive, every table's data) as a background job, running as the given sf CLI connection — admin or end user — or as a mobileLogin the Studio app made through the LSC mobile app's connected app (the token is used for this job only and never returned). Read-only against the org. Returns JSON status; poll with studio_sim_status.",
    {
      connection: z
        .string()
        .min(1)
        .max(255)
        .describe("sf CLI alias or username to run as; the label when mobileLogin is given"),
      mobileLogin: z
        .object({
          instanceUrl: z.string().url().max(255),
          accessToken: z.string().min(1).max(4096),
          username: z.string().min(1).max(255),
          orgId: z.string().max(18).optional(),
        })
        .optional()
        .describe(
          "A login Studio made through the LSC mobile app's connected app; used instead of the sf CLI connection"
        ),
      options: z
        .object({
          territory: z.string().max(255).optional(),
          forceFlow: z.enum(["enhanced", "legacy"]).optional(),
          include: sobjects,
          exclude: sobjects,
          maxSeconds: z.number().int().min(10).max(7200).optional(),
          maxRecordsPerTable: z.number().int().min(1).optional(),
          maxTotalRecords: z.number().int().min(1).optional(),
          network: networkSchema.optional(),
          deviceRamGB: z
            .number()
            .int()
            .min(1)
            .max(32)
            .optional()
            .describe(
              "RAM of the simulated iPad in GB (default 8); sizes metadata chunks and legacy dynamic batches"
            ),
          dynamicBatchSize: z
            .boolean()
            .optional()
            .describe("Legacy flow: the app's dynamicBatchRequestSize setting (default true)"),
          runs: z
            .number()
            .int()
            .min(1)
            .max(MAX_SIM_RUNS)
            .optional()
            .describe(
              "Runs back to back as the same login (default 1); the result reports median and min–max times"
            ),
          delta: z
            .object({ sinceHours: z.number().min(0.01).max(8760) })
            .optional()
            .describe(
              "After the initial sync, simulate a delta sync as if the device last synced this many hours ago (record-visibility rounds plus IdSubquery downloads of changed records; enhanced flow only)"
            ),
          content: z
            .object({
              attachments: z.boolean().optional(),
              clm: z.boolean().optional(),
              maxFiles: z.number().int().min(1).optional(),
              maxBytes: z.number().int().min(1).optional(),
            })
            .optional()
            .describe(
              "Opt-in file downloads after the sync (GET, bodies counted and discarded): background attachments one at a time, CLM presentations in Range chunks. Outside the sync window; not in the totals. maxFiles and maxBytes are per kind (defaults 200 and 2 GiB); with several runs this happens in the last run only"
            ),
        })
        .optional(),
    },
    async ({ connection, mobileLogin, options }) => {
      try {
        return json(startSimulation(mobileLogin ?? connection, options ?? {}));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_sim_status",
    "LSC Studio (GUI data): progress of a first-sync simulation started by studio_sim_start, with the result once finished (also when cancelled, covering what was downloaded). Returns JSON.",
    { jobId: z.string().max(64) },
    async ({ jobId }) => {
      try {
        return json(simulationStatus(jobId));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_sim_active",
    "LSC Studio (GUI data): the first-sync simulation in progress, if any, so the GUI can reattach to it. Returns JSON { job } (null when nothing is running).",
    {},
    async () => json({ job: activeSimulation() })
  );

  server.tool(
    "studio_sim_cancel",
    "LSC Studio (GUI data): stop a running first-sync simulation; requests in flight are aborted and no new tables start. Returns JSON status.",
    { jobId: z.string().max(64) },
    async ({ jobId }) => {
      try {
        return json(cancelSimulation(jobId));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_sim_report",
    "LSC Studio (GUI data): render a finished first-sync simulation (the result from studio_sim_status) as a shareable markdown report. Doesn't touch the org. Returns JSON { markdown }.",
    { result: z.object({}).passthrough() },
    async ({ result }) => {
      if (!Array.isArray((result as { tables?: unknown }).tables)) {
        return jsonError("Not a first-sync simulation result (no tables).");
      }
      try {
        const markdown = renderSimulation(result as unknown as SimulationResult);
        const runs = renderRunsSection(result as { runs?: SimRunsSummary });
        return json({
          markdown: runs
            ? markdown.replace("## Slowest tables", () => `${runs}## Slowest tables`)
            : markdown,
        });
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );
}

function registerSyncHealthTools(server: McpServer) {
  server.tool(
    "studio_sync_overview",
    "LSC Studio (GUI data): org-wide mobile sync health from DeviceSyncSummary over the last `days` days (default 30) — trend, failure rate, by app version and network — and the users most at risk. Read-only. Returns JSON.",
    syncOverviewInput,
    async (input) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await syncOverview(connection.targetOrg, input));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_sync_user",
    "LSC Studio (GUI data): one user's predicted mobile sync volume per table with the DB Schema record behind each and why heavy tables are heavy, plus their own recent syncs. Read-only. Returns JSON.",
    syncUserInput,
    async (input) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await syncUserDetail(connection.targetOrg, input));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_sync_user_progress",
    "LSC Studio (GUI data): how far a running studio_sync_user for this user has got (phase, tables counted of all, and per territory), or null when none ran lately. Read-only; makes no org calls. Returns JSON { progress }.",
    { userId: z.string().regex(/^[a-zA-Z0-9]{15,18}$/) },
    async ({ userId }) => json({ progress: syncUserProgress(userId) })
  );

  server.tool(
    "studio_sync_impact",
    "LSC Studio (GUI data): predicted mobile sync volume before and after pending DB Schema changes (Studio fixes), per affected profile. Read-only — nothing is written. Returns JSON.",
    syncImpactInput,
    async (input) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await syncImpact(connection.targetOrg, input));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_export_source",
    "LSC Studio (GUI data): save the org's current version of applied Studio changes (or named metadata items) as sfdx source files in a local folder (force-app/main/default, or the project's default package), plus manifest/studio-package.xml. Read-only against the org — it only retrieves. A file already in the folder that differs is replaced only when Git has it committed and unedited, its hash is in `known` (what Studio last wrote) or its path is in `replace`; otherwise it's left alone and listed in `conflicts`. Returns JSON { folder, packageDir, manifest, files, toRemove, orgOnly (changes with no source file, with why), missing, notes, conflicts, hashes (of the files written) }.",
    {
      folder: z.string().min(1).max(1024),
      known: z.record(z.string().max(1024), z.string().max(64)).optional(),
      replace: z.array(z.string().max(1024)).max(400).optional(),
      changes: z.array(fixSchema).max(200).optional(),
      items: z
        .array(
          z.object({
            type: z.enum(SOURCE_TYPES as [string, ...string[]]),
            fullName: z.string().min(1).max(255),
          })
        )
        .max(200)
        .optional(),
    },
    async ({ folder, changes, items, known, replace }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(
          await exportSource(
            {
              folder,
              changes: changes as StudioFix[] | undefined,
              items: items as Parameters<typeof exportSource>[0]["items"],
              known,
              replace,
            },
            connection.targetOrg
          )
        );
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_signoff_report",
    "LSC Studio (GUI data): render a plain-language go-live sign-off report from a performance assessment result and optional first-sync simulation results, with the detailed reports as an appendix. Doesn't touch the org. Returns JSON { markdown }.",
    signoffReportInput,
    async (input) => {
      try {
        return json({ markdown: renderSignoffReport(input) });
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );
}

/** Names a batch of previews or applies so studio_fix_progress can report on it; one entry per change. */
const progressSchema = z.object({
  id: z.string().min(1).max(80),
  index: z.number().int().min(0).max(999),
  total: z.number().int().min(1).max(1000),
});

function registerFixTools(server: McpServer) {
  server.tool(
    "studio_fix_progress",
    "LSC Studio (GUI only): the steps each change of a running studio_preview_fix / studio_apply_fix batch is on (waiting / running / done / failed, with times and counts), keyed by the `progress.id` those calls were given; null once it has expired. Read-only; makes no org calls. Returns JSON { progress }.",
    { id: z.string().min(1).max(80) },
    async ({ id }) => json({ progress: fixProgress(id) })
  );

  server.tool(
    "studio_preview_fix",
    "LSC Studio (GUI only): preview a Studio fix against the live org — the exact changes, warnings, and whether it can be applied. Read-only. With `progress` ({ id, index, total }), the steps it takes can be read with studio_fix_progress while it runs. Returns JSON.",
    { fix: fixSchema, progress: progressSchema.optional() },
    async ({ fix, progress }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      const tracker = progress ? startFixChange(progress, fix as StudioFix, "preview") : undefined;
      try {
        return json(await previewFix(fix as StudioFix, connection.targetOrg, tracker));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      } finally {
        tracker?.finish();
      }
    }
  );

  server.tool(
    "studio_apply_fix",
    "LSC Studio (GUI only): apply a previewed Studio fix. WRITES to the org. Only called from the Studio UI after the user confirms. Refuses if the target org isn't `expectedOrg`. Returns JSON with an undo fix.",
    {
      fix: fixSchema,
      expectedOrg: z
        .string()
        .describe("The org the user confirmed — the fix is refused if the target org differs"),
      progress: progressSchema.optional(),
    },
    async ({ fix, expectedOrg, progress }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      if (connection.targetOrg !== expectedOrg) {
        return jsonError(
          `Target org is ${connection.targetOrg}, not ${expectedOrg}. Nothing was changed.`
        );
      }
      const tracker = progress ? startFixChange(progress, fix as StudioFix, "apply") : undefined;
      try {
        return json(await applyFix(fix as StudioFix, connection.targetOrg, tracker));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      } finally {
        tracker?.finish();
      }
    }
  );

  server.tool(
    "studio_app_deploy",
    "LSC Studio (GUI only): deploy an LSC App — its bundles; for a record page or quick action app the LightningWebComponent quick action; for a nav tab app the App page, custom tab, and (when given) the app membership and profile tab visibility. WRITES to the org. Only called from the Studio UI after the user confirms. Refuses if the app has lint errors or the target org isn't `expectedOrg`. Returns JSON { ok, deployed, error?, warnings, production }.",
    {
      ...appInputShape,
      expectedOrg: z
        .string()
        .describe("The org the user confirmed — the deploy is refused if the target org differs"),
    },
    async ({ expectedOrg, ...input }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      if (connection.targetOrg !== expectedOrg) {
        return jsonError(
          `Target org is ${connection.targetOrg}, not ${expectedOrg}. Nothing was deployed.`
        );
      }
      try {
        return json(await deployApp(input, connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_publish_mobile",
    'LSC Studio (GUI only): start regenerating the LSC Mobile metadata cache for the given profiles ("Publish to iPad"). WRITES to the org. Refuses if the target org isn\'t `expectedOrg`. Returns JSON status; poll with studio_publish_status.',
    {
      profiles: z.array(z.string()).min(1),
      expectedOrg: z.string(),
    },
    async ({ profiles, expectedOrg }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      if (connection.targetOrg !== expectedOrg) {
        return jsonError(
          `Target org is ${connection.targetOrg}, not ${expectedOrg}. Nothing was published.`
        );
      }
      try {
        return json(await startPublish(profiles, connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "studio_publish_status",
    'LSC Studio (GUI only): check a "Publish to iPad" metadata cache generation. Read-only. Returns JSON.',
    { parentId: id },
    async ({ parentId }) => {
      const connection = await validateOrgConnection();
      if (!connection.valid || !connection.targetOrg) {
        return jsonError(connection.error || "No Salesforce org connected.");
      }
      try {
        return json(await publishStatus(parentId, connection.targetOrg));
      } catch (err) {
        return jsonError(err instanceof Error ? err.message : String(err));
      }
    }
  );
}
