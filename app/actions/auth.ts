"use server";

import { redirect } from "next/navigation";
import { signInDemo, signInWithPassword, signOut } from "@/lib/auth";
import { firstIssue, loginSchema, safeNextPath } from "@/lib/validation";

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
