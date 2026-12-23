import type { Metadata } from "next";
import { redirect } from "next/navigation";
import LoginForm from "@/components/app/LoginForm";
import { eyebrowClass } from "@/components/app/ui";
import {
  getSessionUser,
  isDemoWorkspaceAvailable,
} from "@/lib/auth";
import { safeNextPath } from "@/lib/validation";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to your Threads Lead Finder workspace.",
};

type LoginPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const next = safeNextPath(
    typeof params.next === "string" ? params.next : undefined,
  );
  const user = await getSessionUser();
  if (user) redirect(next);

  const initialNotice =
    params.error === "confirm"
      ? "That confirmation link is invalid or expired. Try signing in, or request a new confirmation email."
      : undefined;

  return (
    <div className="w-full max-w-[460px] rounded-card border border-line bg-surface p-6 shadow-pop sm:p-8">
      <p className={eyebrowClass}>Workspace access</p>
      <h1 className="mt-2 font-display text-[2rem] font-medium leading-tight tracking-[-0.03em] text-ink">
        Welcome back
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-body">
        Sign in to search conversations, review AI-scored leads, and keep your
        outreach organized.
      </p>

      <LoginForm
        next={next}
        demoEnabled={isDemoWorkspaceAvailable()}
        initialNotice={initialNotice}
      />
    </div>
  );
}
