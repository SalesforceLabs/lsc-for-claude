import type { McpClient } from "./client.js";
import type { PoolOrg } from "./pool.js";

/**
 * Point a newly started server at its org, then pin the org's API version.
 *
 * A server whose `set_target_org` failed would fall back to the sf CLI's default org (or
 * the only login), so tools could read or write another org than the one the user chose.
 * This throws instead: the client stops the server, the call that started it fails with
 * the reason, and the next call starts a new one. Only the API version pin may fail
 * quietly; the org's own version is then used.
 */
export async function targetServer(
  client: Pick<McpClient, "callTool">,
  org: PoolOrg,
  pinnedApiVersion?: string | null
): Promise<void> {
  if (!org.target) return;
  const fail = (why: string) => new Error(`Couldn't connect to ${org.target}: ${why}`);
  let result;
  try {
    result = await client.callTool("set_target_org", { org: org.target });
  } catch (error) {
    throw fail(error instanceof Error ? error.message : String(error));
  }
  if (result.isError) {
    // The first paragraph is the reason; what follows (the other logins) belongs in chat, not an error line.
    const text = result.content.map((c) => c.text ?? "").join("\n");
    throw fail(text.split("\n\n")[0].trim() || "the server didn't say why");
  }
  if (pinnedApiVersion)
    await client.callTool("studio_set_api_version", { version: pinnedApiVersion }).catch(() => {});
}
