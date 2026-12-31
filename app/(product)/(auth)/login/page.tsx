import type { Metadata } from "next";
import { redirect } from "next/navigation";
import LoginForm from "@/components/app/LoginForm";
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
    <div className="w-full max-w-[460px] rounded-card border border-line bg-surface p-5 shadow-pop sm:p-8">
      <h1 className="font-display text-[1.75rem] font-semibold leading-tight tracking-[-0.03em] text-ink">
        Welcome back
      </h1>
      <p className="mt-1.5 text-sm text-body">
        Sign in to your workspace.
      </p>

      <LoginForm
        next={next}
        demoEnabled={isDemoWorkspaceAvailable()}
        initialNotice={initialNotice}
      />
    </div>
  );
}
