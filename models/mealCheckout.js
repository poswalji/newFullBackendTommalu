const mongoose = require('mongoose');

// Keep the accepted quote for reconciliation even if the browser closes.
module.exports = mongoose.model('MealCheckout', new mongoose.Schema({
  _id: String,
  owner: String,
  gatewayId: String,
  amount: Number,
  draft: mongoose.Schema.Types.Mixed,
  menuId: mongoose.Schema.Types.ObjectId,
  promoId: mongoose.Schema.Types.ObjectId,
  orderId: mongoose.Schema.Types.ObjectId,
  capturedId: String,
  expiresAt: { type: Date, expires: 0 }
}, { timestamps: true }));
