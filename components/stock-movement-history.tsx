"use client";

import Link from "next/link";
import { useState } from "react";
import { useLocale } from "@/components/locale-provider";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { useFarmProducts, useInventoryMovementPage } from "@/hooks/use-operations";
import { formatDate, todayIso } from "@/lib/format";

const MOVEMENT_LABELS: Record<string, string> = {
  OPENING_BALANCE: "Opening balance",
  STOCK_IN: "Stock added",
  USAGE: "Product used",
  ADJUSTMENT_IN: "Stock adjustment",
  ADJUSTMENT_OUT: "Stock adjustment",
  DAMAGED_OR_EXPIRED: "Damaged or expired",
  RETURN_TO_STOCK: "Returned to stock",
  REVERSAL: "Stock reversal",
};
const peso = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" });

export function StockMovementHistory({ initialProductId }: { initialProductId?: number }) {
  const { display } = useLocale();
  const [productId, setProductId] = useState(initialProductId);
  const [page, setPage] = useState(0);
  const { data: products } = useFarmProducts(true);
  const names = new Map(products?.map(product => [product.id, product]));
  const { data, isPending, isError, refetch } = useInventoryMovementPage({ page, size: 20, productId });

  return (
    <section aria-label={display("Stock movement history")} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{display("Stock movement history")}</h2>
        <NativeSelect aria-label={display("Filter stock movements by product")} selectClassName="min-h-11" value={productId ?? "all"} onChange={event => {
          setProductId(event.target.value === "all" ? undefined : Number(event.target.value));
          setPage(0);
        }}>
          <option value="all">{display("All products")}</option>
          {productId != null && !names.has(productId) && <option value={productId}>{display("Product")} #{productId}</option>}
          {products?.map(product => <option key={product.id} value={product.id}>{product.brandName}</option>)}
        </NativeSelect>
      </div>
      {isPending && <p role="status" className="text-sm text-muted-foreground">{display("Loading stock movements…")}</p>}
      {isError && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
        {display("Could not load stock movements.")}
        <Button type="button" variant="outline" onClick={() => void refetch()}>{display("Try again")}</Button>
      </div>}
      {data?.items.length === 0 && <p className="rounded-xl border border-dashed p-6 text-sm text-muted-foreground">{display("No stock movements match this view.")}</p>}
      {!!data?.items.length && <ul className="divide-y overflow-hidden rounded-xl border bg-card">
        {data.items.map(movement => {
          const product = names.get(movement.farmProductId);
          const date = todayIso(new Date(movement.occurredAt));
          const movementName = MOVEMENT_LABELS[movement.movementType] ?? movement.movementType;
          const delta = Number(movement.quantityDelta);
          const value = movement.calculatedTotal ?? movement.inventoryValueDelta;
          const financeUrl = `/finance?view=transactions&location=farm&source=INVENTORY_PURCHASE&period=custom&financeStart=${date}&financeEnd=${date}`;
          return <li key={movement.id} className="flex flex-wrap items-start justify-between gap-x-5 gap-y-2 px-4 py-3 text-sm">
            <div className="min-w-0 flex-1 basis-36">
              <p className="break-words font-semibold">{product?.brandName ?? `${display("Product")} #${movement.farmProductId}`}</p>
              <p className="text-muted-foreground">{display(movementName)} · {formatDate(date)}</p>
              {movement.financialTransactionId != null && <Link href={financeUrl} className="mt-1 inline-flex min-h-9 items-center font-medium text-primary underline underline-offset-4">{display("View cash purchase")}</Link>}
            </div>
            <div className="min-w-0 text-right tabular-nums">
              <p className="font-medium">{delta > 0 ? "+" : ""}{delta.toLocaleString()} {product?.stockUnit}</p>
              <p className="text-muted-foreground">{Number(movement.balanceAfter).toLocaleString()} {display("on hand")}</p>
              {value != null && <p>{display(movement.financialTransactionId != null ? "Purchase total" : "Inventory value")} {peso.format(Math.abs(Number(value)))}</p>}
            </div>
          </li>;
        })}
      </ul>}
      {data && data.totalPages > 1 && <div className="flex items-center justify-end gap-3 text-sm">
        <Button type="button" variant="outline" disabled={!data.hasPrevious} onClick={() => setPage(current => current - 1)}>{display("Previous")}</Button>
        <span>{data.page + 1} / {data.totalPages}</span>
        <Button type="button" variant="outline" disabled={!data.hasNext} onClick={() => setPage(current => current + 1)}>{display("Next")}</Button>
      </div>}
    </section>
  );
}
