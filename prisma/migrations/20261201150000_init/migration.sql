CREATE SCHEMA IF NOT EXISTS "public";

CREATE TYPE "service_order_status" AS ENUM ('received', 'in_diagnosis', 'awaiting_approval', 'in_execution', 'finished', 'delivered', 'rejected', 'cancelled');

CREATE TYPE "service_order_item_type" AS ENUM ('service', 'part', 'supply');

CREATE TABLE "service_orders" (
    "id" UUID NOT NULL,
    "status" "service_order_status" NOT NULL DEFAULT 'received',
    "version" INTEGER NOT NULL DEFAULT 0,
    "mechanic_id" INTEGER NOT NULL,
    "mechanic_name" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "customer_name" TEXT NOT NULL,
    "customer_document" TEXT NOT NULL,
    "vehicle_id" TEXT NOT NULL,
    "vehicle_plate" TEXT NOT NULL,
    "vehicle_brand" TEXT NOT NULL,
    "vehicle_model" TEXT NOT NULL,
    "total_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "service_orders_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "service_order_items" (
    "service_order_id" UUID NOT NULL,
    "type" "service_order_item_type" NOT NULL,
    "catalog_item_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_price" DECIMAL(10,2) NOT NULL,

    CONSTRAINT "service_order_items_pkey" PRIMARY KEY ("service_order_id","type","catalog_item_id")
);

CREATE TABLE "service_order_status_history" (
    "id" BIGSERIAL NOT NULL,
    "service_order_id" UUID NOT NULL,
    "previous_status" "service_order_status",
    "new_status" "service_order_status" NOT NULL,
    "user_id" INTEGER,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_order_status_history_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "outbox_messages" (
    "message_id" UUID NOT NULL,
    "sequence" BIGSERIAL NOT NULL,
    "destination" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "saga_id" TEXT NOT NULL,
    "correlation_id" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ(3),

    CONSTRAINT "outbox_messages_pkey" PRIMARY KEY ("message_id")
);

CREATE TABLE "processed_messages" (
    "message_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "processed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_messages_pkey" PRIMARY KEY ("message_id")
);

CREATE INDEX "service_orders_status_created_at_idx" ON "service_orders"("status", "created_at");

CREATE INDEX "service_orders_customer_id_idx" ON "service_orders"("customer_id");

CREATE INDEX "service_order_status_history_service_order_id_created_at_idx" ON "service_order_status_history"("service_order_id", "created_at");

CREATE UNIQUE INDEX "outbox_messages_sequence_key" ON "outbox_messages"("sequence");

CREATE INDEX "outbox_messages_published_at_sequence_idx" ON "outbox_messages"("published_at", "sequence");

ALTER TABLE "service_order_items" ADD CONSTRAINT "service_order_items_service_order_id_fkey" FOREIGN KEY ("service_order_id") REFERENCES "service_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "service_order_status_history" ADD CONSTRAINT "service_order_status_history_service_order_id_fkey" FOREIGN KEY ("service_order_id") REFERENCES "service_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "service_orders" ADD CONSTRAINT "service_orders_total_amount_check" CHECK ("total_amount" >= 0);

ALTER TABLE "service_order_items" ADD CONSTRAINT "service_order_items_quantity_check" CHECK ("quantity" > 0);

ALTER TABLE "service_order_items" ADD CONSTRAINT "service_order_items_unit_price_check" CHECK ("unit_price" >= 0);
