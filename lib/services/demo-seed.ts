import "server-only";
import type {
  LeadAnalysisRecord,
  LeadStatus,
  PostRecord,
} from "@/lib/domain";
import { DEMO_POSTS } from "@/lib/connectors/demo-data";
import { analyzeHeuristic } from "@/lib/ai/heuristic";
import { AI_PROMPT_VERSION } from "@/lib/ai/schema";
import { getStore } from "@/lib/store";

type SeedPlan = {
  keyword: string;
  saveCount: number;
  statuses: LeadStatus[];
  note?: string;
};

const SEED_PLANS: SeedPlan[] = [
  {
    keyword: "web app",
    saveCount: 2,
    statuses: ["New", "New"],
  },
  {
    keyword: "online store",
    saveCount: 1,
    statuses: ["New"],
  },
  {
    keyword: "website",
    saveCount: 4,
    statuses: ["Qualified", "New", "Contacted", "New"],
    note: "Sample lead from the demo workspace. Update the status, add notes, or generate a reply draft.",
  },
];

function matchesKeyword(
  content: string,
  author: string | null,
  keyword: string,
) {
  const haystack = `${content} ${author ?? ""}`.toLowerCase();
  const tokens = keyword
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean);
  return tokens.every((token) => haystack.includes(token));
}

/**
 * Seeds the shared demo workspace with sample searches, analyses, and a few
 * leads. Always uses the deterministic heuristic (never Groq) and only runs
 * once per workspace.
 */
export async function seedDemoWorkspace(userId: string): Promise<void> {
  const store = await getStore();
  const existing = await store.listSearchHistory(userId, 1);
  if (existing.length > 0) return;
  const retrievedAt = new Date().toISOString();

  for (const plan of SEED_PLANS) {
    const matching = DEMO_POSTS.filter((post) =>
      matchesKeyword(post.content, post.authorIdentifier, plan.keyword),
    ).sort((a, b) =>
      (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""),
    );

    const analyzed: Array<{ post: PostRecord; analysis: LeadAnalysisRecord }> =
      [];
    for (const sourcePost of matching) {
      const savedPost = await store.upsertPost({
        userId,
        source: "demo",
        externalPostId: sourcePost.externalPostId,
        authorIdentifier: sourcePost.authorIdentifier,
        content: sourcePost.content,
        permalink: sourcePost.permalink,
        publishedAt: sourcePost.publishedAt,
        retrievedAt,
      });
      const analysis = analyzeHeuristic({
        content: sourcePost.content,
        authorIdentifier: sourcePost.authorIdentifier,
        publishedAt: sourcePost.publishedAt,
      });
      const savedAnalysis = await store.upsertAnalysis({
        userId,
        postId: savedPost.id,
        isRelevant: analysis.isRelevant,
        classification: analysis.classification,
        postIntent: analysis.postIntent,
        topics: analysis.topics,
        intent: analysis.intent,
        businessContext: analysis.businessContext,
        requirements: analysis.requirements,
        intentScore: analysis.intentScore,
        relevanceScore: analysis.relevanceScore,
        specificityScore: analysis.specificityScore,
        opportunityScore: analysis.opportunityScore,
        score: analysis.score,
        priority: analysis.priority,
        explanation: analysis.explanation,
        suggestedReply: analysis.suggestedReply,
        modelProvider: "demo-heuristic",
        modelName: "heuristic",
        promptVersion: AI_PROMPT_VERSION,
      });
      analyzed.push({ post: savedPost, analysis: savedAnalysis });
    }

    const history = await store.createSearchHistory({
      userId,
      dataSource: "demo",
      keyword: plan.keyword,
      parameters: {
        keywords: [plan.keyword],
        limit: 20,
        analyze: true,
      },
      status: analyzed.length > 0 ? "completed" : "empty",
      resultCount: analyzed.length,
      errorMessage: null,
      errorCode: null,
      completedAt: new Date().toISOString(),
    });
    await store.setSearchHistoryResults(
      userId,
      history.id,
      analyzed.map((item) => item.post.id),
    );

    const candidates = analyzed
      .filter((item) => item.analysis.isRelevant)
      .sort((a, b) => {
        const byScore = b.analysis.score - a.analysis.score;
        if (byScore !== 0) return byScore;
        return (b.post.publishedAt ?? "").localeCompare(
          a.post.publishedAt ?? "",
        );
      })
      .slice(0, plan.saveCount);

    let firstSaved = true;
    for (let index = 0; index < candidates.length; index += 1) {
      const item = candidates[index];
      const lead = await store.createLead(
        userId,
        item.post.id,
        item.analysis.id,
      );
      const status = plan.statuses[index] ?? "New";
      await store.updateLead(userId, lead.id, {
        status,
        notes: firstSaved && plan.note ? plan.note : lead.notes,
      });
      if (firstSaved && item.analysis.suggestedReply) {
        await store.createReply({
          userId,
          leadId: lead.id,
          generatedContent: item.analysis.suggestedReply,
          modelProvider: "demo-heuristic",
        });
      }
      firstSaved = false;
    }
  }
}
