// Clean-room repair for the data-room fork (Kai, 2026-12-02): the published Papermark repo imports this module from core code but does not ship it. Behavior-neutral implementation derived from observable call-site contracts.
"use client";
import type { ReactNode } from "react";
export function ConversationSidebarProvider({ children }: { children: ReactNode }) { return <>{children}</>; }
export function ConversationSidebarLayout({ children }: { children: ReactNode }) { return <>{children}</>; }
export function useConversationSidebarSafe(): { isOpen: boolean } | null { return null; }
export function useConversationSidebar(): { isOpen: boolean } { return { isOpen: false }; }
