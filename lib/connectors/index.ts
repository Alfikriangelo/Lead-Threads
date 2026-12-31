import "server-only";
import type { DataSource, SearchSource } from "@/lib/domain";
import { CkelepelThreadsConnector } from "./ckelepel";
import { DemoConnector } from "./demo";
import { ManualImportConnector } from "./manual";
import { ThreadsConnector } from "./threads";
import { ThreadsCommunityConnector } from "./threads-community";
import { ThreadsHomeFeedConnector } from "./threads-home-feed";
import type { AuthorizedDataConnector } from "./types";

export type { SearchSource };

const SEARCH_CONNECTORS: Record<SearchSource, () => AuthorizedDataConnector> = {
  demo: () => new DemoConnector(),
  threads: () => new ThreadsConnector(),
  ckelepel_threads: () => new CkelepelThreadsConnector(),
  threads_home_feed: () => new ThreadsHomeFeedConnector(),
};

export function getConnector(source: SearchSource): AuthorizedDataConnector {
  return SEARCH_CONNECTORS[source]();
}

export function getSourceConnector(source: DataSource): AuthorizedDataConnector {
  if (source === "manual") return new ManualImportConnector();
  return getConnector(source);
}

export function isSearchSource(source: DataSource): source is SearchSource {
  return source !== "manual";
}

export {
  CkelepelThreadsConnector,
  DemoConnector,
  ManualImportConnector,
  ThreadsCommunityConnector,
  ThreadsConnector,
  ThreadsHomeFeedConnector,
};
export {
  AuthorizedDataConnector,
  ConnectorError,
  type ConnectorCapabilities,
  type ConnectorDiagnostic,
  type ConnectorErrorCode,
  type ConnectorPost,
  type ConnectorSearchInput,
  type ConnectorSearchResult,
  type ConnectorStatus,
  type ConnectorStatusState,
} from "./types";
