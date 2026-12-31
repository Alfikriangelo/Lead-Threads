import "server-only";
import { ApiError } from "@/lib/api";
import { getSourceConnector, getConnector } from "@/lib/connectors";
import type { ConnectorStatus } from "@/lib/connectors/types";
import { revokeThreadsPermissions } from "@/lib/connectors/threads-oauth";
import { decryptSecret } from "@/lib/crypto";
import {
  DATA_SOURCES,
  normalizeDataSource,
  type DataSource,
} from "@/lib/domain";
import { getThreadsConfig, isEngineMode } from "@/lib/env";
import { isThreadsHomeFeedOwner } from "@/lib/owner";
import { getStore } from "@/lib/store";
import { engineData } from "@/lib/engine-api";
import {
  getThreadsHomeFeedCookieStatusForUser,
  requireHomeFeedOwner,
} from "./threads-home-feed";

function threadConnectionStatus(
  base: ConnectorStatus,
  connection: Awaited<ReturnType<Awaited<ReturnType<typeof getStore>>["getConnection"]>>,
): ConnectorStatus {
  if (!base.available) return base;
  if (!connection || connection.connectionStatus === "disconnected") {
    return {
      ...base,
      state: "not_connected",
      available: false,
      message:
        "Connect your Threads account in Settings to search public posts your granted permissions allow.",
    };
  }
  const expired =
    connection.connectionStatus === "expired" ||
    (connection.tokenExpiresAt
      ? Date.parse(connection.tokenExpiresAt) <= Date.now()
      : false);
  if (expired) {
    return {
      ...base,
      state: "expired",
      available: false,
      message:
        "Your Threads connection has expired. Reconnect Threads in Settings.",
    };
  }
  return {
    ...base,
    state: "connected",
    available: true,
    message: `Connected as @${connection.username}. You can search public posts your granted permissions allow.`,
  };
}

/**
 * Live Threads search is one combined source. For the workspace owner a saved
 * Threads session cookie adds home-feed posts to the same search; everyone
 * else gets public Threads search only and has no home-feed path.
 */
async function combinedLiveThreadsStatus(
  store: Awaited<ReturnType<typeof getStore>>,
  userId: string,
  isOwner: boolean,
): Promise<ConnectorStatus> {
  const base = getConnector("ckelepel_threads").getStatus();
  if (!isOwner) return base;
  let status: { hasCookie: boolean };
  try {
    status = await getThreadsHomeFeedCookieStatusForUser(userId, store);
  } catch {
    status = { hasCookie: false };
  }
  if (!status.hasCookie) {
    if (!base.available) {
      return {
        ...base,
        message:
          "Live public Threads search is unavailable right now. Save your Threads session cookie below to include home-feed and Threads Communities posts in searches.",
      };
    }
    return {
      ...base,
      message:
        "Public Threads search is enabled. Save your Threads session cookie below to add home-feed and Threads Communities posts to the same searches and scheduled automation.",
    };
  }
  if (!base.available) {
    return {
      ...base,
      state: "available",
      available: true,
      message:
        "Public Threads search is currently unavailable, but your saved Threads home feed and selected Threads Communities are included in searches. Result badges show Normal search, Home feed, or a Threads Community.",
    };
  }
  return {
    ...base,
    state: "connected",
    available: true,
    message:
      "Public Threads search, your saved Threads home feed, and selected Threads Communities are combined. Result badges show whether each post came from Normal search, Home feed, or a Threads Community.",
  };
}

/** Safe source status for the signed-in user. Never includes secrets or evidence. */
export async function listDataSourcesForUser(
  userId: string,
): Promise<ConnectorStatus[]> {
  if (isEngineMode()) {
    const data = await engineData<{ items?: ConnectorStatus[] }>(
      "/api/data-sources",
    );
    return (data.items ?? []).filter(
      (item) =>
        item.source !== "demo" && item.source !== "threads_home_feed",
    );
  }
  const store = await getStore();
  const [connection, user] = await Promise.all([
    store.getConnection(userId, "threads"),
    store.getUser(userId),
  ]);
  const isOwner = isThreadsHomeFeedOwner(user);
  const statuses: ConnectorStatus[] = [];
  for (const source of DATA_SOURCES) {
    // Home feed is no longer a separate selectable data source; it is merged
    // into the combined live Threads source for the owner.
    if (source === "threads_home_feed") continue;
    if (source === "ckelepel_threads") {
      statuses.push(await combinedLiveThreadsStatus(store, userId, isOwner));
      continue;
    }
    if (source === "threads") {
      statuses.push(
        threadConnectionStatus(getConnector("threads").getStatus(), connection),
      );
      continue;
    }
    statuses.push(getSourceConnector(source).getStatus());
  }
  return statuses;
}

export async function getDataSourceForUser(
  userId: string,
  source: DataSource,
): Promise<ConnectorStatus> {
  if (isEngineMode()) {
    if (source === "threads_home_feed") {
      const data = await engineData<{ user?: { email?: string | null } | null }>(
        "/api/auth/me",
      );
      if (!isThreadsHomeFeedOwner(data.user)) {
        throw new ApiError(
          "SOURCE_NOT_AUTHORIZED",
          "Threads home feed is only available to the workspace owner.",
          403,
        );
      }
      const statuses = await listDataSourcesForUser(userId);
      return (
        statuses.find((item) => item.source === "ckelepel_threads") ??
        getSourceConnector(source).getStatus()
      );
    }
    const statuses = await listDataSourcesForUser(userId);
    return (
      statuses.find((item) => item.source === source) ??
      getSourceConnector(source).getStatus()
    );
  }
  if (source === "threads_home_feed") {
    const store = await getStore();
    const user = await store.getUser(userId);
    try {
      requireHomeFeedOwner(user);
    } catch {
      throw new ApiError(
        "SOURCE_NOT_AUTHORIZED",
        "Threads home feed is only available to the workspace owner.",
        403,
      );
    }
    return combinedLiveThreadsStatus(store, userId, true);
  }
  const statuses = await listDataSourcesForUser(userId);
  return statuses.find((item) => item.source === source) ?? getSourceConnector(source).getStatus();
}

export async function disconnectDataSourceForUser(
  userId: string,
  rawSource: string,
): Promise<{ source: DataSource; disconnected: boolean; revoked: boolean }> {
  const source = normalizeDataSource(rawSource);
  if (!source) {
    throw new ApiError("INVALID_SOURCE", "Choose a valid data source.", 400);
  }
  if (source !== "threads") {
    throw new ApiError(
      "UNSUPPORTED_SOURCE",
      "This source does not have an account connection to disconnect.",
      422,
    );
  }

  if (isEngineMode()) {
    const data = await engineData<{
      source?: DataSource;
      disconnected?: boolean;
      revoked?: boolean;
    }>(`/api/data-sources/${encodeURIComponent(source)}/disconnect`, {
      method: "POST",
    });
    return {
      source: data.source ?? source,
      disconnected: Boolean(data.disconnected),
      revoked: Boolean(data.revoked),
    };
  }

  const store = await getStore();
  const connection = await store.getConnection(userId, "threads");
  let revoked = false;
  if (connection) {
    const { encryptionKey } = getThreadsConfig();
    if (encryptionKey) {
      try {
        const token = decryptSecret(
          connection.accessTokenEncrypted,
          encryptionKey,
        );
        revoked = await revokeThreadsPermissions(token);
      } catch {
        // Token could not be decrypted; still delete the local record.
      }
    }
    await store.deleteConnection(userId, "threads");
  }
  return { source, disconnected: Boolean(connection), revoked };
}
