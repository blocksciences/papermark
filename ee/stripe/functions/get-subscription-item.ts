import Stripe from "stripe";

import { stripeInstance } from "..";

export interface SubscriptionDiscount {
  couponId: string;
  percentOff?: number;
  amountOff?: number;
  duration: string;
  durationInMonths?: number;
  valid: boolean;
  end?: number;
}

export default async function getSubscriptionItem(
  subscriptionId: string,
  isOldAccount: boolean,
) {
  const stripe = stripeInstance(isOldAccount);
  const subscription = await stripe.subscriptions.retrieve(subscriptionId, {
    expand: ["discount.coupon"],
  });
  const subscriptionItem = subscription.items.data[0];

  // The clients pin API version 2024-06-20 (see ee/stripe/index.ts), whose
  // subscription shape carries `discount` and `current_period_*`; the
  // installed SDK's types describe a newer shape, so read the legacy
  // fields through a narrow cast. Runtime values are unchanged.
  const legacy = subscription as unknown as {
    discount?: { coupon: Stripe.Coupon; end: number | null } | null;
    current_period_start: number;
    current_period_end: number;
  };

  // Extract discount information if available
  let discount: SubscriptionDiscount | null = null;
  if (legacy.discount && legacy.discount.coupon) {
    const coupon = legacy.discount.coupon;
    discount = {
      couponId: coupon.id,
      percentOff: coupon.percent_off || undefined,
      amountOff: coupon.amount_off || undefined,
      duration: coupon.duration,
      durationInMonths: coupon.duration_in_months || undefined,
      valid: coupon.valid,
      end: legacy.discount.end || undefined,
    };
  }

  return {
    id: subscriptionItem.id,
    currentPeriodStart: legacy.current_period_start,
    currentPeriodEnd: legacy.current_period_end,
    discount,
  };
}
