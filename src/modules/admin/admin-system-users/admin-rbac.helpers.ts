export const toRoleSlug = (name: string) =>
  name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

export const uniqueStrings = (values: Array<string | null | undefined>) =>
  [...new Set(values.map((value) => value?.trim()).filter((value): value is string => Boolean(value)))];

export const mergePermissionKeys = (roleKeys: string[], extraKeys: string[]) =>
  uniqueStrings([...roleKeys, ...extraKeys]).sort();

export const isLastActiveSuperAdmin = (activeSuperAdminCount: number, targetIsActiveSuperAdmin: boolean) =>
  targetIsActiveSuperAdmin && activeSuperAdminCount <= 1;
