CREATE TYPE "saga_step" AS ENUM ('awaiting_diagnosis', 'in_diagnosis', 'awaiting_quote', 'awaiting_customer', 'awaiting_payment', 'in_execution', 'completed', 'compensated');

CREATE TABLE "service_order_sagas" (
    "order_id" UUID NOT NULL,
    "step" "saga_step" NOT NULL,
    "deadline_at" TIMESTAMPTZ(3),
    "stock_reserved" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "service_order_sagas_pkey" PRIMARY KEY ("order_id")
);

CREATE INDEX "service_order_sagas_deadline_at_idx" ON "service_order_sagas"("deadline_at");

ALTER TABLE "service_order_sagas" ADD CONSTRAINT "service_order_sagas_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "service_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

