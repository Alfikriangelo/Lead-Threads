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
import { getThreadsConfig } from "@/lib/env";
import { getStore } from "@/lib/store";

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

/** Safe source status for the signed-in user. Never includes secrets or evidence. */
export async function listDataSourcesForUser(
  userId: string,
): Promise<ConnectorStatus[]> {
  const store = await getStore();
  const connection = await store.getConnection(userId, "threads");
  const statuses: ConnectorStatus[] = [];
  for (const source of DATA_SOURCES) {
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
