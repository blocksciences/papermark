import Stripe from "stripe";

// Both clients intentionally pin the 2024-06-20 API version at runtime —
// the webhook handlers and subscription reads in this tree rely on that
// version's response shape (e.g. current_period_* on subscriptions). The
// installed SDK's types only name newer versions, so the pin is asserted
// through the SDK's version type. Runtime value is unchanged.
type StripeConfigArg = ConstructorParameters<typeof Stripe>[1];
const STRIPE_API_VERSION = "2024-06-20" as unknown as NonNullable<
  NonNullable<StripeConfigArg>["apiVersion"]
>;

const stripeOld = new Stripe(
  process.env.STRIPE_SECRET_KEY_LIVE_OLD ??
    process.env.STRIPE_SECRET_KEY_OLD ??
    "",
  {
    apiVersion: STRIPE_API_VERSION,
    appInfo: {
      name: "Papermark.io",
      version: "0.1.0",
    },
    typescript: true,
  },
);

const stripeNew = new Stripe(
  process.env.STRIPE_SECRET_KEY_LIVE ?? process.env.STRIPE_SECRET_KEY ?? "",
  {
    apiVersion: STRIPE_API_VERSION,
    appInfo: {
      name: "Papermark.io",
      version: "0.1.0",
    },
    typescript: true,
  },
);

export const stripeInstance = (account: boolean = false) => {
  return account ? stripeOld : stripeNew;
};

export async function cancelSubscription(
  customer?: string,
  isOldAccount: boolean = false,
) {
  if (!customer) return;

  try {
    const stripe = stripeInstance(isOldAccount);
    const subscriptionId = await stripe.subscriptions
      .list({
        customer,
      })
      .then((res) => res.data[0].id);

    return await stripe.subscriptions.update(subscriptionId, {
      cancel_at_period_end: true,
      cancellation_details: {
        comment: "Customer deleted their Papermark instance.",
      },
    });
  } catch (error) {
    return;
  }
}
