import {
  AuthorizedDataConnector,
  ConnectorError,
  emptyConnectorStatus,
  type ConnectorCapabilities,
  type ConnectorSearchInput,
  type ConnectorSearchResult,
  type ConnectorStatus,
} from "./types";

/**
 * Manual import is a connector only in the sense that it feeds user-provided
 * posts into the same analysis pipeline. It has no search API.
 */
export class ManualImportConnector extends AuthorizedDataConnector {
  readonly source = "manual" as const;
  readonly capabilities: ConnectorCapabilities = {
    multiKeyword: false,
    dateFilters: false,
    pagination: false,
    requiresAccount: false,
    isLive: false,
    testData: false,
  };

  isConfigured(): boolean {
    return true;
  }

  getStatus(): ConnectorStatus {
    return emptyConnectorStatus(this.source, {
      label: "Manual import",
      kind: "manual_import",
      state: "available",
      available: true,
      message:
        "Paste a public post and your own optional details to analyze it and save it as a lead.",
    });
  }

  async search(_input: ConnectorSearchInput): Promise<ConnectorSearchResult> {
    void _input;
    throw new ConnectorError(
      "unsupported",
      "Manual import does not support keyword search. Use the import form instead.",
    );
  }
}
