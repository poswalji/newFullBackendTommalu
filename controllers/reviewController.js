const Review = require('../models/review');
const notifyReview = require('../services/reviewNotifications');
const Order = require('../models/orderSchema');
const Store = require('../models/store');
const validId = value => typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);
const ratingOk = n => Number.isInteger(n) && n >= 1 && n <= 5;
function pagination(query) {
  return {page: Math.max(1,parseInt(query.page,10)||1),
    limit: Math.min(100,Math.max(1,parseInt(query.limit,10)||20))};
}

// Use the purchased names. Extra portions may share the same menu item.
function checkedItems(order, rows) {
  if (!Array.isArray(rows)) throw new AppError('Invalid item ratings',400);
  const names = new Map();
  for (const item of order.items || []) {
    const key=String(item.menuItemId);
    if (item.menuItemId && !names.has(key)) names.set(key,item.itemName || 'Item');
  }
  return rows.map(row=>{
    const key=String(row?.menuItemId);
    if (!names.has(key) || !ratingOk(row.rating))
      throw new AppError('Rate each purchased item only once, from 1 to 5',400);
    const itemName=names.get(key);
    names.delete(key);
    return {menuItemId:key,itemName,rating:row.rating,comment:row.comment};
  });
}
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/appError');

// Only prompt for the latest delivery. Never work through a backlog after a skip.
function recentDelivery(userId) {
  const now = Date.now();
  return {
    userId, storeId: { $ne: null }, status: { $in: ['Delivered', 'delivered'] },
    deliveredTime: { $gte: new Date(now - 24 * 60 * 60 * 1000), $lte: new Date(now) },
    'metadata.isTest': { $ne: true }, isTest: { $ne: true }
  };
}

exports.getReviewPrompt = asyncHandler(async (req, res) => {
  const order = await Order.findOne(recentDelivery(req.user._id))
    .sort({ deliveredTime: -1, _id: -1 })
    .select('orderNumber +reviewPromptDismissedAt').lean();
  const eligible = order && !order.reviewPromptDismissedAt &&
    !(await Review.exists({ orderId: order._id }));
  res.set('Cache-Control', 'private, no-store');
  res.status(200).json({ success: true, data: eligible
    ? { orderId: order._id, orderNumber: order.orderNumber }
    : null });
});

exports.dismissReviewPrompt = asyncHandler(async (req, res, next) => {
  const { orderId } = req.params;
  if (!validId(orderId)) return next(new AppError('Invalid order', 400));
  // Skip affects only the prompt. Reviews from My Orders remain available.
  await Order.updateOne({
    _id: orderId, ...recentDelivery(req.user._id), reviewPromptDismissedAt: null
  }, { $set: { reviewPromptDismissedAt: new Date() } }, { timestamps: false });
  res.status(200).json({ success: true });
});

// ✅ Create review (customer only)
exports.createReview = asyncHandler(async (req, res, next) => {
  const userId = req.user._id;
  const { orderId, storeRating, storeComment, itemRatings, deliveryRating, deliveryComment } = req.body;
  
  if (!validId(orderId)) return next(new AppError('Invalid order',400));
  const order = await Order.findById(orderId).select('userId storeId status items').lean();
  if (!order) {
    return next(new AppError('Order not found', 404));
  }
  
  if (String(order.userId) !== userId.toString()) {
    return next(new AppError('Order does not belong to you', 403));
  }
  
  // Check if order is delivered
  if (order.status?.toLowerCase() !== 'delivered') {
    return next(new AppError('Can only review delivered orders', 400));
  }
  
  // Check if review already exists
  const existingReview = await Review.findOne({ orderId });
  if (existingReview) {
    return next(new AppError('Review already exists for this order', 400));
  }
  
  // Validate store rating
  if (!ratingOk(storeRating) || (deliveryRating !== undefined && !ratingOk(deliveryRating))) {
    return next(new AppError('Ratings must be between 1 and 5', 400));
  }
  
  if (storeComment != null && (typeof storeComment !== 'string' || storeComment.length > 1000)) {
    return next(new AppError('Comment must be at most 1000 characters', 400));
  }

  // Create review
  if (!order.storeId) return next(new AppError('Order has no store',400));
  const review = await Review.create({
    orderId,
    userId,
    storeId: order.storeId._id || order.storeId,
    storeRating,
    storeComment: storeComment || undefined,
    itemRatings: checkedItems(order,itemRatings ?? []),
    deliveryRating: deliveryRating || undefined,
    deliveryComment: deliveryComment || undefined
  }).catch(error=>{
    if (error.code===11000) throw new AppError('Review already exists for this order',409);
    throw error;
  });

  await notifyReview(review, 'review_created');
  await updateStoreRating(order.storeId);

  res.status(201).json({
    success: true,
    message: 'Review created successfully',
    data: review
  });
});

// ✅ Update review (within 24 hours)
exports.updateReview = asyncHandler(async (req, res, next) => {
  const userId = req.user._id;
  const { id } = req.params;
  const { storeRating, storeComment, itemRatings, deliveryRating, deliveryComment } = req.body;
  
  const review = await Review.findById(id);
  
  if (!review) {
    return next(new AppError('Review not found', 404));
  }
  
  if (review.userId.toString() !== userId.toString()) {
    return next(new AppError('Not authorized to update this review', 403));
  }
  
  if (review.status !== 'active' || !review.isEditable()) {
    return next(new AppError('Review can only be edited within 24 hours', 400));
  }
  
  // Update review
  if ((storeRating !== undefined && !ratingOk(storeRating)) ||
      (deliveryRating !== undefined && !ratingOk(deliveryRating)))
    return next(new AppError('Ratings must be between 1 and 5',400));
  if (storeRating !== undefined) review.storeRating = storeRating;
  if (storeComment !== undefined) review.storeComment = storeComment;
  if (itemRatings !== undefined) {
    const order=await Order.findOne({_id:review.orderId,userId}).select('items').lean();
    if (!order) return next(new AppError('Order unavailable',404));
    review.itemRatings=checkedItems(order,itemRatings);
  }
  if (deliveryRating) review.deliveryRating = deliveryRating;
  if (deliveryComment !== undefined) review.deliveryComment = deliveryComment;
  
  await review.save();
  
  // Update store rating
  await updateStoreRating(review.storeId);
  
  res.status(200).json({
    success: true,
    message: 'Review updated successfully',
    data: review
  });
});

// ✅ Get reviews for store
exports.getStoreReviews = asyncHandler(async (req, res, next) => {
  const { storeId } = req.params;
  const {page,limit}=pagination(req.query);
  const {sortBy='newest'}=req.query;
  
  const filter = { storeId, status:'active' };
  const sortOptions = {};
  
  if (sortBy === 'newest') sortOptions.createdAt = -1;
  else if (sortBy === 'oldest') sortOptions.createdAt = 1;
  else if (sortBy === 'highest') sortOptions.storeRating = -1;
  else if (sortBy === 'lowest') sortOptions.storeRating = 1;
  else if (sortBy === 'helpful') sortOptions.helpfulCount = -1;
  
  const skip = (Number(page) - 1) * Number(limit);
  const [reviews, total] = await Promise.all([
    Review.find(filter)
      .select('-reportedBy -helpfulUsers -moderationNotes -moderatedBy -orderId')
      .populate('userId', 'name')
      .populate('storeResponse.respondedBy', 'name')
      .sort(sortOptions)
      .skip(skip)
      .limit(Number(limit)),
    Review.countDocuments(filter)
  ]);
  
  res.status(200).json({
    success: true,
    data: reviews,
    total,
    pagination: {
      page: Number(page),
      limit: Number(limit),
      totalPages: Math.ceil(total / Number(limit))
    }
  });
});

// ✅ Get user reviews
exports.getUserReviews = asyncHandler(async (req, res, next) => {
  const userId = req.user._id;
  const {page,limit}=pagination(req.query);
  const filter={userId};
  const {orderId, reviewId}=req.query;
  if (reviewId !== undefined) {
    if (!validId(reviewId)) return next(new AppError('Invalid review',400));
    filter._id=reviewId;
  }
  if (orderId !== undefined) {
    if (!validId(orderId)) return next(new AppError('Invalid order',400));
    filter.orderId=orderId;
  }
  const eligible=orderId ? Boolean(await Order.exists({_id:orderId,userId,
    storeId:{$ne:null},status:{$in:['Delivered','delivered']}})) : undefined;
  
  const skip = (Number(page) - 1) * Number(limit);
  const [reviews, total] = await Promise.all([
    Review.find(filter).select('+adminReply -moderationNotes -reportedBy -helpfulUsers -moderatedBy')
      .populate('storeId', 'storeName')
      .populate('orderId', 'status finalPrice orderNumber')
      .lean()
      .sort({ createdAt: -1, _id:-1 })
      .skip(skip)
      .limit(Number(limit)),
    Review.countDocuments(filter)
  ]);
  
  res.set('Cache-Control', 'private, no-store');
  for (const review of reviews) {
    if (review.adminReply) delete review.adminReply.repliedBy;
  }
  res.status(200).json({
    success: true,
    data: reviews,
    eligible,
    total,
    pagination: {
      page: Number(page),
      limit: Number(limit),
      totalPages: Math.ceil(total / Number(limit))
    }
  });
});

// ✅ Store owner response to review
exports.addStoreResponse = asyncHandler(async (req, res, next) => {
  const ownerId = req.user._id;
  const { id } = req.params;
  const { response } = req.body;
  
  if (req.user.role !== 'storeOwner') {
    return next(new AppError('Only store owners can respond to reviews', 403));
  }
  
  const review = await Review.findOne({_id:id,status:'active'}).populate('storeId');
  
  if (!review) {
    return next(new AppError('Review not found', 404));
  }
  
  // Verify store ownership
  if (String(review.storeId?.ownerId) !== ownerId.toString()) {
    return next(new AppError('Not authorized to respond to this review', 403));
  }
  
  // Add response
  await review.addStoreResponse(ownerId, response);
  
  res.status(200).json({
    success: true,
    message: 'Response added successfully',
    data: review
  });
});

// ✅ Report review
exports.reportReview = asyncHandler(async (req, res, next) => {
  const userId = req.user._id;
  const { id } = req.params;
  const { reason } = req.body;
  
  const validReasons = ['spam', 'fake', 'inappropriate', 'other'];
  if (!validReasons.includes(reason)) {
    return next(new AppError('Invalid report reason', 400));
  }
  
  const active={_id:id,status:'active'};
  const result=await Review.updateOne({...active,'reportedBy.userId':{$ne:userId}},
    {$push:{reportedBy:{userId,reason,reportedAt:new Date()}}});
  if (!result.matchedCount && !await Review.exists(active))
    return next(new AppError('Review not found',404));

  res.status(200).json({
    success: true,
    message: 'Review reported successfully'
  });
});

// ✅ Mark review as helpful
exports.markHelpful = asyncHandler(async (req, res, next) => {
  const userId = req.user._id;
  const { id } = req.params;
  
  const active={_id:id,status:'active'};
  await Review.updateOne({...active,helpfulUsers:{$ne:userId}},
    {$addToSet:{helpfulUsers:userId},$inc:{helpfulCount:1}});
  const review=await Review.findOne(active)
    .select('-reportedBy -helpfulUsers -moderationNotes -moderatedBy -orderId');
  if (!review) return next(new AppError('Review not found',404));

  res.status(200).json({
    success: true,
    message: 'Review marked as helpful',
    data: review
  });
});

// The summary covers all active ratings, regardless of the current page or filter.
exports.getAllReviews = asyncHandler(async (req, res, next) => {
  const { status, storeId, userId, rating, reply, reviewId } = req.query;
  const { page, limit } = pagination(req.query);
  if ((reviewId !== undefined && !validId(reviewId)) ||
      (status !== undefined && !['active','reported','hidden','deleted'].includes(status)) ||
      (storeId !== undefined && !validId(storeId)) || (userId !== undefined && !validId(userId)) ||
      (rating !== undefined && (typeof rating !== 'string' || !/^[1-5]$/.test(rating))) ||
      (reply !== undefined && !['pending','replied'].includes(reply))) {
    return next(new AppError('Invalid review filter', 400));
  }
  const filter = {};
  if (reviewId) filter._id = reviewId;
  if (status) filter.status = status;
  if (storeId) filter.storeId = storeId;
  if (userId) filter.userId = userId;
  if (rating) filter.storeRating = Number(rating);
  if (reply === 'pending') {
    filter.status = 'active';
    filter.adminReply = null;
  }
  if (reply === 'replied') filter.adminReply = { $ne: null };

  const [reviews, total, [stats]] = await Promise.all([
    Review.find(filter)
      .select('+adminReply -moderationNotes -moderatedBy -reportedBy -helpfulUsers')
      .populate('userId', 'name')
      .populate('storeId', 'storeName')
      .populate('orderId', 'orderNumber status')
      .sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Review.countDocuments(filter),
    Review.aggregate([
      { $match: { status: 'active' } },
      { $group: { _id: null, active: { $sum: 1 }, average: { $avg: '$storeRating' },
        pending: { $sum: { $cond: [{ $ifNull: ['$adminReply', false] }, 0, 1] } } } }
    ])
  ]);
  res.set('Cache-Control', 'private, no-store');
  res.status(200).json({
    success: true, data: reviews, total,
    summary: { active: stats?.active || 0, average: stats?.average ?? null, pending: stats?.pending || 0 },
    pagination: { page, limit, totalPages: Math.ceil(total / limit) }
  });
});

// Compare the displayed reply version so two admins cannot silently overwrite one another.
exports.replyAsAdmin = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const { text, previousReplyAt } = req.body || {};
  if (!validId(id)) return next(new AppError('Invalid review', 400));
  if (typeof text !== 'string' || !text.trim() || text.length > 500)
    return next(new AppError('Write a reply of 1 to 500 characters', 400));
  const filter = { _id: id, status: 'active' };
  if (previousReplyAt == null) {
    filter.adminReply = null;
  } else {
    if (typeof previousReplyAt !== 'string' || !Number.isFinite(Date.parse(previousReplyAt)))
      return next(new AppError('Invalid reply version', 400));
    filter['adminReply.repliedAt'] = new Date(previousReplyAt);
  }
  const adminReply = { text: text.trim(), repliedAt: new Date(), repliedBy: req.user._id };
  const review = await Review.findOneAndUpdate(filter, { $set: { adminReply } },
    { runValidators: true, new: true }).select('_id userId').lean();
  if (!review) {
    if (!await Review.exists({ _id: id, status: 'active' }))
      return next(new AppError('This review is no longer available for replies', 404));
    return next(new AppError('The reply changed. Refresh to see the latest reply.', 409));
  }
  res.set('Cache-Control', 'private, no-store');
  // Edits update the same reply without generating a second customer alert.
  if (previousReplyAt == null) await notifyReview(review, 'review_replied');
  res.status(200).json({ success: true, data: { text: adminReply.text, repliedAt: adminReply.repliedAt } });
});

// ✅ Admin: Moderate review
exports.moderateReview = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const { status, moderationNotes } = req.body;
  
  const validStatuses = ['active', 'reported', 'hidden', 'deleted'];
  if (!validStatuses.includes(status)) {
    return next(new AppError('Invalid status', 400));
  }
  
  const review = await Review.findByIdAndUpdate(
    id,
    {
      status,
      moderationNotes,
      moderatedBy: req.user._id
    },
    { new: true }
  );
  
  if (!review) {
    return next(new AppError('Review not found', 404));
  }
  
  await updateStoreRating(review.storeId);

  res.status(200).json({
    success: true,
    message: 'Review moderated successfully',
    data: review
  });
});

// Helper function to update store rating
async function updateStoreRating(storeId) {
  const ratingData = await Review.getAverageRating(storeId);
  await Store.findByIdAndUpdate(storeId, {
    rating: ratingData.averageRating,
    totalReviews: ratingData.totalReviews
  });
}

// Keep the summary and cards on the same verified population. Never expose
// customer profiles, order identifiers, item comments or delivery notes here.
exports.getHomepageReviews = asyncHandler(async (req, res) => {
  const [result] = await Review.aggregate([
    { $match: {
      status: 'active', storeRating: { $in: [1, 2, 3, 4, 5] },
      userId: { $type: 'objectId' }, storeId: { $type: 'objectId' },
      'reportedBy.0': { $exists: false }
    } },
    { $lookup: {
      from: Order.collection.name, localField: 'orderId', foreignField: '_id',
      as: 'order'
    } },
    { $unwind: '$order' },
    { $match: {
      'order.status': { $in: ['Delivered','delivered'] },
      'order.metadata.isHomemade': true,
      'order.metadata.isTest': { $ne: true },
      'order.isTest': { $ne: true },
      $expr: { $and: [
        { $eq: ['$order.userId', '$userId'] },
        { $eq: ['$order.storeId', '$storeId'] }
      ] }
    } },
    { $project: { userId: 1, createdAt: 1, storeRating: 1, storeComment: 1 } },
    { $facet: {
      summary: [{ $group: { _id: null, average: { $avg: '$storeRating' }, count: { $sum: 1 } } }],
      reviews: [
        // Omit blank text and likely contact details, links and test messages.
        { $match: { storeComment: {
          $type: 'string', $regex: /\S/,
          $not: /@|https?:|www\.|(?:\d[\s.()+-]*){6}|\b(?:test|testing|dummy|fixture)\b/i
        } } },
        { $sort: { createdAt: -1, _id: -1 } },
        { $group: { _id: '$userId', latest: { $first: '$$ROOT' } } },
        { $sort: { 'latest.createdAt': -1, 'latest._id': -1 } },
        { $limit: 4 },
        { $project: { _id: 0, rating: '$latest.storeRating', comment: '$latest.storeComment' } }
      ]
    } }
  ]);
  const summary = result.summary[0];
  res.set('Cache-Control', 'public, max-age=0, s-maxage=30');
  res.status(200).json({ success: true, data: {
    average: summary ? Math.round(summary.average * 10) / 10 : null,
    count: summary?.count || 0,
    reviews: result.reviews
  } });
});
