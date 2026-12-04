"use client";

import { AppSidebar } from "~/components/AppSideBar";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@usesend/ui/src/sidebar";
import { UpgradeModal } from "~/components/payments/UpgradeModal";
import { SendingStatusBanner } from "~/components/SendingStatusBanner";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

export function DashboardLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const mainRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (mainRef.current) {
      mainRef.current.scrollLeft = 0;
    }

    window.scrollTo({ left: 0 });
    document.documentElement.scrollLeft = 0;
    document.body.scrollLeft = 0;
  }, [pathname]);

  return (
    <div className="usesend-dashboard min-h-svh bg-background text-foreground">
      <SidebarProvider className="[--sidebar-width:15rem]">
        <AppSidebar />
        <SidebarInset>
          <div className="sticky top-0 z-10 flex min-h-14 items-center gap-2 border-b bg-background px-4 md:hidden">
            <SidebarTrigger aria-label="Toggle navigation" />
            <span className="text-sm font-semibold">useSend</span>
          </div>
          <div
            ref={mainRef}
            className="mx-auto w-full max-w-[74rem] flex-1 px-4 py-8 sm:px-8 lg:px-12 lg:py-12"
          >
            <SendingStatusBanner />
            {children}
          </div>
        </SidebarInset>
      </SidebarProvider>
      <UpgradeModal />
    </div>
  );
}
