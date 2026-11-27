-- CreateEnum
CREATE TYPE "ReceivableStatus" AS ENUM ('PAGO', 'EM_ABERTO', 'VENCIDO');

-- CreateTable
CREATE TABLE "receivables" (
    "erp_number" INTEGER NOT NULL,
    "customer_code" TEXT NOT NULL,
    "erp_order_number" INTEGER NOT NULL,
    "installment" TEXT NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "issued_on" DATE NOT NULL,
    "due_on" DATE NOT NULL,
    "paid_on" DATE,
    "status" "ReceivableStatus" NOT NULL,
    "erp_updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "receivables_pkey" PRIMARY KEY ("erp_number")
);

