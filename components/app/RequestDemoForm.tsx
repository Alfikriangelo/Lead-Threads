"use client";

import Link from "next/link";
import { useActionState } from "react";
import {
  requestDemoAction,
  type DemoRequestFormState,
} from "@/app/actions/demo-request";
import { CONTACT_EMAIL } from "@/lib/site";
import { IconAlert, IconCheck, IconMail } from "./icons";
import {
  alertErrorClass,
  alertSuccessClass,
  buttonPrimary,
  hintClass,
  inputClass,
  labelClass,
  textareaClass,
} from "./ui";

const initialState: DemoRequestFormState = {};

export default function RequestDemoForm({
  loginHref = "/login",
}: {
  loginHref?: string;
}) {
  const [state, formAction, pending] = useActionState(
    requestDemoAction,
    initialState,
  );

  return (
    <form action={formAction} className="mt-6 space-y-4" noValidate>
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

      <div className="sr-only" aria-hidden="true">
        <label htmlFor="demo-website">Leave this field empty</label>
        <input
          id="demo-website"
          name="website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
        />
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="demo-name" className={labelClass}>
            Full name
          </label>
          <input
            id="demo-name"
            name="fullName"
            type="text"
            autoComplete="name"
            placeholder="Your name"
            required
            minLength={2}
            maxLength={80}
            disabled={pending || Boolean(state.notice)}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="demo-email" className={labelClass}>
            Email address
          </label>
          <input
            id="demo-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder="you@company.com"
            required
            disabled={pending || Boolean(state.notice)}
            className={inputClass}
          />
        </div>
      </div>

      <div>
        <label htmlFor="demo-company" className={labelClass}>
          Company or workspace{" "}
          <span className="font-normal text-muted">(optional)</span>
        </label>
        <input
          id="demo-company"
          name="company"
          type="text"
          autoComplete="organization"
          placeholder="Your business or workspace name"
          maxLength={120}
          disabled={pending || Boolean(state.notice)}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="demo-message" className={labelClass}>
          What would you like to try?{" "}
          <span className="font-normal text-muted">(optional)</span>
        </label>
        <textarea
          id="demo-message"
          name="message"
          rows={4}
          maxLength={1000}
          placeholder="Tell me what you want to find, automate, or try first."
          disabled={pending || Boolean(state.notice)}
          className={textareaClass}
        />
      </div>

      <p className={hintClass}>
        Your details are sent to {CONTACT_EMAIL} only to follow up on this demo
        request. Prefer email?{" "}
        <a
          href={`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent(
            "Demo request for Threads Lead Finder",
          )}`}
          className="font-medium text-accent underline-offset-2 hover:underline"
        >
          {CONTACT_EMAIL}
        </a>
      </p>

      <button
        type="submit"
        className={`${buttonPrimary} w-full`}
        disabled={pending || Boolean(state.notice)}
      >
        {pending ? (
          "Sending demo request..."
        ) : state.notice ? (
          "Request sent"
        ) : (
          <>
            <IconMail className="h-4 w-4" />
            Send demo request
          </>
        )}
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
