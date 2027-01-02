const User = require('../models/user');
const Order = require('../models/orderSchema');
const { HomemadeFoodOrder } = require('../models/homemadeFood');
const Subscription = require('../models/subscriptionSchema');
const Expense = require('../models/expenseSchema');
const Store = require('../models/store');
const MenuItem = require('../models/menuItems');
const Payment = require('../models/payment');
const Payout = require('../models/payout');
const Review = require('../models/review');
const Dispute = require('../models/dispute');
const Promotion = require('../models/promotion');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/appError');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { 
  escapeRegExp, 
  isValidObjectId, 
  sanitizePagination, 
  sanitizeString, 
  validateEnum,
  sanitizeSearchQuery 
} = require('../utils/validators');

// GET /api/admin/users
exports.listUsers = asyncHandler(async (req, res) => {
  const { role, status, phone, email, q, page = 1, limit = 20 } = req.query;
  
  // Validate and sanitize pagination
  const { page: pageNum, limit: limitNum, skip } = sanitizePagination(page, limit, 100);
  
  const filter = {role:{$ne:'storeOwner'}};
  
  // Validate enum values - must match model enums exactly
  if (role) {
    const validRole = validateEnum(role, ['customer', 'admin', 'delivery']);
    if (validRole) filter.role = validRole;
  }
  if (status) {
    const validStatus = validateEnum(status, ['active', 'suspended']);
    if (validStatus) filter.status = validStatus;
  }
  
  // Sanitize and escape regex inputs to prevent injection
  if (phone) {
    const sanitizedPhone = sanitizeSearchQuery(phone, 50);
    if (sanitizedPhone) filter.phone = new RegExp(sanitizedPhone, 'i');
  }
  if (email) {
    const sanitizedEmail = sanitizeSearchQuery(email, 100);
    if (sanitizedEmail) filter.email = new RegExp(sanitizedEmail, 'i');
  }
  
  // Sanitize search query
  if (q) {
    const sanitizedQ = sanitizeSearchQuery(q, 100);
    if (sanitizedQ) {
      filter.$or = [
        { name: new RegExp(sanitizedQ, 'i') },
        { email: new RegExp(sanitizedQ, 'i') },
        { phone: new RegExp(sanitizedQ, 'i') }
      ];
    }
  }

  const [items, total] = await Promise.all([
    User.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limitNum),
    User.countDocuments(filter)
  ]);

  res.json({ 
    success: true, 
    data: items.map(item => ({
      id: item._id,
      name: item.name,
      email: item.email,
      role: item.role,
      phone: item.phone,
      status: item.status || 'active',
      adminRole: item.adminRole,
      tokens: item.tokens || 0,
      emailVerified: item.emailVerified || false,
      addresses: item.addresses || [],
      referralCode: item.referralCode || '',
      createdAt: item.createdAt
    })), 
    total,
    pagination: {
      page: pageNum, 
      limit: limitNum,
      totalPages: Math.ceil(total / limitNum)
    } 
  });
});

// POST /api/admin/users (Create a new user directly)
exports.createUser = asyncHandler(async (req, res, next) => {
  const { name, email, phone, password, role = 'customer', tokens = 0, status = 'active' } = req.body;
  if (!name || !email || !password) {
    return next(new AppError('Name, email, and password are required', 400));
  }

  const sanitizedEmail = email.toLowerCase().trim();
  const existingUser = await User.findOne({ email: sanitizedEmail });
  if (existingUser) {
    return next(new AppError('A user with this email already exists', 400));
  }

  if (!['customer','admin','delivery'].includes(role)) return next(new AppError('Invalid role',400));
  const validRole = role;
  const validStatus = validateEnum(status, ['active', 'suspended']) || 'active';

  const user = await User.create({
    name: name.trim(),
    email: sanitizedEmail,
    phone: phone ? phone.trim() : undefined,
    password: password,
    role: validRole,
    status: validStatus,
    tokens: Number(tokens) || 0,
    emailVerified: true
  });

  res.status(201).json({
    success: true,
    data: {
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      phone: user.phone,
      status: user.status,
      tokens: user.tokens,
      emailVerified: user.emailVerified,
      referralCode: user.referralCode,
      createdAt: user.createdAt
    },
    message: 'User created successfully'
  });
});

// PATCH /api/admin/users/:id (Update user profile/role/tokens/status)
exports.updateUser = asyncHandler(async (req, res, next) => {
  const userId = req.params.id;
  if (!isValidObjectId(userId)) {
    return next(new AppError('Invalid user ID', 400));
  }

  const { name, phone, role, status, tokens, addresses } = req.body;
  const updateData = {};
  if (name !== undefined) updateData.name = sanitizeString(name, 100);
  if (phone !== undefined) updateData.phone = sanitizeString(phone, 20);
  if (role !== undefined) {
    const validRole = validateEnum(role, ['customer', 'admin', 'delivery']);
    if (!validRole) return next(new AppError('Invalid role',400));
    updateData.role = validRole;
  }
  if (status !== undefined) {
    const validStatus = validateEnum(status, ['active', 'suspended']);
    if (validStatus) updateData.status = validStatus;
  }
  if (tokens !== undefined) updateData.tokens = Number(tokens);
  if (addresses && Array.isArray(addresses)) updateData.addresses = addresses;

  const user = await User.findByIdAndUpdate(userId, updateData, { new: true });
  if (!user) return next(new AppError('User not found', 404));

  res.json({
    success: true,
    data: {
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      phone: user.phone,
      status: user.status,
      tokens: user.tokens,
      addresses: user.addresses,
      emailVerified: user.emailVerified,
      referralCode: user.referralCode,
      createdAt: user.createdAt
    },
    message: 'User updated successfully'
  });
});

// PATCH /api/admin/users/:id/suspend
exports.suspendUser = asyncHandler(async (req, res, next) => {
  const userId = req.params.id;
  
  // Validate ObjectId
  if (!isValidObjectId(userId)) {
    return next(new AppError('Invalid user ID', 400));
  }
  
  const user = await User.findByIdAndUpdate(
    userId,
    { status: 'suspended' },
    { new: true }
  );
  if (!user) return next(new AppError('User not found', 404));
  res.json({ 
    success: true, 
    data: {
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      phone: user.phone,
      status: user.status,
      adminRole: user.adminRole
    }
  });
});

// PATCH /api/admin/users/:id/reactivate
exports.reactivateUser = asyncHandler(async (req, res, next) => {
  const userId = req.params.id;
  
  // Validate ObjectId
  if (!isValidObjectId(userId)) {
    return next(new AppError('Invalid user ID', 400));
  }
  
  const user = await User.findByIdAndUpdate(
    userId,
    { status: 'active' },
    { new: true }
  );
  if (!user) return next(new AppError('User not found', 404));
  res.json({ 
    success: true, 
    data: {
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      phone: user.phone,
      status: user.status,
      adminRole: user.adminRole
    }
  });
});

// POST /api/admin/users/:id/reset-password
exports.resetPassword = asyncHandler(async (req, res, next) => {
  const { newPassword } = req.body;
  if (!newPassword) {
    return next(new AppError('newPassword is required', 400));
  }
  const hashed = await bcrypt.hash(newPassword, 12);
  const user = await User.findByIdAndUpdate(
    req.params.id,
    { password: hashed },
    { new: true }
  );
  if (!user) return next(new AppError('User not found', 404));
  res.json({ success: true, message: 'Password reset successfully' });
});

// GET /api/admin/users/:id/history/orders
exports.getUserOrders = asyncHandler(async (req, res, next) => {
  const { page = 1, limit = 20 } = req.query;
  const { page: pageNum, limit: limitNum, skip } = sanitizePagination(page, limit, 100);
  
  if (!isValidObjectId(req.params.id)) {
    return next(new AppError('Invalid user ID', 400));
  }

  const user = await User.findById(req.params.id);
  if (!user) return next(new AppError('User not found', 404));

  // Build filter to capture both user ID and phone/email matching
  const conditions = [{ userId: user._id }];
  if (user.phone) {
    conditions.push({ mobileNumber: user.phone });
  }
  if (user.email) {
    conditions.push({ email: user.email });
  }

  const [homemadeOrders, storeOrders] = await Promise.all([
    HomemadeFoodOrder.find({ $or: conditions })
      .populate('foodItem', 'foodName images price')
      .sort({ createdAt: -1 })
      .limit(limitNum),
    Order.find({ userId: user._id })
      .populate('storeId', 'storeName')
      .sort({ createdAt: -1 })
      .limit(limitNum)
  ]);

  const allOrders = [...homemadeOrders, ...storeOrders]
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, limitNum);

  const total = homemadeOrders.length + storeOrders.length;

  res.json({ 
    success: true, 
    data: allOrders, 
    total, 
    pagination: {
      page: pageNum, 
      limit: limitNum,
      totalPages: Math.ceil(total / limitNum) || 1
    }
  });
});

// GET /api/admin/users/:id/history/transactions
exports.getUserTransactions = asyncHandler(async (req, res, next) => {
  const { page = 1, limit = 20 } = req.query;
  const { page: pageNum, limit: limitNum, skip } = sanitizePagination(page, limit, 100);
  
  if (!isValidObjectId(req.params.id)) {
    return next(new AppError('Invalid user ID', 400));
  }

  const filter = { userId: req.params.id };
  const [items, total] = await Promise.all([
    Payment.find(filter)
      .populate('orderId', 'status finalPrice')
      .populate('storeId', 'storeName')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum),
    Payment.countDocuments(filter)
  ]);
  res.json({ 
    success: true, 
    data: items, 
    total, 
    pagination: {
      page: pageNum, 
      limit: limitNum,
      totalPages: Math.ceil(total / limitNum) || 1
    }
  });
});

// GET /api/admin/stores/pending
exports.listPendingStores = asyncHandler(async (req, res) => {
  const { page = 1, limit = 20, city, category, owner } = req.query;
  
  // Validate and sanitize pagination
  const { page: pageNum, limit: limitNum, skip } = sanitizePagination(page, limit, 100);
  
  const filter = { status: { $in: ['submitted', 'pendingApproval',"draft"] } };
  
  // Validate category if provided
  if (category) {
    const sanitizedCategory = sanitizeString(category, 50);
    if (sanitizedCategory) filter.category = sanitizedCategory;
  }
  
  // Sanitize and escape regex for city search
  if (city) {
    const sanitizedCity = sanitizeSearchQuery(city, 100);
    if (sanitizedCity) filter.address = new RegExp(sanitizedCity, 'i');
  }
  
  // Validate ObjectId for owner
  if (owner) {
    if (isValidObjectId(owner)) {
      filter.ownerId = owner;
    } else {
      return res.status(400).json({
        success: false,
        message: 'Invalid owner ID'
      });
    }
  }
  
  const [items, total] = await Promise.all([
    Store.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limitNum).populate('ownerId', 'name email phone'),
    Store.countDocuments(filter)
  ]);
  res.json({ 
    success: true, 
    data: items.map(store => ({
      id: store._id,
      storeName: store.storeName,
      address: store.address,
      phone: store.phone,
      licenseNumber: store.licenseNumber,
      licenseType: store.licenseType,
      category: store.category,
      description: store.description,
      status: store.status,
      isVerified: store.isVerified,
      rejectionReason: store.rejectionReason,
      ownerId: store.ownerId,
      createdAt: store.createdAt
    })), 
    total, 
    pagination: {
      page: pageNum, 
      limit: limitNum,
      totalPages: Math.ceil(total / limitNum)
    }
  });
});

// POST /api/admin/stores/:id/approve
exports.approveStore = asyncHandler(async (req, res, next) => {
  const storeId = req.params.id;
  
  // Validate ObjectId
  if (!isValidObjectId(storeId)) {
    return next(new AppError('Invalid store ID', 400));
  }
  
  const store = await Store.findByIdAndUpdate(
    storeId,
    { status: 'active', isVerified: true, available: true, rejectionReason: undefined },
    { new: true }
  ).populate('ownerId', 'name email phone');
  if (!store) return next(new AppError('Store not found', 404));
  // TODO: notify store owner via email/SMS
  res.json({ 
    success: true, 
    data: {
      id: store._id,
      storeName: store.storeName,
      address: store.address,
      phone: store.phone,
      category: store.category,
      status: store.status,
      isVerified: store.isVerified,
      ownerId: store.ownerId
    }
  });
});

// POST /api/admin/stores/:id/reject
exports.rejectStore = asyncHandler(async (req, res, next) => {
  const storeId = req.params.id;
  const { reason } = req.body;
  
  // Validate ObjectId
  if (!isValidObjectId(storeId)) {
    return next(new AppError('Invalid store ID', 400));
  }
  
  // Sanitize rejection reason
  const sanitizedReason = reason ? sanitizeString(reason, 500) : 'Not specified';
  
  const store = await Store.findByIdAndUpdate(
    storeId,
    { status: 'rejected', isVerified: false, available: false, rejectionReason: sanitizedReason },
    { new: true }
  ).populate('ownerId', 'name email phone');
  if (!store) return next(new AppError('Store not found', 404));
  // TODO: notify store owner via email/SMS
  res.json({ 
    success: true, 
    data: {
      id: store._id,
      storeName: store.storeName,
      address: store.address,
      phone: store.phone,
      category: store.category,
      status: store.status,
      isVerified: store.isVerified,
      rejectionReason: store.rejectionReason,
      ownerId: store.ownerId
    }
  });
});

// PATCH /api/admin/stores/:id/suspend
exports.suspendStore = asyncHandler(async (req, res, next) => {
  const storeId = req.params.id;
  
  // Validate ObjectId
  if (!isValidObjectId(storeId)) {
    return next(new AppError('Invalid store ID', 400));
  }
  
  const store = await Store.findByIdAndUpdate(
    storeId,
    { status: 'suspended', available: false },
    { new: true }
  ).populate('ownerId', 'name email phone');
  if (!store) return next(new AppError('Store not found', 404));
  res.json({ 
    success: true, 
    data: {
      id: store._id,
      storeName: store.storeName,
      address: store.address,
      phone: store.phone,
      category: store.category,
      status: store.status,
      available: store.available,
      ownerId: store.ownerId
    }
  });
});

// PATCH /api/admin/stores/:id/reactivate
exports.reactivateStore = asyncHandler(async (req, res, next) => {
  const storeId = req.params.id;
  
  // Validate ObjectId
  if (!isValidObjectId(storeId)) {
    return next(new AppError('Invalid store ID', 400));
  }
  
  const store = await Store.findByIdAndUpdate(
    storeId,
    { status: 'active', available: true },
    { new: true }
  ).populate('ownerId', 'name email phone');
  if (!store) return next(new AppError('Store not found', 404));
  res.json({ 
    success: true, 
    data: {
      id: store._id,
      storeName: store.storeName,
      address: store.address,
      phone: store.phone,
      category: store.category,
      status: store.status,
      available: store.available,
      ownerId: store.ownerId
    }
  });
});

// PATCH /api/admin/stores/:id/metadata
exports.updateStoreMetadata = asyncHandler(async (req, res, next) => {
  const allowed = ['category', 'description', 'openingTime', 'closingTime', 'deliveryFee', 'minOrder'];
  const updates = {};
  allowed.forEach((k) => {
    if (req.body[k] !== undefined) updates[k] = req.body[k];
  });
  const store = await Store.findByIdAndUpdate(req.params.id, updates, { new: true, runValidators: true })
    .populate('ownerId', 'name email phone');
  if (!store) return next(new AppError('Store not found', 404));
  res.json({ 
    success: true, 
    data: {
      id: store._id,
      storeName: store.storeName,
      address: store.address,
      phone: store.phone,
      category: store.category,
      description: store.description,
      openingTime: store.openingTime,
      closingTime: store.closingTime,
      deliveryFee: store.deliveryFee,
      minOrder: store.minOrder,
      status: store.status,
      ownerId: store.ownerId
    }
  });
});

// PATCH /api/admin/stores/:id/commission
exports.updateStoreCommission = asyncHandler(async (req, res, next) => {
  const { commissionRate } = req.body;
  if (commissionRate === undefined) return next(new AppError('commissionRate is required', 400));
  const store = await Store.findByIdAndUpdate(
    req.params.id,
    { commissionRate },
    { new: true, runValidators: true }
  ).populate('ownerId', 'name email phone');
  if (!store) return next(new AppError('Store not found', 404));
  res.json({ 
    success: true, 
    data: {
      id: store._id,
      storeName: store.storeName,
      address: store.address,
      phone: store.phone,
      category: store.category,
      commissionRate: store.commissionRate,
      status: store.status,
      ownerId: store.ownerId
    }
  });
});

// ✅ PATCH /api/admin/stores/:id/delivery-fee - Update store delivery charge (admin only)
exports.updateStoreDeliveryFee = asyncHandler(async (req, res, next) => {
  const { deliveryFee } = req.body;
  const storeId = req.params.id;
  
  // Validate ObjectId
  if (!isValidObjectId(storeId)) {
    return next(new AppError('Invalid store ID', 400));
  }
  
  // Validate deliveryFee
  if (deliveryFee === undefined || deliveryFee === null) {
    return next(new AppError('deliveryFee is required', 400));
  }
  
  const deliveryFeeNum = Number(deliveryFee);
  if (isNaN(deliveryFeeNum) || deliveryFeeNum < 0) {
    return next(new AppError('deliveryFee must be a positive number', 400));
  }
  
  const store = await Store.findByIdAndUpdate(
    storeId,
    { deliveryFee: deliveryFeeNum },
    { new: true, runValidators: true }
  ).populate('ownerId', 'name email phone');
  
  if (!store) return next(new AppError('Store not found', 404));
  
  res.json({ 
    success: true,
    message: 'Delivery charge updated successfully',
    data: {
      id: store._id,
      storeName: store.storeName,
      address: store.address,
      phone: store.phone,
      category: store.category,
      deliveryFee: store.deliveryFee,
      status: store.status,
      ownerId: store.ownerId
    }
  });
});

// =============================================
// ANALYTICS & REPORTS
// =============================================

// GET /api/admin/analytics/dashboard
exports.getDashboardAnalytics = asyncHandler(async (req, res, next) => {
  const { startDate, endDate } = req.query;
  
  // Base filters for createdAt
  const dateFilter = {};
  if (startDate || endDate) {
    dateFilter.createdAt = {};
    if (startDate) dateFilter.createdAt.$gte = new Date(startDate);
    if (endDate) dateFilter.createdAt.$lte = new Date(endDate);
  }

  const orderFilter = { 'metadata.isHomemade': true, ...dateFilter };
  const legacyOrderFilter = { ...dateFilter };
  const subFilter = { ...dateFilter };
  const expenseFilter = {};
  if (startDate || endDate) {
    expenseFilter.expenseDate = {};
    if (startDate) expenseFilter.expenseDate.$gte = new Date(startDate);
    if (endDate) expenseFilter.expenseDate.$lte = new Date(endDate);
  }

  const [
    newOrderStatsArr,
    legacyOrderStatsArr,
    totalExpensesArr,
    activeSubscriptions,
    upcomingRenewals,
    totalCustomers,
    recentOrders,
    recentLegacyOrders
  ] = await Promise.all([
    Order.aggregate([
      { $match: orderFilter },
      { 
        $group: { 
          _id: null, 
          totalOrders: { $sum: 1 },
          completedOrders: { $sum: { $cond: [{ $eq: ['$status', 'Delivered'] }, 1, 0] } },
          totalRevenue: { 
            $sum: { $cond: [{ $in: ['$status', ['Cancelled', 'Rejected', 'cancelled', 'rejected']] }, 0, '$finalPrice'] } 
          },
          collectedPayments: {
            $sum: { $cond: [{ $eq: ['$paymentStatus', 'received'] }, '$finalPrice', 0] }
          },
          pendingPayments: {
            $sum: { $cond: [{ $and: [{ $eq: ['$paymentStatus', 'pending'] }, { $not: { $in: ['$status', ['Cancelled', 'Rejected', 'cancelled', 'rejected']] } }] }, '$finalPrice', 0] }
          },
          lunchCount: {
            $sum: { $cond: [{ $regexMatch: { input: '$metadata.mealType', regex: /lunch/i } }, { $sum: '$items.quantity' }, 0] }
          },
          dinnerCount: {
            $sum: { $cond: [{ $regexMatch: { input: '$metadata.mealType', regex: /dinner/i } }, { $sum: '$items.quantity' }, 0] }
          }
        } 
      }
    ]),
    
    HomemadeFoodOrder.aggregate([
      { $match: legacyOrderFilter },
      { 
        $group: { 
          _id: null, 
          totalOrders: { $sum: 1 },
          completedOrders: { $sum: { $cond: [{ $in: ['$status', ['delivered', 'Delivered']] }, 1, 0] } },
          totalRevenue: { 
            $sum: { $cond: [{ $in: ['$status', ['cancelled', 'refunded', 'Cancelled']] }, 0, '$finalAmount'] } 
          },
          collectedPayments: {
            $sum: { $cond: [{ $eq: ['$paymentStatus', 'received'] }, '$finalAmount', 0] }
          },
          pendingPayments: {
            $sum: { $cond: [{ $and: [{ $eq: ['$paymentStatus', 'pending'] }, { $not: { $in: ['$status', ['cancelled', 'refunded', 'Cancelled']] } }] }, '$finalAmount', 0] }
          },
          lunchCount: {
            $sum: { $cond: [{ $in: ['$preferredDeliverySlot', ['afternoon', 'any', 'Lunch']] }, '$quantity', 0] }
          },
          dinnerCount: {
            $sum: { $cond: [{ $in: ['$preferredDeliverySlot', ['evening', 'Dinner']] }, '$quantity', 0] }
          }
        } 
      }
    ]),

    Expense.aggregate([
      { $match: expenseFilter },
      { $group: { _id: null, total: { $sum: '$amount' } } }
    ]),

    Subscription.countDocuments({ status: 'active', ...dateFilter }),
    
    Subscription.countDocuments({ 
        status: 'active', 
        endDate: { 
            $gte: new Date(), 
            $lte: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) 
        } 
    }),

    User.countDocuments({ role: 'customer', status: 'active' }),
    
    Order.find(orderFilter).sort({ createdAt: -1 }).limit(10).populate('userId', 'name email'),
    HomemadeFoodOrder.find(legacyOrderFilter).sort({ createdAt: -1 }).limit(10).populate('userId', 'name email')
  ]);
  
  const newStats = newOrderStatsArr[0] || { totalOrders: 0, completedOrders: 0, totalRevenue: 0, collectedPayments: 0, pendingPayments: 0, lunchCount: 0, dinnerCount: 0 };
  const legStats = legacyOrderStatsArr[0] || { totalOrders: 0, completedOrders: 0, totalRevenue: 0, collectedPayments: 0, pendingPayments: 0, lunchCount: 0, dinnerCount: 0 };
  
  const totalOrders = newStats.totalOrders + legStats.totalOrders;
  const completedOrders = newStats.completedOrders + legStats.completedOrders;
  const pendingOrders = totalOrders - completedOrders;
  const totalRevenue = newStats.totalRevenue + legStats.totalRevenue;
  const collectedPayments = newStats.collectedPayments + legStats.collectedPayments;
  const pendingPayments = newStats.pendingPayments + legStats.pendingPayments;
  const lunchCount = newStats.lunchCount + legStats.lunchCount;
  const dinnerCount = newStats.dinnerCount + legStats.dinnerCount;
  
  const totalExpenses = totalExpensesArr[0]?.total || 0;
  const netProfit = totalRevenue - totalExpenses;

  const avgOrderValue = completedOrders > 0 ? totalRevenue / completedOrders : 0;
  
  const mergedRecent = [
      ...recentOrders.map(order => ({
        id: order._id,
        customer: order.metadata?.customerName || order.userId?.name || "Unknown",
        store: "Tommalu Homemade",
        amount: order.finalPrice,
        status: order.status,
        createdAt: order.createdAt,
        type: 'new'
      })),
      ...recentLegacyOrders.map(order => ({
        id: order._id,
        customer: order.customerName || order.userId?.name || "Unknown",
        store: "Tommalu Legacy",
        amount: order.finalAmount,
        status: order.status,
        createdAt: order.createdAt,
        type: 'legacy'
      }))
  ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).slice(0, 10);

  res.json({
    success: true,
    data: {
      orders: {
        total: totalOrders,
        completed: completedOrders,
        pending: pendingOrders,
        averageOrderValue: Math.round(avgOrderValue * 100) / 100,
        lunchCount: lunchCount,
        dinnerCount: dinnerCount
      },
      revenue: {
        total: totalRevenue,
        collected: collectedPayments,
        pending: pendingPayments,
        netRevenue: totalRevenue
      },
      expenses: {
        total: totalExpenses
      },
      profit: {
        netProfit: netProfit
      },
      subscriptions: {
        active: activeSubscriptions,
        upcomingRenewals: upcomingRenewals
      },
      users: {
        customers: totalCustomers,
        total: totalCustomers
      },
      recentOrders: mergedRecent
    }
  });
});

// GET /api/admin/analytics/orders
exports.getOrderAnalytics = asyncHandler(async (req, res, next) => {
  const { startDate, endDate, groupBy = 'day' } = req.query;
  
  const dateFilter = {};
  if (startDate || endDate) {
    dateFilter.createdAt = {};
    if (startDate) dateFilter.createdAt.$gte = new Date(startDate);
    if (endDate) dateFilter.createdAt.$lte = new Date(endDate);
  }
  
  let groupFormat = {};
  if (groupBy === 'day') {
    groupFormat = { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } };
  } else if (groupBy === 'week') {
    groupFormat = { $dateToString: { format: '%Y-W%V', date: '$createdAt' } };
  } else if (groupBy === 'month') {
    groupFormat = { $dateToString: { format: '%Y-%m', date: '$createdAt' } };
  }
  
  const [newOrderAnalytics, legacyOrderAnalytics, expenseAnalytics] = await Promise.all([
    Order.aggregate([
      { $match: { 'metadata.isHomemade': true, ...dateFilter } },
      {
        $group: {
          _id: groupFormat,
          totalOrders: { $sum: 1 },
          completedOrders: { $sum: { $cond: [{ $eq: ['$status', 'Delivered'] }, 1, 0] } },
          totalRevenue: { $sum: { $cond: [{ $in: ['$status', ['Cancelled', 'Rejected', 'cancelled', 'rejected']] }, 0, '$finalPrice'] } },
          cancelledOrders: { $sum: { $cond: [{ $in: ['$status', ['Cancelled', 'cancelled']] }, 1, 0] } }
        }
      },
      { $sort: { _id: 1 } }
    ]),
    
    HomemadeFoodOrder.aggregate([
      { $match: { ...dateFilter } },
      {
        $group: {
          _id: groupFormat,
          totalOrders: { $sum: 1 },
          completedOrders: { $sum: { $cond: [{ $in: ['$status', ['delivered', 'Delivered']] }, 1, 0] } },
          totalRevenue: { $sum: { $cond: [{ $in: ['$status', ['cancelled', 'refunded', 'Cancelled']] }, 0, '$finalAmount'] } },
          cancelledOrders: { $sum: { $cond: [{ $in: ['$status', ['cancelled', 'Cancelled']] }, 1, 0] } }
        }
      },
      { $sort: { _id: 1 } }
    ]),
    
    Expense.aggregate([
      {
        $match: (startDate || endDate) ? {
          expenseDate: {
            ...(startDate ? { $gte: new Date(startDate) } : {}),
            ...(endDate ? { $lte: new Date(endDate) } : {})
          }
        } : {}
      },
      {
        $group: {
          _id: groupBy === 'day' ? { $dateToString: { format: '%Y-%m-%d', date: '$expenseDate' } } :
               groupBy === 'week' ? { $dateToString: { format: '%Y-W%V', date: '$expenseDate' } } :
               { $dateToString: { format: '%Y-%m', date: '$expenseDate' } },
          totalExpenses: { $sum: '$amount' }
        }
      },
      { $sort: { _id: 1 } }
    ])
  ]);
  
  const mergedMap = new Map();
  
  const mergeToMap = (array, isExpense = false) => {
      array.forEach(item => {
          if (!mergedMap.has(item._id)) {
              mergedMap.set(item._id, {
                  _id: item._id,
                  totalOrders: 0,
                  completedOrders: 0,
                  totalRevenue: 0,
                  cancelledOrders: 0,
                  totalExpenses: 0
              });
          }
          const record = mergedMap.get(item._id);
          if (isExpense) {
              record.totalExpenses += item.totalExpenses || item.total || 0;
          } else {
              record.totalOrders += item.totalOrders || 0;
              record.completedOrders += item.completedOrders || 0;
              record.totalRevenue += item.totalRevenue || 0;
              record.cancelledOrders += item.cancelledOrders || 0;
          }
      });
  };
  
  mergeToMap(newOrderAnalytics);
  mergeToMap(legacyOrderAnalytics);
  mergeToMap(expenseAnalytics, true);
  
  const mergedArray = Array.from(mergedMap.values()).map(item => ({
      ...item,
      netProfit: item.totalRevenue - item.totalExpenses
  })).sort((a, b) => a._id.localeCompare(b._id));
  
  res.json({
    success: true,
    data: mergedArray
  });
});

// GET /api/admin/analytics/stores
exports.getStoreAnalytics = asyncHandler(async (req, res, next) => {
  const { category, city, top = 10 } = req.query;
  
  const storeFilter = { status: 'active' };
  if (category) storeFilter.category = category;
  if (city) storeFilter.address = new RegExp(city, 'i');
  
  // Top performing stores
  const topStores = await Store.aggregate([
    { $match: storeFilter },
    {
      $lookup: {
        from: 'orders',
        localField: '_id',
        foreignField: 'storeId',
        as: 'orders'
      }
    },
    {
      $lookup: {
        from: 'payments',
        localField: '_id',
        foreignField: 'storeId',
        as: 'payments'
      }
    },
    {
      $project: {
        storeName: 1,
        category: 1,
        rating: 1,
        totalReviews: 1,
        orderCount: { $size: '$orders' },
        totalRevenue: {
          $sum: '$payments.amount'
        },
        totalEarnings: {
          $sum: '$payments.storePayoutAmount'
        }
      }
    },
    { $sort: { totalRevenue: -1 } },
    { $limit: Number(top) }
  ]);
  
  // Category distribution
  const categoryDistribution = await Store.aggregate([
    { $match: { status: 'active' } },
    {
      $group: {
        _id: '$category',
        count: { $sum: 1 },
        avgRating: { $avg: '$rating' }
      }
    }
  ]);
  
  res.json({
    success: true,
    data: {
      topStores,
      categoryDistribution
    }
  });
});

// GET /api/admin/analytics/revenue
exports.getRevenueAnalytics = asyncHandler(async (req, res, next) => {
  const { startDate, endDate } = req.query;
  const filter = { status: 'completed' };
  
  if (startDate || endDate) {
    filter.createdAt = {};
    if (startDate) filter.createdAt.$gte = new Date(startDate);
    if (endDate) filter.createdAt.$lte = new Date(endDate);
  }
  
  const revenueData = await Payment.aggregate([
    { $match: filter },
    {
      $group: {
        _id: null,
        totalRevenue: { $sum: '$amount' },
        totalCommission: { $sum: '$commissionAmount' },
        totalPayout: { $sum: '$storePayoutAmount' },
        orderCount: { $sum: 1 }
      }
    }
  ]);
  
  res.json({
    success: true,
    data: revenueData[0] || {
      totalRevenue: 0,
      totalCommission: 0,
      totalPayout: 0,
      orderCount: 0
    }
  });
});

// GET /api/admin/reports/export
exports.exportReport = asyncHandler(async (req, res, next) => {
  const { type, startDate, endDate, format = 'json' } = req.query;
  
  const filter = {};
  if (startDate || endDate) {
    filter.createdAt = {};
    if (startDate) filter.createdAt.$gte = new Date(startDate);
    if (endDate) filter.createdAt.$lte = new Date(endDate);
  }
  
  let data = {};
  
  switch (type) {
    case 'orders':
      data.orders = await Order.find(filter)
        .populate('userId', 'name email')
        .populate('storeId', 'storeName')
        .sort({ createdAt: -1 });
      break;
    case 'payments':
      data.payments = await Payment.find(filter)
        .populate('orderId', 'status')
        .populate('userId', 'name email')
        .populate('storeId', 'storeName')
        .sort({ createdAt: -1 });
      break;
    case 'stores':
      data.stores = await Store.find(filter)
        .populate('ownerId', 'name email')
        .sort({ createdAt: -1 });
      break;
    case 'users':
      data.users = await User.find(filter).sort({ createdAt: -1 });
      break;
    default:
      return next(new AppError('Invalid report type', 400));
  }
  
  if (format === 'json') {
    res.json({ success: true, data });
  } else {
    // TODO: Implement CSV/Excel export
    res.json({ success: true, message: 'Export format not yet implemented', data });
  }
});

// =============================================
// MENU OVERSIGHT
// =============================================

// GET /api/admin/menu/items
exports.listMenuItems = asyncHandler(async (req, res, next) => {
  const { storeId, category, isAvailable, page = 1, limit = 20 } = req.query;
  const filter = {};
  
  if (storeId) filter.storeId = storeId;
  if (category) filter.category = category;
  if (isAvailable !== undefined) filter.isAvailable = isAvailable === 'true';
  
  const skip = (Number(page) - 1) * Number(limit);
  const [items, total] = await Promise.all([
    MenuItem.find(filter)
      .populate('storeId', 'storeName category')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(Number(limit)),
    MenuItem.countDocuments(filter)
  ]);
  
  res.json({
    success: true,
    data: items,
    total,
    pagination: {
      page: Number(page),
      limit: Number(limit),
      totalPages: Math.ceil(total / Number(limit))
    }
  });
});

// PATCH /api/admin/menu/items/:id/disable
exports.disableMenuItem = asyncHandler(async (req, res, next) => {
  const menuItem = await MenuItem.findByIdAndUpdate(
    req.params.id,
    { isAvailable: false },
    { new: true }
  ).populate('storeId', 'storeName');
  
  if (!menuItem) {
    return next(new AppError('Menu item not found', 404));
  }
  
  res.json({
    success: true,
    message: 'Menu item disabled',
    data: menuItem
  });
});

// GET /api/admin/menu/items/:id
exports.getMenuItemById = asyncHandler(async (req, res, next) => {
  const menuItem = await MenuItem.findById(req.params.id)
    .populate('storeId', 'storeName category address');
  
  if (!menuItem) {
    return next(new AppError('Menu item not found', 404));
  }
  
  res.json({
    success: true,
    data: menuItem
  });
});

// =============================================
// DISPUTE RESOLUTION
// =============================================

// GET /api/admin/disputes
exports.listDisputes = asyncHandler(async (req, res, next) => {
  const { status, priority, type, page = 1, limit = 20 } = req.query;
  const filter = {};
  
  if (status) filter.status = status;
  if (priority) filter.priority = priority;
  if (type) filter.type = type;
  
  const skip = (Number(page) - 1) * Number(limit);
  const [disputes, total] = await Promise.all([
    Dispute.find(filter)
      .populate('userId', 'name email phone')
      .populate('storeId', 'storeName')
      .populate('orderId', 'orderNumber status finalPrice paymentMethod paymentStatus refundAmount')
      .populate('resolution.resolvedBy', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(Number(limit)),
    Dispute.countDocuments(filter)
  ]);
  
  res.json({
    success: true,
    data: disputes,
    total,
    pagination: {
      page: Number(page),
      limit: Number(limit),
      totalPages: Math.ceil(total / Number(limit))
    }
  });
});

// GET /api/admin/disputes/:id
exports.getDisputeById = asyncHandler(async (req, res, next) => {
  const dispute = await Dispute.findById(req.params.id)
    .populate('userId', 'name email phone')
    .populate('storeId', 'storeName ownerId')
    .populate('orderId')
    .populate('timeline.performedBy', 'name email')
    .populate('resolution.resolvedBy', 'name email');
  
  if (!dispute) {
    return next(new AppError('Dispute not found', 404));
  }
  
  res.json({
    success: true,
    data: dispute
  });
});

// Replies are public to the ticket owner and do not settle the ticket.
exports.replyToDispute = asyncHandler(async (req,res) => {
  const {id} = req.params;
  const reply = typeof req.body?.reply === 'string' ? req.body.reply.trim() : '';
  if (!/^[a-f0-9]{24}$/i.test(id) || !reply || reply.length > 500)
    throw new AppError('Enter a reply of 1 to 500 characters.',400);
  const ticket = await Dispute.findOneAndUpdate({
    _id:id,status:{$in:['open','under_review','escalated']}
  },{$push:{timeline:{action:'Admin reply',performedBy:req.user._id,notes:reply}}},
    {new:true,runValidators:true});
  if(!ticket) throw new AppError('Dispute is closed or unavailable.',409);
  await require('../services/disputeNotifications')(ticket,'dispute_replied');
  res.json({success:true,data:ticket});
});

// POST /api/admin/disputes/:id/resolve
exports.resolveDispute = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { action, notes } = req.body;
  if (!/^[a-f0-9]{24}$/i.test(id)) throw new AppError('Invalid ticket',400);
  if (action !== 'refund_status' && (typeof notes !== 'string' || !notes.trim() || notes.length > 1000))
    throw new AppError('Enter resolution notes up to 1000 characters.',400);
  if (['refund_full','refund_partial','refund_status'].includes(action)) {
    if (req.user.role !== 'admin' || req.user.adminRole === 'supportAdmin')
      throw new AppError('Refund permission required.',403);
    const refund = await require('../services/disputeRefund').run(id,req.body,req.user._id);
    const data = await Dispute.findById(id).lean();
    if (refund.state === 'completed' && data?.status === 'resolved')
      await require('../services/disputeNotifications')(data,'dispute_resolved');
    return res.status(refund.state === 'pending' ? 202 : 200).json({
      success:true, data, message: refund.state === 'completed' ? 'Refund completed' :
        refund.state === 'failed' ? 'Refund failed. The dispute is still open.' : 'Refund awaiting confirmation.'
    });
  }
  if (!['store_action','no_action','other'].includes(action) || req.body.amount != null)
    throw new AppError('Invalid resolution action or amount.',400);
  const data = await Dispute.findOneAndUpdate({
    _id:id,status:{$in:['open','under_review','escalated']},'refund.state':{$ne:'pending'},'resolution.action':null
  },{
    $set:{status:'resolved',resolution:{action,notes:notes.trim(),resolvedAt:new Date(),resolvedBy:req.user._id}},
    $push:{timeline:{action:'Dispute resolved',performedBy:req.user._id,notes:notes.slice(0,500)}}
  },{new:true,runValidators:true});
  if (!data) throw new AppError('Ticket already handled or refund pending. Refresh the ticket.',409);
  await require('../services/disputeNotifications')(data,'dispute_resolved');
  res.json({success:true,message:'Dispute resolved',data});
});

// POST /api/admin/disputes/:id/escalate
exports.escalateDispute = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const { notes } = req.body;
  
  const dispute = await Dispute.findOneAndUpdate({
    _id:id,'refund.state':{$ne:'pending'},status:{$nin:['closed','resolved','rejected']}
  },{
    $set:{status:'escalated',priority:'high'},
    $push:{timeline:{action:'Dispute escalated',performedBy:req.user._id,notes}}
  },{new:true,runValidators:true});
  if (!dispute) throw new AppError('Ticket unavailable or refund pending.',409);

  res.json({
    success: true,
    message: 'Dispute escalated',
    data: dispute
  });
});

// POST /api/admin/disputes/:id/close
exports.closeDispute = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const { notes } = req.body;
  
  const dispute = await Dispute.findOneAndUpdate({
    _id:id,'refund.state':{$ne:'pending'},status:{$nin:['closed']}
  },{
    $set:{status:'closed'},
    $push:{timeline:{action:'Dispute closed',performedBy:req.user._id,notes}}
  },{new:true,runValidators:true});
  if (!dispute) throw new AppError('Ticket unavailable or refund pending.',409);

  res.json({
    success: true,
    message: 'Dispute closed',
    data: dispute
  });
});

// =============================================
// PAYOUT MANAGEMENT
// =============================================

// GET /api/admin/payouts
exports.listPayouts = asyncHandler(async (req, res, next) => {
  const { status, storeId, ownerId, page = 1, limit = 20 } = req.query;
  const filter = {};
  
  if (status) filter.status = status;
  if (storeId) filter.storeId = storeId;
  if (ownerId) filter.ownerId = ownerId;
  
  const skip = (Number(page) - 1) * Number(limit);
  const [payouts, total] = await Promise.all([
    Payout.find(filter)
      .populate('storeId', 'storeName')
      .populate('ownerId', 'name email phone')
      .populate('processedBy', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(Number(limit)),
    Payout.countDocuments(filter)
  ]);
  
  res.json({
    success: true,
    data: payouts,
    total,
    pagination: {
      page: Number(page),
      limit: Number(limit),
      totalPages: Math.ceil(total / Number(limit))
    }
  });
});

// POST /api/admin/payouts/:id/approve
exports.approvePayout = asyncHandler(async (req, res, next) => {
  const payout = await Payout.findById(req.params.id)
    .populate('storeId', 'storeName')
    .populate('ownerId', 'name email');
  if (!payout) {
    return next(new AppError('Payout not found', 404));
  }
  
  if (payout.status !== 'pending') {
    return next(new AppError(`Payout must be pending to approve. Current status: ${payout.status}`, 400));
  }
  
  await payout.approve(req.user._id);
  
  // ✅ FIXED: Send notification to store owner about payout approval
  try {
    const notificationService = require('../services/notificationService');
    await notificationService.createNotification({
      userId: payout.ownerId._id || payout.ownerId,
      title: 'Payout Approved',
      message: `Your payout of ₹${payout.netPayoutAmount} has been approved and will be processed soon`,
      type: 'payout_approved',
      relatedId: payout._id,
      relatedModel: 'Payout',
      metadata: {
        payoutId: payout._id,
        netPayoutAmount: payout.netPayoutAmount,
        storeId: payout.storeId._id || payout.storeId
      }
    });
  } catch (notifError) {
    console.error('Error sending payout approval notification:', notifError);
    // Don't fail payout approval if notification fails
  }
  
  res.json({
    success: true,
    message: 'Payout approved',
    data: payout
  });
});

// POST /api/admin/payouts/:id/complete
exports.completePayout = asyncHandler(async (req, res, next) => {
  const { transferId, transferResponse } = req.body;
  
  const payout = await Payout.findById(req.params.id)
    .populate('storeId', 'storeName')
    .populate('ownerId', 'name email');
  if (!payout) {
    return next(new AppError('Payout not found', 404));
  }
  
  if (payout.status !== 'approved') {
    return next(new AppError('Payout must be approved before completion', 400));
  }
  
  await payout.complete(transferId, transferResponse);
  
  // ✅ FIXED: Update payment payout statuses to 'completed' and set payout date
  await Payment.updateMany(
    { _id: { $in: payout.paymentIds } },
    { payoutStatus: 'completed', payoutDate: new Date() }
  );
  
  // ✅ FIXED: Send notification to store owner about payout completion
  try {
    const notificationService = require('../services/notificationService');
    await notificationService.createNotification({
      userId: payout.ownerId._id || payout.ownerId,
      title: 'Payout Completed',
      message: `Your payout of ₹${payout.netPayoutAmount} has been completed successfully`,
      type: 'payout_completed',
      relatedId: payout._id,
      relatedModel: 'Payout',
      metadata: {
        payoutId: payout._id,
        netPayoutAmount: payout.netPayoutAmount,
        transferId,
        storeId: payout.storeId._id || payout.storeId
      }
    });
  } catch (notifError) {
    console.error('Error sending payout completion notification:', notifError);
    // Don't fail payout completion if notification fails
  }
  
  res.json({
    success: true,
    message: 'Payout completed',
    data: payout
  });
});

// POST /api/admin/payouts/generate
exports.generatePayout = asyncHandler(async (req, res, next) => {
  const { storeId, periodStart, periodEnd } = req.body;
  
  // Get eligible payments
  const eligiblePayments = await Payment.find({
    storeId,
    status: 'completed',
    payoutStatus: 'eligible',
    createdAt: {
      $gte: new Date(periodStart),
      $lte: new Date(periodEnd)
    }
  });
  
  if (eligiblePayments.length === 0) {
    return next(new AppError('No eligible payments found for this period', 400));
  }
  
  // ✅ FIXED: Check if payments are already included in a payout
  const eligiblePaymentIds = eligiblePayments.map(p => p._id);
  const existingPayouts = await Payout.find({
    paymentIds: { $in: eligiblePaymentIds }
  });
  
  if (existingPayouts.length > 0) {
    const alreadyIncludedPayments = existingPayouts.flatMap(p => p.paymentIds);
    const duplicatePaymentIds = eligiblePaymentIds.filter(id => 
      alreadyIncludedPayments.some(existingId => existingId.toString() === id.toString())
    );
    
    return next(new AppError(
      `Some payments are already included in existing payouts. Duplicate payment IDs: ${duplicatePaymentIds.slice(0, 5).join(', ')}`,
      400
    ));
  }
  
  // Get store and owner
  const store = await Store.findById(storeId);
  if (!store) {
    return next(new AppError('Store not found', 404));
  }
  
  // Calculate totals first
  const totalAmount = eligiblePayments.reduce((sum, payment) => sum + payment.amount, 0);
  const commissionDeducted = eligiblePayments.reduce((sum, payment) => sum + payment.commissionAmount, 0);
  const netPayoutAmount = totalAmount - commissionDeducted;
  
  // Create payout with calculated totals
  const payout = await Payout.create({
    storeId,
    ownerId: store.ownerId,
    periodStart: new Date(periodStart),
    periodEnd: new Date(periodEnd),
    status: 'pending',
    totalAmount,
    commissionDeducted,
    netPayoutAmount,
    orderCount: eligiblePayments.length,
    paymentIds: eligiblePayments.map(p => p._id)
  });
  
  res.status(201).json({
    success: true,
    message: 'Payout generated successfully',
    data: payout
  });
});

// GET /api/admin/payouts/:id
exports.getPayoutById = asyncHandler(async (req, res, next) => {
  const payout = await Payout.findById(req.params.id)
    .populate('storeId', 'storeName')
    .populate('ownerId', 'name email phone')
    .populate('processedBy', 'name email')
    .populate('paymentIds');
  
  if (!payout) {
    return next(new AppError('Payout not found', 404));
  }
  
  res.json({
    success: true,
    data: payout
  });
});

// =============================================
// ORDER OVERRIDE (Admin can cancel/override orders)
// =============================================

// POST /api/admin/orders/:id/cancel
exports.cancelOrderAdmin = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const { reason } = req.body;
  
  const order = await Order.findByIdAndUpdate(
    id,
    {
      status: 'Cancelled',
      cancellationReason: reason || 'Cancelled by admin'
    },
    { new: true }
  ).populate('userId', 'name email').populate('storeId', 'storeName');
  
  if (!order) {
    return next(new AppError('Order not found', 404));
  }
  
  // ✅ Process refund or cancel payment when order is cancelled
  const payment = await Payment.findOne({ orderId: id });
  if (payment) {
    if (payment.status === 'completed') {
      // If payment was completed, process refund
      await payment.processRefund(reason || 'Order cancelled by admin');
    } else {
      // If payment is still pending (COD before delivery), mark as cancelled
      payment.status = 'cancelled';
      payment.payoutStatus = 'cancelled';
      await payment.save();
    }
  }
  
  res.json({
    success: true,
    message: 'Order cancelled by admin',
    data: order
  });
});

// GET /api/admin/stores (all stores with filters)
exports.listAllStores = asyncHandler(async (req, res, next) => {
  const { status, category, city, page = 1, limit = 20 } = req.query;
  const filter = {};
  
  if (status) filter.status = status;
  if (category) filter.category = category;
  if (city) filter.address = new RegExp(city, 'i');
  
  const skip = (Number(page) - 1) * Number(limit);
  const [stores, total] = await Promise.all([
    Store.find(filter)
      .populate('ownerId', 'name email phone')
      .select('storeName address phone category status deliveryFee commissionRate ownerId isOpen available createdAt')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(Number(limit)),
    Store.countDocuments(filter)
  ]);
  
  res.json({
    success: true,
    data: stores,
    total,
    pagination: {
      page: Number(page),
      limit: Number(limit),
      totalPages: Math.ceil(total / Number(limit))
    }
  });
});

// GET /api/admin/stores/:id - Get store by ID (admin view with full details)
exports.getStoreById = asyncHandler(async (req, res, next) => {
  const storeId = req.params.id;
  
  // Validate ObjectId
  if (!isValidObjectId(storeId)) {
    return next(new AppError('Invalid store ID', 400));
  }
  
  const store = await Store.findById(storeId)
    .populate('ownerId', 'name email phone role status')
    .populate({
      path: 'menu',
      options: { sort: { category: 1, name: 1 } }
    });
  
  if (!store) {
    return next(new AppError('Store not found', 404));
  }
  
  // Get store statistics
  const [orderCount, totalRevenue, totalEarnings] = await Promise.all([
    Order.countDocuments({ storeId: store._id }),
    Payment.aggregate([
      { $match: { storeId: store._id, status: 'completed' } },
      { $group: { _id: null, total: { $sum: '$amount' } } }
    ]),
    Payment.aggregate([
      { $match: { storeId: store._id, status: 'completed' } },
      { $group: { _id: null, total: { $sum: '$storePayoutAmount' } } }
    ])
  ]);
  
  res.json({
    success: true,
    data: {
      id: store._id,
      storeName: store.storeName,
      address: store.address,
      location: store.location,
      phone: store.phone,
      category: store.category,
      description: store.description,
      storeImages: store.storeImages || [],
      minOrder: store.minOrder,
      deliveryFee: store.deliveryFee,
      openingTime: store.openingTime,
      closingTime: store.closingTime,
      rating: store.rating,
      totalReviews: store.totalReviews,
      reviews: store.reviews || [],
      isOpen: store.isOpen,
      available: store.available,
      status: store.status,
      isVerified: store.isVerified,
      verificationNotes: store.verificationNotes,
      rejectionReason: store.rejectionReason,
      commissionRate: store.commissionRate,
      ownerId: store.ownerId,
      menu: store.menu || [],
      statistics: {
        orderCount,
        totalRevenue: totalRevenue[0]?.total || 0,
        totalEarnings: totalEarnings[0]?.total || 0,
        timesOrdered: store.timesOrdered || 0
      },
      createdAt: store.createdAt,
      updatedAt: store.updatedAt
    }
  });
});


