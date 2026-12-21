import { prisma } from '../../../config/database';
import { NotFoundError, ConflictError, BadRequestError } from '../../../utils/errors';
import {
  CategoryQueryFilters,
  SubcategoryQueryFilters,
  CreateCategoryInput,
  UpdateCategoryInput,
  CreateSubcategoryInput,
  UpdateSubcategoryInput,
} from './admin-categories.types';
import { ActorType, Prisma } from '@prisma/client';
import { serializeCategory, serializeSubcategory } from '../../categories/categories.serializers';
import { buildListOrderBy, resolveSortDir, type SortDir } from '../../../utils/list-sort';

// ==========================================
// CATEGORY MASTER SERVICES
// ==========================================

const CATEGORY_SORT_MAP: Record<string, (dir: SortDir) => Prisma.CategoryOrderByWithRelationInput> = {
  name: (dir) => ({ name: dir }),
  categoryCode: (dir) => ({ categoryCode: dir }),
  urlSlug: (dir) => ({ urlSlug: dir }),
  displayOrder: (dir) => ({ displayOrder: dir }),
  status: (dir) => ({ status: dir }),
  featured: (dir) => ({ featured: dir }),
  subCategoriesCount: (dir) => ({ subcategories: { _count: dir } }),
  tradersCount: (dir) => ({ traders: { _count: dir } }),
  jobsCount: (dir) => ({ jobs: { _count: dir } }),
  createdAt: (dir) => ({ createdAt: dir }),
  updatedAt: (dir) => ({ updatedAt: dir }),
};

const SUBCATEGORY_SORT_MAP: Record<string, (dir: SortDir) => Prisma.SubcategoryOrderByWithRelationInput> = {
  name: (dir) => ({ name: dir }),
  code: (dir) => ({ code: { sort: dir, nulls: 'last' } }),
  urlSlug: (dir) => ({ urlSlug: dir }),
  categoryName: (dir) => ({ category: { name: dir } }),
  serviceType: (dir) => ({ serviceType: { sort: dir, nulls: 'last' } }),
  featured: (dir) => ({ featured: dir }),
  status: (dir) => ({ status: dir }),
  siteVisitEnabled: (dir) => ({ siteVisitEnabled: dir }),
  siteVisitFee: (dir) => ({ siteVisitFee: { sort: dir, nulls: 'last' } }),
  priceEnabled: (dir) => ({ priceEnabled: dir }),
  priceEnteredBy: (dir) => ({ priceEnteredBy: dir }),
  jobsCount: (dir) => ({ jobs: { _count: dir } }),
  createdAt: (dir) => ({ createdAt: dir }),
  updatedAt: (dir) => ({ updatedAt: dir }),
};

export const listCategories = async (filters: CategoryQueryFilters) => {
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.max(1, Math.min(100, Number(filters.limit) || 10));
  const skip = (page - 1) * limit;

  const where: Prisma.CategoryWhereInput = {};

  if (filters.search) {
    const search = filters.search.trim();
    where.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      { categoryCode: { contains: search, mode: 'insensitive' } },
      { urlSlug: { contains: search, mode: 'insensitive' } },
    ];
  }

  if (filters.status) {
    where.status = filters.status;
  }

  if (filters.featured !== undefined) {
    where.featured = String(filters.featured) === 'true';
  }

  const orderBy = buildListOrderBy<Prisma.CategoryOrderByWithRelationInput>(
    filters.sortBy,
    filters.sortOrder,
    CATEGORY_SORT_MAP,
    { sortBy: 'createdAt', sortOrder: resolveSortDir(filters.sortOrder) },
    { id: 'asc' }
  );

  const [total, categories] = await Promise.all([
    prisma.category.count({ where }),
    prisma.category.findMany({
      where,
      skip,
      take: limit,
      orderBy,
      include: {
        _count: {
          select: {
            subcategories: true,
            traders: true,
            jobs: true,
          },
        },
      },
    }),
  ]);

  const formattedCategories = categories.map((cat) =>
    serializeCategory(cat, {
      subCategoriesCount: cat._count.subcategories,
      tradersCount: cat._count.traders,
      jobsCount: cat._count.jobs,
    })
  );

  return {
    meta: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
    categories: formattedCategories,
  };
};

export const getCategoryById = async (id: string) => {
  const category = await prisma.category.findUnique({
    where: { id },
    include: {
      subcategories: {
        orderBy: { name: 'asc' },
      },
      _count: {
        select: {
          traders: true,
          jobs: true,
          subcategories: true,
        },
      },
    },
  });

  if (!category) {
    throw new NotFoundError('Category not found.');
  }

  return serializeCategory(category, {
    subCategoriesCount: category._count.subcategories,
    tradersCount: category._count.traders,
    jobsCount: category._count.jobs,
    subcategories: category.subcategories.map((sub) =>
      serializeSubcategory(sub, {
        parentCategory: {
          id: category.id,
          name: category.name,
          categoryCode: category.categoryCode,
        },
      })
    ),
  });
};

export const createCategory = async (adminId: string, adminLabel: string, input: CreateCategoryInput) => {
  const existingCode = await prisma.category.findUnique({
    where: { categoryCode: input.categoryCode },
  });
  if (existingCode) {
    throw new ConflictError('Category code already exists.');
  }

  const existingSlug = await prisma.category.findUnique({
    where: { urlSlug: input.urlSlug },
  });
  if (existingSlug) {
    throw new ConflictError('URL slug already exists.');
  }

  const { iconUrl, icon, bannerImageUrl, bannerImage, imageUrl, image, iconName, ...restInput } = input as any;
  const resolvedIcon = iconUrl !== undefined ? iconUrl : icon !== undefined ? icon : iconName ?? null;
  const resolvedBanner =
    bannerImageUrl !== undefined
      ? bannerImageUrl
      : bannerImage !== undefined
      ? bannerImage
      : imageUrl !== undefined
      ? imageUrl
      : image ?? null;
  const dataToSave: Prisma.CategoryCreateInput = {
    ...restInput,
    iconName: resolvedIcon,
    bannerImageUrl: resolvedBanner,
  };
  const category = await prisma.category.create({
    data: dataToSave,
  });

  await prisma.auditLog.create({
    data: {
      eventType: 'CATEGORY_CREATED',
      actorType: ActorType.ADMIN,
      actorId: adminId,
      actorLabel: adminLabel,
      subjectType: 'Category',
      subjectId: category.id,
      description: `Created Master Category: "${category.name}" (${category.categoryCode}).`,
    },
  });

  return serializeCategory(category);
};

export const updateCategory = async (
  adminId: string,
  adminLabel: string,
  id: string,
  input: UpdateCategoryInput
) => {
  const existing = await prisma.category.findUnique({ where: { id } });
  if (!existing) {
    throw new NotFoundError('Category not found.');
  }

  if (input.categoryCode && input.categoryCode !== existing.categoryCode) {
    const codeConflict = await prisma.category.findUnique({ where: { categoryCode: input.categoryCode } });
    if (codeConflict) throw new ConflictError('Category code already in use.');
  }

  if (input.urlSlug && input.urlSlug !== existing.urlSlug) {
    const slugConflict = await prisma.category.findUnique({ where: { urlSlug: input.urlSlug } });
    if (slugConflict) throw new ConflictError('URL slug already in use.');
  }

  const { iconUrl, icon, bannerImageUrl, bannerImage, imageUrl, image, iconName, ...restInput } = input as any;
  const dataToSave: Prisma.CategoryUpdateInput = {
    ...restInput,
  };
  const resolvedIcon = iconUrl !== undefined ? iconUrl : icon !== undefined ? icon : iconName;
  if (resolvedIcon !== undefined) {
    dataToSave.iconName = resolvedIcon;
  }
  const resolvedBanner =
    bannerImageUrl !== undefined
      ? bannerImageUrl
      : bannerImage !== undefined
      ? bannerImage
      : imageUrl !== undefined
      ? imageUrl
      : image;
  if (resolvedBanner !== undefined) {
    dataToSave.bannerImageUrl = resolvedBanner;
  }
  const updatedCategory = await prisma.category.update({
    where: { id },
    data: dataToSave,
  });

  await prisma.auditLog.create({
    data: {
      eventType: 'CATEGORY_UPDATED',
      actorType: ActorType.ADMIN,
      actorId: adminId,
      actorLabel: adminLabel,
      subjectType: 'Category',
      subjectId: id,
      description: `Updated Master Category: "${updatedCategory.name}".`,
    },
  });

  return serializeCategory(updatedCategory);
};

export const deleteCategory = async (adminId: string, adminLabel: string, id: string) => {
  const category = await prisma.category.findUnique({
    where: { id },
    include: {
      _count: {
        select: {
          subcategories: true,
          jobs: true,
        },
      },
    },
  });

  if (!category) {
    throw new NotFoundError('Category not found.');
  }

  if (category._count.subcategories > 0) {
    throw new BadRequestError(`Cannot delete category: it has ${category._count.subcategories} dependent sub-categories.`);
  }

  if (category._count.jobs > 0) {
    throw new BadRequestError(`Cannot delete category: it has ${category._count.jobs} associated jobs.`);
  }

  await prisma.category.delete({ where: { id } });

  await prisma.auditLog.create({
    data: {
      eventType: 'CATEGORY_DELETED',
      actorType: ActorType.ADMIN,
      actorId: adminId,
      actorLabel: adminLabel,
      subjectType: 'Category',
      subjectId: id,
      description: `Deleted Master Category: "${category.name}".`,
    },
  });
};

// ==========================================
// SUB-CATEGORY MASTER SERVICES (Screenshot 4)
// ==========================================

export const listSubcategories = async (filters: SubcategoryQueryFilters) => {
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.max(1, Math.min(100, Number(filters.limit) || 10));
  const skip = (page - 1) * limit;

  const where: Prisma.SubcategoryWhereInput = {};

  if (filters.search) {
    const search = filters.search.trim();
    where.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      { code: { contains: search, mode: 'insensitive' } },
      { urlSlug: { contains: search, mode: 'insensitive' } },
    ];
  }

  if (filters.categoryId) {
    where.categoryId = filters.categoryId;
  }

  if (filters.status) {
    where.status = filters.status;
  }

  if (filters.featured !== undefined) {
    where.featured = String(filters.featured) === 'true';
  }

  const subOrderBy = buildListOrderBy<Prisma.SubcategoryOrderByWithRelationInput>(
    filters.sortBy,
    filters.sortOrder,
    SUBCATEGORY_SORT_MAP,
    { sortBy: 'createdAt', sortOrder: resolveSortDir(filters.sortOrder) },
    { id: 'asc' }
  );

  const [total, subcategories] = await Promise.all([
    prisma.subcategory.count({ where }),
    prisma.subcategory.findMany({
      where,
      skip,
      take: limit,
      orderBy: subOrderBy,
      include: {
        category: {
          select: {
            id: true,
            name: true,
            categoryCode: true,
          },
        },
        _count: {
          select: {
            jobs: true,
          },
        },
      },
    }),
  ]);

  const formattedSubcategories = subcategories.map((sub, index) =>
    serializeSubcategory(sub, {
      rowNumber: skip + index + 1,
      parentCategory: {
        id: sub.category.id,
        name: sub.category.name,
        categoryCode: sub.category.categoryCode,
      },
      jobsCount: sub._count.jobs,
    })
  );

  return {
    meta: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
    subcategories: formattedSubcategories,
  };
};

export const getSubcategoryById = async (id: string) => {
  const subcategory = await prisma.subcategory.findUnique({
    where: { id },
    include: {
      category: {
        select: {
          id: true,
          name: true,
          categoryCode: true,
          urlSlug: true,
        },
      },
      _count: {
        select: {
          jobs: true,
        },
      },
    },
  });

  if (!subcategory) {
    throw new NotFoundError('Sub-category not found.');
  }

  return serializeSubcategory(subcategory, {
    parentCategory: {
      id: subcategory.category.id,
      name: subcategory.category.name,
      categoryCode: subcategory.category.categoryCode,
    },
    jobsCount: subcategory._count.jobs,
  });
};

export const createSubcategory = async (adminId: string, adminLabel: string, input: CreateSubcategoryInput) => {
  const categoryExists = await prisma.category.findUnique({ where: { id: input.categoryId } });
  if (!categoryExists) {
    throw new NotFoundError('Parent Category not found.');
  }

  const {
    qaFormSchema,
    image,
    icon,
    bannerImage,
    trendingImage,
    imageUrl,
    iconUrl,
    bannerImageUrl,
    trendingImageUrl,
    featured,
    isTrendingNow,
    ...rest
  } = input;
  const resolvedImageUrl = imageUrl !== undefined ? imageUrl : image;
  const resolvedIconUrl = iconUrl !== undefined ? iconUrl : icon;
  const resolvedBannerImageUrl = bannerImageUrl !== undefined ? bannerImageUrl : bannerImage;
  const resolvedTrendingImageUrl = trendingImageUrl !== undefined ? trendingImageUrl : trendingImage;
  const resolvedFeatured = isTrendingNow !== undefined ? isTrendingNow : featured;

  const subcategory = await prisma.subcategory.create({
    data: {
      ...rest,
      ...(resolvedFeatured !== undefined ? { featured: resolvedFeatured } : {}),
      ...(resolvedImageUrl !== undefined ? { imageUrl: resolvedImageUrl } : {}),
      ...(resolvedIconUrl !== undefined ? { iconUrl: resolvedIconUrl } : {}),
      ...(resolvedBannerImageUrl !== undefined ? { bannerImageUrl: resolvedBannerImageUrl } : {}),
      ...(resolvedTrendingImageUrl !== undefined ? { trendingImageUrl: resolvedTrendingImageUrl } : {}),
      qaFormSchema: qaFormSchema === null ? Prisma.JsonNull : qaFormSchema ?? undefined,
    },
    include: {
      category: {
        select: { id: true, name: true, categoryCode: true },
      },
    },
  });

  await prisma.auditLog.create({
    data: {
      eventType: 'SUBCATEGORY_CREATED',
      actorType: ActorType.ADMIN,
      actorId: adminId,
      actorLabel: adminLabel,
      subjectType: 'Subcategory',
      subjectId: subcategory.id,
      description: `Created Sub-Category: "${subcategory.name}" under "${subcategory.category.name}".`,
    },
  });

  return serializeSubcategory(subcategory, {
    parentCategory: {
      id: subcategory.category.id,
      name: subcategory.category.name,
      categoryCode: subcategory.category.categoryCode,
    },
  });
};

export const updateSubcategory = async (
  adminId: string,
  adminLabel: string,
  id: string,
  input: UpdateSubcategoryInput
) => {
  const existing = await prisma.subcategory.findUnique({ where: { id } });
  if (!existing) {
    throw new NotFoundError('Sub-category not found.');
  }

  if (input.categoryId && input.categoryId !== existing.categoryId) {
    const parentCategory = await prisma.category.findUnique({ where: { id: input.categoryId } });
    if (!parentCategory) throw new NotFoundError('Parent Category not found.');
  }

  const {
    qaFormSchema,
    image,
    icon,
    bannerImage,
    trendingImage,
    imageUrl,
    iconUrl,
    bannerImageUrl,
    trendingImageUrl,
    featured,
    isTrendingNow,
    ...rest
  } = input;
  const resolvedImageUrl = imageUrl !== undefined ? imageUrl : image;
  const resolvedIconUrl = iconUrl !== undefined ? iconUrl : icon;
  const resolvedBannerImageUrl = bannerImageUrl !== undefined ? bannerImageUrl : bannerImage;
  const resolvedTrendingImageUrl = trendingImageUrl !== undefined ? trendingImageUrl : trendingImage;
  const resolvedFeatured = isTrendingNow !== undefined ? isTrendingNow : featured;

  const updatedSubcategory = await prisma.subcategory.update({
    where: { id },
    data: {
      ...rest,
      ...(resolvedFeatured !== undefined ? { featured: resolvedFeatured } : {}),
      ...(resolvedImageUrl !== undefined ? { imageUrl: resolvedImageUrl } : {}),
      ...(resolvedIconUrl !== undefined ? { iconUrl: resolvedIconUrl } : {}),
      ...(resolvedBannerImageUrl !== undefined ? { bannerImageUrl: resolvedBannerImageUrl } : {}),
      ...(resolvedTrendingImageUrl !== undefined ? { trendingImageUrl: resolvedTrendingImageUrl } : {}),
      ...(qaFormSchema !== undefined
        ? { qaFormSchema: qaFormSchema === null ? Prisma.JsonNull : qaFormSchema }
        : {}),
    },
    include: {
      category: { select: { id: true, name: true, categoryCode: true } },
    },
  });

  await prisma.auditLog.create({
    data: {
      eventType: 'SUBCATEGORY_UPDATED',
      actorType: ActorType.ADMIN,
      actorId: adminId,
      actorLabel: adminLabel,
      subjectType: 'Subcategory',
      subjectId: id,
      description: `Updated Sub-Category: "${updatedSubcategory.name}".`,
    },
  });

  return serializeSubcategory(updatedSubcategory, {
    parentCategory: {
      id: updatedSubcategory.category.id,
      name: updatedSubcategory.category.name,
      categoryCode: updatedSubcategory.category.categoryCode,
    },
  });
};

// ==========================================
// DROPDOWN HELPERS (no pagination, alphabetic)
// ==========================================

export const listCategoriesDropdown = async () => {
  const categories = await prisma.category.findMany({
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      categoryCode: true,
      status: true,
    },
  });
  return categories;
};

export const listSubcategoriesDropdown = async (categoryId?: string) => {
  const subcategories = await prisma.subcategory.findMany({
    where: categoryId ? { categoryId } : undefined,
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      code: true,
      status: true,
      categoryId: true,
      category: {
        select: { id: true, name: true, categoryCode: true },
      },
    },
  });
  return subcategories;
};

export const deleteSubcategory = async (adminId: string, adminLabel: string, id: string) => {
  const subcategory = await prisma.subcategory.findUnique({
    where: { id },
  });

  if (!subcategory) {
    throw new NotFoundError('Sub-category not found.');
  }

  // Null-out subcategoryId on any jobs referencing this sub-category before deleting,
  // since Job.subcategoryId has no onDelete cascade in the DB schema.
  await prisma.$transaction(async (tx) => {
    await tx.job.updateMany({
      where: { subcategoryId: id },
      data: { subcategoryId: null },
    });
    await tx.subcategory.delete({ where: { id } });
  });

  await prisma.auditLog.create({
    data: {
      eventType: 'SUBCATEGORY_DELETED',
      actorType: ActorType.ADMIN,
      actorId: adminId,
      actorLabel: adminLabel,
      subjectType: 'Subcategory',
      subjectId: id,
      description: `Deleted Sub-Category: "${subcategory.name}".`,
    },
  });
};
