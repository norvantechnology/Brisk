-- Admin Panel roles and permissions.

ALTER TABLE "admin_users" ADD COLUMN IF NOT EXISTS "staff_role_id" UUID;

CREATE TABLE IF NOT EXISTS "admin_permissions" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "module" TEXT NOT NULL,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "admin_permissions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "admin_permissions_key_key" ON "admin_permissions"("key");
CREATE INDEX IF NOT EXISTS "admin_permissions_module_idx" ON "admin_permissions"("module");

CREATE TABLE IF NOT EXISTS "admin_roles" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "is_super_admin" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "admin_roles_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "admin_roles_slug_key" ON "admin_roles"("slug");

CREATE TABLE IF NOT EXISTS "admin_role_permissions" (
    "role_id" UUID NOT NULL,
    "permission_id" UUID NOT NULL,
    CONSTRAINT "admin_role_permissions_pkey" PRIMARY KEY ("role_id","permission_id")
);

CREATE INDEX IF NOT EXISTS "admin_role_permissions_permission_id_idx" ON "admin_role_permissions"("permission_id");
CREATE INDEX IF NOT EXISTS "admin_users_staff_role_id_idx" ON "admin_users"("staff_role_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'admin_role_permissions_role_id_fkey'
  ) THEN
    ALTER TABLE "admin_role_permissions"
      ADD CONSTRAINT "admin_role_permissions_role_id_fkey"
      FOREIGN KEY ("role_id") REFERENCES "admin_roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'admin_role_permissions_permission_id_fkey'
  ) THEN
    ALTER TABLE "admin_role_permissions"
      ADD CONSTRAINT "admin_role_permissions_permission_id_fkey"
      FOREIGN KEY ("permission_id") REFERENCES "admin_permissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'admin_users_staff_role_id_fkey'
  ) THEN
    ALTER TABLE "admin_users"
      ADD CONSTRAINT "admin_users_staff_role_id_fkey"
      FOREIGN KEY ("staff_role_id") REFERENCES "admin_roles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
