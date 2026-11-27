-- CreateEnum
CREATE TYPE "CustomerStatus" AS ENUM ('ATIVO', 'BLOQUEADO', 'INATIVO');

-- CreateTable
CREATE TABLE "customers" (
    "erp_code" TEXT NOT NULL,
    "company_name" TEXT NOT NULL,
    "cnpj" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "segment" TEXT NOT NULL,
    "credit_limit_cents" INTEGER NOT NULL,
    "seller_code" TEXT NOT NULL,
    "registered_on" DATE NOT NULL,
    "status" "CustomerStatus" NOT NULL,
    "erp_updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("erp_code")
);

