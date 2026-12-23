/**
 * Table of contents for /privacy-policy. Section order follows section 5 of the
 * Privacy Policy PRD (5.2 through 5.11). Keep ids in sync with
 * components/PolicyContent.tsx.
 */
export type PolicySection = {
  id: string;
  title: string;
};

export const POLICY_SECTIONS: PolicySection[] = [
  { id: "information-we-collect", title: "Information we access or collect" },
  { id: "how-we-use-information", title: "How we use information" },
  { id: "ai-and-providers", title: "AI processing and third-party providers" },
  { id: "storage-security-retention", title: "Storage, security, and retention" },
  { id: "sharing-and-disclosure", title: "Sharing and disclosure" },
  { id: "your-choices", title: "Your choices and privacy requests" },
  { id: "childrens-privacy", title: "Children's privacy" },
  { id: "international-transfers", title: "International transfers" },
  { id: "policy-changes", title: "Policy changes" },
  { id: "contact", title: "Contact" },
];
