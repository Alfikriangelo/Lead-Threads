import type { Metadata } from "next";
import { redirect } from "next/navigation";
import RegisterForm from "@/components/app/RegisterForm";
import { eyebrowClass } from "@/components/app/ui";
import {
  getSessionUser,
  isDemoWorkspaceAvailable,
} from "@/lib/auth";
import { safeNextPath } from "@/lib/validation";

export const metadata: Metadata = {
  title: "Create account",
  description: "Create your Threads Lead Finder workspace account.",
};

type RegisterPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function RegisterPage({
  searchParams,
}: RegisterPageProps) {
  const params = await searchParams;
  const next = safeNextPath(
    typeof params.next === "string" ? params.next : undefined,
  );
  const user = await getSessionUser();
  if (user) redirect(next);

  return (
    <div className="w-full max-w-[500px] rounded-card border border-line bg-surface p-6 shadow-pop sm:p-8">
      <p className={eyebrowClass}>Get started</p>
      <h1 className="mt-2 font-display text-[2rem] font-medium leading-tight tracking-[-0.03em] text-ink">
        Create your workspace
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-body">
        Each account gets its own private searches, leads, notes, and reply
        drafts.
      </p>

      <RegisterForm next={next} demoEnabled={isDemoWorkspaceAvailable()} />
    </div>
  );
}
