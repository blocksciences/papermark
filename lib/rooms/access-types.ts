export type RoomAccessState = {
  mailConfigured: boolean;
  groups: {
    id: string;
    name: string;
    members: { viewerId: string; viewer: { id: string; email: string } }[];
    accessControls: {
      itemId: string;
      itemType: "DATAROOM_FOLDER" | "DATAROOM_DOCUMENT";
      canView: boolean;
      canDownload: boolean;
    }[];
  }[];
  invitations: {
    id: string;
    linkId: string;
    groupId: string | null;
    customMessage: string | null;
    status: "SENT" | "FAILED" | "BOUNCED";
    sentAt: string;
    viewer: { id: string; email: string; verified: boolean };
  }[];
  links: {
    id: string;
    allowList: string[];
    denyList: string[];
    enableAllowList: boolean;
    emailAuthenticated: boolean;
  }[];
  defaultGroupPermissionStrategy:
    | "INHERIT_FROM_PARENT"
    | "HIDDEN_BY_DEFAULT"
    | "ASK_EVERY_TIME";
  defaultGroupRootItemAccess: "VIEW_ONLY" | "VIEW_AND_DOWNLOAD" | "HIDDEN";
};
