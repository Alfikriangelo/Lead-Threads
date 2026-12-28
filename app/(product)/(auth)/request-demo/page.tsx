import type { Metadata } from "next";
import RequestDemoForm from "@/components/app/RequestDemoForm";
import { eyebrowClass } from "@/components/app/ui";

export const metadata: Metadata = {
  title: "Request a demo",
  description: "Request a demo of Threads Lead Finder.",
};

export default function RequestDemoPage() {
  return (
    <div className="w-full max-w-[520px] rounded-card border border-line bg-surface p-5 shadow-pop sm:p-8">
      <p className={eyebrowClass}>Request a demo</p>
      <h1 className="mt-2 font-display text-[2rem] font-medium leading-tight tracking-[-0.03em] text-ink">
        See Threads Lead Finder in action
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-body">
        Tell me a little about you and what you want to try. I&rsquo;ll get back
        to you by email to set up your demo workspace.
      </p>

      <RequestDemoForm />
    </div>
  );
}
