const InventoryItem = require('../models/inventoryItem');
const Menu = require('../models/menuItems');
const { HomemadeFood } = require('../models/homemadeFood');
const DailyDelivery = require('../models/dailyDeliverySchema');
const Subscription = require('../models/subscriptionSchema');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/appError');
const { getIndianDateString } = require('../services/tiffinDeliveryService');

exports.getInventoryOverview = asyncHandler(async (req, res, next) => {
  const {category,search,lowStockOnly}=req.query;
  const term=String(search || '').trim().toLowerCase();
  const allActive=await InventoryItem.find({isActive:true}).sort({currentStock:1,name:1}).lean();
  const items=allActive.filter(i=>(!category || category==='all' || i.category===category) &&
    (!term || i.name.toLowerCase().includes(term)) &&
    (lowStockOnly!=='true' || i.currentStock<=i.minThreshold));
  const lowStockItems = allActive.filter(i => i.currentStock <= i.minThreshold);
  const outOfStockItems = allActive.filter(i => i.currentStock === 0);

  let totalValue = 0;
  allActive.forEach(item => {
    totalValue += (item.currentStock || 0) * (item.costPerUnit || 0);
  });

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

      },
      lowStockList: lowStockItems.map(i => ({
        id: i._id,
        name: i.name,
        category: i.category,
        currentStock: i.currentStock,
        minThreshold: i.minThreshold,
        unit: i.unit
      })),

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
    minThreshold: Number(minThreshold ?? 10),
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
  if (unit && unit !== item.unit) return next(new AppError("Create a new item to change units",400));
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

  if (!Number.isFinite(numQty) || numQty<=0 || !['restock','usage','wastage'].includes(type) ||
      !Number.isFinite(Number(totalCost ?? 0)) || Number(totalCost ?? 0)<0) {
    return next(new AppError('Valid quantity is required', 400));
  }

  const item = await InventoryItem.findById(req.params.id);
  if (!item || !item.isActive) {
    return next(new AppError('Inventory item not found', 404));
  }

  const prevStock = item.currentStock;
  const newStock=Number((prevStock+(type==='restock'?numQty:-numQty)).toFixed(6));
  if (newStock<0 || newStock===prevStock) return next(new AppError('Check available stock and quantity',400));
  const log={type,quantityChanged:numQty,previousStock:prevStock,newStock,cost:Number(totalCost)||0,
    note:note || type,performedBy:req.user?._id,createdAt:new Date()};
  const saved=await InventoryItem.findOneAndUpdate({_id:item._id,currentStock:prevStock,isActive:true,unit:item.unit},{
    $set:{currentStock:newStock,...(type==='restock'?{lastRestockedAt:new Date()}:{})},
    $push:{recentLogs:{$each:[log],$position:0,$slice:30}}
  },{new:true,runValidators:true});
  if (!saved) return next(new AppError('Stock changed. Refresh and retry.',409));

  res.status(200).json({
    success: true,
    message: `Stock updated for ${item.name}`,
    data: {
      id: item._id,
      name: item.name,
      previousStock: prevStock,
      currentStock: saved.currentStock,
      unit: item.unit,
      isLowStock: saved.currentStock <= item.minThreshold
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
    const desi = todayMenu.thalis?.desiSpecial || { name: 'Desi Special Thali', price: 119, isAvailable: false };
    unifiedDishes.push({
      id: `${todayMenu._id}_thali_desiSpecial`,
      name: desi.name || 'Desi Special Thali',
      category: 'Desi Ghee & Chawal Thali',
      price: desi.price || 119,
      isAvailable: Boolean(desi.isAvailable),
      inStock: Boolean(desi.isAvailable),
      stockQuantity: 'Daily Fresh Thali',
      foodType: 'veg',
      sourceType: 'daily_thali',
      thaliKey: 'desiSpecial',
      dailyMenuId: todayMenu._id.toString()
    });

    // C. Paneer Special Thali (₹199)
    const paneer = todayMenu.thalis?.paneerSpecial || { name: 'Paneer Special Thali', price: 199, isAvailable: false };
    unifiedDishes.push({
      id: `${todayMenu._id}_thali_paneerSpecial`,
      name: paneer.name || 'Paneer Special Thali',
      category: 'Executive Paneer Meal',
      price: paneer.price || 199,
      isAvailable: Boolean(paneer.isAvailable),
      inStock: Boolean(paneer.isAvailable),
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
