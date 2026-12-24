/** Public star rating. A trader with no reviews is 0, even if a stored average is stale. */
export const publicTraderRating = (
  avgRating: unknown,
  reviewsCount?: number | null
): number => {
  if (reviewsCount === 0) return 0;
  const value = Number(avgRating ?? 0);
  return Number.isFinite(value) ? value : 0;
};

export const liveTraderRating = (stars: number[]): { avgRating: number; reviewsCount: number } => {
  const reviewsCount = stars.length;
  if (!reviewsCount) return { avgRating: 0, reviewsCount: 0 };
  const avg = stars.reduce((sum, star) => sum + star, 0) / reviewsCount;
  return { avgRating: Math.round(avg * 100) / 100, reviewsCount };
};

export type FeaturedRankRow = {
  avgRating: number;
  reviewsCount: number;
  topRated: boolean;
  jobsDoneCount: number;
  createdAt: Date;
};

const rankRating = (row: FeaturedRankRow) => (row.reviewsCount > 0 ? row.avgRating : 0);

/** Highest live rating first. Unrated traders stay behind traders who have reviews. */
export const compareFeaturedTraders = (a: FeaturedRankRow, b: FeaturedRankRow): number =>
  rankRating(b) - rankRating(a) ||
  b.reviewsCount - a.reviewsCount ||
  Number(b.topRated) - Number(a.topRated) ||
  b.jobsDoneCount - a.jobsDoneCount ||
  b.createdAt.getTime() - a.createdAt.getTime();
