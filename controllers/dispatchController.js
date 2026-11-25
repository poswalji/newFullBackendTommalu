const mongoose = require('mongoose');
const Order = require('../models/orderSchema');
const { HomemadeFoodOrder } = require('../models/homemadeFood');
const DailyDelivery = require('../models/dailyDeliverySchema');
const DeliveryBoy = require('../models/deliveryBoy');
const Area = require('../models/area');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/appError');
const {
  generateDailyTiffinDeliveries,
  getIndianDateString,
  getStartOfDayFromDateString
} = require('../services/tiffinDeliveryService');
const { mapStatus, mapStatusToOriginal } = require('../utils/orderNormalizer');

// =========================================================================
// 1. UNIFIED DISPATCH LIST & DYNAMIC STATS (DAILY FOOD + TIFFIN DELIVERIES)
// =========================================================================
exports.getUnifiedDispatch = asyncHandler(async (req, res, next) => {
  const {
    date,
    type = 'all', // 'all' | 'daily' | 'tiffin'
    area = 'all',
    slot = 'all', // 'all' | 'lunch' | 'dinner'
    assigned = 'all', // 'all' | 'assigned' | 'unassigned'
    riderId = 'all',
    status = 'all',
    search = '',
    page = 1,
    limit = 100
  } = req.query;

  // Determine query date (default: today in Indian Standard Time)
  const todayIstString = getIndianDateString(new Date());
  const selectedDateString = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : todayIstString;
  const startOfDay = getStartOfDayFromDateString(selectedDateString);
  const endOfDay = new Date(`${selectedDateString}T23:59:59.999Z`);

  // Automatically trigger tiffin generation for the selected date if today or future
  try {
    await generateDailyTiffinDeliveries(selectedDateString);
  } catch (genErr) {
    console.error('Warning: Auto-tiffin generation encountered an error:', genErr);
  }

  // Fetch all active delivery boys for population and fast rider lookup
  const deliveryBoys = await DeliveryBoy.find().lean();
  const riderMap = new Map();
  deliveryBoys.forEach(b => riderMap.set(b._id.toString(), b));

  // 1. Fetch Daily Food Orders for this day (Order model + HomemadeFoodOrder model)
  let dailyOrdersList = [];
  if (type === 'all' || type === 'daily') {
    const orderQuery = {
      createdAt: { $gte: startOfDay, $lte: endOfDay },
      isSubscription: { $ne: true } // Subscriptions are represented via DailyDelivery
    };

    const legacyOrderQuery = {
      createdAt: { $gte: startOfDay, $lte: endOfDay }
    };

    const [newOrders, legacyOrders] = await Promise.all([
      Order.find(orderQuery).populate('userId', 'name email phone').sort({ createdAt: -1 }).lean(),
      HomemadeFoodOrder.find(legacyOrderQuery).populate('userId', 'name email phone').sort({ createdAt: -1 }).lean()
    ]);

    // Format new Order items
    newOrders.forEach(o => {
      const isManual = o.source === 'whatsapp_manual';
      const isHomemade = o.metadata?.isHomemade === true;
      const custName = isManual ? o.metadata?.customerName : (isHomemade ? o.metadata?.customerName : (o.userId?.name || 'Customer'));
      const custPhone = isManual ? o.metadata?.customerPhone : (isHomemade ? o.metadata?.customerPhone : (o.userId?.phone || ''));

      let itemsSummary = [];
      if (Array.isArray(o.items) && o.items.length > 0) {
        itemsSummary = o.items.map(i => ({
          name: i.itemName,
          quantity: i.quantity || 1,
          price: i.itemPrice || 0
        }));
      } else {
        itemsSummary = [{ name: 'Food Order', quantity: 1, price: o.finalPrice || 0 }];
      }

      const assignedRiderId = o.assignedTo ? o.assignedTo.toString() : null;
      const assignedRider = assignedRiderId ? riderMap.get(assignedRiderId) : null;

      dailyOrdersList.push({
        id: o._id.toString(),
        deliveryId: o._id.toString(),
        orderNumber: o.orderNumber || `ORD-${o._id.toString().slice(-6).toUpperCase()}`,
        deliveryType: 'daily',
        displayType: 'Daily Food Order',
        customerName: custName || 'Customer',
        customerPhone: custPhone || '',
        deliveryAddress: {
          street: o.deliveryAddress?.street || '',
          landmark: o.deliveryAddress?.landmark || '',
          city: o.deliveryAddress?.city || 'Jaipur',
          pincode: o.deliveryAddress?.pincode || '',
          locationLink: o.deliveryAddress?.locationLink || ''
        },
        area: o.area && o.area !== 'other' ? o.area : (o.deliveryAddress?.city || 'Area Not Assigned'),
        timeSlot: (o.timeSlot || o.metadata?.mealType || 'lunch').toLowerCase(),
        amount: o.finalPrice || 0,
        paymentMethod: o.paymentMethod || 'cash_on_delivery',
        paymentStatus: o.paymentStatus || (o.paymentId ? 'received' : 'pending'),
        assignedTo: assignedRiderId,
        riderName: assignedRider ? assignedRider.name : null,
        riderPhone: assignedRider ? assignedRider.phone : null,
        status: (o.status || 'Pending').toLowerCase(),
        rawStatus: o.status || 'Pending',
        items: itemsSummary,
        quantity: itemsSummary.reduce((sum, item) => sum + (item.quantity || 1), 0),
        specialInstructions: o.metadata?.specialInstructions || o.notes || o.metadata?.orderedItems || o.specialInstructions || '',
        createdAt: o.createdAt,
        deliveryDate: selectedDateString,
        failureReason: o.failureReason || '',
        deliverySequence: o.deliverySequence || 0,
        sourceModel: 'Order'
      });
    });

    // Format legacy HomemadeFoodOrder items (if any exist for today)
    legacyOrders.forEach(lo => {
      const assignedRiderId = lo.assignedTo ? lo.assignedTo.toString() : null;
      const assignedRider = assignedRiderId ? riderMap.get(assignedRiderId) : null;

      dailyOrdersList.push({
        id: lo._id.toString(),
        deliveryId: lo._id.toString(),
        orderNumber: lo.orderNumber || `HMF-${lo._id.toString().slice(-6).toUpperCase()}`,
        deliveryType: 'daily',
        displayType: 'Daily Food Order',
        customerName: lo.customerName || (lo.userId?.name || 'Customer'),
        customerPhone: lo.mobileNumber || (lo.userId?.phone || ''),
        deliveryAddress: {
          street: lo.deliveryAddress?.street || '',
          landmark: lo.deliveryAddress?.landmark || '',
          city: lo.deliveryAddress?.city || 'Jaipur',
          pincode: lo.deliveryAddress?.pincode || ''
        },
        area: lo.area && lo.area !== 'other' ? lo.area : (lo.deliveryAddress?.city || 'Area Not Assigned'),
        timeSlot: (lo.preferredDeliverySlot === 'evening' ? 'dinner' : 'lunch'),
        amount: lo.finalAmount || lo.totalAmount || 0,
        paymentMethod: lo.paymentMethod || 'cash_on_delivery',
        paymentStatus: lo.paymentStatus || 'pending',
        assignedTo: assignedRiderId,
        riderName: assignedRider ? assignedRider.name : null,
        riderPhone: assignedRider ? assignedRider.phone : null,
        status: (lo.status || 'pending').toLowerCase(),
        rawStatus: lo.status || 'pending',
        items: [{ name: lo.foodName || 'Homemade Thali', quantity: lo.quantity || 1, price: lo.pricePerUnit || 0 }],
        quantity: lo.quantity || 1,
        specialInstructions: lo.specialInstructions || lo.adminNotes || '',
        createdAt: lo.createdAt,
        deliveryDate: selectedDateString,
        failureReason: lo.failureReason || '',
        deliverySequence: lo.deliverySequence || 0,
        sourceModel: 'HomemadeFoodOrder'
      });
    });
  }

  // 2. Fetch Tiffin Deliveries for this day from DailyDelivery
  let tiffinDeliveriesList = [];
  if (type === 'all' || type === 'tiffin') {
    const tiffinQuery = {
      dateString: selectedDateString
    };

    const tiffins = await DailyDelivery.find(tiffinQuery)
      .populate('subscriptionId')
      .populate('userId', 'name phone email')
      .sort({ createdAt: -1 })
      .lean();

    tiffins.forEach(t => {
      const assignedRiderId = t.assignedTo ? t.assignedTo.toString() : (t.deliveryBoyId ? t.deliveryBoyId.toString() : null);
      const assignedRider = assignedRiderId ? riderMap.get(assignedRiderId) : null;
      const sub = t.subscriptionId || {};

      const custName = t.customerName || sub.customerName || (t.userId?.name || 'Subscriber');
      const custPhone = t.mobileNumber || sub.mobileNumber || (t.userId?.phone || '');

      tiffinDeliveriesList.push({
        id: t._id.toString(),
        deliveryId: t._id.toString(),
        orderNumber: `TIF-${t._id.toString().slice(-6).toUpperCase()}`,
        deliveryType: 'tiffin',
        displayType: 'Active Tiffin Meal Plan',
        customerName: custName,
        customerPhone: custPhone,
        deliveryAddress: {
          street: t.deliveryAddress?.street || sub.deliveryAddress?.street || '',
          landmark: t.deliveryAddress?.landmark || sub.deliveryAddress?.landmark || '',
          city: t.deliveryAddress?.city || sub.deliveryAddress?.city || 'Jaipur',
          pincode: t.deliveryAddress?.pincode || sub.deliveryAddress?.pincode || '',
          locationLink: ''
        },
        area: t.area || 'Area Not Assigned',
        timeSlot: (t.slot || 'lunch').toLowerCase(),
        amount: 0, // Subscription is prepaid
        paymentMethod: 'Prepaid Subscription',
        paymentStatus: 'paid',
        assignedTo: assignedRiderId,
        riderName: assignedRider ? assignedRider.name : null,
        riderPhone: assignedRider ? assignedRider.phone : null,
        status: (t.status || 'scheduled').toLowerCase(),
        rawStatus: t.status || 'scheduled',
        items: t.menuItems?.length ? t.menuItems : [{
          name: `${t.planName || sub.planName || 'Tiffin Thali'} (${(t.slot || 'lunch').toUpperCase()})`,
          quantity: t.quantity || 1
        }],
        quantity: t.quantity || 1,
        rotiPreference: t.rotiPreference || sub.rotiPreference || 'Standard',
        specialInstructions: t.notes || sub.adminNotes || '',
        createdAt: t.createdAt,
        deliveryDate: selectedDateString,
        failureReason: t.failureReason || '',
        deliverySequence: t.deliverySequence || sub.deliverySequence || 0,
        sourceModel: 'DailyDelivery'
      });
    });
  }

  // Combine Daily Food Orders + Tiffin Deliveries
  const allCombinedDeliveries = [...dailyOrdersList, ...tiffinDeliveriesList];

  // 3. Compute Real-time Dynamic Operational Statistics
  const totalDeliveriesToday = allCombinedDeliveries.length;
  const unassignedDeliveriesCount = allCombinedDeliveries.filter(d => !d.assignedTo).length;
  const assignedDeliveriesCount = allCombinedDeliveries.filter(d => !!d.assignedTo).length;
  
  const outForDeliveryCount = allCombinedDeliveries.filter(d => 
    ['out_for_delivery', 'outfordelivery', 'picked_up'].includes(d.status)
  ).length;

  const deliveredCount = allCombinedDeliveries.filter(d => 
    d.status === 'delivered'
  ).length;

  const failedCount = allCombinedDeliveries.filter(d => 
    ['failed', 'rejected', 'cancelled'].includes(d.status)
  ).length;

  const activeRidersCount = deliveryBoys.filter(b => b.isActive !== false).length;
  const dailyOrdersCount = dailyOrdersList.length;
  const tiffinDeliveriesCount = tiffinDeliveriesList.length;

  // 4. Filter Combined List
  let filtered = allCombinedDeliveries;

  // Area filter
  if (area && area !== 'all') {
    const areaLower = area.trim().toLowerCase();
    filtered = filtered.filter(d => (d.area || '').toLowerCase() === areaLower);
  }

  // Slot filter (lunch/dinner)
  if (slot && slot !== 'all') {
    const slotLower = slot.trim().toLowerCase();
    filtered = filtered.filter(d => (d.timeSlot || '').toLowerCase() === slotLower);
  }

  // Assigned/Unassigned filter
  if (assigned && assigned !== 'all') {
    if (assigned === 'assigned') {
      filtered = filtered.filter(d => !!d.assignedTo);
    } else if (assigned === 'unassigned') {
      filtered = filtered.filter(d => !d.assignedTo);
    }
  }

  // Rider filter
  if (riderId && riderId !== 'all') {
    filtered = filtered.filter(d => d.assignedTo === riderId);
  }

  // Status filter
  if (status && status !== 'all') {
    const targetStatus = status.trim().toLowerCase();
    if (targetStatus === 'pending') {
      filtered = filtered.filter(d => ['pending', 'scheduled', 'confirmed', 'accepted', 'preparing', 'ready'].includes(d.status));
    } else if (targetStatus === 'assigned') {
      filtered = filtered.filter(d => ['assigned', 'confirmed', 'accepted', 'ready'].includes(d.status) && !!d.assignedTo);
    } else if (targetStatus === 'out_for_delivery') {
      filtered = filtered.filter(d => ['out_for_delivery', 'outfordelivery', 'picked_up'].includes(d.status));
    } else if (targetStatus === 'delivered') {
      filtered = filtered.filter(d => d.status === 'delivered');
    } else if (targetStatus === 'failed') {
      filtered = filtered.filter(d => ['failed', 'cancelled', 'rejected'].includes(d.status));
    } else {
      filtered = filtered.filter(d => d.status === targetStatus);
    }
  }

  // Search filter
  if (search && search.trim()) {
    const q = search.trim().toLowerCase();
    filtered = filtered.filter(d =>
      (d.customerName || '').toLowerCase().includes(q) ||
      (d.customerPhone || '').includes(q) ||
      (d.orderNumber || '').toLowerCase().includes(q) ||
      (d.area || '').toLowerCase().includes(q) ||
      (d.deliveryAddress?.street || '').toLowerCase().includes(q)
    );
  }

  // Sort by area, then timeSlot, then createdAt
  filtered.sort((a, b) => {
    // Put unassigned first
    if (!a.assignedTo && b.assignedTo) return -1;
    if (a.assignedTo && !b.assignedTo) return 1;

    // Then area
    const areaCompare = (a.area || '').localeCompare(b.area || '');
    if (areaCompare !== 0) return areaCompare;

    // Then slot (lunch before dinner)
    if (a.timeSlot === 'lunch' && b.timeSlot === 'dinner') return -1;
    if (a.timeSlot === 'dinner' && b.timeSlot === 'lunch') return 1;

    return new Date(b.createdAt) - new Date(a.createdAt);
  });

  // Pagination
  const p = Math.max(1, parseInt(page) || 1);
  const l = Math.max(1, parseInt(limit) || 100);
  const totalRecords = filtered.length;
  const paginatedDeliveries = filtered.slice((p - 1) * l, p * l);

  res.status(200).json({
    success: true,
    data: paginatedDeliveries,
    pagination: {
      page: p,
      limit: l,
      total: totalRecords,
      pages: Math.ceil(totalRecords / l)
    },
    statistics: {
      totalToday: totalDeliveriesToday,
      unassignedToday: unassignedDeliveriesCount,
      assignedToday: assignedDeliveriesCount,
      outForDeliveryToday: outForDeliveryCount,
      deliveredToday: deliveredCount,
      failedToday: failedCount,
      activeRidersCount: activeRidersCount,
      dailyOrdersCount: dailyOrdersCount,
      tiffinDeliveriesCount: tiffinDeliveriesCount,
      selectedDate: selectedDateString
    }
  });
});

// =========================================================================
// 2. BULK MANUAL RIDER ASSIGNMENT (AREA-WISE + MULTI-SELECTION)
// =========================================================================
exports.bulkAssignDeliveries = asyncHandler(async (req, res, next) => {
  const { deliveryBoyId, deliveries, confirmReassign = false } = req.body;

  // 1. Validation
  if (!deliveryBoyId) {
    return next(new AppError('Please select a delivery boy', 400));
  }

  if (!Array.isArray(deliveries) || deliveries.length === 0) {
    return next(new AppError('Please select at least one delivery to assign', 400));
  }

  // 2. Validate Rider existence and active state
  const rider = await DeliveryBoy.findById(deliveryBoyId);
  if (!rider) {
    return next(new AppError('Delivery boy not found', 404));
  }

  if (!rider.isActive) {
    return next(new AppError(`Cannot assign deliveries to inactive rider (${rider.name}). Please activate rider first.`, 400));
  }

  // 3. Inspect target deliveries to verify eligibility
  const orderIds = [];
  const legacyIds = [];
  const tiffinIds = [];

  deliveries.forEach(d => {
    const id = d.id || d.deliveryId;
    if (!id) return;
    if (d.sourceModel === 'Order' || d.type === 'daily') {
      orderIds.push(id);
    } else if (d.sourceModel === 'HomemadeFoodOrder') {
      legacyIds.push(id);
    } else if (d.sourceModel === 'DailyDelivery' || d.type === 'tiffin') {
      tiffinIds.push(id);
    }
  });

  // Query existing records to inspect state
  const [existingOrders, existingLegacy, existingTiffins] = await Promise.all([
    orderIds.length ? Order.find({ _id: { $in: orderIds } }) : [],
    legacyIds.length ? HomemadeFoodOrder.find({ _id: { $in: legacyIds } }) : [],
    tiffinIds.length ? DailyDelivery.find({ _id: { $in: tiffinIds } }) : []
  ]);

  const allItems = [...existingOrders, ...existingLegacy, ...existingTiffins];

  // 4. Check for already DELIVERED orders: Delivered orders MUST NOT be reassigned!
  const alreadyDelivered = allItems.filter(item => (item.status || '').toLowerCase() === 'delivered');
  if (alreadyDelivered.length > 0) {
    return next(new AppError(`Cannot reassign ${alreadyDelivered.length} delivery(ies) that have already been successfully delivered!`, 400));
  }

  // 5. Check for already ASSIGNED orders to a DIFFERENT rider
  const assignedToOthers = allItems.filter(item => {
    const currentRider = item.assignedTo || item.deliveryBoyId;
    return currentRider && currentRider.toString() !== deliveryBoyId;
  });

  if (assignedToOthers.length > 0 && !confirmReassign) {
    return res.status(200).json({
      success: false,
      requiresConfirmation: true,
      alreadyAssignedCount: assignedToOthers.length,
      message: `${assignedToOthers.length} selected delivery(ies) are currently assigned to another rider. Do you want to reassign them to ${rider.name}?`,
      targetRiderName: rider.name
    });
  }

  // 6. Perform Safe Bulk Assignment with Sequence (Admin assigned order)
  const now = new Date();
  let assignedCount = 0;

  // Build sequence map from deliveries input (array order or explicit deliverySequence)
  const sequenceMap = new Map();
  deliveries.forEach((d, idx) => {
    const id = (typeof d === 'string') ? d : (d.id || d.deliveryId);
    if (!id) return;
    const explicitSeq = (typeof d === 'object' && d.deliverySequence !== undefined && d.deliverySequence !== null) 
      ? Number(d.deliverySequence) 
      : 0;
    const finalSeq = explicitSeq > 0 ? explicitSeq : (idx + 1);
    sequenceMap.set(id.toString(), finalSeq);
  });

  // A. Update Orders
  if (existingOrders.length > 0) {
    for (const order of existingOrders) {
      order.assignedTo = rider._id;
      order.assignedAt = now;
      if (sequenceMap.has(order._id.toString())) {
        order.deliverySequence = sequenceMap.get(order._id.toString());
      }
      // Advance status to OutForDelivery if currently Pending / Confirmed / Preparing / Ready
      const currentSt = (order.status || '').toLowerCase();
      if (['pending', 'confirmed', 'preparing', 'ready', 'accepted'].includes(currentSt)) {
        order.status = 'OutForDelivery';
      }
      await order.save();
      assignedCount++;
    }
  }

  // B. Update Legacy Orders
  if (existingLegacy.length > 0) {
    for (const legacy of existingLegacy) {
      legacy.assignedTo = rider._id;
      legacy.assignedAt = now;
      if (sequenceMap.has(legacy._id.toString())) {
        legacy.deliverySequence = sequenceMap.get(legacy._id.toString());
      }
      const currentSt = (legacy.status || '').toLowerCase();
      if (['pending', 'confirmed', 'preparing', 'ready', 'accepted'].includes(currentSt)) {
        legacy.status = 'out_for_delivery';
      }
      await legacy.save();
      assignedCount++;
    }
  }

  // C. Update Daily Tiffin Deliveries
  if (existingTiffins.length > 0) {
    for (const tiffin of existingTiffins) {
      tiffin.assignedTo = rider._id;
      tiffin.deliveryBoyId = rider._id;
      tiffin.assignedAt = now;
      if (sequenceMap.has(tiffin._id.toString())) {
        tiffin.deliverySequence = sequenceMap.get(tiffin._id.toString());
      }
      const currentSt = (tiffin.status || '').toLowerCase();
      if (['scheduled', 'pending'].includes(currentSt)) {
        tiffin.status = 'assigned';
      }
      await tiffin.save();
      assignedCount++;
    }
  }

  res.status(200).json({
    success: true,
    message: `Successfully assigned ${assignedCount} delivery(ies) to ${rider.name}`,
    data: {
      riderId: rider._id,
      riderName: rider.name,
      assignedCount
    }
  });
});

// =========================================================================
// 3. UNASSIGN SELECTED DELIVERIES
// =========================================================================
exports.bulkUnassignDeliveries = asyncHandler(async (req, res, next) => {
  const { deliveries } = req.body;

  if (!Array.isArray(deliveries) || deliveries.length === 0) {
    return next(new AppError('Please select deliveries to unassign', 400));
  }

  const orderIds = [];
  const legacyIds = [];
  const tiffinIds = [];

  deliveries.forEach(d => {
    const id = d.id || d.deliveryId;
    if (!id) return;
    if (d.sourceModel === 'Order' || d.type === 'daily') orderIds.push(id);
    else if (d.sourceModel === 'HomemadeFoodOrder') legacyIds.push(id);
    else if (d.sourceModel === 'DailyDelivery' || d.type === 'tiffin') tiffinIds.push(id);
  });

  let unassignedCount = 0;

  // Unassign Orders (skip already delivered)
  if (orderIds.length > 0) {
    const resOrders = await Order.updateMany(
      { _id: { $in: orderIds }, status: { $ne: 'Delivered' } },
      { $set: { assignedTo: null, status: 'Confirmed' }, $unset: { assignedAt: 1 } }
    );
    unassignedCount += resOrders.modifiedCount || 0;
  }

  // Unassign Legacy Orders
  if (legacyIds.length > 0) {
    const resLegacy = await HomemadeFoodOrder.updateMany(
      { _id: { $in: legacyIds }, status: { $ne: 'delivered' } },
      { $set: { assignedTo: null, status: 'confirmed' }, $unset: { assignedAt: 1 } }
    );
    unassignedCount += resLegacy.modifiedCount || 0;
  }

  // Unassign Daily Tiffin Deliveries
  if (tiffinIds.length > 0) {
    const resTiffins = await DailyDelivery.updateMany(
      { _id: { $in: tiffinIds }, status: { $ne: 'delivered' } },
      { $set: { assignedTo: null, deliveryBoyId: null, status: 'scheduled' }, $unset: { assignedAt: 1 } }
    );
    unassignedCount += resTiffins.modifiedCount || 0;
  }

  res.status(200).json({
    success: true,
    message: `Successfully unassigned ${unassignedCount} delivery(ies)`,
    data: { unassignedCount }
  });
});

// =========================================================================
// 4. MANUAL AREA ASSIGNMENT (FOR "AREA NOT ASSIGNED" OR REGROUPING)
// =========================================================================
exports.assignDeliveryArea = asyncHandler(async (req, res, next) => {
  const { id, sourceModel, area } = req.body;

  if (!id || !area) {
    return next(new AppError('Please provide delivery ID and new Area name', 400));
  }

  const cleanArea = area.trim();

  if (sourceModel === 'DailyDelivery') {
    await DailyDelivery.findByIdAndUpdate(id, { area: cleanArea });
  } else if (sourceModel === 'HomemadeFoodOrder') {
    await HomemadeFoodOrder.findByIdAndUpdate(id, { area: cleanArea });
  } else {
    await Order.findByIdAndUpdate(id, { area: cleanArea });
  }

  res.status(200).json({
    success: true,
    message: `Delivery assigned to area: ${cleanArea}`,
    data: { id, area: cleanArea }
  });
});

// =========================================================================
// 5. AREA CLUSTER MANAGEMENT (DYNAMIC CRUD & LIVE STATS)
// =========================================================================

// GET all areas with real-time delivery counts
exports.getAllAreas = asyncHandler(async (req, res, next) => {
  await Area.seedDefaultAreas().catch(() => {});

  const areas = await Area.find().sort({ name: 1 }).lean();

  const todayIstString = getIndianDateString(new Date());
  const startOfDay = getStartOfDayFromDateString(todayIstString);
  const endOfDay = new Date(`${todayIstString}T23:59:59.999Z`);

  // Fetch today's orders & tiffins to compute real area stats
  const [dailyOrders, tiffinDeliveries] = await Promise.all([
    Order.find({ createdAt: { $gte: startOfDay, $lte: endOfDay } }).select('area assignedTo status').lean(),
    DailyDelivery.find({ dateString: todayIstString }).select('area assignedTo status').lean()
  ]);

  const allItems = [...dailyOrders, ...tiffinDeliveries];

  // Calculate real area stats
  const areaStatsMap = new Map();

  allItems.forEach(item => {
    const itemArea = (item.area || 'Area Not Assigned').trim();
    if (!areaStatsMap.has(itemArea)) {
      areaStatsMap.set(itemArea, {
        total: 0,
        unassigned: 0,
        assigned: 0,
        delivered: 0,
        riders: new Set()
      });
    }

    const st = areaStatsMap.get(itemArea);
    st.total += 1;
    if (!item.assignedTo) {
      st.unassigned += 1;
    } else {
      st.assigned += 1;
      st.riders.add(item.assignedTo.toString());
    }
    if ((item.status || '').toLowerCase() === 'delivered') {
      st.delivered += 1;
    }
  });

  const enrichedAreas = areas.map(a => {
    const key = a.displayName || a.name;
    const stats = areaStatsMap.get(key) || areaStatsMap.get(a.name) || {
      total: 0,
      unassigned: 0,
      assigned: 0,
      delivered: 0,
      riders: new Set()
    };

    return {
      _id: a._id,
      name: a.name,
      displayName: a.displayName || a.name,
      isActive: a.isActive,
      deliveryLocations: a.deliveryLocations || [],
      pincodes: a.pincodes || [],
      description: a.description || '',
      statistics: {
        totalDeliveries: stats.total,
        unassignedDeliveries: stats.unassigned,
        assignedDeliveries: stats.assigned,
        deliveredCount: stats.delivered,
        assignedRidersCount: stats.riders instanceof Set ? stats.riders.size : 0
      }
    };
  });

  // Also include "Area Not Assigned" count if present
  const unassignedAreaStats = areaStatsMap.get('Area Not Assigned') || {
    total: 0,
    unassigned: 0,
    assigned: 0,
    delivered: 0,
    riders: new Set()
  };

  res.status(200).json({
    success: true,
    data: enrichedAreas,
    unassignedAreaStats: {
      totalDeliveries: unassignedAreaStats.total,
      unassignedDeliveries: unassignedAreaStats.unassigned,
      assignedDeliveries: unassignedAreaStats.assigned
    }
  });
});

// CREATE Area
exports.createArea = asyncHandler(async (req, res, next) => {
  const { name, displayName, deliveryLocations, pincodes, description, isActive } = req.body;

  if (!name || !name.trim()) {
    return next(new AppError('Area name is required', 400));
  }

  const existing = await Area.findOne({ name: name.trim().toUpperCase() });
  if (existing) {
    return next(new AppError(`Area "${name}" already exists`, 400));
  }

  const formattedLocations = Array.isArray(deliveryLocations)
    ? deliveryLocations.map(l => l.trim()).filter(Boolean)
    : (deliveryLocations ? deliveryLocations.split(',').map(l => l.trim()).filter(Boolean) : []);

  const formattedPincodes = Array.isArray(pincodes)
    ? pincodes.map(p => p.trim()).filter(Boolean)
    : (pincodes ? pincodes.split(',').map(p => p.trim()).filter(Boolean) : []);

  const newArea = await Area.create({
    name: name.trim().toUpperCase(),
    displayName: displayName?.trim() || name.trim(),
    deliveryLocations: formattedLocations,
    pincodes: formattedPincodes,
    description: description?.trim() || '',
    isActive: isActive !== false
  });

  res.status(201).json({
    success: true,
    message: 'Area cluster created successfully',
    data: newArea
  });
});

// UPDATE Area
exports.updateArea = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const { name, displayName, deliveryLocations, pincodes, description, isActive } = req.body;

  const area = await Area.findById(id);
  if (!area) {
    return next(new AppError('Area not found', 404));
  }

  if (name && name.trim()) {
    area.name = name.trim().toUpperCase();
  }
  if (displayName !== undefined) {
    area.displayName = displayName.trim();
  }
  if (deliveryLocations !== undefined) {
    area.deliveryLocations = Array.isArray(deliveryLocations)
      ? deliveryLocations.map(l => l.trim()).filter(Boolean)
      : deliveryLocations.split(',').map(l => l.trim()).filter(Boolean);
  }
  if (pincodes !== undefined) {
    area.pincodes = Array.isArray(pincodes)
      ? pincodes.map(p => p.trim()).filter(Boolean)
      : pincodes.split(',').map(p => p.trim()).filter(Boolean);
  }
  if (description !== undefined) {
    area.description = description.trim();
  }
  if (isActive !== undefined) {
    area.isActive = isActive;
  }

  await area.save();

  res.status(200).json({
    success: true,
    message: 'Area cluster updated successfully',
    data: area
  });
});

// DELETE / Deactivate Area
exports.deleteArea = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const area = await Area.findByIdAndDelete(id);

  if (!area) {
    return next(new AppError('Area not found', 404));
  }

  res.status(200).json({
    success: true,
    message: 'Area cluster deleted successfully'
  });
});

// =========================================================================
// 6. RIDER PERFORMANCE REPORTING (REAL DATA)
// =========================================================================
exports.getRiderPerformance = asyncHandler(async (req, res, next) => {
  const { date } = req.query;
  const todayIstString = getIndianDateString(new Date());
  const selectedDateString = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : todayIstString;
  const startOfDay = getStartOfDayFromDateString(selectedDateString);
  const endOfDay = new Date(`${selectedDateString}T23:59:59.999Z`);

  const deliveryBoys = await DeliveryBoy.find().lean();

  // Query today's orders & tiffins assigned to any rider
  const [dailyOrders, tiffins] = await Promise.all([
    Order.find({
      assignedTo: { $ne: null },
      createdAt: { $gte: startOfDay, $lte: endOfDay }
    }).select('assignedTo status area deliveredTime').lean(),
    DailyDelivery.find({
      assignedTo: { $ne: null },
      dateString: selectedDateString
    }).select('assignedTo status area deliveredAt').lean()
  ]);

  const allAssigned = [...dailyOrders, ...tiffins];

  const riderStats = deliveryBoys.map(rider => {
    const riderIdStr = rider._id.toString();
    const myDeliveries = allAssigned.filter(d => d.assignedTo && d.assignedTo.toString() === riderIdStr);

    const total = myDeliveries.length;
    const delivered = myDeliveries.filter(d => (d.status || '').toLowerCase() === 'delivered').length;
    const outForDelivery = myDeliveries.filter(d => ['out_for_delivery', 'outfordelivery', 'picked_up'].includes((d.status || '').toLowerCase())).length;
    const pending = myDeliveries.filter(d => ['pending', 'scheduled', 'assigned', 'accepted', 'confirmed', 'preparing', 'ready'].includes((d.status || '').toLowerCase())).length;
    const failed = myDeliveries.filter(d => ['failed', 'cancelled', 'rejected'].includes((d.status || '').toLowerCase())).length;
    const completionPercentage = total > 0 ? Math.round((delivered / total) * 100) : 0;

    // Area breakdown
    const areaBreakdown = {};
    myDeliveries.forEach(d => {
      const area = d.area || 'Unknown';
      areaBreakdown[area] = (areaBreakdown[area] || 0) + 1;
    });

    return {
      riderId: rider._id,
      name: rider.name,
      phone: rider.phone,
      isActive: rider.isActive,
      performance: {
        totalAssigned: total,
        delivered,
        outForDelivery,
        pending,
        failed,
        completionPercentage,
        areaBreakdown
      }
    };
  });

  res.status(200).json({
    success: true,
    data: riderStats,
    date: selectedDateString
  });
});

// =========================================================================
// 7. MANUAL TRIGGER FOR TIFFIN DELIVERY GENERATION
// =========================================================================
exports.triggerTiffinGeneration = asyncHandler(async (req, res, next) => {
  const { date } = req.body;
  const result = await generateDailyTiffinDeliveries(date);

  res.status(200).json({
    success: true,
    message: `Generated ${result.generatedCount} daily tiffin deliveries (${result.existingCount} already existed, ${result.skippedCount} skipped/paused).`,
    data: result
  });
});

// =========================================================================
// 8. UPDATE DELIVERY ROUTE SEQUENCE (ADMIN MANUALLY ORDERS STOPS)
// =========================================================================
exports.updateDeliverySequence = asyncHandler(async (req, res, next) => {
  const { sequences } = req.body; // Array of { id, sourceModel, deliverySequence }

  if (!Array.isArray(sequences) || sequences.length === 0) {
    return next(new AppError('Please provide delivery sequences to update', 400));
  }

  let updatedCount = 0;
  for (const item of sequences) {
    const id = item.id || item.deliveryId;
    const seq = Math.max(0, Number(item.deliverySequence) || 0);
    if (!id) continue;

    if (item.sourceModel === 'DailyDelivery') {
      await DailyDelivery.findByIdAndUpdate(id, { deliverySequence: seq });
      updatedCount++;
    } else if (item.sourceModel === 'HomemadeFoodOrder') {
      await HomemadeFoodOrder.findByIdAndUpdate(id, { deliverySequence: seq });
      updatedCount++;
    } else {
      await Order.findByIdAndUpdate(id, { deliverySequence: seq });
      updatedCount++;
    }
  }

  res.status(200).json({
    success: true,
    message: `Updated delivery stop sequence for ${updatedCount} items`,
    data: { updatedCount }
  });
});
