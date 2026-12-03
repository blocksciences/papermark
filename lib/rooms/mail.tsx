import Bottleneck from "bottleneck";
import { z } from "zod";

import { resend, sendEmail } from "@/lib/resend";

import RoomInvitationEmail from "@/components/rooms/invitation-email";
import RoomNotificationEmail from "@/components/rooms/notification-email";
import RoomVerificationEmail from "@/components/rooms/verification-email";

const deliveryLimiter = new Bottleneck({ maxConcurrent: 1, minTime: 600 });
export async function sendRoomNotification(input: {
  to: string;
  room: string;
  email: string;
  type: string;
  document?: string;
  time: string;
  linkId: string;
  heading?: string;
  managementRoomId?: string;
  idempotencyKey?: string;
}) {
  const sender = await verifiedRoomSender();
  const url = new URL(
    input.managementRoomId
      ? "/rooms/" + encodeURIComponent(input.managementRoomId)
      : "/view/rooms/" + encodeURIComponent(input.linkId),
    process.env.NEXT_PUBLIC_BASE_URL,
  ).toString();
  const sent = await deliveryLimiter.schedule(() =>
    sendEmail({
      from: sender.from,
      to: input.to,
      subject:
        "Data Room: " + (input.heading ?? input.type.replaceAll("_", " ")),
      test: false,
      idempotencyKey: input.idempotencyKey,
      react: <RoomNotificationEmail {...input} url={url} />,
    }),
  );
  if (!sent?.id)
    throw new Error("Resend did not return a notification message ID.");
  return { messageId: sent.id, sender: sender.from };
}
export function roomMailConfigured() {
  return !!resend;
}

export async function sendRoomVerificationEmail(email: string, code: string) {
  const sender = await verifiedRoomSender();
  const result = await deliveryLimiter.schedule(() =>
    sendEmail({
      from: sender.from,
      to: email,
      subject: `${code} is your verification code`,
      react: <RoomVerificationEmail code={code} />,
      test: false,
      verify: true,
    }),
  );
  if (!result?.id)
    throw new Error("Resend did not return a verification message ID.");
  return result.id;
}

export async function verifiedRoomSender() {
  if (!resend)
    throw new Error(
      "Resend is not configured. Add RESEND_API_KEY in environment settings.",
    );
  const configured = process.env.ROOMS_EMAIL_FROM?.trim();
  if (!configured)
    throw new Error("Set ROOMS_EMAIL_FROM to a verified sending address.");
  const address = z
    .string()
    .email()
    .parse(configured.match(/<([^<>]+)>$/)?.[1] ?? configured)
    .toLowerCase();
  const domain = address.split("@")[1];
  let after: string | undefined;
  for (let page = 0; page < 100; page++) {
    const response = await deliveryLimiter.schedule(() =>
      resend!.domains.list({
        limit: 100,
        ...(after && { after }),
      }),
    );
    if (response.error)
      throw new Error(
        "Could not verify the sending domain: " + response.error.message,
      );
    const match = response.data?.data.find(
      (item) => item.name.toLowerCase() === domain,
    );
    if (match) {
      const current = await deliveryLimiter.schedule(() =>
        resend!.domains.get(match.id),
      );
      if (current.error)
        throw new Error(
          "Could not verify the sending domain: " + current.error.message,
        );
      if (
        current.data.status !== "verified" ||
        current.data.capabilities.sending !== "enabled"
      )
        throw new Error(
          "Sending domain " +
            domain +
            " is not verified for sending in Resend. No invitation was sent.",
        );
      return {
        from: "Data Room <" + address + ">",
        domain,
        domainId: match.id,
        status: current.data.status,
      };
    }
    if (!response.data?.has_more || !response.data.data.length) break;
    after = response.data.data[response.data.data.length - 1].id;
  }
  throw new Error(
    "Sending domain " +
      domain +
      " is not verified in Resend. No invitation was sent.",
  );
}
export async function sendRoomInvitation(input: {
  invitationId: string;
  email: string;
  roomName: string;
  linkId: string;
  customMessage?: string;
  frozenDelivery?: { from: string; url: string; subject: string };
}) {
  const sender = await verifiedRoomSender();
  if (input.frozenDelivery && input.frozenDelivery.from !== sender.from)
    throw new Error(
      "The frozen invitation sender changed; reconcile before retrying.",
    );
  const origin = process.env.NEXT_PUBLIC_BASE_URL;
  if (!origin) throw new Error("NEXT_PUBLIC_BASE_URL is not configured.");
  const url = new URL(
    input.frozenDelivery?.url ??
      "/view/rooms/" + encodeURIComponent(input.linkId),
    origin,
  );
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error("Invalid room link origin.");
  const result = await deliveryLimiter.schedule(() =>
    sendEmail({
      to: input.email,
      from: sender.from,
      subject:
        input.frozenDelivery?.subject ?? "Invitation to " + input.roomName,
      react: (
        <RoomInvitationEmail
          roomName={input.roomName}
          url={url.toString()}
          customMessage={input.customMessage}
        />
      ),
      test: false,
      idempotencyKey: "room-invitation:" + input.invitationId,
    }),
  );
  if (!result?.id)
    throw new Error(
      "Resend did not return a message ID. Invitation was not recorded as sent.",
    );
  return {
    messageId: result.id,
    senderDomain: sender.domain,
    senderDomainStatus: sender.status,
  };
}
