"use client";

import Link from "next/link";
import { useActionState } from "react";
import { signUpAction, type AuthFormState } from "@/app/actions/auth";
import { IconAlert, IconArrowRight, IconCheck } from "./icons";
import {
  alertErrorClass,
  alertSuccessClass,
  buttonPrimary,
  hintClass,
  inputClass,
  labelClass,
} from "./ui";

const initialState: AuthFormState = {};

export default function RegisterForm({
  next,
  demoEnabled,
}: {
  next: string;
  demoEnabled: boolean;
}) {
  const [state, formAction, pending] = useActionState(
    signUpAction,
    initialState,
  );

  const loginHref =
    next !== "/dashboard" ? `/login?next=${encodeURIComponent(next)}` : "/login";

  return (
    <form action={formAction} className="mt-6 space-y-4" noValidate>
      <input type="hidden" name="next" value={next} />

      {state.notice ? (
        <div className={alertSuccessClass} role="status">
          <IconCheck className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{state.notice}</span>
        </div>
      ) : null}

      {state.error ? (
        <div className={alertErrorClass} role="alert">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{state.error}</span>
        </div>
      ) : null}

      <div>
        <label htmlFor="register-name" className={labelClass}>
          Full name
        </label>
        <input
          id="register-name"
          name="fullName"
          type="text"
          autoComplete="name"
          placeholder="Your name"
          required
          minLength={2}
          maxLength={80}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="register-email" className={labelClass}>
          Email address
        </label>
        <input
          id="register-email"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="you@company.com"
          required
          className={inputClass}
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="register-password" className={labelClass}>
            Password
          </label>
          <input
            id="register-password"
            name="password"
            type="password"
            autoComplete="new-password"
            placeholder="At least 8 characters"
            required
            minLength={8}
            maxLength={72}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="register-confirm" className={labelClass}>
            Confirm password
          </label>
          <input
            id="register-confirm"
            name="confirmPassword"
            type="password"
            autoComplete="new-password"
            placeholder="Repeat password"
            required
            className={inputClass}
          />
        </div>
      </div>
      <p className={hintClass}>
        Use at least 8 characters.{" "}
        {demoEnabled
          ? "In local demo mode, accounts and data stay on this server's demo store."
          : "Your account is created through Supabase Auth."}
      </p>

      <button
        type="submit"
        className={`${buttonPrimary} w-full`}
        disabled={pending || Boolean(state.notice)}
      >
        {pending ? "Creating account..." : "Create account"}
        {!pending ? <IconArrowRight className="h-4 w-4" /> : null}
      </button>

      <p className="pt-1 text-center text-sm text-muted">
        Already have an account?{" "}
        <Link
          href={loginHref}
          className="font-medium text-accent underline-offset-4 hover:underline"
        >
          Sign in
        </Link>
      </p>
    </form>
  );
}
