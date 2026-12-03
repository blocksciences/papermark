export type QuestionStatus = "unanswered" | "answered";
export type PublicRoomQuestion = {
  id: string;
  content: string;
  status: string;
  createdAt: string;
  document: { id: string; name: string; pageNumber: number | null } | null;
  messages: {
    id: string;
    content: string;
    by: "viewer" | "team";
    createdAt: string;
  }[];
  receiveNotifications: boolean;
};
export type TeamRoomQuestion = PublicRoomQuestion & {
  category: string | null;
  priority: string | null;
  viewerEmail: string | null;
  viewerName: string | null;
  conversationId: string;
  assignee: {
    id: string;
    name: string | null;
    email: string | null;
    participantId: string;
  } | null;
  internalParticipantCount: number;
  assigneeConflict: boolean;
};
export type PublicFaq = { id: string; question: string };
export type PublicFaqAnswer = PublicFaq & { answer: string };
export type TeamFaq = {
  id: string;
  editedQuestion: string;
  answer: string;
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  visibilityMode: "PUBLIC_DATAROOM" | "PUBLIC_LINK" | "PUBLIC_DOCUMENT";
  viewCount: number;
  linkId: string | null;
  dataroomDocumentId: string | null;
};
export type TeamQuestionInbox = {
  questions: TeamRoomQuestion[];
  members: { id: string; name: string | null; email: string | null }[];
  faqs: TeamFaq[];
  links: { id: string }[];
};
export const PAGE_ANALYTICS_UNAVAILABLE =
  "Page-level views and reading time are unavailable in this deployment.";
