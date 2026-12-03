import {
  resolveBrandLogo,
  type ResolvedBrandLogo,
} from "@/ee/features/branding/lib/brand-logo";
import { resolveBaseBrand } from "@/ee/features/branding/lib/resolve-base-brand";

import { getCustomEmail } from "@/lib/edge-config/custom-email";
import { readCachedBrandLogo } from "@/lib/redis/brand-logo-cache";
import { sendEmail } from "@/lib/resend";
// data-room fork: ACL room verification uses the same verified sender as invitations.
import { isAccessControlledRoomLink } from "@/lib/rooms/access";
import { sendRoomVerificationEmail } from "@/lib/rooms/mail";

import OtpEmailVerification from "@/components/emails/otp-verification";

export type OtpBrandContext = {
  // data-room fork: server-supplied link context; never a client-selected sender.
  roomLinkId?: string;
  linkBrandId?: string | null;
  dataroomBrandId?: string | null;
};

export const sendOtpVerificationEmail = async (
  email: string,
  code: string,
  isDataroom: boolean = false,
  teamId: string,
  brandContext?: OtpBrandContext,
) => {
  // data-room fork: preserve core OTP/token handling while delivering fork mail from a verified domain.
  if (isDataroom && brandContext?.roomLinkId && await isAccessControlledRoomLink(brandContext.roomLinkId)) {
    try {
      await sendRoomVerificationEmail(email, code);
    } catch (error) {
      console.error("Room verification delivery failed:", error instanceof Error ? error.message : "Delivery failed");
    }
    return;
  }
  let logo: ResolvedBrandLogo | undefined;
  let from: string | undefined;

  const customEmail = await getCustomEmail(teamId);

  if (customEmail && teamId) {
    from = customEmail;
    const hasOverride = !!(
      brandContext?.linkBrandId || brandContext?.dataroomBrandId
    );
    if (hasOverride) {
      const brand = await resolveBaseBrand({
        teamId,
        linkBrandId: brandContext?.linkBrandId,
        dataroomBrandId: brandContext?.dataroomBrandId,
        select: { logo: true, hideLogo: true },
      });
      logo = resolveBrandLogo(brand);
    } else {
      logo = await readCachedBrandLogo(teamId);
    }
  }

  const emailTemplate = OtpEmailVerification({
    email,
    code,
    isDataroom,
    logo,
  });

  try {
    await sendEmail({
      from,
      to: email,
      subject: `${code} is your verification code`,
      react: emailTemplate,
      test: process.env.NODE_ENV === "development",
      verify: true,
    });
  } catch (e) {
    console.error(e);
  }
};
