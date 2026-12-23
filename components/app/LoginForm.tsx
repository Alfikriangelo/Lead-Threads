"use client";

import Link from "next/link";
import { useActionState } from "react";
import {
  demoWorkspaceAction,
  signInAction,
  type AuthFormState,
} from "@/app/actions/auth";
import { IconAlert, IconArrowRight } from "./icons";
import {
  alertErrorClass,
  alertSuccessClass,
  buttonPrimary,
  hintClass,
  inputClass,
  labelClass,
} from "./ui";

const initialState: AuthFormState = {};

export default function LoginForm({
  next,
  demoEnabled,
  initialNotice,
}: {
  next: string;
  demoEnabled: boolean;
  initialNotice?: string;
}) {
  const [state, formAction, pending] = useActionState(
    signInAction,
    initialState,
  );

  const registerHref =
    next !== "/dashboard"
      ? `/register?next=${encodeURIComponent(next)}`
      : "/register";

  return (
    <div>
      <form action={formAction} className="mt-6 space-y-4" noValidate>
        <input type="hidden" name="next" value={next} />

        {initialNotice ? (
          <p className={alertSuccessClass} role="status">
            <span>{initialNotice}</span>
          </p>
        ) : null}

        {state.error ? (
          <div className={alertErrorClass} role="alert">
            <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{state.error}</span>
          </div>
        ) : null}

        <div>
          <label htmlFor="login-email" className={labelClass}>
            Email address
          </label>
          <input
            id="login-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder="you@company.com"
            required
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="login-password" className={labelClass}>
            Password
          </label>
          <input
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            placeholder="Enter your password"
            required
            className={inputClass}
          />
          <p className={hintClass}>
            Passwords are case-sensitive. Never share your password with
            anyone.
          </p>
        </div>

        <button
          type="submit"
          className={`${buttonPrimary} w-full`}
          disabled={pending}
        >
          {pending ? "Signing in..." : "Sign in"}
          {!pending ? <IconArrowRight className="h-4 w-4" /> : null}
        </button>
      </form>

      <p className="mt-5 text-center text-sm text-muted">
        New to Threads Lead Finder?{" "}
        <Link
          href={registerHref}
          className="font-medium text-accent underline-offset-4 hover:underline"
        >
          Create an account
        </Link>
      </p>

      {demoEnabled ? (
        <div className="mt-6 border-t border-line pt-5">
          <p className="text-center text-xs font-medium uppercase tracking-[0.14em] text-muted">
            Or explore first
          </p>
          <div className="mt-3 rounded-xl border border-accent-line bg-accent-soft/60 p-4">
            <p className="text-sm font-medium text-ink">
              Try the demo workspace
            </p>
            <p className="mt-1 text-[0.8125rem] leading-relaxed text-body">
              Open a sample workspace with searches, analyzed posts, and a few
              leads. Data stays local to this demo server. New analysis uses
              Groq when the server has a GROQ_API_KEY, otherwise the local
              sample analyzer.
            </p>
            <DemoWorkspaceButton />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function DemoWorkspaceButton() {
  const [state, formAction, pending] = useActionState(
    demoWorkspaceAction,
    initialState,
  );

  return (
    <form action={formAction} className="mt-3">
      {state.error ? (
        <div className={`${alertErrorClass} mb-3`} role="alert">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{state.error}</span>
        </div>
      ) : null}
      <button
        type="submit"
        className={`${buttonPrimary} h-10 w-full bg-ink px-4 hover:bg-[#1a1e3f]`}
        disabled={pending}
      >
        {pending ? "Preparing workspace..." : "Open demo workspace"}
      </button>
    </form>
  );
}
