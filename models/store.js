const mongoose = require("mongoose");

// ✅ Pure Thali Model: Lightweight backward-compatible Store schema
// All fields are optional and non-blocking so the backend is never disturbed.
const storeSchema = new mongoose.Schema({
  ownerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: false
  },
  storeName: {
    type: String,
    default: "Tommalu Homemade Kitchen"
  },
  address: {
    type: String,
    default: "Jaipur, Rajasthan"
  },
  phone: {
    type: String,
    default: "9358992352"
  },
  category: {
    type: String,
    default: "Homemade Food"
  },
  isActive: {
    type: Boolean,
    default: true
  },
  isOpen: {
    type: Boolean,
    default: true
  },
  available: {
    type: Boolean,
    default: true
  },
  deliveryFee: {
    type: Number,
    default: 30
  }
}, {
  timestamps: true,
  strict: false
});

module.exports = mongoose.models.Store || mongoose.model("Store", storeSchema);