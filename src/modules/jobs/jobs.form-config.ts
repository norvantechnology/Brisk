import { DiscountType, JobQuoteType, SubcategoryPriceEnteredBy } from '@prisma/client';
import { getPlatformSetting } from '../settings/platform-settings.service';

type SubcategoryFlags = {
  id?: string;
  name?: string;
  siteVisitEnabled: boolean;
  siteVisitFee?: number | { toString(): string } | null;
  priceEnabled: boolean;
  priceEnteredBy: SubcategoryPriceEnteredBy | 'CUSTOMER' | 'TRADER';
  qaFormSchema?: unknown;
} | null | undefined;

export type JobFormEntryPoint =
  | 'OFFER'
  | 'HOME_CATEGORY'
  | 'HOME_SUBCATEGORY'
  | 'DIRECT'
  | 'TRADER_PROFILE';

/** Prefer empty string over null for mobile model completeness. */
export const str = (value: string | null | undefined): string =>
  value == null ? '' : String(value);

/**
 * Customer types the job price only when the subcategory says so.
 * Missing subcategory keeps the old default: customer enters the price.
 */
export const customerEntersJobPrice = (
  subcategory?: { priceEnabled?: boolean | null; priceEnteredBy?: string | null } | null
) => {
  const priceEnabled = subcategory?.priceEnabled ?? true;
  const priceEnteredBy = subcategory?.priceEnteredBy ?? SubcategoryPriceEnteredBy.CUSTOMER;
  return priceEnabled && priceEnteredBy === SubcategoryPriceEnteredBy.CUSTOMER;
};

/** Default Job Duration / Size options for Post Job (formConfig.durationOptions). */
export const JOB_DURATION_OPTIONS = [
  { key: '1_HOUR', label: '1 Hours' },
  { key: '2_HOURS', label: '2 Hours' },
  { key: '3_HOURS', label: '3 Hours' },
  { key: 'HALF_DAY', label: 'Half Day' },
  { key: 'FULL_DAY', label: 'Full Day' },
  { key: '2_3_HOURS', label: '2-3 hours' },
] as const;

/** Map duration option key (e.g. 2_HOURS) → display label. Pass-through for labels. */
export const coerceDurationLabel = (value?: string | null): string | null => {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase().replace(/\s+/g, '_');
  const fromKey = JOB_DURATION_OPTIONS.find((o) => o.key === upper);
  if (fromKey) return fromKey.label;
  const fromLabel = JOB_DURATION_OPTIONS.find(
    (o) => o.label.toLowerCase() === trimmed.toLowerCase()
  );
  return fromLabel?.label ?? trimmed;
};

/** Normalize stored/display duration text. Empty → null. Maps option keys to labels. */
export const normalizeDurationLabel = (value?: string | null) => coerceDurationLabel(value);

const durationCandidatesFromInput = (input: {
  durationLabel?: string | null;
  duration?: string | null;
  estimatedDuration?: string | null;
  durationKey?: string | null;
  jobDuration?: string | null;
  jobSize?: string | null;
}): Array<string | null | undefined> => [
  input.durationLabel,
  input.duration,
  input.estimatedDuration,
  input.durationKey,
  input.jobDuration,
  input.jobSize,
];

/** Pull duration from qaFormAnswers when top-level fields are empty. */
export const durationLabelFromQaAnswers = (qaFormAnswers?: unknown): string | null => {
  if (!qaFormAnswers || typeof qaFormAnswers !== 'object' || Array.isArray(qaFormAnswers)) {
    return null;
  }
  const answers = qaFormAnswers as Record<string, unknown>;
  const keys = [
    'durationLabel',
    'duration',
    'estimatedDuration',
    'durationKey',
    'jobDuration',
    'jobSize',
    'job_duration',
    'estimated_duration',
  ];
  for (const key of keys) {
    const raw = answers[key];
    if (typeof raw === 'string') {
      const label = coerceDurationLabel(raw);
      if (label) return label;
    }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const obj = raw as Record<string, unknown>;
      for (const nested of [obj.label, obj.value, obj.key, obj.durationLabel]) {
        if (typeof nested === 'string') {
          const label = coerceDurationLabel(nested);
          if (label) return label;
        }
      }
    }
  }
  return null;
};

/**
 * Accept common mobile keys for job duration.
 * Skips empty strings so prefill `durationLabel: ""` does not hide a real alias value.
 * Returns undefined when no duration fields were sent (update: leave DB unchanged).
 */
export const resolveIncomingDurationLabel = (input: {
  durationLabel?: string | null;
  duration?: string | null;
  estimatedDuration?: string | null;
  durationKey?: string | null;
  jobDuration?: string | null;
  jobSize?: string | null;
  qaFormAnswers?: unknown;
}) => {
  const candidates = durationCandidatesFromInput(input);
  const anyProvided = candidates.some((v) => v !== undefined);
  for (const value of candidates) {
    if (value === undefined) continue;
    const label = coerceDurationLabel(value);
    if (label) return label;
  }
  if (!anyProvided) {
    const fromQa = durationLabelFromQaAnswers(input.qaFormAnswers);
    if (fromQa) return fromQa;
    return undefined;
  }
  const fromQa = durationLabelFromQaAnswers(input.qaFormAnswers);
  return fromQa ?? null;
};

/** Trader/customer display: column first, then QA answers. */
export const resolveStoredDurationLabel = (job: {
  durationLabel?: string | null;
  qaFormAnswers?: unknown;
}): string | null =>
  normalizeDurationLabel(job.durationLabel) ??
  durationLabelFromQaAnswers(job.qaFormAnswers);

/**
 * Site visit fee from subcategory.siteVisitFee (admin/DB).
 * If unset while site visit is enabled, falls back to admin setting `site_visit.default_fee`.
 */
export const resolveSiteVisitFee = (
  subcategory?:
    | SubcategoryFlags
    | Pick<NonNullable<SubcategoryFlags>, 'siteVisitEnabled' | 'siteVisitFee'>
): number => {
  if (!subcategory?.siteVisitEnabled) return 0;
  if (subcategory.siteVisitFee != null && Number(subcategory.siteVisitFee) >= 0) {
    return Number(subcategory.siteVisitFee);
  }
  return getPlatformSetting('site_visit.default_fee');
};

const currencySymbol = (currencyCode: string) =>
  ({ EUR: '€', GBP: '£', USD: '$', INR: '₹' } as Record<string, string>)[currencyCode] ?? currencyCode;

const formatFee = (amount: number, currencyCode: string) => {
  if (!currencyCode || amount <= 0) return '';
  return `${currencySymbol(currencyCode)}${amount.toFixed(2)}`;
};

/**
 * Dynamic offer chip data only — no Figma marketing sentences.
 * Mobile builds banner copy from discountLabel / discountValue / discountType.
 */
export const buildOfferAppliedBanner = (input: {
  discountType?: DiscountType | string | null;
  discountValue?: number | null;
  discountLabel?: string | null;
  currencyCode?: string;
}) => {
  const currencyCode = str(input.currencyCode);
  const symbol = currencyCode ? currencySymbol(currencyCode) : '';
  const value = input.discountValue != null ? Number(input.discountValue) : null;
  let shortLabel = input.discountLabel?.trim() || '';

  if (!shortLabel && value != null) {
    if (input.discountType === DiscountType.PERCENTAGE || input.discountType === 'PERCENTAGE') {
      shortLabel = `${value}%`;
    } else if (input.discountType === DiscountType.FREE_SERVICE || input.discountType === 'FREE_SERVICE') {
      shortLabel = '';
    } else if (symbol) {
      shortLabel = `${symbol}${Number.isInteger(value) ? value : value.toFixed(2)}`;
    } else {
      shortLabel = String(value);
    }
  }

  return {
    title: '',
    message: '',
    discountLabel: shortLabel,
  };
};

const emptyOfferBanner = () => ({
  title: '',
  message: '',
  discountLabel: '',
});

/**
 * Unified Post a New Job show/hide — same shape for every entry point.
 * Returns **flags + DB amounts + navigation keys** only.
 * UI labels / CTAs / marketing copy live on the mobile client (Figma is visual reference only).
 */
export const resolveTimeSlotConfig = (
  subName?: string | null,
  categoryName?: string | null,
  timeSlot?: string | null
) => {
  const isSkipDelivery = Boolean(
    (subName && /skip(\s+hire|\s+delivery|\s+removal|\s+bin)?/i.test(subName)) ||
    (categoryName && /skip(\s+hire|\s+delivery|\s+removal|\s+bin)?/i.test(categoryName)) ||
    (timeSlot &&
      (timeSlot.toUpperCase() === 'ANYTIME' ||
        /8:00\s*-\s*17:00|08:00\s*-\s*17:00/i.test(timeSlot)))
  );

  const fixedTimeSlotLabel = isSkipDelivery ? 'Any time between 8:00 and 17:00' : null;

  const timeSlotConfig = isSkipDelivery
    ? {
        mode: 'SINGLE_FIXED' as const,
        displayText: 'Any time between 8:00 and 17:00',
        timeSlotKey: 'ANYTIME',
        startTime: '08:00',
        endTime: '17:00',
        options: [
          {
            key: 'ANYTIME',
            label: 'Any time between 8:00 and 17:00',
            range: '08:00 - 17:00',
          },
        ],
      }
    : {
        mode: 'SELECTABLE' as const,
        displayText: 'Choose preferred time slot',
        timeSlotKey: null as string | null,
        startTime: null as string | null,
        endTime: null as string | null,
        options: [
          { key: 'MORNING', label: 'Morning', range: '08:00 - 12:00' },
          { key: 'MIDDAY', label: 'Midday', range: '12:00 - 15:00' },
          { key: 'AFTERNOON', label: 'Afternoon', range: '15:00 - 18:00' },
          { key: 'EVENING', label: 'Evening', range: '17:00 - 21:00' },
        ],
      };

  return {
    isSkipDelivery,
    fixedTimeSlotLabel,
    timeSlotConfig,
    timeSlotOptions: timeSlotConfig.options,
  };
};

export const buildJobFormConfig = (input: {
  offerApplied: boolean;
  subcategory?: SubcategoryFlags;
  entryPoint?: JobFormEntryPoint;
  currencyCode?: string;
  offerBanner?: ReturnType<typeof buildOfferAppliedBanner> | null;
}) => {
  const sub = input.subcategory ?? null;
  const qaFormSchema = Array.isArray(sub?.qaFormSchema) ? sub!.qaFormSchema : [];
  const priceEnabled = sub?.priceEnabled ?? true;
  const priceEnteredBy = (sub?.priceEnteredBy ?? SubcategoryPriceEnteredBy.CUSTOMER) as
    | SubcategoryPriceEnteredBy
    | 'CUSTOMER'
    | 'TRADER';
  const customerEntersPrice = customerEntersJobPrice(sub);
  const siteVisitEnabled = Boolean(sub?.siteVisitEnabled);
  const offerApplied = input.offerApplied;
  const entryPoint: JobFormEntryPoint =
    input.entryPoint ?? (offerApplied ? 'OFFER' : 'DIRECT');
  const currencyCode = str(input.currencyCode);
  const siteVisitFeeAmount = siteVisitEnabled ? resolveSiteVisitFee(sub) : 0;
  const siteVisitFeeFormatted = formatFee(siteVisitFeeAmount, currencyCode);

  const showBudgetForRemote = customerEntersPrice;
  // Offer jobs pay after location only when the customer enters the price,
  // or when a site-visit fee is charged. Trader-priced jobs wait for a quote.
  const payAfterLocation =
    (siteVisitEnabled && siteVisitFeeAmount > 0) || (offerApplied && customerEntersPrice);

  const { fixedTimeSlotLabel, timeSlotConfig } = resolveTimeSlotConfig(sub?.name);


  const quoteTypeOptions = [
    {
      key: JobQuoteType.REMOTE,
      label: '',
      description: '',
      icon: 'remote' as const,
      available: true,
      feeAmount: 0,
      feeFormatted: '',
      feeCurrency: currencyCode,
      showMinBudget: showBudgetForRemote,
      showMaxBudget: showBudgetForRemote,
      showSiteVisitFee: false,
    },
    {
      key: JobQuoteType.ONSITE,
      label: '',
      description: '',
      icon: 'onsite' as const,
      available: siteVisitEnabled,
      feeAmount: siteVisitFeeAmount,
      feeFormatted: siteVisitFeeFormatted,
      feeCurrency: currencyCode,
      showMinBudget: false,
      showMaxBudget: false,
      showSiteVisitFee: siteVisitEnabled && siteVisitFeeAmount > 0,
    },
  ];

  const nextAfterLocation = payAfterLocation ? 'SITE_VISIT_PAY_FEE' : 'WAITING_FOR_QUOTES';

  const offerBanner =
    offerApplied && input.offerBanner
      ? {
          title: '',
          message: '',
          discountLabel: str(input.offerBanner.discountLabel),
        }
      : emptyOfferBanner();

  return {
    entryPoint,
    offerApplied,
    showOfferBanner: offerApplied,
    offerBanner,
    showQuoteType: true,
    quoteTypeOptions,
    defaultQuoteType: siteVisitEnabled ? JobQuoteType.ONSITE : JobQuoteType.REMOTE,
    quoteTypeLocked: '',
    showBudgetRange: showBudgetForRemote,
    showMinBudget: showBudgetForRemote,
    showMaxBudget: showBudgetForRemote,
    budgetRequired: false,
    budgetCurrencyCode: currencyCode,
    budgetCurrencySymbol: currencyCode ? currencySymbol(currencyCode) : '',
    budgetVisibleForQuoteTypes: showBudgetForRemote ? [JobQuoteType.REMOTE] : ([] as JobQuoteType[]),
    visibilityByQuoteType: {
      REMOTE: {
        showMinBudget: showBudgetForRemote,
        showMaxBudget: showBudgetForRemote,
        showBudgetRange: showBudgetForRemote,
        showSiteVisitFee: false,
        nextAfterLocation: payAfterLocation ? 'SITE_VISIT_PAY_FEE' : 'WAITING_FOR_QUOTES',
      },
      ONSITE: {
        showMinBudget: false,
        showMaxBudget: false,
        showBudgetRange: false,
        showSiteVisitFee: siteVisitEnabled && siteVisitFeeAmount > 0,
        nextAfterLocation: 'SITE_VISIT_PAY_FEE',
      },
    },
    showSiteVisitFee: false,
    siteVisitFee: {
      amount: siteVisitFeeAmount,
      currencyCode,
      formatted: siteVisitFeeFormatted,
      label: '',
      note: '',
      enabled: siteVisitEnabled,
    },
    showServiceCharge: false,
    serviceChargeRequired: false,
    showSiteVisit: siteVisitEnabled,
    siteVisitEnabled,
    showQaForm: qaFormSchema.length > 0,
    qaFormSchema,
    showImageUpload: true,
    imageUploadPurpose: 'job_photo',
    maxImages: 10,
    fixedTimeSlotLabel,
    timeSlotConfig,
    timeSlotOptions: timeSlotConfig.options,
    durationOptions: JOB_DURATION_OPTIONS.map((option) => ({
      key: option.key,
      label: option.label,
    })),
    priceEnabled,
    priceEnteredBy,
    /**
     * Default flow = REMOTE (waiting for quotes).
     * When user selects Site Visit / ONSITE, use visibilityByQuoteType.ONSITE.nextAfterLocation
     * and the ONSITE flow (SITE_VISIT_PAY_FEE) — do not use this list alone when siteVisitEnabled.
     */
    flowSteps: payAfterLocation
      ? [
          { key: 'POST_NEW_JOB' },
          { key: 'CHOOSE_LOCATION' },
          { key: 'SITE_VISIT_PAY_FEE' },
          { key: 'SUCCESS' },
        ]
      : [
          { key: 'POST_NEW_JOB' },
          { key: 'CHOOSE_LOCATION' },
          { key: 'WAITING_FOR_QUOTES' },
          { key: 'SUCCESS' },
        ],
    nextAfterJobForm: 'CHOOSE_LOCATION',
    nextAfterLocation,
    addressesPath: 'GET /addresses',
    createAddressPath: 'POST /addresses',
    /**
     * Select Location: saved addresses and current location are suggestions only.
     * The job keeps no service address until the customer confirms one.
     */
    locationSelection: {
      required: true,
      preselectDefaultAddress: false,
      savedAddressesAreSuggestions: true,
      currentLocationRequiresConfirmation: true,
      mapUsesSelectedServiceAddress: true,
      locationPathTemplate: '/jobs/{jobId}/location',
    },
    payScreen: {
      viewJobPathTemplate: '/jobs/{jobId}',
    },
  };
};

export type JobFormConfig = ReturnType<typeof buildJobFormConfig>;

/** Complete nextJobPrefill — every key always present for mobile models. */
export const buildNextJobPrefill = (input: {
  claimId?: string | null;
  offerId: string;
  traderId?: string | null;
  categoryId?: string | null;
  categoryIds?: string[];
  subcategoryId?: string | null;
  subcategoryIds?: string[];
  ctaAction?: string | null;
  offerApplied?: boolean;
  bannerTitle?: string | null;
  bannerSubtitle?: string | null;
  bannerMessage?: string | null;
  discountLabel?: string | null;
  bannerImageUrl?: string | null;
  title?: string | null;
  quoteType?: JobQuoteType | string | null;
  formConfig: JobFormConfig;
}) => {
  const fc = input.formConfig;
  const siteVisit = fc.siteVisitFee;
  return {
    claimId: input.claimId || null,
    appliedTraderOfferId: input.offerId || null,
    offerId: input.offerId || null,
    traderId: input.traderId || null,
    categoryId: input.categoryId || null,
    categoryIds: input.categoryIds ?? [],
    subcategoryId: input.subcategoryId || null,
    subcategoryIds: input.subcategoryIds ?? [],
    ctaAction: str(input.ctaAction),
    offerApplied: Boolean(input.offerApplied ?? true),
    bannerTitle: str(input.bannerTitle),
    bannerSubtitle: str(input.bannerSubtitle),
    bannerMessage: '',
    discountLabel: str(input.discountLabel),
    bannerImageUrl: str(input.bannerImageUrl),
    title: str(input.title),
    quoteType: (input.quoteType as string) || fc.defaultQuoteType,
    showQuoteType: fc.showQuoteType,
    showMinBudget: fc.showMinBudget,
    showMaxBudget: fc.showMaxBudget,
    showBudgetRange: fc.showBudgetRange,
    showSiteVisitFee: fc.showSiteVisitFee,
    siteVisitEnabled: fc.siteVisitEnabled,
    siteVisitFeeAmount: siteVisit.amount,
    siteVisitFeeFormatted: siteVisit.formatted,
    siteVisitFeeCurrency: siteVisit.currencyCode,
    siteVisitFee: siteVisit,
    visibilityByQuoteType: fc.visibilityByQuoteType,
    minBudget: null as number | null,
    maxBudget: null as number | null,
    timeSlot: fc.timeSlotConfig?.mode === 'SINGLE_FIXED' ? 'ANYTIME' : '',
    durationLabel: '',
    phoneNumber: '',
    additionalName: '',
    description: '',
    photoUrls: [] as string[],
  };
};

export const resolveQuoteTypeForCreate = (input: {
  quoteType?: JobQuoteType | null;
  formDefault: JobQuoteType;
  /** When true, force ONSITE so Site Visit jobs never save as REMOTE. */
  siteVisitIntent?: boolean;
}): JobQuoteType => {
  if (input.siteVisitIntent) return JobQuoteType.ONSITE;
  return input.quoteType ?? input.formDefault;
};

/** Resolve Site Visit intent from quoteType + any of the boolean aliases. */
export const resolveSiteVisitIntent = (input: {
  quoteType?: JobQuoteType | string | null;
  siteVisitRequested?: boolean | null;
  siteVisit?: boolean | null;
  isSiteVisit?: boolean | null;
}): boolean => {
  if (input.quoteType === JobQuoteType.ONSITE || input.quoteType === 'ONSITE') return true;
  if (input.siteVisitRequested === true) return true;
  if (input.siteVisit === true) return true;
  if (input.isSiteVisit === true) return true;
  return false;
};
