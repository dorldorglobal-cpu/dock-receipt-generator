// Turns a parsed pickup email (EmailOrder) into a real order. Used by the Email
// Pickups "Create Order" button and by the pickup bot.
const Order = require("../models/Order");
const Counter = require("../models/Counter");
const { uploadBufferToDrive, createDriveFolder } = require("../googleDrive");
const { findWarehouse, podToShippingLine } = require("./warehouses");

const WH_LIST = [
  { name: "EZ CARGO",             address: "3220 Bordentown Avenue", city: "Old Bridge", state: "NJ", zip: "08857", lat: 40.45, lng: -74.32 },
  { name: "SAVANNAH AUTO EXPORT", address: "109A Barrow Dr",         city: "Pooler",     state: "GA", zip: "31322", lat: 32.08, lng: -81.10 },
  { name: "ISHIP",                address: "9324 Tavenor Ln",        city: "Houston",    state: "TX", zip: "77075", lat: 29.76, lng: -95.37 },
  { name: "CEDARS EXPRESS",       address: "19070 S Reyes Ave",      city: "Compton",    state: "CA", zip: "90221", lat: 33.90, lng: -118.22 },
];
const WH_CENTROIDS = {
  AL:[32.80,-86.79],AZ:[34.05,-111.09],AR:[34.97,-92.37],CA:[36.78,-119.42],
  CO:[39.06,-105.31],CT:[41.60,-72.70],DE:[38.99,-75.51],FL:[27.99,-81.76],
  GA:[32.68,-83.44],ID:[44.07,-114.74],IL:[40.35,-88.99],IN:[39.85,-86.26],
  IA:[42.01,-93.21],KS:[38.53,-96.73],KY:[37.67,-84.87],LA:[31.17,-91.87],
  ME:[44.69,-69.38],MD:[39.07,-76.80],MA:[42.23,-71.53],MI:[44.32,-85.60],
  MN:[46.39,-94.64],MS:[32.74,-89.67],MO:[38.46,-92.29],MT:[46.88,-110.36],
  NE:[41.49,-99.90],NV:[38.31,-117.06],NH:[43.45,-71.56],NJ:[40.30,-74.52],
  NM:[34.84,-106.25],NY:[42.17,-74.95],NC:[35.63,-79.81],ND:[47.53,-99.78],
  OH:[40.19,-82.67],OK:[35.56,-96.93],OR:[44.57,-122.07],PA:[40.59,-77.21],
  RI:[41.68,-71.51],SC:[33.84,-80.94],SD:[44.37,-100.35],TN:[35.86,-86.35],
  TX:[31.17,-99.33],UT:[39.32,-111.09],VT:[44.05,-72.71],VA:[37.77,-78.17],
  WA:[47.40,-121.49],WV:[38.49,-80.95],WI:[44.27,-89.62],WY:[42.96,-107.55],
};
const hav = (a,b,c,d) => { const R=3958.8,dL=(c-a)*Math.PI/180,dG=(d-b)*Math.PI/180,x=Math.sin(dL/2)**2+Math.cos(a*Math.PI/180)*Math.cos(c*Math.PI/180)*Math.sin(dG/2)**2; return R*2*Math.atan2(Math.sqrt(x),Math.sqrt(1-x)); };
const nearest = (list, stateCode) => {
  const coords = WH_CENTROIDS[(stateCode || "").toUpperCase().trim()];
  if (!coords) return null;
  let best = null, bestD = Infinity;
  for (const loc of list) { const d = hav(coords[0],coords[1],loc.lat,loc.lng); if (d < bestD) { bestD = d; best = loc; } }
  return best;
};

// POL per warehouse (WH_LIST has address/zip but no POL)
const WH_POL = { "EZ CARGO": "NEW YORK", "SAVANNAH AUTO EXPORT": "SAVANNAH", "ISHIP": "HOUSTON", "CEDARS EXPRESS": "LONG BEACH" };

// A container's warehouse: the one named, else the nearest to the pickup
function containerWarehouse(named, pickupState) {
  const picked = named ? findWarehouse(named)?.name : "";
  const name = picked || (pickupState ? nearest(WH_LIST, pickupState)?.name : "") || "";
  const wh = WH_LIST.find((w) => w.name === name);
  return wh ? { ...wh, pol: WH_POL[wh.name] || wh.name } : null;
}

// Drive: Dor L'dor Global > Website > New Orders, same as FOLDERS.OUTSTANDING in routes/orders.js
const NEW_ORDERS_FOLDER = "1H1z3qz7Q9evi0RI3Bp2LHcVbIi72oAuj";

// The order's Drive folder with the emailed receipt in it. A Drive failure doesn't stop the order.
async function attachEmailPdf(order, eo) {
  try {
    if (!order.driveFolderId) {
      const name = [`${order.refNumber} -`, [order.year, order.make, order.model].filter(Boolean).join(" "),
        (order.vin || "").slice(-6), order.customerName ? `: ${order.customerName}` : ""].filter(Boolean).join(" ").trim();
      const folder = await createDriveFolder(name, NEW_ORDERS_FOLDER);
      order.driveFolderId   = folder.id;
      order.driveFolderLink = folder.webViewLink;
      await order.save();
    }
    if (!eo.pdfBuffer || order.files.some((f) => f.label === "Buyer Receipt")) return;
    const filename = eo.pdfFilename || `${eo.lot}_receipt.pdf`;
    const file = await uploadBufferToDrive(eo.pdfBuffer, filename, "application/pdf", order.driveFolderId);
    order.files.push({ label: "Buyer Receipt", originalName: filename, filename, driveFileId: file.id, mimetype: "application/pdf" });
    await order.save();
  } catch (e) {
    console.error(`[createEmailOrder] Drive upload for ${order.refNumber}:`, e.message);
  }
}

async function createEmailOrder(eo, edits = {}) {
  // Merge any manual edits from the request body
  const data = { ...eo.toObject(), ...edits };

  // Generate ref number
  const counter = await Counter.findByIdAndUpdate("orderRef", { $inc: { seq: 1 } }, { new: true, upsert: true });
  const refNumber = counter.seq.toString();

  // Nearest warehouse / port lookup (same logic as CreateOrder frontend)
  const PORT_LIST = [
    { name: "BALTIMORE",    city: "Baltimore",    state: "MD", zip: "21224", lat: 39.27, lng: -76.58 },
    { name: "JACKSONVILLE", city: "Jacksonville", state: "FL", zip: "32226", lat: 30.33, lng: -81.65 },
    { name: "FREEPORT",     city: "Freeport",     state: "TX", zip: "77541", lat: 28.95, lng: -95.36 },
    { name: "DAVISVILLE",   city: "Davisville",   state: "RI", zip: "02854", lat: 41.67, lng: -71.42 },
    { name: "WILMINGTON",   city: "Wilmington",   state: "NC", zip: "28401", lat: 34.23, lng: -77.95 },
    { name: "BRUNSWICK",    city: "Brunswick",    state: "GA", zip: "31525", lat: 31.14, lng: -81.49 },
  ];
  const reqType = data.requestType || "RORO";
  const pickupState = (data.pickupState || "").toUpperCase().trim();
  const pod = (data.pod || "").toUpperCase().trim();
  const shippingLine = data.shippingLine || (reqType === "Container" ? "" : podToShippingLine(pod)) || "";

  let deliveryCity = data.deliveryCity || "";
  let deliveryState = data.deliveryState || "";
  let deliveryZip = data.deliveryZip || "";
  let deliveryName = data.deliveryName || "";
  let deliveryAddress = data.deliveryAddress || "";
  let pol = data.pol || "";

  if (reqType === "Container") {
    const wh = containerWarehouse(data.deliveryName, pickupState);
    if (wh) {
      deliveryName    = wh.name;
      deliveryAddress = deliveryAddress || wh.address || "";
      deliveryCity    = deliveryCity  || wh.city  || "";
      deliveryState   = deliveryState || wh.state || "";
      deliveryZip     = deliveryZip   || wh.zip   || "";
      pol = pol || wh.pol;
    }
  } else if (!deliveryCity && pickupState) {
    const dest = nearest(PORT_LIST, pickupState);
    if (dest) {
      deliveryCity  = dest.city;
      deliveryState = dest.state;
      deliveryZip   = dest.zip;
      deliveryName  = dest.name;
      pol = pol || dest.name;
    }
  }

  // Copy customer details from the most recent existing order with the same customer name
  let custDefaults = {};
  if (data.customerName) {
    const prev = await Order.findOne({ customerName: { $regex: `^${data.customerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" } })
      .sort({ _id: -1 })
      .select("customerPhone customerEmail consigneeName consigneeAddress consigneeCity consigneeState consigneeCountry source")
      .lean();
    if (prev) {
      custDefaults = {
        customerPhone:     prev.customerPhone     || "",
        customerEmail:     prev.customerEmail     || "",
        consigneeName:     prev.consigneeName     || "",
        consigneeAddress:  prev.consigneeAddress  || "",
        consigneeCity:     prev.consigneeCity     || "",
        consigneeState:    prev.consigneeState    || "",
        consigneeCountry:  prev.consigneeCountry  || "",
        source:            prev.source            || "USA OFFICE",
      };
    }
  }

  // A consignee given with this pickup replaces the copied one entirely — never mix
  // one client's address with another's name
  if (data.consigneeName) {
    for (const k of ["consigneeName", "consigneeAddress", "consigneeCity", "consigneeState", "consigneeCountry"]) {
      custDefaults[k] = data[k] || "";
    }
  }

  // Create the order
  const pickupFull = [data.pickupAddress, data.pickupCity, data.pickupState, data.pickupZip].filter(Boolean).join(", ");
  const order = await Order.create({
    refNumber,
    customerName:  data.customerName || "",
    ...custDefaults,
    year:          data.year || "",
    make:          data.make || "",
    model:         data.model || "",
    color:         data.color || "",
    vin:           data.vin || "",
    lotNumber:     data.lot || "",
    buyerNumber:   data.buyerNumber || "",
    pin:           data.pin || "",
    pickupLocation: data.pickupName || pickupFull,
    pickupName:    data.pickupName || "",
    pickupAddress: data.pickupAddress || "",
    pickupCity:    data.pickupCity || "",
    pickupState:   data.pickupState || "",
    pickupZip:     data.pickupZip || "",
    requestType:   reqType,
    deliveryCity,
    deliveryState,
    deliveryZip,
    deliveryName,
    deliveryLocation: deliveryName,
    deliveryAddress,
    ...(data.dispatchMethod ? { dispatchMethod: data.dispatchMethod } : {}),
    ...(data.towingQuote ? { charges: { towingCharge: data.towingQuote } } : {}),
    pol,
    pod,
    shippingLine,
    titleStatus:   data.titleStatus || "Title",
    ...(data.condition ? { condition: data.condition } : {}),
    status:        "New Order",
    source:        data.source || custDefaults.source || "Copart Email",
    notes:         data.notes || "",
  });

  await order.save();
  await attachEmailPdf(order, eo);

  eo.status   = "approved";
  eo.orderId  = order._id;
  eo.orderRef = refNumber;
  await eo.save();

  return order;
}

module.exports = { createEmailOrder, attachEmailPdf, containerWarehouse };
