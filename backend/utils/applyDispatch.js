// What a Central Dispatch sheet does to its order. Used by the file upload and by the
// automatic filing of accepted loads. The caller saves the order.
function applyDispatchToOrder(order, parsed, addTimeline) {
  let towingCostVerification = null;
  const updates = [];

  // ── Cross-check parsed dispatch vs. stored order ──────────────────
  const dispatchWarnings = [];

  const normStr = s => (s || "").toString().toUpperCase().replace(/\s+/g, " ").trim();

  // VIN mismatch — hard check
  const parsedVin = normStr(parsed.dispatchVin || parsed.vin);
  const orderVin  = normStr(order.vin);
  if (parsedVin && orderVin && parsedVin !== orderVin) {
    dispatchWarnings.push({
      field: "VIN",
      severity: "error",
      dispatch: parsedVin,
      order: orderVin,
      message: `Dispatch VIN (${parsedVin}) does not match order VIN (${orderVin})`,
    });
  }

  // Year / Make / Model mismatch
  const parsedYMM = normStr(`${parsed.year || ""} ${parsed.make || ""} ${parsed.model || ""}`.trim());
  const orderYMM  = normStr(`${order.year  || ""} ${order.make  || ""} ${order.model  || ""}`.trim());
  if (parsedYMM && orderYMM && parsedYMM !== orderYMM) {
    dispatchWarnings.push({
      field: "Vehicle",
      severity: "warning",
      dispatch: parsedYMM,
      order: orderYMM,
      message: `Vehicle mismatch — dispatch says "${parsedYMM}", order has "${orderYMM}"`,
    });
  }

  // Delivery destination mismatch — catch RORO vs. warehouse routing errors
  const parsedDelivery = normStr(parsed.deliveryName || parsed.deliveryLocation || "");
  // The order's delivery LOCATION is what it's going to; the saved name can be
  // left over from an earlier location
  const orderDelivery  = normStr(order.deliveryLocation || order.deliveryName || "");
  if (parsedDelivery && orderDelivery) {
    // Strip "DOR LDOR C/O", "C/O <word>", and noise words before comparing
    const stripNoise = s => s
      .replace(/\bDOR\s+LDOR\b/g, "")
      .replace(/\bC\/O\s+\S+/g, "")
      .replace(/\b(TERMINAL|PORT|RORO|LLC|INC|CO\b|CORP|EXPORT|AUTO|LINES|SHIPPING)\b/g, "")
      .replace(/\s+/g, " ").trim();
    const pClean = stripNoise(parsedDelivery);
    const oClean = stripNoise(orderDelivery);
    const pKey = pClean.split(/\s+/)[0];
    const oKey = oClean.split(/\s+/)[0];
    // Only warn if neither string contains the other's key word
    const match = pKey && oKey && (
      pKey === oKey ||
      parsedDelivery.includes(oKey) ||
      orderDelivery.includes(pKey)
    );
    if (!match && pKey && oKey) {
      dispatchWarnings.push({
        field: "Delivery destination",
        severity: "warning",
        dispatch: parsedDelivery,
        order: orderDelivery,
        message: `Dispatch delivers to "${parsedDelivery}" but order expects "${orderDelivery}"`,
      });
    }
  }

  // Pickup city mismatch — wrong auction branch
  const parsedPickupCity = normStr(parsed.pickupCity || "");
  const orderPickupCity  = normStr(order.pickupCity  || "");
  if (parsedPickupCity && orderPickupCity && parsedPickupCity !== orderPickupCity) {
    dispatchWarnings.push({
      field: "Pickup city",
      severity: "warning",
      dispatch: parsedPickupCity,
      order: orderPickupCity,
      message: `Dispatch pickup city is "${parsedPickupCity}" but order has "${orderPickupCity}"`,
    });
  }

  
  // ── Apply fields ──────────────────────────────────────────────────
  const dispatchFields = [
    "vin","year","make","model","condition",
    "pickupLocation","pickupName","pickupAddress","pickupCity","pickupState","pickupZip",
    "deliveryLocation","deliveryName","deliveryAddress","deliveryCity","deliveryState","deliveryZip",
    "weightKgs",
  ];
  for (const field of dispatchFields) {
    const val = parsed[field] || parsed.dispatchVin && field === "vin" ? (parsed[field] || parsed.dispatchVin) : null;
    if (val && !order[field]) {
      if (field === "condition" && order.condition && order.condition !== "Runner") continue;
      order[field] = val;
      updates.push(field);
    }
  }
  if (parsed.dispatchWeightKgs && !order.weightKgs) {
    order.weightKgs = parsed.dispatchWeightKgs;
  }

  // Carrier + delivery date — latest dispatch sheet wins
  if (parsed.dispatchCarrier && parsed.dispatchCarrier !== order.dispatchCarrier) {
    order.dispatchCarrier = parsed.dispatchCarrier; updates.push("dispatchCarrier");
  }
  if (parsed.dispatchPickupDate && parsed.dispatchPickupDate !== order.dispatchPickupDate) {
    order.dispatchPickupDate = parsed.dispatchPickupDate; updates.push("dispatchPickupDate");
  }
  if (parsed.dispatchDeliveryDate && parsed.dispatchDeliveryDate !== order.dispatchDeliveryDate) {
    order.dispatchDeliveryDate = parsed.dispatchDeliveryDate; updates.push("dispatchDeliveryDate");
  }

  // Towing cost verification — attach to response but don't auto-save
  if (parsed.dispatchTowingCost) {
    const storedCost   = Number((order.charges || {}).towingCost   || 0);
    const storedCharge = Number((order.charges || {}).towingCharge || 0);
    const alreadyMatches = parsed.dispatchTowingCost === storedCharge ||
                           parsed.dispatchTowingCost === storedCost;
    if (!alreadyMatches) {
      towingCostVerification = {
        dispatchCost: parsed.dispatchTowingCost,
        currentCost:  storedCost || storedCharge,
        pickupCity:   order.pickupCity || (order.pickupLocation || "").replace(/^COPART[\s\-–,]+/i,"").split(/[\s,]+/)[0] || "",
        pickupState:  order.pickupState || "",
        pickupName:   order.pickupName || order.pickupLocation || "",
        pol:          order.pol || "",
      };
    }
  }

  addTimeline(
    order,
    "Dispatch Parsed",
    updates.length
      ? `Dispatch parsed and updated: ${updates.join(", ")}.`
      : "Dispatch parsed but no empty order fields needed updating."
  );

  return { warnings: dispatchWarnings, towingCostVerification };
}

module.exports = { applyDispatchToOrder };
