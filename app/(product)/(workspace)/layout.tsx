import {
  WorkspaceMobileBottomNav,
  WorkspaceMobileTopBar,
  WorkspaceSidebar,
} from "@/components/app/WorkspaceNav";
import { requireUser } from "@/lib/auth";

export default async function WorkspaceLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const user = await requireUser();

  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[248px_minmax(0,1fr)]">
      <a
        href="#workspace-main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-white"
      >
        Skip to content
      </a>

      <WorkspaceSidebar user={user} />

      <div className="flex min-h-dvh min-w-0 flex-col">
        <WorkspaceMobileTopBar user={user} />
        <main
          id="workspace-main"
          tabIndex={-1}
          className="flex-1 px-4 pb-[calc(7rem_+_env(safe-area-inset-bottom))] pt-6 outline-none sm:px-6 sm:pt-8 lg:px-10 lg:pb-12 lg:pt-10"
        >
          <div className="mx-auto w-full max-w-[1120px]">{children}</div>
        </main>
        <WorkspaceMobileBottomNav />
      </div>
    </div>
  );
}
