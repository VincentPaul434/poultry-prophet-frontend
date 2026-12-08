"use client";

import Link from "next/link";
import { useState } from "react";
import { Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { useLocale } from "@/components/locale-provider";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFarmProducts, useInventoryMovementPage, useUpdateStockIn } from "@/hooks/use-operations";
import { NativeSelect } from "@/components/ui/native-select";
import type { InventoryMovement, UpdateStockMovementRequest } from "@/lib/types";
import { formatDate, todayIso } from "@/lib/format";

const MOVEMENT_LABELS: Record<string, string> = {
  OPENING_BALANCE: "Opening balance",
  STOCK_IN: "Stock added",
  USAGE: "Product used",
  ADJUSTMENT_IN: "Stock adjustment",
  ADJUSTMENT_OUT: "Stock adjustment",
  STOCK_CORRECTION: "Stock correction",
  DAMAGED_OR_EXPIRED: "Damaged or expired",
  RETURN_TO_STOCK: "Returned to stock",
  REVERSAL: "Stock reversal",
};
const peso = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" });

export function StockMovementHistory({ initialProductId, editable = false }: { initialProductId?: number; editable?: boolean }) {
  const { display } = useLocale();
  const [productId, setProductId] = useState(initialProductId);
  const [page, setPage] = useState(0);
  const { data: products } = useFarmProducts(true);
  const names = new Map(products?.map(product => [product.id, product]));
  const { data, isPending, isError, refetch } = useInventoryMovementPage({ page, size: 20, productId });
  const updateStock = useUpdateStockIn();
  const [editingMovement, setEditingMovement] = useState<InventoryMovement | null>(null);
  const [quantity, setQuantity] = useState("");
  const [unitCost, setUnitCost] = useState("");
  const [stockDate, setStockDate] = useState("");
  const [freeOfCharge, setFreeOfCharge] = useState(false);
  const [supplier, setSupplier] = useState("");
  const [notes, setNotes] = useState("");
  const [saveError, setSaveError] = useState("");
  const editingProduct = editingMovement ? names.get(editingMovement.farmProductId) : undefined;
  const quantityStep = editingProduct?.allowFractionalQuantity === false ? "1" : "0.001";

  function openEditStock(movement: InventoryMovement) {
    setEditingMovement(movement);
    setQuantity(String(Math.abs(Number(movement.quantityDelta))));
    setUnitCost(movement.unitCostSnapshot == null ? "" : String(movement.unitCostSnapshot));
    setStockDate(todayIso(new Date(movement.occurredAt)));
    setFreeOfCharge(movement.costStatus === "FREE");
    setSupplier("");
    setNotes(movement.reason ?? "");
    setSaveError("");
  }

  async function submitStockEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!editingMovement) return;
    const parsedQuantity = Number(quantity);
    const parsedUnitCost = Number(unitCost);
    if (!Number.isFinite(parsedQuantity) || parsedQuantity <= 0 || (!freeOfCharge && (!Number.isFinite(parsedUnitCost) || parsedUnitCost <= 0))) return;
    setSaveError("");
    const body: UpdateStockMovementRequest = {
      quantity: parsedQuantity,
      stockDate: stockDate || null,
      purchaseUnitCost: freeOfCharge ? 0 : parsedUnitCost,
      freeOfCharge,
      supplier: supplier.trim() || null,
      notes: notes.trim() || null,
    };
    try {
      await updateStock.mutateAsync({ movementId: editingMovement.id, body });
      toast.success(display("Stock entry updated."));
      setEditingMovement(null);
      await refetch();
    } catch { setSaveError(display("Could not save the stock changes. Check the details and try again.")); }
  }

  return (
    <section aria-label={display("Stock movement history")} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{display("Stock movement history")}</h2>
        {!editable && <NativeSelect aria-label={display("Filter stock movements by product")} selectClassName="min-h-11" value={productId ?? "all"} onChange={event => {
          setProductId(event.target.value === "all" ? undefined : Number(event.target.value));
          setPage(0);
        }}>
          <option value="all">{display("All products")}</option>
          {productId != null && !names.has(productId) && <option value={productId}>{display("Product")} #{productId}</option>}
          {products?.map(product => <option key={product.id} value={product.id}>{product.brandName}</option>)}
        </NativeSelect>}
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
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                {movement.financialTransactionId != null && <Link href={financeUrl} className="inline-flex min-h-9 items-center font-medium text-primary underline underline-offset-4">{display("View cash purchase")}</Link>}
                {editable && movement.movementType === "STOCK_IN" && <Button type="button" variant="link" className="h-9 px-0 font-medium" onClick={() => openEditStock(movement)}>{display("Edit stock")}</Button>}
              </div>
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
      <Dialog open={editingMovement != null} onOpenChange={(open) => { if (!open && !updateStock.isPending) setEditingMovement(null); }}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{display("Edit stock")}</DialogTitle>
            <DialogDescription>{editingMovement ? `${names.get(editingMovement.farmProductId)?.brandName ?? `${display("Product")} #${editingMovement.farmProductId}`} · ${display("Changes save immediately to this stock entry.")}` : display("Update the submitted quantity or price.")}</DialogDescription>
          </DialogHeader>
          <form id="edit-stock-form" onSubmit={(event) => void submitStockEdit(event)} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="edit-stock-quantity">{display("Quantity")}</Label><Input id="edit-stock-quantity" required type="number" min={quantityStep === "1" ? "1" : "0.001"} step={quantityStep} value={quantity} onChange={(event) => setQuantity(event.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="edit-stock-date">{display("Stock date")}</Label><Input id="edit-stock-date" type="date" value={stockDate} onChange={(event) => setStockDate(event.target.value)} /></div>
              <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="edit-stock-cost">{display("Price per unit")}</Label><Input id="edit-stock-cost" required={!freeOfCharge} disabled={freeOfCharge} type="number" min="0" step="0.000001" value={unitCost} onChange={(event) => setUnitCost(event.target.value)} /></div>
            </div>
            <Label className="flex items-center gap-2"><Checkbox checked={freeOfCharge} onCheckedChange={setFreeOfCharge} /> {display("Free or donated stock (no cash expense)")}</Label>
            <div className="space-y-1.5"><Label htmlFor="edit-stock-supplier">{display("Supplier")} <span className="font-normal text-muted-foreground">{display("(optional)")}</span></Label><Input id="edit-stock-supplier" value={supplier} onChange={(event) => setSupplier(event.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="edit-stock-notes">{display("Notes")} <span className="font-normal text-muted-foreground">{display("(optional)")}</span></Label><Input id="edit-stock-notes" value={notes} onChange={(event) => setNotes(event.target.value)} /></div>
            {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}
          </form>
          <DialogFooter><Button type="button" variant="outline" onClick={() => setEditingMovement(null)} disabled={updateStock.isPending}>{display("Cancel")}</Button><Button type="submit" form="edit-stock-form" disabled={updateStock.isPending}>{updateStock.isPending ? <Loader2 className="animate-spin" /> : <Save className="size-4" />} {display("Save changes")}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
