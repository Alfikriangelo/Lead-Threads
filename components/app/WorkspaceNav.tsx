"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { signOutAction } from "@/app/actions/auth";
import BrandMark from "@/components/BrandMark";
import type { User } from "@/lib/domain";
import { initialsFromName } from "@/lib/format";
import {
  IconBolt,
  IconClock,
  IconDashboard,
  IconLogOut,
  IconMap,
  IconMenu,
  IconSearch,
  IconSettings,
  IconTarget,
  IconX,
  type IconProps,
} from "./icons";
import { avatarClass } from "./ui";

type NavItem = {
  href: string;
  label: string;
  icon: (props: IconProps) => React.ReactNode;
};

const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: IconDashboard },
  { href: "/search", label: "Search", icon: IconSearch },
  { href: "/history", label: "Search History", icon: IconClock },
  { href: "/automation", label: "Automation", icon: IconBolt },
  { href: "/leads", label: "Leads", icon: IconTarget },
  { href: "/local-leads", label: "Local Leads", icon: IconMap },
  { href: "/settings", label: "Settings", icon: IconSettings },
];

function UserCard({ user }: { user: User }) {
  const initials = initialsFromName(user.fullName, user.email);
  return (
    <div className="mt-6 rounded-[14px] border border-white/10 bg-white/[0.05] p-3">
      <div className="flex items-center gap-2.5">
        <span
          className={`${avatarClass} h-9 w-9 bg-violet text-xs text-ink`}
          aria-hidden="true"
        >
          {initials}
        </span>
        <div className="min-w-0">
          <p
            className="truncate text-[0.8125rem] font-medium text-white"
            title={user.fullName}
          >
            {user.fullName}
          </p>
          <p
            className="truncate text-[0.6875rem] text-sidebar-muted"
            title={user.email}
          >
            {user.email}
          </p>
        </div>
      </div>
      <form action={signOutAction} className="mt-3">
        <button
          type="submit"
          className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-full border border-white/15 text-[0.8125rem] font-medium text-white transition-colors hover:border-white/40 hover:bg-white/10"
        >
          <IconLogOut className="h-4 w-4" />
          Sign out
        </button>
      </form>
    </div>
  );
}

function isActivePath(pathname: string | null, href: string): boolean {
  if (!pathname) return false;
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function WorkspaceSidebar({ user }: { user: User }) {
  const pathname = usePathname();

  return (
    <aside
      aria-label="Workspace sidebar"
      className="sticky top-0 hidden h-dvh flex-col overflow-y-auto bg-sidebar px-4 py-5 text-white lg:flex"
    >
      <Link
        href="/dashboard"
        className="flex items-center gap-2.5 rounded-full px-2.5 py-1.5 font-display text-[1.02rem] font-medium leading-none tracking-[-0.015em] text-white"
      >
        <BrandMark className="h-6 w-6 shrink-0 [--mark-accent:#a596ff]" />
        <span>Threads Lead Finder</span>
      </Link>

      <nav aria-label="Workspace" className="mt-9 flex-1">
        <p className="px-3 font-mono text-[0.625rem] font-medium uppercase tracking-[0.18em] text-sidebar-muted">
          Workspace
        </p>
        <ul className="mt-2.5 space-y-1">
          {NAV_ITEMS.map((item) => {
            const active = isActivePath(pathname, item.href);
            const Icon = item.icon;
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={`flex items-center gap-3 rounded-full px-3.5 py-2.5 text-sm font-medium transition-colors ${
                    active
                      ? "bg-white text-ink shadow-[0_8px_24px_-12px_rgba(0,0,0,0.55)]"
                      : "text-sidebar-muted hover:bg-white/10 hover:text-white"
                  }`}
                >
                  <Icon
                    className={`h-[18px] w-[18px] shrink-0 ${
                      active ? "text-accent" : ""
                    }`}
                  />
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <UserCard user={user} />
    </aside>
  );
}

export function WorkspaceMobileTopBar({ user }: { user: User }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  function closeMenu() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  return (
    <>
      <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-line bg-surface/95 px-3 backdrop-blur sm:px-4 lg:hidden">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open navigation menu"
          aria-expanded={open}
          aria-controls="workspace-mobile-menu"
          className="-ml-1 inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-ink transition-colors hover:bg-paper focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
        >
          <IconMenu className="h-5 w-5" />
        </button>
        <Link
          href="/dashboard"
          className="inline-flex min-w-0 flex-1 items-center gap-2 font-display text-[0.98rem] font-medium leading-none tracking-[-0.015em] text-ink"
        >
          <BrandMark className="h-5 w-5 shrink-0 [--mark-accent:#4a3bd0]" />
          <span className="truncate">Threads Lead Finder</span>
        </Link>
        <Link
          href="/settings"
          aria-label={`Account settings for ${user.fullName}`}
          className={`${avatarClass} h-8 w-8 shrink-0 text-xs`}
        >
          {initialsFromName(user.fullName, user.email)}
        </Link>
      </header>

      {open ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close navigation menu"
            onClick={closeMenu}
            className="absolute inset-0 h-full w-full cursor-default bg-ink/50 backdrop-blur-[2px]"
          />
          <div
            id="workspace-mobile-menu"
            role="dialog"
            aria-modal="true"
            aria-label="Workspace navigation"
            className="absolute inset-y-0 left-0 flex w-[min(19rem,calc(100vw-2.5rem))] flex-col overflow-y-auto bg-sidebar px-4 pb-[calc(1.25rem_+_env(safe-area-inset-bottom))] pt-4 text-white shadow-[0_24px_60px_-12px_rgba(0,0,0,0.55)]"
          >
            <div className="flex items-center justify-between gap-2">
              <Link
                href="/dashboard"
                onClick={() => setOpen(false)}
                className="flex min-w-0 items-center gap-2.5 rounded-full px-2.5 py-1.5 font-display text-[1.02rem] font-medium leading-none tracking-[-0.015em] text-white"
              >
                <BrandMark className="h-6 w-6 shrink-0 [--mark-accent:#a596ff]" />
                <span className="truncate">Threads Lead Finder</span>
              </Link>
              <button
                ref={closeRef}
                type="button"
                onClick={closeMenu}
                aria-label="Close navigation menu"
                className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sidebar-muted transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
              >
                <IconX className="h-5 w-5" />
              </button>
            </div>

            <nav aria-label="Workspace" className="mt-6 flex-1">
              <p className="px-3 font-mono text-[0.625rem] font-medium uppercase tracking-[0.18em] text-sidebar-muted">
                Workspace
              </p>
              <ul className="mt-2.5 space-y-1">
                {NAV_ITEMS.map((item) => {
                  const active = isActivePath(pathname, item.href);
                  const Icon = item.icon;
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        onClick={() => setOpen(false)}
                        aria-current={active ? "page" : undefined}
                        className={`flex items-center gap-3 rounded-full px-3.5 py-2.5 text-sm font-medium transition-colors ${
                          active
                            ? "bg-white text-ink shadow-[0_8px_24px_-12px_rgba(0,0,0,0.55)]"
                            : "text-sidebar-muted hover:bg-white/10 hover:text-white"
                        }`}
                      >
                        <Icon
                          className={`h-[18px] w-[18px] shrink-0 ${
                            active ? "text-accent" : ""
                          }`}
                        />
                        {item.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </nav>

            <UserCard user={user} />
          </div>
        </div>
      ) : null}
    </>
  );
}
