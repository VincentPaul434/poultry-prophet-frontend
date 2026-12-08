"use client";

import { useLocale as useDisplayLocale } from "@/components/locale-provider";

import { useMemo, useState } from "react";
import { Bell, Loader2, MoreHorizontal, PackagePlus, Pencil, Plus, Save } from "lucide-react";
import { toast } from "sonner";
import { todayIso } from "@/lib/format";
import { useAdjustInventory, useCreateFarmProduct, useFarmProducts, usePendingInventoryReview, useRetryPendingInventory, useSetReorderLevel, useStockInProduct, useUpdateFarmProduct } from "@/hooks/use-operations";
import type { CreateFarmProductRequest, FarmProduct, InputProductType, InventoryAdjustmentRequest, StockInRequest, UpdateFarmProductRequest } from "@/lib/types";
import { ManagerIntentRecovery, useManagerIntentRecovery } from "@/components/manager-intent-recovery";
import { StockConfirmationNotice } from "@/components/stock-confirmation-notice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const TYPES: Array<{ value: InputProductType; label: string }> = [
  { value: "FEED", label: "Feed" }, { value: "VITAMIN", label: "Vitamin" },
  { value: "MEDICINE", label: "Medicine" }, { value: "VACCINE", label: "Vaccine" }, { value: "OTHER", label: "Other" },
];

export function InventoryManagerPanel({ onViewStockHistory }: { onViewStockHistory: (productId: number) => void }) {
  const { display: displayText } = useDisplayLocale();
  const { data: products, isLoading, isError } = useFarmProducts(true);
  const createProduct = useCreateFarmProduct();
  const productRecovery = useManagerIntentRecovery<CreateFarmProductRequest>("PRODUCT_CREATE");
  const updateProduct = useUpdateFarmProduct();
  const productUpdateRecovery = useManagerIntentRecovery<UpdateFarmProductRequest>("PRODUCT_UPDATE");
  const stockIn = useStockInProduct();
  const stockRecovery = useManagerIntentRecovery<StockInRequest>("STOCK_IN");
  const adjust = useAdjustInventory();
  const adjustmentRecovery = useManagerIntentRecovery<InventoryAdjustmentRequest>("STOCK_ADJUSTMENT");
  const setReorder = useSetReorderLevel();
  const [reminderProductId, setReminderProductId] = useState<number | null>(null);
  const [reminderLevel, setReminderLevel] = useState("");
  const [reminderError, setReminderError] = useState("");
  const [openingReorder, setOpeningReorder] = useState("");
  const [productError, setProductError] = useState("");
  const [editingProduct, setEditingProduct] = useState<FarmProduct | null>(null);
  const [editType, setEditType] = useState<InputProductType>("MEDICINE");
  const [editBrand, setEditBrand] = useState("");
  const [editName, setEditName] = useState("");
  const [editPackageDescription, setEditPackageDescription] = useState("");
  const [editUnit, setEditUnit] = useState("");
  const [editAllowFractional, setEditAllowFractional] = useState(true);
  const [editReorderLevel, setEditReorderLevel] = useState("");
  const [editError, setEditError] = useState("");
  const { data: pendingUses } = usePendingInventoryReview();
  const retryPending = useRetryPendingInventory();
  const [showCreate, setShowCreate] = useState(false);
  const [showStock, setShowStock] = useState(false);
  const [editStockProduct, setEditStockProduct] = useState<FarmProduct | null>(null);
  const [editStockQuantity, setEditStockQuantity] = useState("");
  const [editStockCost, setEditStockCost] = useState("");
  const [editStockError, setEditStockError] = useState("");
  const [type, setType] = useState<InputProductType>("MEDICINE");
  const [brand, setBrand] = useState("");
  const [name, setName] = useState("");
  const [packageDescription, setPackageDescription] = useState("");
  const [unit, setUnit] = useState("sachet");
  const [allowFractional, setAllowFractional] = useState(true);
  const [opening, setOpening] = useState("");
  const [openingCost, setOpeningCost] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [createdProduct, setCreatedProduct] = useState<FarmProduct | null>(null);
  const [stockQuantity, setStockQuantity] = useState("");
  const [stockUnitCost, setStockUnitCost] = useState("");
  const [freeOfCharge, setFreeOfCharge] = useState(false);
  const [stockError, setStockError] = useState("");

  const activeProducts = useMemo(() => (products ?? []).filter((item) => item.active), [products]);
  const selectedProduct = activeProducts.find((item) => item.id === selectedId) ?? (createdProduct?.id === selectedId ? createdProduct : null);
  const reminderProduct = useMemo(() => activeProducts.find((item) => item.id === reminderProductId) ?? null, [activeProducts, reminderProductId]);
  const purchaseQuantity = Number(stockQuantity);
  const purchaseUnitCost = Number(stockUnitCost);
  const hasPurchaseUnitCost = stockUnitCost.trim() !== "" && Number.isFinite(purchaseUnitCost) && purchaseUnitCost >= 0;
  const purchaseTotal = freeOfCharge ? 0 : purchaseQuantity > 0 && hasPurchaseUnitCost ? purchaseQuantity * purchaseUnitCost : null;
  const stockAfterPurchase = selectedProduct && purchaseQuantity > 0 ? Number(selectedProduct.stockOnHand) + purchaseQuantity : null;
  const newAverageCost = selectedProduct && purchaseTotal != null && selectedProduct.averageUnitCost != null && stockAfterPurchase != null
    ? (Number(selectedProduct.stockOnHand) * Number(selectedProduct.averageUnitCost) + purchaseTotal) / stockAfterPurchase
    : selectedProduct && purchaseTotal != null && Number(selectedProduct.stockOnHand) === 0 && stockAfterPurchase != null
      ? purchaseTotal / stockAfterPurchase
      : null;
  const blockedByUnvaluedStock = Boolean(selectedProduct && Number(selectedProduct.stockOnHand) > 0 && selectedProduct.averageUnitCost == null);

  async function submitProduct(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!brand.trim() || !unit.trim()) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const enterPurchase = submitter?.getAttribute("value") === "purchase";
    const openingQuantity = opening === "" ? 0 : Number(opening);
    if (!Number.isFinite(openingQuantity) || openingQuantity < 0 || !Number.isInteger(openingQuantity)) {
      setProductError(displayText("Starting stock must be a whole number."));
      return;
    }
    if (enterPurchase && openingQuantity > 0) return;
    if (!productRecovery.ready || productRecovery.intents.length > 0) { setProductError(displayText("Review the previous request before saving another.")); return; }
    if (opening && Number(opening) > 0 && !openingCost) {
      toast.error(`Enter the opening price per ${unit.trim().toLowerCase()}.`);
      return;
    }
    setProductError("");
    try {
      const savedProduct = await createProduct.mutateAsync({ productType: type, brandName: brand.trim(), productName: name.trim() || null, packageDescription: packageDescription.trim() || null, stockUnit: unit.trim().toLowerCase(), openingQuantity, openingUnitCost: enterPurchase || !openingCost ? null : Number(openingCost), reorderLevel: openingReorder === "" ? null : Number(openingReorder), allowFractionalQuantity: allowFractional });
      toast.success("Product added to the farm list.");
      setBrand(""); setName(""); setPackageDescription(""); setOpening(""); setOpeningCost(""); setOpeningReorder(""); setAllowFractional(true); setShowCreate(false);
      if (enterPurchase) {
        setCreatedProduct(savedProduct);
        openStockDialog(savedProduct.id);
      }
    } catch { setProductError(displayText("The request may have been saved. Close this window and retry the original details.")); }
  }

  async function submitStock(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedId || !stockQuantity || purchaseQuantity <= 0 || blockedByUnvaluedStock || (!freeOfCharge && (!stockUnitCost || purchaseUnitCost <= 0))) return;
    if (!stockRecovery.ready || stockRecovery.intents.some((intent) => intent.targetId === String(selectedId))) { setStockError(displayText("Review the previous request before saving another.")); return; }
    setStockError("");
    try {
      await stockIn.mutateAsync({ productId: selectedId, body: { quantity: purchaseQuantity, purchaseUnitCost: freeOfCharge ? 0 : purchaseUnitCost, freeOfCharge, stockDate: todayIso() } });
      toast.success(displayText("Stock updated."), {
        action: { label: displayText("View stock history"), onClick: () => onViewStockHistory(selectedId) },
      });
      setStockQuantity(""); setStockUnitCost(""); setFreeOfCharge(false); setShowStock(false);
    } catch { setStockError(displayText("The request may have been saved. Close this window and retry the original details.")); }
  }

  async function submitProductEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!editingProduct || !editBrand.trim() || !editUnit.trim()) return;
    if (!productUpdateRecovery.ready || productUpdateRecovery.intents.some((intent) => intent.targetId === String(editingProduct.id))) {
      setEditError(displayText("Review the previous request before saving another."));
      return;
    }
    setEditError("");
    try {
      await updateProduct.mutateAsync({
        productId: editingProduct.id,
        body: {
          productType: editType,
          brandName: editBrand.trim(),
          productName: editName.trim() || null,
          packageDescription: editPackageDescription.trim() || null,
          stockUnit: editUnit.trim().toLowerCase(),
          reorderLevel: editReorderLevel.trim() === "" ? null : Number(editReorderLevel),
          allowFractionalQuantity: editAllowFractional,
        },
      });
      toast.success(displayText("Product details updated."));
      setEditingProduct(null);
    } catch { setEditError(displayText("The request may have been saved. Close this window and retry the original details.")); }
  }

  function openStockDialog(productId: number) {
    setSelectedId(productId);
    setStockQuantity("");
    setStockUnitCost("");
    setFreeOfCharge(false);
    setStockError("");
    setShowStock(true);
  }

  function openReminderDialog(productId: number) {
    const product = activeProducts.find((item) => item.id === productId);
    setReminderProductId(productId);
    setReminderLevel(product?.reorderLevel == null ? "" : String(product.reorderLevel));
    setReminderError("");
  }

  function openEditProduct(product: FarmProduct) {
    setEditingProduct(product);
    setEditType(product.productType);
    setEditBrand(product.brandName);
    setEditName(product.productName ?? "");
    setEditPackageDescription(product.packageDescription ?? "");
    setEditUnit(product.stockUnit);
    setEditAllowFractional(product.allowFractionalQuantity);
    setEditReorderLevel(product.reorderLevel == null ? "" : String(product.reorderLevel));
    setEditError("");
  }

  function renderProductActions(item: (typeof activeProducts)[number]) {
    return <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" variant="outline" size="icon-lg" className="min-h-11 min-w-11" aria-label={`More actions for ${item.brandName}`} />}>
        <MoreHorizontal className="size-5" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={8} className="w-52" aria-label={`Actions for ${item.brandName}`}>
        <DropdownMenuItem className="min-h-11" onClick={() => openEditProduct(item)}>
          <Pencil className="size-4" aria-hidden="true" />
          {displayText("Edit product")}
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-11" onClick={() => openReminderDialog(item.id)}>
          <Bell className="size-4" aria-hidden="true" />
          {displayText("Low-stock reminder")}
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-11" onClick={() => openStockDialog(item.id)}>
          <Plus className="size-4" aria-hidden="true" />
          {displayText("Add stock")}
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-11" disabled={item.hasStockAdded !== true} onClick={() => { setEditStockProduct(item); setEditStockQuantity(String(item.stockOnHand)); setEditStockCost(item.averageUnitCost == null ? "" : String(item.averageUnitCost)); setEditStockError(""); }}>
          <Pencil className="size-4" aria-hidden="true" />
          {displayText("Edit stock")}
        </DropdownMenuItem>
        {item.hasStockAdded === false && <p className="px-2 pb-2 text-xs text-muted-foreground">{displayText("Add stock before editing it.")}</p>}
        {item.hasStockAdded == null && <p className="px-2 pb-2 text-xs text-muted-foreground">{displayText("Stock history is unavailable. Try again when connected.")}</p>}
        <DropdownMenuItem className="min-h-11" onClick={() => onViewStockHistory(item.id)}>
          {displayText("View stock history")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>;
  }

  return <section className="space-y-4" aria-labelledby="farm-products-heading">
    <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
      <h2 id="farm-products-heading" className="flex items-center gap-2 text-base font-semibold"><PackagePlus className="hidden size-4 text-primary sm:inline" /> {displayText("Farm products and stock")}</h2>
      <Button type="button" variant="outline" size="sm" className="min-h-11 w-full rounded-md px-3 sm:w-auto sm:min-w-36" disabled={!productRecovery.ready || productRecovery.intents.length > 0} onClick={() => { setProductError(""); setShowCreate(true); }}><Plus className="size-4" />{displayText("Add product")}</Button>
    </div>
    <StockConfirmationNotice products={products ?? []} />
    <Dialog open={editStockProduct != null} onOpenChange={(open) => { if (!open && !adjust.isPending) setEditStockProduct(null); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{displayText("Edit stock")}</DialogTitle>
          <DialogDescription>{editStockProduct?.brandName} · {displayText("Enter the quantity currently on hand.")}</DialogDescription>
        </DialogHeader>
        <form id="edit-stock-count-form" className="space-y-4" onSubmit={async (event) => {
          event.preventDefault();
          if (!editStockProduct) return;
          const quantity = Number(editStockQuantity);
          const delta = Math.round((quantity - Number(editStockProduct.stockOnHand)) * 1000) / 1000;
          const costChanged = editStockCost.trim() !== "" && (editStockProduct.averageUnitCost == null || Number(editStockCost) !== Number(editStockProduct.averageUnitCost));
          if (!Number.isFinite(quantity) || quantity < 0 || (editStockProduct.allowFractionalQuantity === false && !Number.isInteger(quantity))) { setEditStockError(displayText("Enter a valid stock quantity.")); return; }
          if (costChanged && quantity <= 0) { setEditStockError(displayText("Stock must be greater than zero to set a cost.")); return; }
          if (delta === 0 && !costChanged) { setEditStockProduct(null); return; }
          if (!adjustmentRecovery.ready || adjustmentRecovery.intents.some((intent) => intent.targetId === String(editStockProduct.id))) { setEditStockError(displayText("Review the previous request before saving another.")); return; }
          setEditStockError("");
          try {
            await adjust.mutateAsync({ productId: editStockProduct.id, body: { quantityDelta: delta, reason: costChanged ? "Stock count and cost correction" : "Stock count correction", ...(costChanged ? { correctedUnitCost: Number(editStockCost), expectedStockOnHand: Number(editStockProduct.stockOnHand), expectedUnitCost: editStockProduct.averageUnitCost == null ? null : Number(editStockProduct.averageUnitCost) } : {}) } });
            setEditStockProduct(null);
            toast.success(displayText("Stock updated."));
          } catch { setEditStockError(displayText("Could not save the stock changes. Check the details and try again.")); }
        }}>
          <div className="space-y-1.5"><Label htmlFor="edit-stock-on-hand">{displayText("Quantity on hand")} ({editStockProduct?.stockUnit})</Label><Input id="edit-stock-on-hand" required type="number" min="0" step={editStockProduct?.allowFractionalQuantity === false ? "1" : "0.001"} value={editStockQuantity} onChange={(event) => setEditStockQuantity(event.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="edit-stock-average-cost">{displayText("Average cost per unit")}</Label><Input id="edit-stock-average-cost" required={editStockProduct?.averageUnitCost != null} type="number" min="0" step="0.000001" inputMode="decimal" value={editStockCost} onChange={(event) => setEditStockCost(event.target.value)} /><p className="text-xs text-muted-foreground">{displayText("Corrects the value of stock on hand. Past purchase expenses stay unchanged.")}</p></div>
          {editStockError && <p role="alert" className="text-sm text-destructive">{editStockError}</p>}
        </form>
        <DialogFooter><Button type="button" variant="outline" disabled={adjust.isPending} onClick={() => setEditStockProduct(null)}>{displayText("Cancel")}</Button><Button type="submit" form="edit-stock-count-form" disabled={adjust.isPending || !adjustmentRecovery.ready}>{adjust.isPending ? <Loader2 className="animate-spin" /> : <Save className="size-4" />} {displayText("Save changes")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    <ManagerIntentRecovery intents={productRecovery.intents} ready={productRecovery.ready} isError={productRecovery.isError} busy={createProduct.isPending} describe={(intent) => `${intent.payload.brandName} · ${intent.payload.openingQuantity ?? 0} ${intent.payload.stockUnit} · ${displayText("Price per unit")} ${intent.payload.openingUnitCost ?? "—"}`} retry={(intent) => createProduct.mutateAsync(intent.payload)} />
    <ManagerIntentRecovery intents={productUpdateRecovery.intents} ready={productUpdateRecovery.ready} isError={productUpdateRecovery.isError} busy={updateProduct.isPending} describe={(intent) => `${intent.payload.brandName} · ${intent.payload.stockUnit}`} retry={(intent) => updateProduct.mutateAsync({ productId: Number(intent.targetId), body: intent.payload })} />
    <ManagerIntentRecovery intents={stockRecovery.intents} ready={stockRecovery.ready} isError={stockRecovery.isError} busy={stockIn.isPending} describe={(intent) => `${activeProducts.find((item) => item.id === Number(intent.targetId))?.brandName ?? `${displayText("Product")} ${intent.targetId}`} · ${intent.payload.quantity} · ${intent.payload.stockDate ?? ""} · ${intent.payload.freeOfCharge ? displayText("Free or donated stock") : `${displayText("Price per unit")} ${intent.payload.purchaseUnitCost ?? "—"}`}`} retry={(intent) => stockIn.mutateAsync({ productId: Number(intent.targetId), body: intent.payload })} />
    <ManagerIntentRecovery intents={adjustmentRecovery.intents} ready={adjustmentRecovery.ready} isError={adjustmentRecovery.isError} busy={adjust.isPending} describe={(intent) => `${activeProducts.find((item) => item.id === Number(intent.targetId))?.brandName ?? `${displayText("Product")} ${intent.targetId}`} · ${intent.payload.quantityDelta} · ${intent.payload.reason}`} retry={(intent) => adjust.mutateAsync({ productId: Number(intent.targetId), body: intent.payload })} />
    <Dialog open={reminderProductId != null} onOpenChange={(open) => { if (!open && !setReorder.isPending) { setReminderProductId(null); setReminderError(""); } }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{displayText("Low-stock reminder")}</DialogTitle>
          <DialogDescription>{reminderProduct ? `For ${reminderProduct.brandName}. ${displayText("Choose the remaining amount that should trigger a reminder. Leave blank to turn it off.")}` : displayText("Choose the remaining amount that should trigger a reminder. Leave blank to turn it off.")}</DialogDescription>
        </DialogHeader>
        <form id="low-stock-reminder-form" onSubmit={async (event) => { event.preventDefault(); if (reminderProductId == null) return; setReminderError(""); try { await setReorder.mutateAsync({ productId: reminderProductId, reorderLevel: reminderLevel.trim() === "" ? null : Number(reminderLevel) }); setReminderProductId(null); setReminderError(""); toast.success("Reminder saved."); } catch { setReminderError("Could not save the reminder. Try again."); } }} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="reorder-level">{displayText("Remind at or below")} <span className="font-normal text-muted-foreground">({reminderProduct?.stockUnit ?? displayText("unit")})</span></Label>
            <Input id="reorder-level" type="number" inputMode="decimal" min="0" step="0.001" value={reminderLevel} onChange={(event) => setReminderLevel(event.target.value)} />
          </div>
          {reminderError && <p role="alert" className="text-sm text-destructive">{reminderError}</p>}
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => { setReminderProductId(null); setReminderError(""); }} disabled={setReorder.isPending}>{displayText("Cancel")}</Button>
          <Button type="submit" form="low-stock-reminder-form" disabled={setReorder.isPending}>{setReorder.isPending ? <Loader2 className="animate-spin" /> : <Save className="size-4" />} {displayText("Save reminder")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={editingProduct != null} onOpenChange={(open) => { if (!open && !updateProduct.isPending) { setEditingProduct(null); setEditError(""); } }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{displayText("Edit product")}</DialogTitle>
          <DialogDescription>{editingProduct ? `${editingProduct.brandName} · ${displayText("Changes apply to this farm product and future stock records.")}` : displayText("Update the product details.")}</DialogDescription>
        </DialogHeader>
        <form id="edit-product-form" onSubmit={(event) => void submitProductEdit(event)} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="edit-product-brand">{displayText("Product / brand")}</Label><Input id="edit-product-brand" required value={editBrand} onChange={(event) => setEditBrand(event.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="edit-product-type">{displayText("Type")}</Label><NativeSelect className="w-full" selectClassName="text-base md:text-sm" id="edit-product-type" value={editType} onChange={(event) => setEditType(event.target.value as InputProductType)}>{TYPES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</NativeSelect></div>
            <div className="space-y-1.5"><Label htmlFor="edit-product-unit">{displayText("Inventory unit")}</Label><Input id="edit-product-unit" required value={editUnit} onChange={(event) => setEditUnit(event.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="edit-product-precision">{displayText("Quantity precision")}</Label><NativeSelect className="w-full" selectClassName="text-base md:text-sm" id="edit-product-precision" value={editAllowFractional ? "fractional" : "whole"} onChange={(event) => setEditAllowFractional(event.target.value === "fractional")}><option value="fractional">{displayText("Allow fractional quantities")}</option><option value="whole">{displayText("Whole units only")}</option></NativeSelect></div>
            <div className="space-y-1.5"><Label htmlFor="edit-product-reorder">{displayText("Low-stock reminder (optional)")}</Label><Input id="edit-product-reorder" type="number" min="0" step="0.001" value={editReorderLevel} onChange={(event) => setEditReorderLevel(event.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="edit-product-name">{displayText("Generic name / variant")} <span className="font-normal text-muted-foreground">{displayText("(optional)")}</span></Label><Input id="edit-product-name" value={editName} onChange={(event) => setEditName(event.target.value)} /></div>
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="edit-product-package">{displayText("Package description")} <span className="font-normal text-muted-foreground">{displayText("(optional)")}</span></Label><Input id="edit-product-package" value={editPackageDescription} onChange={(event) => setEditPackageDescription(event.target.value)} /></div>
          </div>
          <p className="text-sm text-muted-foreground">{displayText("Editing product details does not change the quantity already on hand or past stock movements.")}</p>
          {editError && <p role="alert" className="text-sm text-destructive">{editError}</p>}
        </form>
        <DialogFooter><Button type="button" variant="outline" onClick={() => setEditingProduct(null)} disabled={updateProduct.isPending}>{displayText("Cancel")}</Button><Button type="submit" form="edit-product-form" disabled={updateProduct.isPending || !productUpdateRecovery.ready || productUpdateRecovery.intents.some((intent) => intent.targetId === String(editingProduct?.id))}>{updateProduct.isPending ? <Loader2 className="animate-spin" /> : <Save className="size-4" />} {displayText("Save changes")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    <div className="space-y-4">
      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{displayText("Add farm product")}</DialogTitle>
            <DialogDescription>{displayText("Add the product once, then track purchases and usage from the inventory table.")}</DialogDescription>
          </DialogHeader>
          <form id="add-product-form" onSubmit={(event) => void submitProduct(event)} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="product-brand">{displayText("Product / brand")}</Label><Input id="product-brand" required value={brand} onChange={(event) => setBrand(event.target.value)} placeholder={displayText("Baby Stag Booster")} /></div>
              <div className="space-y-1.5"><Label htmlFor="product-type">{displayText("Type")}</Label><NativeSelect className="w-full" selectClassName="text-base md:text-sm" id="product-type" value={type} onChange={(event) => setType(event.target.value as InputProductType)}>{TYPES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</NativeSelect></div>
              <div className="space-y-1.5"><Label htmlFor="product-unit">{displayText("Inventory unit")}</Label><Input id="product-unit" required value={unit} onChange={(event) => setUnit(event.target.value)} placeholder={displayText("sachet, pack, bottle")} /></div>
              <div className="space-y-1.5"><Label htmlFor="product-precision">{displayText("Quantity precision")}</Label><NativeSelect className="w-full" selectClassName="text-base md:text-sm" id="product-precision" value={allowFractional ? "fractional" : "whole"} onChange={(event) => setAllowFractional(event.target.value === "fractional")}><option value="fractional">{displayText("Allow fractional quantities")}</option><option value="whole">{displayText("Whole units only")}</option></NativeSelect></div>
              <div className="space-y-1.5"><Label htmlFor="product-reorder">{displayText("Low-stock reminder (optional)")}</Label><Input id="product-reorder" type="number" min="0" step="0.001" value={openingReorder} onChange={(event) => setOpeningReorder(event.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="product-opening-stock">{displayText("Starting stock")}{" "}<span className="font-normal text-muted-foreground">{displayText("(optional)")}</span></Label><Input id="product-opening-stock" type="number" inputMode="numeric" min="0" step="1" value={opening} onChange={(event) => setOpening(event.target.value)} placeholder="0" /></div>
              <div className="space-y-1.5"><Label htmlFor="product-name">{displayText("Generic name / variant")}{" "}<span className="font-normal text-muted-foreground">{displayText("(optional)")}</span></Label><Input id="product-name" value={name} onChange={(event) => setName(event.target.value)} placeholder={displayText("Vitamin booster")} /></div>
              <div className="space-y-1.5"><Label htmlFor="product-package">{displayText("Package description")}{" "}<span className="font-normal text-muted-foreground">{displayText("(optional)")}</span></Label><Input id="product-package" value={packageDescription} onChange={(event) => setPackageDescription(event.target.value)} placeholder={displayText("100 sachets per box")} /></div>
              <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="product-opening-cost" className="block leading-normal">{displayText("Opening price per")}{" "}{unit.trim() || "unit"} <span className="font-normal text-muted-foreground">{displayText("(required when starting stock is added)")}</span></Label><Input id="product-opening-cost" type="number" min="0" step="0.000001" value={openingCost} onChange={(event) => setOpeningCost(event.target.value)} placeholder="₱0.00" /></div>
            </div>
            <p className="text-sm text-muted-foreground">{displayText("Starting stock is inventory already on hand. To post a cash purchase to Finance, leave starting stock blank and choose Save and record purchase.")}</p>
            {productError && <p role="alert" className="text-sm text-destructive">{productError}</p>}
          </form>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setShowCreate(false)}>{displayText("Cancel")}</Button>
            <Button type="submit" form="add-product-form" disabled={createProduct.isPending || !productRecovery.ready || productRecovery.intents.length > 0}>{createProduct.isPending ? <Loader2 className="animate-spin" /> : <Save className="size-4" />} {displayText("Save product")}</Button>
            <Button type="submit" variant="outline" form="add-product-form" value="purchase" disabled={Number(opening) > 0 || createProduct.isPending || !productRecovery.ready || productRecovery.intents.length > 0}>{displayText("Save and record purchase")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={showStock} onOpenChange={setShowStock}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{displayText("Add stock")}</DialogTitle>
            <DialogDescription>{selectedProduct ? `${selectedProduct.brandName} · ${Number(selectedProduct.stockOnHand).toLocaleString()} ${selectedProduct.stockUnit} on hand` : displayText("Record a purchase for this product.")}</DialogDescription>
          </DialogHeader>
          <form id="add-stock-form" onSubmit={(event) => void submitStock(event)} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="stock-quantity">{displayText("Quantity purchased")}</Label><Input id="stock-quantity" required type="number" min={selectedProduct?.allowFractionalQuantity === false ? "1" : "0.001"} step={selectedProduct?.allowFractionalQuantity === false ? "1" : "0.001"} value={stockQuantity} onChange={(event) => setStockQuantity(event.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="stock-unit-cost">{displayText("Price per")}{" "}{selectedProduct?.stockUnit ?? "unit"}</Label><Input id="stock-unit-cost" required={!freeOfCharge} disabled={freeOfCharge || !selectedId} type="number" min="0" step="0.000001" value={stockUnitCost} onChange={(event) => setStockUnitCost(event.target.value)} placeholder="₱0.00" /></div>
            </div>
            <div className="rounded-lg bg-muted/40 px-3 py-2 text-xs"><div className="grid grid-cols-2 gap-x-4 gap-y-1"><span>{displayText("Purchase total")}</span><strong className="text-right tabular-nums">{purchaseTotal == null ? "₱0.00" : `₱${purchaseTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}</strong><span>{displayText("Stock after")}</span><strong className="text-right tabular-nums">{stockAfterPurchase == null || !selectedProduct ? `0 ${selectedProduct?.stockUnit ?? "unit"}` : `${stockAfterPurchase.toLocaleString()} ${selectedProduct.stockUnit}`}</strong><span>{displayText("New average")}</span><strong className="text-right tabular-nums">{newAverageCost == null ? `₱0.00 / ${selectedProduct?.stockUnit ?? "unit"}` : `₱${newAverageCost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })} / ${selectedProduct?.stockUnit}`}</strong></div></div>
            <Label className="flex items-center gap-2"><Checkbox checked={freeOfCharge} onCheckedChange={setFreeOfCharge} /> {displayText("Free or donated stock (no cash expense)")}</Label>
            {!freeOfCharge && <p className="text-xs text-muted-foreground">{displayText("Paid purchases appear under General farm records in Finance.")}</p>}
            {blockedByUnvaluedStock && <p role="alert" className="text-xs text-warning-ink">{displayText("Existing stock has no recorded unit cost. Set its opening cost or reconcile the old balance before adding more stock.")}</p>}
            {stockError && <p role="alert" className="text-sm text-destructive">{stockError}</p>}
          </form>
          <DialogFooter><Button type="button" variant="outline" onClick={() => setShowStock(false)}>{displayText("Cancel")}</Button><Button type="submit" form="add-stock-form" disabled={stockIn.isPending || !selectedId || blockedByUnvaluedStock || !stockRecovery.ready || stockRecovery.intents.some((intent) => intent.targetId === String(selectedId))}>{stockIn.isPending ? <Loader2 className="animate-spin" /> : <Save className="size-4" />} {displayText("Record purchase")}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
      {isLoading && <p className="text-sm text-muted-foreground">{displayText("Loading products…")}</p>}
      {isError && <p role="alert" className="rounded-lg border border-warning-border bg-warning-muted/50 p-3 text-sm text-warning-ink">{displayText("Could not load stock or check its demo history. Reconnect and try again.")}</p>}
      {!isLoading && !isError && activeProducts.some((item) => item.demoStockHistory === undefined) && <p className="rounded-lg border border-warning-border bg-warning-muted/50 p-3 text-sm text-warning-ink">{displayText("Demo stock history is unavailable. Verify stock and prices before relying on them.")}</p>}
      {!isLoading && !isError && activeProducts.length === 0 && <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">{displayText("No products yet. Add the usual medicine, vitamins, or feed packs.")}</p>}
      {!isLoading && !isError && activeProducts.length > 0 && <div className="space-y-3 md:hidden">
        {activeProducts.map((item) => {
          const typeLabel = TYPES.find((productType) => productType.value === item.productType)?.label ?? item.productType;
          const averageUnitCost = item.averageUnitCost == null ? null : Number(item.averageUnitCost);
          const inventoryValue = item.inventoryValue == null ? null : Number(item.inventoryValue);

          return <article key={item.id} className="rounded-xl border bg-card p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="truncate text-base font-semibold">{item.brandName}</h3>
                <p className="mt-0.5 text-sm text-muted-foreground">{typeLabel} · {item.stockUnit}</p>
                {item.demoStockHistory && <p className="mt-1 text-xs font-semibold text-warning-ink">{displayText("Demo stock in history · verify on hand and cost")}</p>}
              </div>
              {item.lowStock ? <Badge variant="secondary">{displayText("Low stock")}</Badge> : item.valuationStatus === "UNVALUED" ? <Badge variant="outline">{displayText("Cost needed")}</Badge> : <Badge variant="secondary">{displayText("Tracked")}</Badge>}
            </div>
            <div className="mt-3 grid grid-cols-2 overflow-hidden rounded-xl bg-muted/40 text-sm">
              <div className="border-r border-border/60 px-3 py-2.5">
                <p className="text-xs text-muted-foreground">{displayText("On hand")}</p>
                <p className={item.lowStock ? "mt-0.5 font-bold text-warning-ink" : "mt-0.5 font-semibold"}>{Number(item.stockOnHand).toLocaleString()} {item.stockUnit}</p>
              </div>
              <div className="px-3 py-2.5">
                <p className="text-xs text-muted-foreground">{displayText("Average cost")}</p>
                <p className="mt-0.5 font-semibold tabular-nums">{averageUnitCost == null ? "₱0.00" : `₱${averageUnitCost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`}</p>
              </div>
              <div className="col-span-2 flex items-center justify-between border-t border-border/60 px-3 py-2.5">
                <p className="text-xs text-muted-foreground">{displayText("Inventory value")}</p>
                <p className="font-semibold tabular-nums">{inventoryValue == null ? "₱0.00" : `₱${inventoryValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}</p>
              </div>
            </div>
            <div className="mt-3 flex justify-end">{renderProductActions(item)}</div>
          </article>;
        })}
      </div>}
      {!isLoading && !isError && activeProducts.length > 0 && <div className="hidden overflow-hidden rounded-xl border md:block">
        <Table aria-label={displayText("Farm products and stock")}>
          <TableHeader className="bg-muted/40">
            <TableRow>
              <TableHead scope="col" className="min-w-52">{displayText("Product")}</TableHead>
              <TableHead scope="col">{displayText("Type")}</TableHead>
              <TableHead scope="col">{displayText("Unit")}</TableHead>
              <TableHead scope="col" className="text-right">{displayText("On hand")}</TableHead>
              <TableHead scope="col" className="text-right">{displayText("Average cost")}</TableHead>
              <TableHead scope="col" className="text-right">{displayText("Inventory value")}</TableHead>
              <TableHead scope="col" className="text-right">{displayText("Status")}</TableHead>
              <TableHead scope="col" className="text-right">{displayText("Action")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {activeProducts.map((item) => {
              const typeLabel = TYPES.find((productType) => productType.value === item.productType)?.label ?? item.productType;
              const averageUnitCost = item.averageUnitCost == null ? null : Number(item.averageUnitCost);
              const inventoryValue = item.inventoryValue == null ? null : Number(item.inventoryValue);

              return <TableRow key={item.id}>
                <TableCell className="min-w-52 whitespace-normal">
                  <p className="font-semibold">{item.brandName}</p>
                  {(item.productName || item.packageDescription) && <p className="mt-0.5 text-xs text-muted-foreground">{[item.productName, item.packageDescription].filter(Boolean).join(" · ")}</p>}
                  {item.demoStockHistory && <p className="mt-1 text-xs font-semibold text-warning-ink">{displayText("Demo stock in history · verify on hand and cost")}</p>}
                </TableCell>
                <TableCell>{typeLabel}</TableCell>
                <TableCell className="text-muted-foreground">{item.stockUnit}</TableCell>
                <TableCell className={item.lowStock ? "text-right font-bold text-warning-ink" : "text-right font-semibold"}>{Number(item.stockOnHand).toLocaleString()} <span className="font-normal text-muted-foreground">{item.stockUnit}</span></TableCell>
                <TableCell className="text-right tabular-nums">{averageUnitCost == null ? <span className="text-muted-foreground">—</span> : `₱${averageUnitCost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`}</TableCell>
                <TableCell className="text-right tabular-nums">{inventoryValue == null ? <span className="text-muted-foreground">—</span> : `₱${inventoryValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}</TableCell>
                <TableCell className="text-right">{item.lowStock ? <Badge variant="secondary">{displayText("Low stock")}</Badge> : item.valuationStatus === "UNVALUED" ? <Badge variant="outline">{displayText("Cost needed")}</Badge> : <Badge variant="secondary">{displayText("Tracked")}</Badge>}</TableCell>
                <TableCell className="text-right">{renderProductActions(item)}</TableCell>
              </TableRow>;
            })}
          </TableBody>
        </Table>
      </div>}
      {pendingUses && pendingUses.length > 0 && <div className="rounded-xl border border-warning-border bg-warning-muted/70 p-3"><div className="flex items-center justify-between gap-2"><p className="text-sm font-semibold text-warning-ink">{displayText("Stock review needed")}</p><span className="text-xs text-warning-ink">{pendingUses.length}</span></div><div className="mt-2 space-y-2">{pendingUses.map((item) => <div key={item.id} className="flex items-center justify-between gap-2 rounded-lg border border-warning-border bg-background/70 p-2 text-sm"><span className="min-w-0 truncate">{item.brandName} · {item.quantity ?? "?"} {item.unit ?? "unit"}</span><Button type="button" size="sm" variant="outline" onClick={() => void retryPending.mutateAsync(item.id)} disabled={retryPending.isPending}>{displayText("Apply now")}</Button></div>)}</div></div>}
    </div>
  </section>;
}
