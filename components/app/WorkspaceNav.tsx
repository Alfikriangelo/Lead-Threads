"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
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
  IconSearch,
  IconSettings,
  IconTarget,
  type IconProps,
} from "./icons";
import { avatarClass } from "./ui";

type NavItem = {
  href: string;
  label: string;
  shortLabel?: string;
  icon: (props: IconProps) => React.ReactNode;
};

const NAV_ITEMS: NavItem[] = [
  {
    href: "/dashboard",
    label: "Dashboard",
    shortLabel: "Home",
    icon: IconDashboard,
  },
  { href: "/search", label: "Search", icon: IconSearch },
  {
    href: "/history",
    label: "Search History",
    shortLabel: "History",
    icon: IconClock,
  },
  {
    href: "/automation",
    label: "Automation",
    shortLabel: "Auto",
    icon: IconBolt,
  },
  { href: "/leads", label: "Leads", icon: IconTarget },
  {
    href: "/local-leads",
    label: "Local Leads",
    shortLabel: "Local",
    icon: IconMap,
  },
  { href: "/settings", label: "Settings", icon: IconSettings },
];

function isActivePath(pathname: string | null, href: string): boolean {
  if (!pathname) return false;
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function WorkspaceSidebar({ user }: { user: User }) {
  const pathname = usePathname();
  const initials = initialsFromName(user.fullName, user.email);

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
    </aside>
  );
}

export function WorkspaceMobileTopBar({ user }: { user: User }) {
  return (
    <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-line bg-surface/95 px-4 backdrop-blur lg:hidden">
      <Link
        href="/dashboard"
        className="inline-flex min-w-0 items-center gap-2 font-display text-[0.98rem] font-medium leading-none tracking-[-0.015em] text-ink"
      >
        <BrandMark className="h-5 w-5 shrink-0 [--mark-accent:#4a3bd0]" />
        <span className="truncate">Threads Lead Finder</span>
      </Link>
      <Link
        href="/settings"
        aria-label={`Account settings for ${user.fullName}`}
        className={`${avatarClass} h-8 w-8 text-xs`}
      >
        {initialsFromName(user.fullName, user.email)}
      </Link>
    </header>
  );
}

export function WorkspaceMobileBottomNav() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Workspace"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_24px_-18px_rgba(11,14,34,0.35)] backdrop-blur lg:hidden"
    >
      <ul className="grid grid-cols-7">
        {NAV_ITEMS.map((item) => {
          const active = isActivePath(pathname, item.href);
          const Icon = item.icon;
          return (
            <li key={item.href} className="min-w-0">
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 px-0 py-1.5 text-[0.5625rem] font-medium leading-none transition-colors sm:gap-1 sm:px-0.5 sm:py-2 sm:text-[0.625rem] ${
                  active ? "text-accent" : "text-muted hover:text-ink"
                }`}
              >
                <Icon className="h-[18px] w-[18px] shrink-0 sm:h-5 sm:w-5" />
                <span className="max-w-full truncate">
                  {item.shortLabel ?? item.label}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
