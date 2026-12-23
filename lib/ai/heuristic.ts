import {
  computeLeadScore,
  priorityFromScore,
  type LeadCategory,
} from "@/lib/domain";
import type { AiAnalysis } from "./schema";

export type AnalyzeInput = {
  content: string;
  authorIdentifier?: string | null;
  publishedAt?: string | null;
};

type CategoryMatch = {
  category: LeadCategory;
  matched: string[];
  hesitant: boolean;
};

const NEGATIVE_NEED =
  /\b(don'?t|do not|doesn'?t|does not|never)\s+(really\s+)?need\b[^.!?]{0,60}\b(website|web site|site|landing page)\b/i;

const REDESIGN = /\b(redesign|redesigning|revamp|refresh)\b/i;
const WEBSITE_TERM =
  /\b(website|web site|landing page|company profile|webpage|web page|wordpress site|product catalog|web presence)\b/i;

const ECOMMERCE =
  /\b(e-?commerce|online store|online shop|sell(?:ing)? online|shopify|woocommerce|checkout|product catalog|toko online)\b/i;

const WEB_APP =
  /\b(web app|web application|saas|dashboard|booking system|member portal|members area|internal (?:web )?app|inventory (?:system|app)|purchase orders|visit reports|client portal)\b/i;

const DEVELOPER_NEED =
  /\b(looking for|looking to hire|hiring|need|need to hire|searching for|recommend(?:ations?)? for|can anyone recommend|does anyone know|anyone know|know a)\b[^.!?]{0,55}\b(web developer|developer|freelancer|dev team|dev shop|programmer|software developer)\b/i;

const NEED_THEN_WEBSITE =
  /\b(need|needs|need help|looking for|looking to|want|wants|searching for|hire|hiring|recommend(?:ations?)? for|anyone know(?: a| any)?|is there anyone|who can|who should we talk to)\b[^.!?]{0,70}\b(website|web site|landing page|company profile|webpage|web page|wordpress site|site)\b/i;

const WEBSITE_THEN_NEED =
  /\b(website|web site|landing page|site)\b[^.!?]{0,50}\b(needs?|looking for|help us|help me)\b/i;

const BUSINESS_TERMS =
  /\b(business|businesses|startup|company|brand|marketing|sales|customers?|seo|ads|social media|content|freelanc\w*|agency|client|clients|pricing|price|project|shopify|store|website|landing page|app|product|service|services|design)\b/i;

const HESITATION =
  /\b(thinking about|not sure|worth it|for now|maybe|considering|explain the difference|change my mind|just curious|probably)\b/i;

const NEGATIVE_DEV_ACTIVITY =
  /\b(finally shipped|we shipped|just shipped|i built|we built|my side project|learned a lot)\b/i;

const STRONG_NEED =
  /\b(need|needs|looking for|looking to|hiring|want|wants|searching for|recommend(?:ations?)? for|who can help|who should we talk to|please dm|dm me|drop your portfolio|is there anyone)\b/i;

const URGENCY =
  /\b(asap|this month|next month|this week|start early|start asap|end of january|deadline|timeline|before (?:our|the|next)|by (?:january|february|march|april|may|june|july|august|september|october|november|december)|weeks?|months?|launch(?:ing)?)\b/gi;

const BUDGET =
  /\b(budget|price|pricing|idr|million|usd|\$|pay|quote|cost|approved)\b/gi;

const CONCRETE_DETAIL =
  /\b(\d+\s*(?:-|to)?\s*\d*\s*(?:pages?|weeks?|months?|branches|users|beta users|million|idr)|payment gateway|booking form|reservation form|appointment reminders?|offline mode|figma|dashboard|billing|login|checkout|variants|vouchers|tracking page|multilingual|portfolio|cms|migration|reminders?|inventory|purchase orders|whatsapp|product catalog|company profile|project gallery|menu|location map)\b/gi;

function extractRequirements(text: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const match of text.matchAll(CONCRETE_DETAIL)) {
    const value = match[0].replace(/\s+/g, " ").trim();
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    result.push(
      value.length > 120 ? `${value.slice(0, 117).trimEnd()}...` : value,
    );
    if (result.length >= 8) break;
  }
  return result;
}

const OPPORTUNITY_CUE =
  /\b(any recommendations?|anyone|recommend\w*|who can help|who should we talk to|dm me|drop your portfolio|is there anyone|please only recommend|can anyone|where do i start|\?)/gi;

function matchCount(text: string, pattern: RegExp): number {
  const regex = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  return Array.from(text.matchAll(regex)).length;
}

function detectCategory(text: string): CategoryMatch {
  const hesitant = HESITATION.test(text);

  if (NEGATIVE_NEED.test(text)) {
    return { category: "Not Relevant", matched: ["explicitly says a website is not needed"], hesitant };
  }

  const redesign = REDESIGN.exec(text);
  if (redesign && WEBSITE_TERM.test(text) && !NEGATIVE_DEV_ACTIVITY.test(text)) {
    return {
      category: "Website Redesign Needed",
      matched: [`mentions "${redesign[0].toLowerCase()}"`, "references an existing website"],
      hesitant,
    };
  }

  const ecommerce = ECOMMERCE.exec(text);
  if (
    ecommerce &&
    !NEGATIVE_DEV_ACTIVITY.test(text) &&
    (STRONG_NEED.test(text) ||
      /\b(want to|wants to|opening an|move to|moving to|start selling|selling online|rebuild)\b/i.test(text))
  ) {
    return {
      category: "E-commerce Website Needed",
      matched: [`mentions "${ecommerce[0].toLowerCase()}"`],
      hesitant,
    };
  }

  const webApp = WEB_APP.exec(text);
  if (
    webApp &&
    !NEGATIVE_DEV_ACTIVITY.test(text) &&
    (STRONG_NEED.test(text) ||
      /\b(build|building|launching|custom|our booking system|falling apart|on excel|spreadsheets|want)\b/i.test(text))
  ) {
    return {
      category: "Web Application Needed",
      matched: [`mentions "${webApp[0].toLowerCase()}"`],
      hesitant,
    };
  }

  if (DEVELOPER_NEED.test(text) && !NEGATIVE_DEV_ACTIVITY.test(text)) {
    return {
      category: "Looking for Web Developer",
      matched: ["asks for or is hiring a developer"],
      hesitant,
    };
  }

  const websiteNeed =
    NEED_THEN_WEBSITE.test(text) || WEBSITE_THEN_NEED.test(text);
  if (websiteNeed && !NEGATIVE_DEV_ACTIVITY.test(text)) {
    return {
      category: "Website Development Needed",
      matched: ["states a need for a website or landing page"],
      hesitant,
    };
  }

  if (BUSINESS_TERMS.test(text)) {
    return {
      category: "General Business Discussion",
      matched: ["business or web discussion without a direct request"],
      hesitant,
    };
  }

  return {
    category: "Not Relevant",
    matched: ["no website development need detected"],
    hesitant,
  };
}

const INTENT_BY_CATEGORY: Record<LeadCategory, string> = {
  "Website Development Needed": "Needs a new website built",
  "Website Redesign Needed": "Wants to redesign or revamp an existing website",
  "E-commerce Website Needed": "Needs an e-commerce website or online store",
  "Web Application Needed": "Needs a custom web application built",
  "Looking for Web Developer": "Looking to hire a web developer or freelancer",
  "General Business Discussion":
    "General business or website discussion without a direct buying request",
  "Not Relevant": "No website development opportunity detected",
};

function intentLabelFor(
  category: LeadCategory,
  text: string,
): string {
  if (category === "Website Development Needed" && /\blanding page\b/i.test(text)) {
    return "Needs a new landing page built";
  }
  return INTENT_BY_CATEGORY[category];
}

function clamp(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function analyzeHeuristic(input: AnalyzeInput): AiAnalysis {
  const text = input.content
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2014\u2013]/g, " - ")
    .replace(/\s+/g, " ")
    .trim();
  const detection = detectCategory(text);
  const category = detection.category;
  const isRelevant =
    category !== "Not Relevant" && category !== "General Business Discussion";

  const matched = [...detection.matched];
  const urgencyCount = matchCount(text, URGENCY);
  const budgetCount = matchCount(text, BUDGET);
  const detailCount = matchCount(text, CONCRETE_DETAIL);
  const opportunityCount = matchCount(text, OPPORTUNITY_CUE);
  const hasStrongNeed = STRONG_NEED.test(text);

  if (hasStrongNeed) matched.push("uses explicit need or hiring language");
  if (urgencyCount > 0) matched.push("mentions timeline or urgency");
  if (budgetCount > 0) matched.push("mentions budget or pricing");
  if (detailCount > 0) matched.push("includes concrete project details");
  if (opportunityCount > 0) matched.push("invites recommendations or replies");

  let intentScore: number;
  let relevanceScore: number;
  let specificityScore: number;
  let opportunityScore: number;

  if (!isRelevant) {
    const general = category === "General Business Discussion";
    intentScore = general ? 26 : 5;
    relevanceScore = general ? 38 : 10;
    specificityScore = general ? clamp(22 + detailCount * 4) : 12;
    opportunityScore = general ? 18 : 5;
  } else {
    const baseIntent =
      category === "Looking for Web Developer"
        ? 66
        : category === "Website Redesign Needed" ||
            category === "E-commerce Website Needed" ||
            category === "Web Application Needed" ||
            category === "Website Development Needed"
          ? 72
          : 60;
    const baseRelevance =
      category === "Looking for Web Developer" ? 78 : 84;

    intentScore =
      baseIntent +
      (hasStrongNeed ? 8 : 0) +
      Math.min(8, urgencyCount * 4) +
      Math.min(6, budgetCount * 3) -
      (detection.hesitant ? 18 : 0);
    relevanceScore =
      baseRelevance +
      (hasStrongNeed ? 4 : 0) +
      Math.min(6, detailCount * 3) -
      (detection.hesitant ? 12 : 0);
    specificityScore =
      38 + Math.min(18, Math.floor(text.length / 12)) + Math.min(20, detailCount * 6) + Math.min(8, budgetCount * 4);
    opportunityScore =
      48 +
      Math.min(16, opportunityCount * 5) +
      Math.min(12, urgencyCount * 4) +
      Math.min(10, budgetCount * 4) +
      (hasStrongNeed ? 6 : 0) -
      (detection.hesitant ? 15 : 0);
  }

  intentScore = clamp(intentScore);
  relevanceScore = clamp(relevanceScore);
  specificityScore = clamp(specificityScore);
  opportunityScore = clamp(opportunityScore);

  const score = computeLeadScore({
    intentScore,
    relevanceScore,
    specificityScore,
    opportunityScore,
  });
  const priority = isRelevant ? priorityFromScore(score) : "Low";
  const intent = intentLabelFor(category, text);
  const requirements = isRelevant ? extractRequirements(text) : [];
  const businessContext = isRelevant
    ? category === "Looking for Web Developer"
      ? "The author is looking for help with a web project."
      : `The author describes a need related to ${category.toLowerCase()}.`
    : null;

  if (detection.hesitant) matched.push("shows hesitation or early-stage interest");
  if (matched.length === 1 && !isRelevant) {
    matched.push("scores stay low across intent and opportunity");
  }

  const explanation = isRelevant
    ? `Demo heuristic: ${matched.join("; ")}. Weighted score ${score}/100, so priority is ${priority}.`
    : category === "General Business Discussion"
      ? `Demo heuristic: ${matched.join("; ")}. It reads as a general discussion rather than an active buying signal.`
      : `Demo heuristic: ${matched.join("; ")}. No clear website development need is present.`;

  return {
    isRelevant,
    classification: category,
    intent,
    businessContext,
    requirements,
    intentScore,
    relevanceScore,
    specificityScore,
    opportunityScore,
    score: isRelevant ? score : Math.min(score, 49),
    priority,
    explanation,
    suggestedReply: isRelevant ? generateHeuristicReply({ category, input }) : null,
  };
}

const REPLY_TEMPLATES: Record<LeadCategory, string> = {
  "Website Development Needed":
    "Happy to help with the new website. We can walk through the pages you need, a realistic timeline, and budget before any commitment. Would you like to share a bit more about your goals and must-have features?",
  "Website Redesign Needed":
    "Happy to help with the redesign. We usually start by reviewing what is slowing the current site down and what needs to be easier to update, then propose a clear scope and timeline. Would you like to share the current link and your priorities?",
  "E-commerce Website Needed":
    "Happy to help with the online store. We can map out the product catalog, checkout, and payment or shipping options you mentioned, then suggest a practical launch plan. What products and payment methods do you want to support first?",
  "Web Application Needed":
    "Happy to help build the web application. We can start with the core workflows and user roles you described, then agree on a phased timeline so something useful ships early. Could you share which features are must-haves for version one?",
  "Looking for Web Developer":
    "Happy to help with this project. We can review the scope, timeline, and budget, and I can share relevant work before you decide. What is the best way to get the details over?",
  "General Business Discussion":
    "Happy to help if you decide to take this further. We can talk through options and give you a straightforward view of scope, timeline, and budget.",
  "Not Relevant":
    "Happy to help if you ever need a website or web application built. Feel free to reach out whenever it is useful.",
};

export function generateHeuristicReply(input: {
  category: LeadCategory;
  input: AnalyzeInput;
}): string {
  const handle = (input.input.authorIdentifier ?? "")
    .replace(/^@/, "")
    .replace(/[^a-zA-Z0-9._]/g, "")
    .slice(0, 30);
  const greeting = handle ? `Hi @${handle},` : "Hi there,";
  const body = REPLY_TEMPLATES[input.category];
  const full = `${greeting} ${body}`;
  return full.length > 450 ? `${full.slice(0, 447).trimEnd()}...` : full;
}
