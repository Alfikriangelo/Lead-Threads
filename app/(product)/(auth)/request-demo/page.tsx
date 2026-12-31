import type { Metadata } from "next";
import RequestDemoForm from "@/components/app/RequestDemoForm";

export const metadata: Metadata = {
  title: "Request a demo",
  description: "Request a demo of Threads Lead Finder.",
};

export default function RequestDemoPage() {
  return (
    <div className="w-full max-w-[520px] rounded-card border border-line bg-surface p-5 shadow-pop sm:p-8">
      <h1 className="font-display text-[1.75rem] font-semibold leading-tight tracking-[-0.03em] text-ink">
        Request a demo
      </h1>
      <p className="mt-1.5 text-sm text-body">
        Tell me what you want to try and I&rsquo;ll follow up by email.
      </p>

      <RequestDemoForm />
    </div>
  );
}
