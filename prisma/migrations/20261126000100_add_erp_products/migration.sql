-- CreateTable
CREATE TABLE "products" (
    "erp_code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "list_price_cents" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL,
    "erp_updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("erp_code")
);

