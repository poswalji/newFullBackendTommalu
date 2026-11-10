const mongoose = require('mongoose');

const inventoryLogSchema = new mongoose.Schema({
  type: {
    type: String,
    enum: ['restock', 'usage', 'wastage', 'correction'],
    required: true,
    default: 'restock'
  },
  quantityChanged: {
    type: Number,
    required: true
  },
  previousStock: {
    type: Number,
    required: true
  },
  newStock: {
    type: Number,
    required: true
  },
  cost: {
    type: Number,
    default: 0
  },
  note: {
    type: String,
    trim: true,
    maxlength: 300
  },
  performedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

const inventoryItemSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Inventory item name is required'],
    trim: true,
    maxlength: 120
  },
  category: {
    type: String,
    enum: ['packaging', 'raw_grocery', 'spices_oil', 'dairy_perishables', 'tiffin_boxes', 'cleaning_other'],
    required: true,
    default: 'packaging'
  },
  currentStock: {
    type: Number,
    required: true,
    default: 0,
    min: [0, 'Stock cannot be negative']
  },
  unit: {
    type: String,
    enum: ['pieces', 'kg', 'liters', 'rolls', 'kits', 'tins', 'bags', 'boxes', 'packets', 'pack', 'days', 'sets', 'units'],
    required: true,
    default: 'pieces'
  },
  minThreshold: {
    type: Number,
    required: true,
    default: 10,
    min: [0, 'Minimum threshold cannot be negative']
  },
  costPerUnit: {
    type: Number,
    default: 0,
    min: 0
  },
  supplier: {
    name: { type: String, trim: true },
    contact: { type: String, trim: true }
  },
  lastRestockedAt: {
    type: Date,
    default: Date.now
  },
  notes: {
    type: String,
    trim: true,
    maxlength: 500
  },
  isActive: {
    type: Boolean,
    default: true
  },
  recentLogs: [inventoryLogSchema]
}, {
  timestamps: true
});

// Indexes for fast querying
inventoryItemSchema.index({ category: 1, isActive: 1 });
inventoryItemSchema.index({ currentStock: 1, minThreshold: 1 });

module.exports = mongoose.model('InventoryItem', inventoryItemSchema);
