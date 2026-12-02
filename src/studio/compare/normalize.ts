/**
 * Retrieved metadata files → comparable items (pure). Object files are split
 * into their fields, validation rules, record types and so on; profiles and
 * permission sets become one value per permission entry; files whose children
 * are a set are sorted so the order an org happens to write them in never shows
 * as a difference.
 */

import { featureForObject } from "../drift-diff.js";
import { childText, parseXml, serializeNode, type XmlNode } from "../metadata/xml.js";
import type { FileProperties } from "../../salesforce/direct-metadata.js";
import type { Comparable } from "./diff.js";
import {
  LABEL_CHILD,
  OBJECT_CHILDREN,
  memberOfPath,
  profileDisplayName,
  type CompareMode,
  type MetadataTypeDef,
} from "./metadata-types.js";

export const itemKey = (type: string, fullName: string) => `md:${type}:${fullName.toLowerCase()}`;
export const sectionId = (type: string) => `md:${type}`;

const CUSTOM_SUFFIXES = new Set([
  "c",
  "mdt",
  "e",
  "x",
  "b",
  "r",
  "s",
  "kav",
  "ka",
  "share",
  "history",
  "feed",
]);
/** `ns__Name` or `ns__Name__c`: from an installed package. */
export function isNamespaced(name: string): boolean {
  const parts = (name.split(".").pop() ?? name).split("__");
  if (parts.length >= 3) return true;
  return parts.length === 2 && !CUSTOM_SUFFIXES.has(parts[1].toLowerCase());
}

const ENTRY_ID_TAGS = [
  "field",
  "object",
  "apexClass",
  "apexPage",
  "application",
  "tab",
  "layout",
  "recordType",
  "flow",
  "customPermission",
  "customMetadataType",
  "customSettings",
  "externalDataSource",
  "permissionSets",
  "mutingPermissionSets",
  "name",
];

function canonical(node: XmlNode, mode: CompareMode): string {
  if (mode === "ordered" || !node.children.length) return serializeNode(node);
  const children = node.children
    .map((c) => ({ c, text: serializeNode(c) }))
    .sort((a, b) => a.c.tag.localeCompare(b.c.tag) || a.text.localeCompare(b.text))
    .map((x) => x.c);
  return serializeNode({ ...node, children });
}

/** Each permission entry of a profile or permission set as `tag identity` → its settings. */
export function permissionEntries(root: XmlNode): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of root.children) {
    if (!c.children.length) {
      out[c.tag] = childTextOf(c);
      continue;
    }
    const ids = ENTRY_ID_TAGS.map((t) => childText(c, t)).filter((v): v is string => !!v);
    // A layout assignment is one per layout and record type.
    const id = c.tag === "layoutAssignments" ? ids.join(" · ") : (ids[0] ?? "");
    const settings = c.children
      .filter(
        (x) =>
          !(x.text !== undefined && ids.includes(childTextOf(x)) && ENTRY_ID_TAGS.includes(x.tag))
      )
      .map((x) => `${x.tag}: ${x.children.length ? serializeNode(x).trim() : childTextOf(x)}`)
      .sort()
      .join(", ");
    let key = `${c.tag} ${id}`.trim();
    while (key in out) key += " ·";
    out[key] = settings || "(set)";
  }
  return out;
}

function childTextOf(node: XmlNode): string {
  return childText({ tag: "", children: [node] }, node.tag) ?? "";
}

function stampOf(p?: FileProperties) {
  if (!p) return {};
  return {
    ...(p.lastModifiedDate && !p.lastModifiedDate.startsWith("1970")
      ? { modifiedAt: p.lastModifiedDate }
      : {}),
    ...(p.lastModifiedByName ? { modifiedBy: p.lastModifiedByName } : {}),
    ...(p.manageableState && p.manageableState !== "unmanaged" ? { managed: true } : {}),
  };
}

/** The object an item belongs to, for its Studio feature. */
function objectOf(
  def: MetadataTypeDef,
  fullName: string,
  root?: XmlNode,
  code?: string
): string | null {
  switch (def.type) {
    case "CustomObject":
      return fullName;
    case "Layout":
      return fullName.split("-")[0];
    case "QuickAction":
      return fullName.includes(".") ? fullName.split(".")[0] : null;
    case "FlexiPage":
      return root ? (childText(root, "sobjectType") ?? null) : null;
    case "Flow": {
      const start = root?.children.find((c) => c.tag === "start");
      return start ? (childText(start, "object") ?? null) : null;
    }
    case "ApexTrigger":
      return code?.match(/\btrigger\s+\w+\s+on\s+(\w+)/i)?.[1] ?? null;
    default:
      return null;
  }
}

export interface NormalizeInput {
  files: Map<string, Buffer>;
  /** listMetadata rows by `Type:fullName` (lowercased), for who changed what last. */
  listing: Map<string, FileProperties>;
}

export const listingKey = (type: string, fullName: string) => `${type}:${fullName}`.toLowerCase();

/** Every compared item in a retrieve. Files that don't parse become unread items, never "same". */
export function normalizeFiles({ files, listing }: NormalizeInput): Comparable[] {
  const out: Comparable[] = [];
  const bundles = new Map<string, { def: MetadataTypeDef; parts: string[] }>();

  for (const [path, buf] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    const m = memberOfPath(path);
    if (!m) continue;
    const { def, fullName } = m;
    const text = buf.toString("utf8");
    if (!def.suffix) {
      const key = `${def.type}:${fullName}`;
      const b = bundles.get(key) ?? { def, parts: [] };
      b.parts.push(`// ${path.split("/").slice(2).join("/")}\n${text.replace(/\r\n/g, "\n")}`);
      bundles.set(key, b);
      continue;
    }
    const props = listing.get(listingKey(def.type, fullName));
    const base = {
      group: "metadata" as const,
      section: sectionId(def.type),
      type: def.type,
      ...(def.ipad ? { ipad: true } : {}),
      ...stampOf(props),
    };

    // Code files: compared as they read.
    if (def.type === "ApexClass" || def.type === "ApexTrigger" || def.type === "ApexPage") {
      const object = objectOf(def, fullName, undefined, text);
      out.push({
        ...base,
        key: itemKey(def.type, fullName),
        name: fullName,
        featureId: featureForObject(object),
        object,
        text: text.replace(/\r\n/g, "\n"),
      });
      continue;
    }

    let root: XmlNode;
    try {
      root = parseXml(text);
    } catch (err) {
      out.push({
        ...base,
        key: itemKey(def.type, fullName),
        name: fullName,
        featureId: null,
        unread: `The file didn't parse: ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }

    if (def.type === "CustomObject") {
      out.push(...splitObject(fullName, root, base, listing));
      continue;
    }
    if (def.type === "CustomLabels") {
      for (const label of root.children.filter((c) => c.tag === LABEL_CHILD.tag)) {
        const name = childText(label, "fullName") ?? "";
        out.push({
          ...base,
          ...stampOf(listing.get(listingKey(LABEL_CHILD.type, name))),
          section: sectionId(LABEL_CHILD.type),
          type: LABEL_CHILD.type,
          key: itemKey(LABEL_CHILD.type, name),
          name,
          featureId: null,
          text: canonical(label, "sorted"),
        });
      }
      continue;
    }

    const object = objectOf(def, fullName, root);
    const label = childText(root, "label") ?? childText(root, "masterLabel");
    const name = def.type === "Profile" ? profileDisplayName(fullName) : fullName;
    out.push({
      ...base,
      key: itemKey(def.type, fullName),
      name,
      ...(label && label !== name ? { label } : {}),
      featureId: featureForObject(object),
      object,
      ...(def.mode === "entries"
        ? { values: permissionEntries(root) }
        : { text: canonical(root, def.mode) }),
      ...(def.type === "Flow" ? flowActive(root) : {}),
    });
  }

  for (const [key, b] of bundles) {
    const fullName = key.slice(key.indexOf(":") + 1);
    out.push({
      group: "metadata",
      section: sectionId(b.def.type),
      type: b.def.type,
      ...stampOf(listing.get(listingKey(b.def.type, fullName))),
      key: itemKey(b.def.type, fullName),
      name: fullName,
      featureId: null,
      text: b.parts.join("\n"),
    });
  }
  return out;
}

function flowActive(root: XmlNode): { active?: boolean } {
  const status = childText(root, "status");
  return status ? { active: status === "Active" } : {};
}

function splitObject(
  object: string,
  root: XmlNode,
  base: Omit<Comparable, "key" | "name" | "featureId">,
  listing: Map<string, FileProperties>
): Comparable[] {
  const featureId = featureForObject(object);
  const out: Comparable[] = [];
  const rest: XmlNode[] = [];
  for (const c of root.children) {
    const child = OBJECT_CHILDREN.find((x) => x.tag === c.tag);
    if (!child) {
      rest.push(c);
      continue;
    }
    const childName = childText(c, "fullName") ?? "";
    const fullName = `${object}.${childName}`;
    const props = listing.get(listingKey(child.type, fullName));
    out.push({
      group: "metadata",
      section: sectionId(child.type),
      type: child.type,
      ...(child.ipad ? { ipad: true } : {}),
      ...stampOf(props),
      ...(isNamespaced(childName) ? { managed: true } : {}),
      key: itemKey(child.type, fullName),
      name: fullName,
      featureId,
      object,
      text: canonical(c, child.mode),
      ...(c.tag === "validationRules" || c.tag === "recordTypes"
        ? { active: childText(c, "active") === "true" }
        : {}),
    });
  }
  out.unshift({
    ...base,
    ...(isNamespaced(object) ? { managed: true } : {}),
    key: itemKey("CustomObject", object),
    name: object,
    featureId,
    object,
    text: canonical({ ...root, children: rest }, "sorted"),
  });
  return out;
}
