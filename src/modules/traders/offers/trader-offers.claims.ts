export type TraderOfferClaimRow = {
  id: string;
  claimedAt: Date;
  status?: string;
  user: {
    id: string;
    fullName?: string | null;
    email: string;
    profilePhotoUrl: string | null;
  };
};

export const serializeTraderOfferClaim = (claim: TraderOfferClaimRow) => ({
  id: claim.id,
  claimedAt: claim.claimedAt.toISOString(),
  ...(claim.status ? { status: claim.status } : {}),
  customer: {
    id: claim.user.id,
    fullName: claim.user.fullName ?? null,
    email: claim.user.email,
    profilePhotoUrl: claim.user.profilePhotoUrl ?? null,
  },
});

export const groupTraderOfferClaims = (offerIds: string[], claims: Array<TraderOfferClaimRow & { offerId: string }>) => {
  const grouped = new Map<string, ReturnType<typeof serializeTraderOfferClaim>[]>();
  offerIds.forEach((id) => grouped.set(id, []));
  claims.forEach((claim) => {
    const list = grouped.get(claim.offerId);
    if (list) list.push(serializeTraderOfferClaim(claim));
  });
  return grouped;
};
