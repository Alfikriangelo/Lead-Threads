"use server";

import { redirect } from "next/navigation";
import {
  signInDemo,
  signInWithPassword,
  signOut,
  signUpWithPassword,
} from "@/lib/auth";
import {
  firstIssue,
  loginSchema,
  registerSchema,
  safeNextPath,
} from "@/lib/validation";

export type AuthFormState = {
  error?: string;
  notice?: string;
};

function formText(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

export async function signInAction(
  _prevState: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const parsed = loginSchema.safeParse({
    email: formText(formData, "email"),
    password: formText(formData, "password"),
  });
  if (!parsed.success) return { error: firstIssue(parsed.error) };

  const next = safeNextPath(formData.get("next"));
  const result = await signInWithPassword(
    parsed.data.email,
    parsed.data.password,
  );
  if (!result.ok) return { error: result.error };
  redirect(next);
}

export async function signUpAction(
  _prevState: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const parsed = registerSchema.safeParse({
    fullName: formText(formData, "fullName"),
    email: formText(formData, "email"),
    password: formText(formData, "password"),
    confirmPassword: formText(formData, "confirmPassword"),
  });
  if (!parsed.success) return { error: firstIssue(parsed.error) };

  const next = safeNextPath(formData.get("next"));
  const result = await signUpWithPassword({
    fullName: parsed.data.fullName,
    email: parsed.data.email,
    password: parsed.data.password,
  });
  if (!result.ok) return { error: result.error };
  if (result.needsConfirmation) {
    return {
      notice:
        "Check your email inbox to confirm your account, then sign in. If the email does not arrive, check spam or contact support.",
    };
  }
  redirect(next);
}

export async function demoWorkspaceAction(
  _prevState: AuthFormState,
): Promise<AuthFormState> {
  void _prevState;
  const result = await signInDemo();
  if (!result.ok) return { error: result.error };
  redirect("/dashboard");
}

export async function signOutAction(): Promise<void> {
  await signOut();
  redirect("/login");
}
