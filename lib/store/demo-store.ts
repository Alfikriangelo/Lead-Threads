import "server-only";
import { randomUUID } from "node:crypto";
import type {
  AnalysisFeedback,
  ConnectedAccount,
  ConnectionStatus,
  LeadAnalysisRecord,
  LeadDetail,
  LeadListItem,
  LeadRecord,
  PostRecord,
  ReplySuggestionRecord,
  SearchHistoryRecord,
  User,
} from "@/lib/domain";
import { toPublicUser, withDemoDb } from "./demo-db";
import type {
  CreateReplyInput,
  CreateSearchHistoryInput,
  DataStore,
  SaveConnectionInput,
  UpsertAnalysisInput,
  UpsertPostInput,
} from "./types";

function now(): string {
  return new Date().toISOString();
}

function newestFirst<T extends { createdAt: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export class DemoStore implements DataStore {
  async getUser(userId: string): Promise<User | null> {
    return withDemoDb((db) => {
      const user = db.users.find((item) => item.id === userId);
      return user ? toPublicUser(user) : null;
    });
  }

  async updateUserFullName(
    userId: string,
    fullName: string,
  ): Promise<User | null> {
    return withDemoDb((db) => {
      const user = db.users.find((item) => item.id === userId);
      if (!user) return null;
      user.fullName = fullName;
      user.updatedAt = now();
      return toPublicUser(user);
    });
  }

  async getConnection(
    userId: string,
    provider: "threads",
  ): Promise<ConnectedAccount | null> {
    return withDemoDb((db) => {
      return (
        db.connectedAccounts.find(
          (item) => item.userId === userId && item.provider === provider,
        ) ?? null
      );
    });
  }

  async saveConnection(input: SaveConnectionInput): Promise<ConnectedAccount> {
    return withDemoDb((db) => {
      const timestamp = now();
      const existing = db.connectedAccounts.find(
        (item) =>
          item.userId === input.userId && item.provider === input.provider,
      );
      if (existing) {
        existing.providerUserId = input.providerUserId;
        existing.username = input.username;
        existing.accessTokenEncrypted = input.accessTokenEncrypted;
        existing.tokenExpiresAt = input.tokenExpiresAt;
        existing.connectionStatus = "connected";
        existing.updatedAt = timestamp;
        return { ...existing };
      }
      const created: ConnectedAccount = {
        id: randomUUID(),
        userId: input.userId,
        provider: input.provider,
        providerUserId: input.providerUserId,
        username: input.username,
        accessTokenEncrypted: input.accessTokenEncrypted,
        tokenExpiresAt: input.tokenExpiresAt,
        connectionStatus: "connected",
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      db.connectedAccounts.push(created);
      return { ...created };
    });
  }

  async setConnectionStatus(
    userId: string,
    provider: "threads",
    status: ConnectionStatus,
  ): Promise<void> {
    await withDemoDb((db) => {
      const connection = db.connectedAccounts.find(
        (item) => item.userId === userId && item.provider === provider,
      );
      if (connection) {
        connection.connectionStatus = status;
        connection.updatedAt = now();
      }
    });
  }

  async deleteConnection(userId: string, provider: "threads"): Promise<void> {
    await withDemoDb((db) => {
      db.connectedAccounts = db.connectedAccounts.filter(
        (item) => !(item.userId === userId && item.provider === provider),
      );
    });
  }

  async createSearchHistory(
    input: CreateSearchHistoryInput,
  ): Promise<SearchHistoryRecord> {
    return withDemoDb((db) => {
      const timestamp = now();
      const record: SearchHistoryRecord = {
        id: randomUUID(),
        userId: input.userId,
        dataSource: input.dataSource,
        keyword: input.keyword,
        parameters: input.parameters,
        status: input.status,
        resultCount: input.resultCount,
        errorMessage: input.errorMessage,
        errorCode: input.errorCode ?? null,
        completedAt: input.completedAt ?? timestamp,
        createdAt: timestamp,
      };
      db.searchHistory.push(record);
      return { ...record };
    });
  }

  async listSearchHistory(
    userId: string,
    limit = 20,
    offset = 0,
  ): Promise<SearchHistoryRecord[]> {
    return withDemoDb((db) => {
      const items = newestFirst(
        db.searchHistory.filter((item) => item.userId === userId),
      );
      return items.slice(Math.max(0, offset), Math.max(0, offset) + limit);
    });
  }

  async countSearchHistory(userId: string): Promise<number> {
    return withDemoDb(
      (db) => db.searchHistory.filter((item) => item.userId === userId).length,
    );
  }

  async getSearchHistory(
    userId: string,
    historyId: string,
  ): Promise<SearchHistoryRecord | null> {
    return withDemoDb((db) => {
      const record = db.searchHistory.find(
        (item) => item.id === historyId && item.userId === userId,
      );
      return record ? { ...record } : null;
    });
  }

  async deleteSearchHistory(
    userId: string,
    historyId: string,
  ): Promise<boolean> {
    return withDemoDb((db) => {
      const exists = db.searchHistory.some(
        (item) => item.id === historyId && item.userId === userId,
      );
      if (!exists) return false;
      db.searchHistory = db.searchHistory.filter(
        (item) => !(item.id === historyId && item.userId === userId),
      );
      return true;
    });
  }

  async upsertPost(input: UpsertPostInput): Promise<PostRecord> {
    return withDemoDb((db) => {
      const existing = db.posts.find(
        (item) =>
          item.userId === input.userId &&
          item.source === input.source &&
          item.externalPostId === input.externalPostId,
      );
      if (existing) {
        existing.authorIdentifier = input.authorIdentifier;
        existing.content = input.content;
        existing.permalink = input.permalink;
        existing.publishedAt = input.publishedAt;
        existing.retrievedAt = input.retrievedAt;
        return { ...existing };
      }
      const created: PostRecord = {
        id: randomUUID(),
        ...input,
        createdAt: now(),
      };
      db.posts.push(created);
      return { ...created };
    });
  }

  async getPost(userId: string, postId: string): Promise<PostRecord | null> {
    return withDemoDb((db) => {
      const post = db.posts.find(
        (item) => item.id === postId && item.userId === userId,
      );
      return post ? { ...post } : null;
    });
  }

  async upsertAnalysis(
    input: UpsertAnalysisInput,
  ): Promise<LeadAnalysisRecord> {
    return withDemoDb((db) => {
      const existing = db.analyses.find(
        (item) => item.postId === input.postId && item.userId === input.userId,
      );
      if (existing) {
        existing.isRelevant = input.isRelevant;
        existing.classification = input.classification;
        existing.intent = input.intent;
        existing.businessContext = input.businessContext;
        existing.requirements = [...input.requirements];
        existing.intentScore = input.intentScore;
        existing.relevanceScore = input.relevanceScore;
        existing.specificityScore = input.specificityScore;
        existing.opportunityScore = input.opportunityScore;
        existing.score = input.score;
        existing.priority = input.priority;
        existing.explanation = input.explanation;
        existing.suggestedReply = input.suggestedReply;
        existing.modelProvider = input.modelProvider;
        existing.modelName = input.modelName;
        existing.promptVersion = input.promptVersion;
        existing.feedback = null;
        return { ...existing };
      }
      const created: LeadAnalysisRecord = {
        id: randomUUID(),
        ...input,
        requirements: [...input.requirements],
        feedback: null,
        createdAt: now(),
      };
      db.analyses.push(created);
      return { ...created };
    });
  }

  async getAnalysis(
    userId: string,
    analysisId: string,
  ): Promise<LeadAnalysisRecord | null> {
    return withDemoDb((db) => {
      const analysis = db.analyses.find(
        (item) => item.id === analysisId && item.userId === userId,
      );
      return analysis ? { ...analysis } : null;
    });
  }

  async setAnalysisFeedback(
    userId: string,
    analysisId: string,
    feedback: AnalysisFeedback,
  ): Promise<LeadAnalysisRecord | null> {
    return withDemoDb((db) => {
      const analysis = db.analyses.find(
        (item) => item.id === analysisId && item.userId === userId,
      );
      if (!analysis) return null;
      analysis.feedback = feedback;
      return { ...analysis };
    });
  }

  async createLead(
    userId: string,
    postId: string,
    analysisId: string,
  ): Promise<LeadRecord> {
    return withDemoDb((db) => {
      const existing = db.leads.find(
        (item) => item.userId === userId && item.postId === postId,
      );
      if (existing) return { ...existing };
      const timestamp = now();
      const created: LeadRecord = {
        id: randomUUID(),
        userId,
        postId,
        analysisId,
        status: "New",
        notes: "",
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      db.leads.push(created);
      return { ...created };
    });
  }

  async findLeadByPost(
    userId: string,
    postId: string,
  ): Promise<LeadRecord | null> {
    return withDemoDb((db) => {
      const lead = db.leads.find(
        (item) => item.userId === userId && item.postId === postId,
      );
      return lead ? { ...lead } : null;
    });
  }

  async listLeads(userId: string): Promise<LeadListItem[]> {
    return withDemoDb((db) => {
      const items: LeadListItem[] = [];
      for (const lead of db.leads) {
        if (lead.userId !== userId) continue;
        const post = db.posts.find(
          (item) => item.id === lead.postId && item.userId === userId,
        );
        const analysis = db.analyses.find(
          (item) => item.id === lead.analysisId && item.userId === userId,
        );
        if (!post || !analysis) continue;
        items.push({
          ...lead,
          post: { ...post },
          analysis: { ...analysis },
        });
      }
      return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    });
  }

  async getLeadDetail(
    userId: string,
    leadId: string,
  ): Promise<LeadDetail | null> {
    return withDemoDb((db) => {
      const lead = db.leads.find(
        (item) => item.id === leadId && item.userId === userId,
      );
      if (!lead) return null;
      const post = db.posts.find(
        (item) => item.id === lead.postId && item.userId === userId,
      );
      const analysis = db.analyses.find(
        (item) => item.id === lead.analysisId && item.userId === userId,
      );
      if (!post || !analysis) return null;
      const replies: ReplySuggestionRecord[] = newestFirst(
        db.replies.filter(
          (item) => item.leadId === leadId && item.userId === userId,
        ),
      );
      return {
        ...lead,
        post: { ...post },
        analysis: { ...analysis },
        replies,
      };
    });
  }

  async updateLead(
    userId: string,
    leadId: string,
    patch: { status?: LeadRecord["status"]; notes?: string },
  ): Promise<LeadRecord | null> {
    return withDemoDb((db) => {
      const lead = db.leads.find(
        (item) => item.id === leadId && item.userId === userId,
      );
      if (!lead) return null;
      if (patch.status !== undefined) lead.status = patch.status;
      if (patch.notes !== undefined) lead.notes = patch.notes;
      lead.updatedAt = now();
      return { ...lead };
    });
  }

  async deleteLead(userId: string, leadId: string): Promise<boolean> {
    return withDemoDb((db) => {
      const exists = db.leads.some(
        (item) => item.id === leadId && item.userId === userId,
      );
      if (!exists) return false;
      db.leads = db.leads.filter(
        (item) => !(item.id === leadId && item.userId === userId),
      );
      db.replies = db.replies.filter(
        (item) => !(item.leadId === leadId && item.userId === userId),
      );
      return true;
    });
  }

  async createReply(input: CreateReplyInput): Promise<ReplySuggestionRecord> {
    return withDemoDb((db) => {
      const timestamp = now();
      const created: ReplySuggestionRecord = {
        id: randomUUID(),
        ...input,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      db.replies.push(created);
      return { ...created };
    });
  }

  async updateReply(
    userId: string,
    replyId: string,
    content: string,
  ): Promise<ReplySuggestionRecord | null> {
    return withDemoDb((db) => {
      const reply = db.replies.find(
        (item) => item.id === replyId && item.userId === userId,
      );
      if (!reply) return null;
      reply.generatedContent = content;
      reply.updatedAt = now();
      return { ...reply };
    });
  }

  async getReply(
    userId: string,
    replyId: string,
  ): Promise<ReplySuggestionRecord | null> {
    return withDemoDb((db) => {
      const reply = db.replies.find(
        (item) => item.id === replyId && item.userId === userId,
      );
      return reply ? { ...reply } : null;
    });
  }

  async deleteWorkspaceData(userId: string): Promise<void> {
    await withDemoDb((db) => {
      db.connectedAccounts = db.connectedAccounts.filter(
        (item) => item.userId !== userId,
      );
      db.searchHistory = db.searchHistory.filter(
        (item) => item.userId !== userId,
      );
      db.replies = db.replies.filter((item) => item.userId !== userId);
      db.leads = db.leads.filter((item) => item.userId !== userId);
      db.analyses = db.analyses.filter((item) => item.userId !== userId);
      db.posts = db.posts.filter((item) => item.userId !== userId);
    });
  }
}
