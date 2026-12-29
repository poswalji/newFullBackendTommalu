const mongoose = require('mongoose');

const AreaSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Area name is required'],
    trim: true,
    unique: true,
    uppercase: true
  },
  displayName: {
    type: String,
    trim: true
  },
  isActive: {
    type: Boolean,
    default: true
  },
  lunchRider: {type: mongoose.Schema.Types.ObjectId, ref:'DeliveryBoy',default:null},
  dinnerRider: {type: mongoose.Schema.Types.ObjectId, ref:'DeliveryBoy',default:null},
  deliveryLocations: [{
    type: String,
    trim: true
  }],
  pincodes: [{
    type: String,
    trim: true
  }],
  description: {
    type: String,
    trim: true
  }
}, { timestamps: true });

// Pre-save to ensure displayName defaults to nicely formatted name
AreaSchema.pre('save', function (next) {
  if (!this.displayName) {
    this.displayName = this.name.charAt(0).toUpperCase() + this.name.slice(1).toLowerCase();
  }
  next();
});

// Helper static method to detect area from address
AreaSchema.statics.detectArea = async function (address) {
  if (!address) return 'Area Not Assigned';

  const combined = [
    address.street || '',
    address.landmark || '',
    address.city || '',
    address.pincode || ''
  ].join(' ').toLowerCase();

  const areas = await this.find({ isActive: true });
  for (const area of areas) {
    // Check area name
    if (combined.includes(area.name.toLowerCase())) {
      return area.displayName || area.name;
    }
    // Check keywords / sub-locations
    if (area.deliveryLocations && area.deliveryLocations.length > 0) {
      for (const loc of area.deliveryLocations) {
        if (loc && combined.includes(loc.toLowerCase())) {
          return area.displayName || area.name;
        }
      }
    }
    // Check pincodes
    if (address.pincode && area.pincodes && area.pincodes.length > 0) {
      if (area.pincodes.includes(address.pincode.trim())) {
        return area.displayName || area.name;
      }
    }
  }

  // Fallback to legacy keywords if areas collection is empty or no match
  if (combined.includes('nims')) return 'NIMS';
  if (combined.includes('achrol')) return 'Achrol';
  if (combined.includes('amity')) return 'Amity';
  if (combined.includes('chandwaji')) return 'Chandwaji';
  if (combined.includes('chomu')) return 'Chomu';

  return 'Area Not Assigned';
};

// Seed initial default areas if collection is empty
AreaSchema.statics.seedDefaultAreas = async function () {
  const count = await this.countDocuments();
  if (count === 0) {
    const defaults = [
      {
        name: 'NIMS',
        displayName: 'NIMS',
        deliveryLocations: ['nims', 'nims university', 'nims hospital', 'shobha nagar'],
        pincodes: ['303121'],
        description: 'NIMS University & Hospital Campus'
      },
      {
        name: 'ACHROL',
        displayName: 'Achrol',
        deliveryLocations: ['achrol', 'achrol bus stand', 'achrol market'],
        pincodes: ['303002'],
        description: 'Achrol Town and surrounding area'
      },
      {
        name: 'AMITY',
        displayName: 'Amity',
        deliveryLocations: ['amity', 'amity university', 'kant kalwar'],
        pincodes: ['303002', '303007'],
        description: 'Amity University Campus area'
      },
      {
        name: 'CHANDWAJI',
        displayName: 'Chandwaji',
        deliveryLocations: ['chandwaji', 'chandwaji circle', 'delhi highway'],
        pincodes: ['303104'],
        description: 'Chandwaji highway junction'
      },
      {
        name: 'CHOMU',
        displayName: 'Chomu',
        deliveryLocations: ['chomu', 'chomu bypass', 'chomu station'],
        pincodes: ['303702'],
        description: 'Chomu City area'
      }
    ];
    await this.bulkWrite(defaults.map(area=>({updateOne:{
      filter:{name:area.name},update:{$setOnInsert:area},upsert:true
    }})));
    console.log('✅ Seeded default Area clusters for unified delivery');
  }
};

module.exports = mongoose.model('Area', AreaSchema);
