// Clean-room repair for the data-room fork: the published Papermark repo
// imports this module from core code but does not ship it. Minimal original
// implementation derived from the observable call-site contract in
// pages/datarooms/[id]/branding/index.tsx.
//
// The visitor-language picker card is an EE surface that has not been
// rebuilt for this deployment, so the card renders nothing; the stored
// default language is left untouched.

import type { SupportedLocaleCode } from "@/lib/i18n/locales";

export type VisitorLanguageCardProps = {
  defaultLanguage: SupportedLocaleCode;
  onDefaultLanguageChange: (language: SupportedLocaleCode) => void;
  hasAccess: boolean;
};

export function VisitorLanguageCard(_props: VisitorLanguageCardProps) {
  return null;
}
