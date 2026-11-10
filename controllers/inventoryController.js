const InventoryItem = require('../models/inventoryItem');
const Menu = require('../models/menuItems');
const { HomemadeFood } = require('../models/homemadeFood');
const DailyDelivery = require('../models/dailyDeliverySchema');
const Subscription = require('../models/subscriptionSchema');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/appError');
const { getIndianDateString } = require('../services/tiffinDeliveryService');

// Seed realistic starter inventory items if collection is empty
// Seed realistic starter inventory items matching user's exact 50-order cost breakdown
const seedDefaultInventory = async () => {
  const defaultItems = [
    // 1. Raw Grocery & Spices (15 Items matching 50-orders ₹1,288 cost)
    {
      name: 'Aata (Wheat Flour)',
      category: 'raw_grocery',
      currentStock: 50,
      unit: 'kg',
      minThreshold: 15,
      costPerUnit: 34.8, // 50kg / 3 days = 16.67kg/day -> ₹580/50 orders
      notes: '50 kg / 3 days (₹580 for 50 orders, ₹11.60/meal)'
    },
    {
      name: 'Cooking Oil (Tel)',
      category: 'spices_oil',
      currentStock: 15,
      unit: 'liters',
      minThreshold: 3,
      costPerUnit: 166.67, // 15kg / 10 days = 1.5kg/day -> ₹250/50 orders (₹2,500 tin)
      notes: '15 kg / 10 days, ₹2,500 tin (₹250 for 50 orders, ₹5.00/meal)'
    },
    {
      name: 'Namak (Salt)',
      category: 'spices_oil',
      currentStock: 10,
      unit: 'kg',
      minThreshold: 2,
      costPerUnit: 20,
      notes: 'Daily cooking salt (₹5 for 50 orders, ₹0.10/meal)'
    },
    {
      name: 'Mirch (Red Chilli Powder)',
      category: 'spices_oil',
      currentStock: 5,
      unit: 'packets',
      minThreshold: 1,
      costPerUnit: 54,
      notes: 'Daily red chilli powder (₹54 for 50 orders, ₹1.08/meal)'
    },
    {
      name: 'Haldi (Turmeric)',
      category: 'spices_oil',
      currentStock: 5,
      unit: 'packets',
      minThreshold: 1,
      costPerUnit: 15,
      notes: 'Daily turmeric powder (₹15 for 50 orders, ₹0.30/meal)'
    },
    {
      name: 'Hing / Masale (Garam Masala)',
      category: 'spices_oil',
      currentStock: 5,
      unit: 'packets',
      minThreshold: 1,
      costPerUnit: 16,
      notes: 'Aromatic hing and garam masale (₹16 for 50 orders, ₹0.32/meal)'
    },
    {
      name: 'Saunf (Fennel Seeds)',
      category: 'spices_oil',
      currentStock: 5,
      unit: 'packets',
      minThreshold: 1,
      costPerUnit: 16,
      notes: 'Saunf for tadka and digestive aroma (₹16 for 50 orders, ₹0.32/meal)'
    },
    {
      name: 'Jeera (Cumin Seeds)',
      category: 'spices_oil',
      currentStock: 5,
      unit: 'packets',
      minThreshold: 1,
      costPerUnit: 25,
      notes: 'Daily jeera tadka (₹6.17 for 50 orders, ₹0.123/meal)'
    },
    {
      name: 'Kali Mirch (Black Pepper)',
      category: 'spices_oil',
      currentStock: 2,
      unit: 'packets',
      minThreshold: 1,
      costPerUnit: 0,
      notes: 'Kali mirch buffer (₹0 for 50 orders)'
    },
    {
      name: 'Kasuri Methi',
      category: 'spices_oil',
      currentStock: 4,
      unit: 'packets',
      minThreshold: 1,
      costPerUnit: 25,
      notes: 'Aroma & sabzi tempering (₹6.25 for 50 orders, ₹0.125/meal)'
    },
    {
      name: 'Lahsun (Garlic)',
      category: 'dairy_perishables',
      currentStock: 5,
      unit: 'kg',
      minThreshold: 1,
      costPerUnit: 100,
      notes: 'Fresh garlic cloves (₹10 for 50 orders, ₹0.20/meal)'
    },
    {
      name: 'Hari Mirch (Green Chilli)',
      category: 'dairy_perishables',
      currentStock: 4,
      unit: 'kg',
      minThreshold: 1,
      costPerUnit: 50,
      notes: 'Fresh green chillies (₹5 for 50 orders, ₹0.10/meal)'
    },
    {
      name: 'Pyaj (Onion)',
      category: 'dairy_perishables',
      currentStock: 20,
      unit: 'kg',
      minThreshold: 5,
      costPerUnit: 28,
      notes: 'Gravy & fresh salad (₹70 for 50 orders, ₹1.40/meal)'
    },
    {
      name: 'Dal (Daily Pulses)',
      category: 'raw_grocery',
      currentStock: 25,
      unit: 'kg',
      minThreshold: 5,
      costPerUnit: 90,
      notes: 'Yellow toor / moong daily dal (₹135 for 50 orders, ₹2.70/meal)'
    },
    {
      name: 'Chawal (Daily Rice)',
      category: 'raw_grocery',
      currentStock: 30,
      unit: 'kg',
      minThreshold: 8,
      costPerUnit: 40,
      notes: 'Steamed basmati grains (₹120 for 50 orders, ₹2.40/meal)'
    },

    // 2. Operational & Daily Delivery Expenses (5 Items matching 50-orders ₹955 cost)
    {
      name: 'Main Sabji (Fresh Veggies)',
      category: 'dairy_perishables',
      currentStock: 7,
      unit: 'days',
      minThreshold: 1,
      costPerUnit: 300,
      notes: 'Daily seasonal fresh vegetables basket (₹300 for 50 orders, ₹6.00/meal)'
    },
    {
      name: 'Cooking Gas (Commercial LPG)',
      category: 'cleaning_other',
      currentStock: 10,
      unit: 'days',
      minThreshold: 2,
      costPerUnit: 200,
      notes: 'Commercial kitchen LPG burners (₹200 for 50 orders, ₹4.00/meal)'
    },
    {
      name: 'Meal Packing (Boxes, Trays, Foils)',
      category: 'packaging',
      currentStock: 250,
      unit: 'pieces',
      minThreshold: 50,
      costPerUnit: 3.76,
      notes: 'Boxes, meal trays & silver foil (₹188 for 50 orders, ₹3.76/meal)'
    },
    {
      name: 'Delivery Petrol (Rider Conveyance)',
      category: 'cleaning_other',
      currentStock: 7,
      unit: 'days',
      minThreshold: 1,
      costPerUnit: 166.67,
      notes: 'Daily rider bike petrol conveyance (₹166.67 for 50 orders, ₹3.33/meal)'
    },
    {
      name: 'Hidden & Miscellaneous Cost Buffer',
      category: 'cleaning_other',
      currentStock: 10,
      unit: 'days',
      minThreshold: 2,
      costPerUnit: 100,
      notes: 'Cleaning, kitchen buffer & spillages (₹100 for 50 orders, ₹2.00/meal)'
    },

    // 3. Reusable Assets & Packaging Kits
    {
      name: 'Steel Tiffin Dabba (3-Tier Subscription Box)',
      category: 'tiffin_boxes',
      currentStock: 42,
      unit: 'boxes',
      minThreshold: 10,
      costPerUnit: 320,
      notes: 'Reusable subscription tiffins for long-term plans'
    },
    {
      name: 'Cutlery Kits (Spoon + Tissue + Toothpick)',
      category: 'packaging',
      currentStock: 350,
      unit: 'kits',
      minThreshold: 60,
      costPerUnit: 1.5,
      notes: 'Packed with every delivery order'
    }
  ];

  for (const item of defaultItems) {
    const exists = await InventoryItem.findOne({
      name: { $regex: new RegExp('^' + item.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') }
    });
    if (!exists) {
      await InventoryItem.create(item);
    }
  }
};

// 1. GET INVENTORY OVERVIEW & DASHBOARD
exports.getInventoryOverview = asyncHandler(async (req, res, next) => {
  await seedDefaultInventory();

  const { category, search, lowStockOnly } = req.query;

  const query = { isActive: true };

  if (category && category !== 'all') {
    query.category = category;
  }

  if (search && search.trim()) {
    query.name = { $regex: search.trim(), $options: 'i' };
  }

  let items = await InventoryItem.find(query).sort({ currentStock: 1, name: 1 }).lean();

  if (lowStockOnly === 'true') {
    items = items.filter(i => i.currentStock <= i.minThreshold);
  }

  // Calculate Overview Stats
  const allActive = await InventoryItem.find({ isActive: true }).lean();
  const lowStockItems = allActive.filter(i => i.currentStock <= i.minThreshold);
  const outOfStockItems = allActive.filter(i => i.currentStock === 0);

  let totalValue = 0;
  allActive.forEach(item => {
    totalValue += (item.currentStock || 0) * (item.costPerUnit || 0);
  });

  // Calculate exact Meal Demand & Kitchen Raw Material Estimator
  const todayString = getIndianDateString(new Date());
  const { getStartOfDayFromDateString } = require('../services/tiffinDeliveryService');
  const startOfDay = getStartOfDayFromDateString(todayString);
  const Order = require('../models/orderSchema');

  // Count active daily deliveries, active subscriptions (with plan details) and today's food orders
  const [todayDeliveries, activeSubs, todayOrders] = await Promise.all([
    DailyDelivery.find({ dateString: todayString, status: { $ne: 'cancelled' } }).lean(),
    Subscription.find({ status: 'active' }).populate('planId').lean(),
    Order.find({
      createdAt: { $gte: startOfDay },
      status: { $nin: ['Cancelled', 'cancelled', 'Rejected', 'rejected'] }
    }).lean()
  ]);

  // 1. Fixed Subscription Tiffins (Active Subscribers)
  let totalSubscriberMealsToday = 0;
  let subscriptionRevenueToday = 0;
  let subLunchCount = 0;
  let subDinnerCount = 0;

  const subMap = new Map();
  activeSubs.forEach(s => subMap.set(s._id.toString(), s));

  if (todayDeliveries.length > 0) {
    todayDeliveries.forEach(d => {
      const slot = (d.slot || 'lunch').toLowerCase();
      const qty = Number(d.quantity) || 1;
      if (slot === 'dinner') subDinnerCount += qty;
      else subLunchCount += qty;
      totalSubscriberMealsToday += qty;

      const sub = subMap.get(d.subscriptionId?.toString());
      let perMealRate = 80;
      if (sub) {
        const dur = Number(sub.duration) || 30;
        const mPerDay = (sub.planType === 'both' ? 2 : 1) * (Number(sub.quantity) || 1);
        const totalPlanMeals = dur * mPerDay;
        const netPrice = Math.max(0, (Number(sub.price) || (sub.planId && Number(sub.planId.price)) || 0) - (Number(sub.referralDiscount) || 0));
        if (netPrice > 0 && totalPlanMeals > 0) {
          perMealRate = netPrice / totalPlanMeals;
        } else {
          perMealRate = sub.planType === 'both' ? 75 : 80;
        }
      }
      subscriptionRevenueToday += perMealRate * qty;
    });
  } else if (activeSubs.length > 0) {
    activeSubs.forEach(sub => {
      const qty = Number(sub.quantity) || 1;
      const dur = Number(sub.duration) || 30;
      const pName = (sub.planName || (sub.planId && sub.planId.title) || '').toLowerCase();
      const pType = (sub.planType || (sub.planId && sub.planId.planType) || '').toLowerCase();
      const mTypes = Array.isArray(sub.mealTypes) ? sub.mealTypes.map(m => m.toLowerCase()) : [];

      const hasLunch = pType === 'lunch' || pType === 'both' || mTypes.includes('lunch') || pName.includes('lunch') || pName.includes('both');
      const hasDinner = pType === 'dinner' || pType === 'both' || mTypes.includes('dinner') || pName.includes('dinner') || pName.includes('both');

      const mealsPerDay = ((hasLunch && hasDinner) || pType === 'both' ? 2 : 1) * qty;

      if (hasLunch) subLunchCount += qty;
      if (hasDinner) subDinnerCount += qty;
      if (!hasLunch && !hasDinner) subLunchCount += qty;

      totalSubscriberMealsToday += mealsPerDay;

      const totalPlanMeals = dur * mealsPerDay;
      const netPrice = Math.max(0, (Number(sub.price) || (sub.planId && Number(sub.planId.price)) || 0) - (Number(sub.referralDiscount) || 0));
      let perMealRate = 80;
      if (netPrice > 0 && totalPlanMeals > 0) {
        perMealRate = netPrice / totalPlanMeals;
      } else {
        perMealRate = pType === 'both' ? 75 : 80;
      }
      subscriptionRevenueToday += perMealRate * mealsPerDay;
    });
  }

  // 2. Daily On-Demand Orders (Daily Thalis)
  let totalOnDemandMealsToday = 0;
  let onDemandRevenueToday = 0;
  let onDemandLunchCount = 0;
  let onDemandDinnerCount = 0;

  todayOrders.forEach(ord => {
    const qty = ord.items?.reduce((s, it) => s + (Number(it.quantity) || 1), 0) || 1;
    const slot = (ord.timeSlot || ord.metadata?.mealType || 'lunch').toLowerCase();
    if (slot.includes('dinner') || slot.includes('evening')) onDemandDinnerCount += qty;
    else onDemandLunchCount += qty;

    totalOnDemandMealsToday += qty;
    onDemandRevenueToday += Number(ord.totalAmount) || (qty * 99);
  });

  // 3. Combined Total Meals
  const totalMealsToday = totalSubscriberMealsToday + totalOnDemandMealsToday;
  const todayLunchCount = subLunchCount + onDemandLunchCount;
  const todayDinnerCount = subDinnerCount + onDemandDinnerCount;

  // 4. Effective Rates & Real Revenue
  const avgSubscriberPerMealRate = totalSubscriberMealsToday > 0 ? (subscriptionRevenueToday / totalSubscriberMealsToday) : 80;
  const avgOnDemandPerMealRate = totalOnDemandMealsToday > 0 ? (onDemandRevenueToday / totalOnDemandMealsToday) : 99;

  const totalActualRevenueToday = Math.round(subscriptionRevenueToday + onDemandRevenueToday);
  const blendedRatePerMeal = totalMealsToday > 0 ? Number((totalActualRevenueToday / totalMealsToday).toFixed(2)) : 85.70;

  // Helper for Real-World Economies of Scale Calculation (Fixed vs Variable Cost Curve)
  const calculateEconomiesOfScale = (mealCount, sellingPrice = 99) => {
    const n = Math.max(1, Number(mealCount) || 1);
    const sp = Math.max(1, Number(sellingPrice) || 99);

    // Sub-linear scaling exponents based on commercial central kitchen physics:
    // - Cooking gas: Base heat overhead, doesn't double at 100 orders (~₹279 vs ₹200)
    // - Delivery petrol: Route density & multi-drop clusters (~₹239 vs ₹166.67)
    // - Packaging: 1 box/thali with wholesale carton discounts (~₹366 vs ₹188)
    // - Main sabzi: Mandi wholesale crate rates (~₹560 vs ₹300)
    // - Hidden / Overhead: Semi-fixed cleaning & maintenance (~₹137 vs ₹100)
    // - Raw grocery: 15 items with batching efficiency and bulk grain discounts (~₹2,472 vs ₹1,288)
    const gasCost = 200 * Math.pow(n / 50, 0.48);
    const petrolCost = 166.67 * Math.pow(n / 50, 0.52);
    const packingCost = 188 * Math.pow(n / 50, 0.96);
    const sabziCost = 300 * Math.pow(n / 50, 0.90);
    const hiddenCost = 100 * Math.pow(n / 50, 0.45);

    const operationalCost = gasCost + petrolCost + packingCost + sabziCost + hiddenCost;
    const rawGroceryCost = 1288.42 * Math.pow(n / 50, 0.94);

    const totalCost = rawGroceryCost + operationalCost;
    const costPerThali = totalCost / n;
    const revenue = n * sp;
    const netProfit = revenue - totalCost;
    const profitMargin = (netProfit / revenue) * 100;

    return {
      mealCount: n,
      rawGroceryCost: Math.round(rawGroceryCost),
      operationalCost: Math.round(operationalCost),
      totalCost: Math.round(totalCost),
      costPerThali: Number(costPerThali.toFixed(2)),
      revenue: Math.round(revenue),
      netProfit: Math.round(netProfit),
      profitMargin: Number(profitMargin.toFixed(1)),
      monthlyProfit: Math.round(netProfit * 30),
      breakdown: {
        gasCost: Math.round(gasCost),
        petrolCost: Math.round(petrolCost),
        packingCost: Math.round(packingCost),
        sabziCost: Math.round(sabziCost),
        hiddenCost: Math.round(hiddenCost)
      }
    };
  };

  // Base 50-order benchmark with realistic dual-stream model (e.g. 35 fixed tiffins @ ₹80 + 15 on-demand @ ₹99)
  const baselineRevenue50 = Math.round((35 * 80) + (15 * 99)); // ₹4,285
  const baselineRate50 = Number((baselineRevenue50 / 50).toFixed(2)); // ₹85.70

  // 5. Calculate today's scale with blended rate
  const effectiveMealCount = totalMealsToday > 0 ? totalMealsToday : 50;
  const todayScale = calculateEconomiesOfScale(
    effectiveMealCount,
    totalMealsToday > 0 ? blendedRatePerMeal : baselineRate50
  );

  // If we have actual today meals, overwrite revenue with exact rupee sum from subscribers + orders
  if (totalMealsToday > 0) {
    todayScale.revenue = totalActualRevenueToday;
    todayScale.netProfit = totalActualRevenueToday - todayScale.totalCost;
    todayScale.profitMargin = Number(((todayScale.netProfit / totalActualRevenueToday) * 100).toFixed(1));
    todayScale.monthlyProfit = todayScale.netProfit * 30;
  }

  // Dual-Stream Revenue & True Profit Breakdown
  const revenueBreakdown = {
    // Fixed Subscription Tiffins Stream
    subscriberMeals: totalSubscriberMealsToday,
    subscriberRevenue: Math.round(subscriptionRevenueToday),
    avgSubscriberPerMealRate: Number(avgSubscriberPerMealRate.toFixed(2)),
    subscriberCostEstimate: Math.round(totalSubscriberMealsToday * todayScale.costPerThali),
    subscriberNetProfit: Math.round(subscriptionRevenueToday - (totalSubscriberMealsToday * todayScale.costPerThali)),
    subscriberMarginPercent: subscriptionRevenueToday > 0
      ? Number((((subscriptionRevenueToday - (totalSubscriberMealsToday * todayScale.costPerThali)) / subscriptionRevenueToday) * 100).toFixed(1))
      : 0,

    // On-Demand Orders Stream
    onDemandMeals: totalOnDemandMealsToday,
    onDemandRevenue: Math.round(onDemandRevenueToday),
    avgOnDemandPerMealRate: Number(avgOnDemandPerMealRate.toFixed(2)),
    onDemandCostEstimate: Math.round(totalOnDemandMealsToday * todayScale.costPerThali),
    onDemandNetProfit: Math.round(onDemandRevenueToday - (totalOnDemandMealsToday * todayScale.costPerThali)),
    onDemandMarginPercent: onDemandRevenueToday > 0
      ? Number((((onDemandRevenueToday - (totalOnDemandMealsToday * todayScale.costPerThali)) / onDemandRevenueToday) * 100).toFixed(1))
      : 0,

    // Combined Blended Performance
    totalMeals: totalMealsToday,
    blendedTotalRevenue: totalMealsToday > 0 ? totalActualRevenueToday : baselineRevenue50,
    blendedEffectivePerMealRate: totalMealsToday > 0 ? blendedRatePerMeal : baselineRate50,
    kitchenProductionCost: todayScale.totalCost,
    costPerThali: todayScale.costPerThali,
    trueNetProfit: todayScale.netProfit,
    trueProfitMarginPercent: todayScale.profitMargin,
    monthlyProjectedProfit: todayScale.monthlyProfit,

    // Comparison against flat naive ₹99
    naiveRevenueAt99: Math.round(effectiveMealCount * 99),
    naiveProfitAt99: Math.round((effectiveMealCount * 99) - todayScale.totalCost),
    profitAdjustmentDueToSubscriptions: Math.round(
      (effectiveMealCount * 99) - (totalMealsToday > 0 ? totalActualRevenueToday : baselineRevenue50)
    )
  };

  // User's Real 50-Orders Daily Costing Benchmarks
  const costBenchmarks = {
    baseOrdersCount: 50,
    benchmarkSellingPrice: 99,
    rawMaterials: [
      { name: 'Aata (Wheat Flour)', spec: '50 kg / 3 days (16.67 kg/day)', costPer50: 580, costPerMeal: 11.60, unit: 'kg' },
      { name: 'Cooking Oil (Tel)', spec: '15 kg / 10 days (₹2,500 / tin)', costPer50: 250, costPerMeal: 5.00, unit: 'liters' },
      { name: 'Dal (Daily Pulses)', spec: 'Toor / Moong Daily Dal', costPer50: 135, costPerMeal: 2.70, unit: 'kg' },
      { name: 'Chawal (Rice)', spec: 'Steamed / Basmati Grains', costPer50: 120, costPerMeal: 2.40, unit: 'kg' },
      { name: 'Pyaj (Onion)', spec: 'Daily Gravy & Salad', costPer50: 70, costPerMeal: 1.40, unit: 'kg' },
      { name: 'Mirch (Red Chilli Powder)', spec: 'Seasoning & Tadka', costPer50: 54, costPerMeal: 1.08, unit: 'grams' },
      { name: 'Saunf', spec: 'Tadka & Flavoring', costPer50: 16, costPerMeal: 0.32, unit: 'grams' },
      { name: 'Hing / Garam Masale', spec: 'Aromatic Spices', costPer50: 16, costPerMeal: 0.32, unit: 'grams' },
      { name: 'Haldi (Turmeric)', spec: 'Daily Spices', costPer50: 15, costPerMeal: 0.30, unit: 'grams' },
      { name: 'Lahsun (Garlic)', spec: 'Tadka & Chutney', costPer50: 10, costPerMeal: 0.20, unit: 'grams' },
      { name: 'Kasuri Methi', spec: 'Aroma & Gravy', costPer50: 6.25, costPerMeal: 0.125, unit: 'grams' },
      { name: 'Jeera (Cumin Seeds)', spec: 'Tempering & Tadka', costPer50: 6.17, costPerMeal: 0.123, unit: 'grams' },
      { name: 'Namak (Salt)', spec: 'Daily Cooking', costPer50: 5, costPerMeal: 0.10, unit: 'kg' },
      { name: 'Hari Mirch (Green Chilli)', spec: 'Fresh Chillies', costPer50: 5, costPerMeal: 0.10, unit: 'kg' },
      { name: 'Kali Mirch', spec: 'Crushed Peppercorns', costPer50: 0, costPerMeal: 0, unit: 'grams' }
    ],
    operationalExpenses: [
      { name: 'Main Sabji (Fresh Veggies)', spec: 'Seasonal Daily Sabzi', costPer50: 300, costPerMeal: 6.00 },
      { name: 'Cooking Gas (Commercial LPG)', spec: 'Burners & Tandoor', costPer50: 200, costPerMeal: 4.00 },
      { name: 'Packing (Boxes, Trays, Foils)', spec: 'Meal Trays, Containers, Foils', costPer50: 188, costPerMeal: 3.76 },
      { name: 'Delivery Fuel (Petrol)', spec: 'Rider Bike Conveyance', costPer50: 166.67, costPerMeal: 3.33 },
      { name: 'Hidden & Miscellaneous Cost', spec: 'Cleaning, Wastage, Buffer', costPer50: 100, costPerMeal: 2.00 }
    ],
    totals: {
      rawMaterialTotal50: 1288.42,
      operationalTotal50: 954.67,
      grandTotalCost50: 2243.09,
      costPerMeal: 44.86,
      rawMaterialPerMeal: 25.77,
      operationalPerMeal: 19.09,
      benchmarkRevenue50: 4950,
      benchmarkNetProfit50: 2706.91,
      profitMarginPercent: 54.7,
      // Dual-stream 50 orders (35 fixed subs @ ₹80 + 15 on-demand @ ₹99)
      blendedRevenue50: baselineRevenue50,
      blendedNetProfit50: baselineRevenue50 - 2243.09,
      blendedMarginPercent: Number((((baselineRevenue50 - 2243.09) / baselineRevenue50) * 100).toFixed(1)),
      fixedSubMealRate: 80,
      onDemandMealRate: 99
    },
    revenueBreakdown,
    // Real-world Economies of Scale Comparative Benchmarks
    scaleComparison: [25, 50, 75, 100, 200].map(cnt => calculateEconomiesOfScale(cnt, 99))
  };

  const kitchenDemandForecast = {
    todayMealsTotal: totalMealsToday,
    lunchCount: todayLunchCount,
    dinnerCount: todayDinnerCount,
    subscriberMealsTotal: totalSubscriberMealsToday,
    onDemandMealsTotal: totalOnDemandMealsToday,
    activeSubscribers: activeSubs.length,
    revenueBreakdown,
    costSummary: {
      estimatedTodayRawCost: todayScale.rawGroceryCost,
      estimatedTodayOperationsCost: todayScale.operationalCost,
      estimatedTodayTotalCost: todayScale.totalCost,
      estimatedTodayRevenue: todayScale.revenue,
      estimatedTodayProfit: todayScale.netProfit,
      costPerThali: todayScale.costPerThali,
      linearCostPerThali: 44.86,
      blendedEffectiveRate: blendedRatePerMeal
    },
    estimatedMaterials: {
      wheatAttaKg: (totalMealsToday * 0.333).toFixed(1),
      cookingOilLiters: (totalMealsToday * 0.03).toFixed(2),
      riceKg: (totalMealsToday * 0.06).toFixed(1),
      dalKg: (totalMealsToday * 0.03).toFixed(1),
      vegetablesExpense: Math.round(todayScale.breakdown.sabziCost),
      packagingTraysPcs: totalMealsToday,
      packagingExpense: Math.round(todayScale.breakdown.packingCost)
    }
  };

  res.status(200).json({
    success: true,
    data: {
      stats: {
        totalItemsCount: allActive.length,
        lowStockCount: lowStockItems.length,
        outOfStockCount: outOfStockItems.length,
        estimatedTotalValue: Math.round(totalValue),
        packagingItemsCount: allActive.filter(i => i.category === 'packaging').length,
        groceryItemsCount: allActive.filter(i => i.category === 'raw_grocery').length,
        costPerThali: 44.86
      },
      lowStockList: lowStockItems.map(i => ({
        id: i._id,
        name: i.name,
        category: i.category,
        currentStock: i.currentStock,
        minThreshold: i.minThreshold,
        unit: i.unit
      })),
      demandForecast: kitchenDemandForecast,
      costBenchmarks,
      items
    }
  });
});

// 2. CREATE INVENTORY ITEM
exports.createInventoryItem = asyncHandler(async (req, res, next) => {
  const { name, category, currentStock, unit, minThreshold, costPerUnit, notes, supplier } = req.body;

  if (!name || !unit) {
    return next(new AppError('Name and unit are required', 400));
  }

  const newItem = await InventoryItem.create({
    name: name.trim(),
    category: category || 'packaging',
    currentStock: Number(currentStock) || 0,
    unit,
    minThreshold: Number(minThreshold) || 10,
    costPerUnit: Number(costPerUnit) || 0,
    notes: notes || '',
    supplier: supplier || {},
    recentLogs: currentStock > 0 ? [{
      type: 'restock',
      quantityChanged: Number(currentStock),
      previousStock: 0,
      newStock: Number(currentStock),
      cost: (Number(currentStock) * (Number(costPerUnit) || 0)),
      note: 'Initial opening stock',
      performedBy: req.user?._id
    }] : []
  });

  res.status(201).json({
    success: true,
    message: 'Inventory item added successfully',
    data: newItem
  });
});

// 3. UPDATE INVENTORY ITEM
exports.updateInventoryItem = asyncHandler(async (req, res, next) => {
  const item = await InventoryItem.findById(req.params.id);
  if (!item || !item.isActive) {
    return next(new AppError('Inventory item not found', 404));
  }

  const { name, category, unit, minThreshold, costPerUnit, notes, supplier } = req.body;

  if (name) item.name = name.trim();
  if (category) item.category = category;
  if (unit) item.unit = unit;
  if (minThreshold !== undefined) item.minThreshold = Number(minThreshold);
  if (costPerUnit !== undefined) item.costPerUnit = Number(costPerUnit);
  if (notes !== undefined) item.notes = notes;
  if (supplier) item.supplier = supplier;

  await item.save();

  res.status(200).json({
    success: true,
    message: 'Item updated successfully',
    data: item
  });
});

// 4. ADJUST STOCK (QUICK RESTOCK OR USAGE DEDUCTION)
exports.adjustStock = asyncHandler(async (req, res, next) => {
  const { quantity, type, note, totalCost } = req.body;
  const numQty = Number(quantity);

  if (isNaN(numQty) || numQty === 0) {
    return next(new AppError('Valid quantity is required', 400));
  }

  const item = await InventoryItem.findById(req.params.id);
  if (!item || !item.isActive) {
    return next(new AppError('Inventory item not found', 404));
  }

  const prevStock = item.currentStock;
  let newStock = prevStock;

  // Determine addition or reduction
  if (type === 'restock') {
    newStock = prevStock + Math.abs(numQty);
    item.lastRestockedAt = new Date();
  } else {
    // usage, wastage, or correction
    newStock = Math.max(0, prevStock - Math.abs(numQty));
  }

  item.currentStock = newStock;

  // Push history log (keep last 30 logs)
  item.recentLogs.unshift({
    type: type || (numQty > 0 ? 'restock' : 'usage'),
    quantityChanged: Math.abs(numQty),
    previousStock: prevStock,
    newStock: newStock,
    cost: Number(totalCost) || 0,
    note: note || (type === 'restock' ? 'Stock refilled' : 'Kitchen usage recorded'),
    performedBy: req.user?._id,
    createdAt: new Date()
  });

  if (item.recentLogs.length > 30) {
    item.recentLogs = item.recentLogs.slice(0, 30);
  }

  await item.save();

  res.status(200).json({
    success: true,
    message: `Stock updated for ${item.name}`,
    data: {
      id: item._id,
      name: item.name,
      previousStock: prevStock,
      currentStock: item.currentStock,
      unit: item.unit,
      isLowStock: item.currentStock <= item.minThreshold
    }
  });
});

// 5. DELETE INVENTORY ITEM (SOFT DELETE)
exports.deleteInventoryItem = asyncHandler(async (req, res, next) => {
  const item = await InventoryItem.findByIdAndUpdate(
    req.params.id,
    { isActive: false },
    { new: true }
  );

  if (!item) {
    return next(new AppError('Item not found', 404));
  }

  res.status(200).json({
    success: true,
    message: 'Inventory item removed successfully'
  });
});

// 6. GET MENU DISHES AVAILABILITY (PURE THALI MODEL - NO GROCERY / FAST FOOD)
exports.getMenuAvailability = asyncHandler(async (req, res, next) => {
  const DailyMenu = require('../models/dailyMenu');
  const todayString = getIndianDateString(new Date());

  // 1. Fetch Today's Daily Menu (Tommalu Thalis)
  let todayMenu = await DailyMenu.findOne({ date: todayString });
  if (!todayMenu) {
    // Fallback to most recent daily menu
    todayMenu = await DailyMenu.findOne({}).sort({ date: -1 });
  }

  const unifiedDishes = [];

  if (todayMenu) {
    // A. Regular Thali (₹99)
    const reg = todayMenu.thalis?.regular || { name: 'Regular Thali', price: 99, isAvailable: true };
    unifiedDishes.push({
      id: `${todayMenu._id}_thali_regular`,
      name: reg.name || 'Regular Thali',
      category: 'Daily Thali (Lunch & Dinner)',
      price: reg.price || 99,
      isAvailable: reg.isAvailable !== false,
      inStock: reg.isAvailable !== false,
      stockQuantity: 'Daily Fresh Thali',
      foodType: 'veg',
      sourceType: 'daily_thali',
      thaliKey: 'regular',
      dailyMenuId: todayMenu._id.toString()
    });

    // B. Desi Special Thali (₹119)
    const desi = todayMenu.thalis?.desiSpecial || { name: 'Desi Special Thali', price: 119, isAvailable: true };
    unifiedDishes.push({
      id: `${todayMenu._id}_thali_desiSpecial`,
      name: desi.name || 'Desi Special Thali',
      category: 'Desi Ghee & Chawal Thali',
      price: desi.price || 119,
      isAvailable: desi.isAvailable !== false,
      inStock: desi.isAvailable !== false,
      stockQuantity: 'Daily Fresh Thali',
      foodType: 'veg',
      sourceType: 'daily_thali',
      thaliKey: 'desiSpecial',
      dailyMenuId: todayMenu._id.toString()
    });

    // C. Paneer Special Thali (₹199)
    const paneer = todayMenu.thalis?.paneerSpecial || { name: 'Paneer Special Thali', price: 199, isAvailable: true };
    unifiedDishes.push({
      id: `${todayMenu._id}_thali_paneerSpecial`,
      name: paneer.name || 'Paneer Special Thali',
      category: 'Executive Paneer Meal',
      price: paneer.price || 199,
      isAvailable: paneer.isAvailable !== false,
      inStock: paneer.isAvailable !== false,
      stockQuantity: 'Daily Fresh Thali',
      foodType: 'veg',
      sourceType: 'daily_thali',
      thaliKey: 'paneerSpecial',
      dailyMenuId: todayMenu._id.toString()
    });

    // D. Sunday / Weekend Special (if configured)
    if (todayMenu.sundayMenu?.lunchItemName || todayMenu.dayOfWeek === 'Sunday' || todayMenu.sundayMenu?.isConfigured) {
      const sun = todayMenu.sundayMenu || {};
      unifiedDishes.push({
        id: `${todayMenu._id}_sunday_special`,
        name: sun.lunchItemName || sun.specialItemName || 'Sunday Special Paratha Menu',
        category: 'Sunday Special Feast',
        price: sun.lunchPrice || sun.price || 99,
        isAvailable: sun.isLunchSlotOpen !== false,
        inStock: sun.isLunchSlotOpen !== false,
        stockQuantity: 'Weekend Special',
        foodType: 'veg',
        sourceType: 'sunday_special',
        dailyMenuId: todayMenu._id.toString()
      });
    }
  }

  // 2. Fetch Homemade Food specials (if any configured by admin)
  const homemadeItems = await HomemadeFood.find({}).sort({ name: 1 }).lean();
  homemadeItems.forEach(h => {
    unifiedDishes.push({
      id: h._id.toString(),
      name: h.name,
      category: 'Homemade Kitchen Special',
      price: h.price,
      isAvailable: h.isActive !== false,
      inStock: h.availableQuantity !== 0,
      stockQuantity: h.availableQuantity === -1 ? 'Unlimited' : (h.availableQuantity || 0),
      foodType: 'veg',
      sourceType: 'homemade_special',
      isTodaysSpecial: h.isTodaysSpecial || false
    });
  });

  res.status(200).json({
    success: true,
    totalDishes: unifiedDishes.length,
    inStockCount: unifiedDishes.filter(d => d.isAvailable).length,
    outOfStockCount: unifiedDishes.filter(d => !d.isAvailable).length,
    dishes: unifiedDishes
  });
});

// 7. TOGGLE MENU DISH AVAILABILITY (1-CLICK IN STOCK / SOLD OUT)
exports.toggleDishAvailability = asyncHandler(async (req, res, next) => {
  const { dishId, sourceType, isAvailable, thaliKey, dailyMenuId } = req.body;

  if (!dishId || !sourceType) {
    return next(new AppError('Dish ID and source type are required', 400));
  }

  const targetState = Boolean(isAvailable);
  const DailyMenu = require('../models/dailyMenu');

  if (sourceType === 'daily_thali') {
    const key = thaliKey || (dishId.includes('regular') ? 'regular' : dishId.includes('desiSpecial') ? 'desiSpecial' : 'paneerSpecial');
    const menuId = dailyMenuId || dishId.split('_')[0];

    const todayMenu = await DailyMenu.findById(menuId);
    if (!todayMenu) {
      return next(new AppError('Daily Menu record not found', 404));
    }

    if (!todayMenu.thalis) todayMenu.thalis = {};
    if (!todayMenu.thalis[key]) {
      todayMenu.thalis[key] = { isAvailable: targetState };
    } else {
      todayMenu.thalis[key].isAvailable = targetState;
    }

    todayMenu.markModified('thalis');
    await todayMenu.save();

    const thaliName = todayMenu.thalis[key]?.name || key;
    return res.status(200).json({
      success: true,
      message: `${thaliName} marked as ${targetState ? 'In Stock (Available)' : 'Sold Out'}`,
      isAvailable: targetState
    });
  } else if (sourceType === 'sunday_special') {
    const menuId = dailyMenuId || dishId.split('_')[0];
    const todayMenu = await DailyMenu.findById(menuId);
    if (!todayMenu) return next(new AppError('Daily menu record not found', 404));

    if (!todayMenu.sundayMenu) todayMenu.sundayMenu = {};
    todayMenu.sundayMenu.isLunchSlotOpen = targetState;
    todayMenu.markModified('sundayMenu');
    await todayMenu.save();

    return res.status(200).json({
      success: true,
      message: `Sunday Special marked as ${targetState ? 'In Stock (Available)' : 'Sold Out'}`,
      isAvailable: targetState
    });
  } else if (sourceType === 'homemade_special') {
    const doc = await HomemadeFood.findById(dishId);
    if (!doc) return next(new AppError('Homemade dish not found', 404));
    doc.isActive = targetState;
    if (!targetState) {
      doc.availableQuantity = 0;
    } else if (doc.availableQuantity === 0) {
      doc.availableQuantity = -1;
    }
    await doc.save();
    return res.status(200).json({
      success: true,
      message: `${doc.name} marked as ${targetState ? 'In Stock (Available)' : 'Sold Out'}`,
      isAvailable: targetState
    });
  } else {
    const Menu = require('../models/menuItems');
    const doc = await Menu.findById(dishId);
    if (doc) {
      doc.isAvailable = targetState;
      doc.inStock = targetState;
      await doc.save();
    }
    return res.status(200).json({
      success: true,
      message: `Item status updated to ${targetState ? 'In Stock' : 'Sold Out'}`,
      isAvailable: targetState
    });
  }
});
