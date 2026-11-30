-- Usage tracking: portal page views, and driver report-link opens.

CREATE TABLE "portal_page_views" (
    "id" TEXT NOT NULL,
    "clerk_user_id" TEXT NOT NULL,
    "clerk_org_id" TEXT,
    "role" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_page_views_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "portal_page_views_created_at_idx" ON "portal_page_views"("created_at");
CREATE INDEX "portal_page_views_clerk_user_id_created_at_idx" ON "portal_page_views"("clerk_user_id", "created_at");

ALTER TABLE "driver_weekly_reports_sent" ADD COLUMN "open_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "driver_weekly_reports_sent" ADD COLUMN "first_opened_at" TIMESTAMP(3);
ALTER TABLE "driver_weekly_reports_sent" ADD COLUMN "last_opened_at" TIMESTAMP(3);
