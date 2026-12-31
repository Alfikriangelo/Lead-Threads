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
          href="/request-demo"
          className="font-medium text-accent underline-offset-4 hover:underline"
        >
          Request demo
        </Link>
      </p>

      {demoEnabled ? (
        <div className="mt-6 border-t border-line pt-5">
          <div className="rounded-control border border-line bg-paper/60 p-4">
            <p className="text-sm font-medium text-ink">
              Try the demo workspace
            </p>
            <p className="mt-1 text-xs text-muted">
              Explore with sample data before signing up.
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
